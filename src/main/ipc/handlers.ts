import { ipcMain, BrowserWindow, shell, clipboard } from 'electron';
import { dialog } from 'electron';
import { existsSync } from 'fs';
import { copyFile, readFile, unlink } from 'fs/promises';
import { join, basename, dirname } from 'path';
import { processPhotos } from '../services/photoProcessor';
import { extractPhotoMetadata } from '../services/exifExtractor';
import { FileWatcher } from '../services/fileWatcher';
import { Storage } from '../utils/storage';
import { PhotoIndex } from '../services/photoIndex';
import { ImageCacheService } from './cache/ImageCacheService';
import { PeopleIndex } from '../services/peopleIndex';
import { addAllowedLibraryRoot } from '../utils/protocol';
import { isApprovedLibraryPhotoPath } from '../utils/libraryPhotoPath';
import type { Photo } from '../../shared/types/photo';
import type {
  DetectedFace,
  FaceScanMode,
  PersonPhotoMembership,
  PersonReviewStatus,
} from '../../shared/types/people';

// Store photo data in memory for current session
let currentPhotos: Photo[] = [];
let currentDirectory: string | null = null;
let scanRequestId = 0;
const fileWatcher = new FileWatcher();
const storage = new Storage();
const photoIndex = new PhotoIndex();
const imageCache = new ImageCacheService();
const peopleIndex = new PeopleIndex();

const getIndexedLibraryPhotos = async (): Promise<Photo[]> => {
  const recentDirs = (await storage.get<string[]>('recentDirectories')) || [];
  const indexedPhotos = await photoIndex.getStoredForDirectories(recentDirs);
  const uniquePhotos = new Map<string, Photo>();

  for (const photo of indexedPhotos) {
    // Collections may overlap because directory scans are recursive.
    // Recent collections are read first, so retain their newer index entry.
    if (!uniquePhotos.has(photo.path)) uniquePhotos.set(photo.path, photo);
  }
  for (const photo of currentPhotos) {
    if (!uniquePhotos.has(photo.path)) uniquePhotos.set(photo.path, photo);
  }

  return Array.from(uniquePhotos.values());
};

const getPersonPhotoMembership = async (
  photoPaths: string[]
): Promise<PersonPhotoMembership[]> => {
  const photos = await getIndexedLibraryPhotos();
  const byPath = new Map(photos.map((photo) => [photo.path, photo]));
  const recentDirs = (await storage.get<string[]>('recentDirectories')) || [];
  const getAlbumPath = (photoPath: string) => {
    const normalizedPhoto = photoPath.replace(/\\/g, '/');
    const matchingRoot = recentDirs
      .map((root) => root.replace(/\\/g, '/').replace(/\/$/, ''))
      .filter(
        (root) =>
          normalizedPhoto === root || normalizedPhoto.startsWith(`${root}/`)
      )
      .sort((left, right) => right.length - left.length)[0];
    return matchingRoot ?? dirname(photoPath);
  };
  return photoPaths.map((photoPath) => {
    const photo = byPath.get(photoPath);
    return {
      photoPath,
      ...(photo ? { photoId: photo.id } : {}),
      filename: photo?.filename ?? basename(photoPath),
      albumPath: getAlbumPath(photoPath),
      available: Boolean(photo),
    };
  });
};

const assertApprovedFaceScanPhoto = async (
  photoPath: unknown,
  photoId: unknown
): Promise<Photo> => {
  if (typeof photoPath !== 'string' || typeof photoId !== 'string') {
    throw new Error('Invalid photo scan reference');
  }
  const photos = await getIndexedLibraryPhotos();
  const photo = photos.find((candidate) => candidate.path === photoPath);
  const recentDirs = (await storage.get<string[]>('recentDirectories')) || [];
  const roots = [currentDirectory, ...recentDirs].filter(
    (directory): directory is string => Boolean(directory)
  );
  if (
    !photo ||
    photo.id !== photoId ||
    !isApprovedLibraryPhotoPath(
      photoPath,
      roots,
      photos.map((candidate) => candidate.path)
    )
  ) {
    throw new Error('Photo is not part of the approved library');
  }
  return photo;
};
let faceDataQueue: Promise<void> = Promise.resolve();
const withFaceDataLock = async <T>(operation: () => Promise<T>): Promise<T> => {
  const result = faceDataQueue.then(operation);
  faceDataQueue = result.then(
    () => undefined,
    () => undefined
  );
  return result;
};
const removeFaceDataForPhoto = async (photoPath: string): Promise<void> => {
  try {
    await withFaceDataLock(() => peopleIndex.removePhoto(photoPath));
  } catch (error) {
    console.warn(
      'Unable to update the local people index after photo removal.',
      error
    );
  }
};
let backgroundThumbnailRun = 0;

// Load last directory on startup
(async () => {
  const lastDirectory = await storage.get<string>('lastDirectory');
  if (lastDirectory) {
    currentDirectory = lastDirectory;
  }
})();

/**
 * Sends progress updates to all renderer windows
 */
const sendProgress = (progress: {
  stage: 'scanning' | 'metadata' | 'thumbnails';
  current: number;
  total: number;
  path?: string;
}) => {
  const windows = BrowserWindow.getAllWindows();
  windows.forEach((window) => {
    window.webContents.send('directory-scan-progress', progress);
  });
};

const publishThumbnail = async (
  path: string,
  thumbnailPath: string
): Promise<void> => {
  const photo = currentPhotos.find((item) => item.path === path);
  // A visible request may join a prefetch already in progress. Only publish
  // once so the renderer is not forced through duplicate list updates.
  if (!photo || photo.thumbnailPath === thumbnailPath) return;

  photo.thumbnailPath = thumbnailPath;
  if (currentDirectory) await photoIndex.upsert(currentDirectory, photo);

  BrowserWindow.getAllWindows().forEach((window) => {
    window.webContents.send('thumbnail-generated', { path, thumbnailPath });
  });
};

const startBackgroundThumbnailPrefetch = (
  directoryPath: string,
  photos: Photo[]
): void => {
  const run = ++backgroundThumbnailRun;
  const runPrefetch = async () => {
    // One low-priority worker runs only after the UI settles. Foreground work
    // queued by Gallery, Map, or Detail always moves ahead of the next item.
    for (const photo of photos) {
      if (run !== backgroundThumbnailRun || currentDirectory !== directoryPath)
        return;
      if (photo.thumbnailPath) continue;

      const thumbnailPath = await imageCache.getThumbnail(
        photo.path,
        500,
        'prefetch'
      );
      if (run !== backgroundThumbnailRun || currentDirectory !== directoryPath)
        return;
      if (thumbnailPath) await publishThumbnail(photo.path, thumbnailPath);
    }
  };
  // Let navigation, the first viewport, and user actions win before any
  // optional conversion starts consuming CPU.
  setTimeout(() => {
    void runPrefetch().catch((error) => {
      console.warn('Background thumbnail prefetch stopped.', error);
    });
  }, 1500);
};

/**
 * Sets up all IPC handlers for communication between main and renderer processes
 */
export const setupIpcHandlers = () => {
  ipcMain.handle(
    'window-control',
    (event, action: 'minimize' | 'maximize' | 'close') => {
      const window = BrowserWindow.fromWebContents(event.sender);
      if (!window) return false;

      if (action === 'minimize') window.minimize();
      if (action === 'maximize') {
        if (window.isMaximized()) window.unmaximize();
        else window.maximize();
      }
      if (action === 'close') window.close();
      return true;
    }
  );

  // Directory selection handler
  ipcMain.handle('select-directory', async () => {
    const result = await dialog.showOpenDialog({
      properties: ['openDirectory'],
      title: 'Select Photo Directory',
    });

    if (result.canceled) {
      return null;
    }

    return result.filePaths[0];
  });

  // Directory scanning handler
  ipcMain.handle('scan-directory', async (_event, path: string) => {
    const requestId = ++scanRequestId;
    currentDirectory = path;
    currentPhotos = [];
    fileWatcher.stopWatching();
    const isCurrentRequest = () =>
      requestId === scanRequestId && currentDirectory === path;

    try {
      addAllowedLibraryRoot(path);

      // Save directory to storage for persistence
      await storage.set('lastDirectory', path);

      // Add to recent directories list
      const recentDirs =
        (await storage.get<string[]>('recentDirectories')) || [];
      // Remove if already exists (to move to top)
      const filteredDirs = recentDirs.filter((dir) => dir !== path);
      // Add to beginning (most recent first)
      const updatedDirs = [path, ...filteredDirs].slice(0, 10); // Keep max 10 recent directories
      await storage.set('recentDirectories', updatedDirs);

      const cachedPhotos = await photoIndex.get(path);

      // The watcher keeps an instant index restore current while the app runs.
      if (isCurrentRequest()) {
        fileWatcher.startWatching(
          path,
          async (photo) => {
            if (!isCurrentRequest()) return;

            // Extract metadata and generate thumbnail for new photo
            const metadata = await extractPhotoMetadata(photo.path);
            if (metadata) {
              photo.metadata = metadata;
            }

            if (!isCurrentRequest()) return;

            const thumbnailPath = await imageCache.getThumbnail(photo.path);
            if (thumbnailPath) {
              photo.thumbnailPath = thumbnailPath;
            }

            if (!isCurrentRequest()) return;

            // File watcher notifications represent both new and changed photos.
            const existingPhotoIndex = currentPhotos.findIndex(
              (item) => item.path === photo.path
            );
            if (existingPhotoIndex >= 0) {
              currentPhotos[existingPhotoIndex] = photo;
            } else {
              currentPhotos.push(photo);
            }
            await photoIndex.upsert(path, photo);

            if (!isCurrentRequest()) return;

            // Notify renderer
            const windows = BrowserWindow.getAllWindows();
            windows.forEach((window) => {
              window.webContents.send('photo-added', photo);
            });
          },
          async (photoPath) => {
            if (!isCurrentRequest()) return;

            // Remove from current photos
            currentPhotos = currentPhotos.filter((p) => p.path !== photoPath);
            await photoIndex.remove(path, photoPath);

            if (!isCurrentRequest()) return;

            await removeFaceDataForPhoto(photoPath);

            if (!isCurrentRequest()) return;

            // Notify renderer
            const windows = BrowserWindow.getAllWindows();
            windows.forEach((window) => {
              window.webContents.send('photo-removed', photoPath);
            });
          }
        );
      }

      if (cachedPhotos) {
        if (!isCurrentRequest()) return { photos: cachedPhotos, error: null };
        currentPhotos = cachedPhotos;
        startBackgroundThumbnailPrefetch(path, cachedPhotos);
        return { photos: cachedPhotos, error: null };
      }

      // Process existing photos
      const photos = await processPhotos(path, (progress) => {
        if (isCurrentRequest()) sendProgress(progress);
      });

      if (!isCurrentRequest()) return { photos, error: null };

      currentPhotos = photos;
      await photoIndex.save(path, photos);
      if (isCurrentRequest()) startBackgroundThumbnailPrefetch(path, photos);

      return { photos, error: null };
    } catch (error) {
      console.error('Error scanning directory:', error);
      return {
        photos: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // Get photos handler
  ipcMain.handle('get-photos', async () => {
    return currentPhotos;
  });

  // Library reads the existing per-collection index rather than scanning every
  // saved folder on navigation. Individual album scans keep those indexes fresh.
  ipcMain.handle('get-library-photos', getIndexedLibraryPhotos);

  ipcMain.handle(
    'get-face-scan-queue',
    async (_event, mode: unknown = 'new') => {
      if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
        return { photos: [], total: 0, checked: 0, failed: 0 };
      }
      if (mode !== 'new' && mode !== 'retry-failed' && mode !== 'all') {
        throw new Error('Invalid face scan mode');
      }
      return peopleIndex.getFaceScanQueue(
        await getIndexedLibraryPhotos(),
        mode as FaceScanMode
      );
    }
  );

  ipcMain.handle(
    'get-face-grouping-enabled',
    async () => (await storage.get<boolean>('faceGroupingEnabled')) !== false
  );

  ipcMain.handle('set-face-grouping-enabled', (_event, enabled: unknown) =>
    withFaceDataLock(async () => {
      if (typeof enabled !== 'boolean')
        throw new Error('Invalid face grouping preference');
      if (!enabled) await peopleIndex.clear();
      await storage.set('faceGroupingEnabled', enabled);
      return enabled;
    })
  );

  ipcMain.handle('get-people-groups', async () => {
    if ((await storage.get<boolean>('faceGroupingEnabled')) === false)
      return [];
    return peopleIndex.getGroups();
  });

  ipcMain.handle('get-person-details', async (_event, personId: unknown) => {
    if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
      throw new Error('Face grouping is disabled');
    }
    if (typeof personId !== 'string' || personId.length > 120) {
      throw new Error('Invalid person group');
    }
    const group = (await peopleIndex.getGroups()).find(
      (item) => item.id === personId
    );
    if (!group) throw new Error('Person group no longer exists');
    return peopleIndex.getPersonDetails(
      personId,
      await getPersonPhotoMembership(group.photoPaths)
    );
  });

  ipcMain.handle(
    'get-person-face-crop',
    (_event, personId: unknown, photoPath: unknown, box: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof personId !== 'string' ||
          personId.length > 120 ||
          typeof photoPath !== 'string' ||
          photoPath.length > 32768 ||
          !Array.isArray(box) ||
          box.length !== 4 ||
          box.some(
            (value) =>
              typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1
          )
        ) {
          throw new Error('Invalid face crop request');
        }
        const details = await peopleIndex.getPersonDetails(personId);
        const face = details.faces.find(
          (item) =>
            item.photoPath === photoPath &&
            item.box.every((value, index) => value === box[index])
        );
        if (!face) throw new Error('Face is not part of this person group');
        await assertApprovedFaceScanPhoto(
          photoPath,
          (await getIndexedLibraryPhotos()).find((photo) => photo.path === photoPath)?.id
        );
        return imageCache.getFaceCrop(photoPath, face.box);
      })
  );

  ipcMain.handle('get-photo-thumbnail-data', (_event, photoPath: unknown) =>
    withFaceDataLock(async () => {
      if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
        throw new Error(
          'Enable face grouping in Settings before analyzing photos'
        );
      }
      if (typeof photoPath !== 'string') throw new Error('Invalid photo path');
      const recentDirs =
        (await storage.get<string[]>('recentDirectories')) || [];
      const indexedPhotos =
        await photoIndex.getStoredForDirectories(recentDirs);
      const approvedPhotoPaths = new Set([
        ...currentPhotos.map((photo) => photo.path),
        ...indexedPhotos.map((photo) => photo.path),
      ]);
      const roots = [currentDirectory, ...recentDirs].filter(
        (directory): directory is string => Boolean(directory)
      );
      if (!isApprovedLibraryPhotoPath(photoPath, roots, approvedPhotoPaths)) {
        throw new Error('Photo is not part of the approved library');
      }
      const thumbnailPath = await imageCache.getThumbnail(photoPath);
      if (!thumbnailPath) return null;
      const bytes = await readFile(thumbnailPath);
      if (bytes.byteLength > 8 * 1024 * 1024) {
        throw new Error('Photo preview is too large to analyze');
      }
      return new Uint8Array(bytes);
    })
  );

  ipcMain.handle(
    'save-detected-faces',
    (_event, photoPath: unknown, photoId: unknown, faces: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error(
            'Enable face grouping in Settings before saving face data'
          );
        }
        if (
          typeof photoPath !== 'string' ||
          typeof photoId !== 'string' ||
          !Array.isArray(faces) ||
          faces.length > 30
        ) {
          throw new Error('Invalid face detection result');
        }
        await assertApprovedFaceScanPhoto(photoPath, photoId);

        const validatedFaces = (faces as DetectedFace[]).map((face) => {
          if (
            face.photoPath !== photoPath ||
            !Array.isArray(face.box) ||
            face.box.length !== 4 ||
            face.box.some(
              (coordinate) =>
                !Number.isFinite(coordinate) || coordinate < 0 || coordinate > 1
            ) ||
            face.box[0] + face.box[2] > 1 ||
            face.box[1] + face.box[3] > 1 ||
            !Array.isArray(face.descriptor) ||
            face.descriptor.length < 64 ||
            face.descriptor.length > 4096 ||
            face.descriptor.some(
              (value) => !Number.isFinite(value) || Math.abs(value) > 10
            )
          ) {
            throw new Error('Invalid face detection data');
          }
          return face;
        });
        return peopleIndex.savePhotoFaces(photoPath, photoId, validatedFaces);
      })
  );

  ipcMain.handle(
    'record-face-scan-failure',
    (_event, photoPath: unknown, photoId: unknown, failure: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        const photo = await assertApprovedFaceScanPhoto(photoPath, photoId);
        if (
          failure !== undefined &&
          (typeof failure !== 'object' ||
            failure === null ||
            !('stage' in failure) ||
            typeof failure.stage !== 'string' ||
            !['preview', 'analysis', 'save'].includes(failure.stage) ||
            ('detail' in failure &&
              (typeof failure.detail !== 'string' ||
                failure.detail.length > 500)))
        ) {
          throw new Error('Invalid scan failure details');
        }
        const info = failure as
          import('../../shared/types/people').FaceScanFailure | undefined;
        await peopleIndex.recordPhotoScanFailure(
          photo.path,
          photo.id,
          info
            ? {
                stage: info.stage,
                ...(info.detail ? { detail: info.detail } : {}),
              }
            : undefined
        );
      })
  );

  ipcMain.handle('rename-person', (_event, personId: unknown, name: unknown) =>
    withFaceDataLock(async () => {
      if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
        throw new Error('Face grouping is disabled');
      }
      if (
        typeof personId !== 'string' ||
        typeof name !== 'string' ||
        name.length > 120
      ) {
        throw new Error('Invalid person name');
      }
      return peopleIndex.renamePerson(personId, name);
    })
  );

  ipcMain.handle(
    'set-person-favorite',
    (_event, personId: unknown, favorite: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof personId !== 'string' ||
          personId.length > 120 ||
          typeof favorite !== 'boolean'
        ) {
          throw new Error('Invalid person favorite');
        }
        return peopleIndex.setPersonFavorite(personId, favorite);
      })
  );

  ipcMain.handle(
    'set-person-review-status',
    (_event, personId: unknown, reviewStatus: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof personId !== 'string' ||
          personId.length > 120 ||
          (reviewStatus !== 'reviewed' && reviewStatus !== 'unreviewed')
        ) {
          throw new Error('Invalid person review status');
        }
        return peopleIndex.setPersonReviewStatus(
          personId,
          reviewStatus as PersonReviewStatus
        );
      })
  );

  ipcMain.handle(
    'merge-people',
    (_event, sourcePersonId: unknown, targetPersonId: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof sourcePersonId !== 'string' ||
          sourcePersonId.length > 120 ||
          typeof targetPersonId !== 'string' ||
          targetPersonId.length > 120
        ) {
          throw new Error('Invalid person group');
        }
        return peopleIndex.mergePeople(sourcePersonId, targetPersonId);
      })
  );

  ipcMain.handle(
    'confirm-person-match',
    (_event, sourcePersonId: unknown, targetPersonId: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof sourcePersonId !== 'string' ||
          sourcePersonId.length > 120 ||
          typeof targetPersonId !== 'string' ||
          targetPersonId.length > 120
        ) {
          throw new Error('Invalid person match');
        }
        return peopleIndex.confirmPersonMatch(sourcePersonId, targetPersonId);
      })
  );

  ipcMain.handle(
    'set-person-cover',
    (_event, personId: unknown, photoPath: unknown) =>
      withFaceDataLock(async () => {
        if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
          throw new Error('Face grouping is disabled');
        }
        if (
          typeof personId !== 'string' ||
          personId.length > 120 ||
          typeof photoPath !== 'string' ||
          photoPath.length > 32768
        ) {
          throw new Error('Invalid person thumbnail');
        }
        return peopleIndex.setPersonCover(personId, photoPath);
      })
  );

  ipcMain.handle('forget-person', (_event, personId: unknown) =>
    withFaceDataLock(async () => {
      if ((await storage.get<boolean>('faceGroupingEnabled')) === false) {
        throw new Error('Face grouping is disabled');
      }
      if (typeof personId !== 'string' || personId.length > 120) {
        throw new Error('Invalid person group');
      }
      return peopleIndex.forgetPerson(personId);
    })
  );

  // Get photo metadata handler
  ipcMain.handle('get-photo-metadata', async (_event, path: string) => {
    try {
      const cachedPhoto = currentPhotos.find((photo) => photo.path === path);
      if (cachedPhoto?.metadata) return cachedPhoto.metadata;

      const metadata = await extractPhotoMetadata(path);
      if (cachedPhoto && metadata) {
        cachedPhoto.metadata = metadata;
        if (currentDirectory)
          await photoIndex.upsert(currentDirectory, cachedPhoto);
      }
      return metadata;
    } catch (error) {
      console.error('Error getting photo metadata:', error);
      return null;
    }
  });

  // Generate thumbnail handler
  // Returns thumbnail path and updates the photo in currentPhotos
  ipcMain.handle(
    'generate-thumbnail',
    async (
      _event,
      path: string,
      priority: 'visible' | 'prefetch' = 'visible'
    ) => {
      try {
        const thumbnailPath = await imageCache.getThumbnail(
          path,
          500,
          priority
        );
        if (thumbnailPath) await publishThumbnail(path, thumbnailPath);
        return thumbnailPath;
      } catch (error) {
        console.error('Error generating thumbnail:', error);
        return null;
      }
    }
  );

  // Get current directory handler
  ipcMain.handle('get-current-directory', async () => {
    // Try to get from storage if not in memory
    if (!currentDirectory) {
      const lastDirectory = await storage.get<string>('lastDirectory');
      if (lastDirectory) {
        currentDirectory = lastDirectory;
      }
    }
    return currentDirectory;
  });

  // Stop file watcher handler
  ipcMain.handle('stop-file-watcher', async () => {
    fileWatcher.stopWatching();
    return true;
  });

  // Recent directories handlers
  ipcMain.handle('get-recent-directories', async () => {
    const recentDirs = (await storage.get<string[]>('recentDirectories')) || [];
    return recentDirs;
  });

  ipcMain.handle('remove-recent-directory', async (_event, path: string) => {
    try {
      const recentDirs =
        (await storage.get<string[]>('recentDirectories')) || [];
      const updatedDirs = recentDirs.filter((dir) => dir !== path);
      await storage.set('recentDirectories', updatedDirs);
      return { success: true };
    } catch (error) {
      console.error('Error removing recent directory:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  ipcMain.handle('clear-recent-directories', async () => {
    try {
      await storage.set('recentDirectories', []);
      return { success: true };
    } catch (error) {
      console.error('Error clearing recent directories:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  // Get album info (first photo, count) - lightweight for album thumbnails
  ipcMain.handle('get-album-info', async (_event, directoryPath: string) => {
    try {
      const indexedPhotos = await photoIndex.get(directoryPath);
      if (indexedPhotos) {
        const firstPhoto = indexedPhotos[0];
        // The Collections screen must never block on decoding a full image.
        // A missing cover simply uses its lightweight placeholder until the
        // album is opened and normal thumbnail work begins.
        const thumbnailPath = firstPhoto.thumbnailPath || null;

        return {
          photoCount: indexedPhotos.length,
          firstPhotoPath: firstPhoto.path,
          thumbnailPath,
        };
      }

      // Do not recursively scan every recent directory just to paint the
      // albums screen. The first normal album open creates its full index.
      return {
        photoCount: 0,
        firstPhotoPath: null,
        thumbnailPath: null,
      };
    } catch (error) {
      console.error('Error getting album info:', error);
      return {
        photoCount: 0,
        firstPhotoPath: null,
        thumbnailPath: null,
      };
    }
  });

  // Set custom album cover
  ipcMain.handle(
    'set-album-cover',
    async (_event, albumPath: string, photoPath: string) => {
      try {
        const albumCovers =
          (await storage.get<Record<string, string>>('albumCovers')) || {};
        albumCovers[albumPath] = photoPath;
        await storage.set('albumCovers', albumCovers);

        // Generate thumbnail for the cover photo
        const thumbnailPath = await imageCache.getThumbnail(photoPath);

        return { success: true, thumbnailPath };
      } catch (error) {
        console.error('Error setting album cover:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
        };
      }
    }
  );

  // Get custom album cover
  ipcMain.handle('get-album-cover', async (_event, albumPath: string) => {
    try {
      const albumCovers =
        (await storage.get<Record<string, string>>('albumCovers')) || {};
      const coverPhotoPath = albumCovers[albumPath];

      if (!coverPhotoPath) {
        return { photoPath: null, thumbnailPath: null };
      }

      // The cover thumbnail was generated (and cached on disk) when the
      // cover was set, so this is a fast cache read rather than a blocking
      // conversion. The renderer falls back to the cover photo itself when no
      // thumbnail is available.
      const thumbnailPath = await imageCache.getThumbnail(coverPhotoPath);
      return { photoPath: coverPhotoPath, thumbnailPath };
    } catch (error) {
      console.error('Error getting album cover:', error);
      return { photoPath: null, thumbnailPath: null };
    }
  });

  /**
   * Share photo handler
   * Opens the photo with the default application (which may trigger system share dialog)
   * On macOS, this will open the file with the default app
   * On Windows/Linux, this will open with the default application
   */
  ipcMain.handle('share-photo', async (_event, photoPath: string) => {
    try {
      // Verify file exists
      if (!existsSync(photoPath)) {
        return { success: false, error: 'File not found' };
      }

      // Open file with default application
      // On macOS, this can trigger the share menu
      // On Windows/Linux, this opens with the default app
      await shell.openPath(photoPath);

      return { success: true, error: null };
    } catch (error) {
      console.error('Error sharing photo:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Show photo in file manager handler
   * Opens the file manager and highlights the photo file
   */
  ipcMain.handle('show-photo-in-folder', async (_event, photoPath: string) => {
    try {
      if (!existsSync(photoPath)) {
        return { success: false, error: 'File not found' };
      }

      // Show file in folder
      // On macOS, this opens Finder and selects the file
      // On Windows, this opens File Explorer and selects the file
      // On Linux, this opens the file manager and selects the file
      shell.showItemInFolder(photoPath);

      return { success: true, error: null };
    } catch (error) {
      console.error('Error showing photo in folder:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Copy photo path to clipboard handler
   */
  ipcMain.handle('copy-photo-path', async (_event, photoPath: string) => {
    try {
      clipboard.writeText(photoPath);
      return { success: true, error: null };
    } catch (error) {
      console.error('Error copying photo path:', error);
      return {
        success: false,
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Batch share photos handler
   * Opens each photo with the default application
   */
  ipcMain.handle('batch-share-photos', async (_event, photoPaths: string[]) => {
    try {
      const results = [];
      for (const photoPath of photoPaths) {
        if (existsSync(photoPath)) {
          try {
            await shell.openPath(photoPath);
            results.push({ path: photoPath, success: true, error: null });
          } catch (error) {
            results.push({
              path: photoPath,
              success: false,
              error: error instanceof Error ? error.message : 'Unknown error',
            });
          }
        } else {
          results.push({
            path: photoPath,
            success: false,
            error: 'File not found',
          });
        }
      }
      return { results };
    } catch (error) {
      console.error('Error batch sharing photos:', error);
      return {
        results: [],
        error: error instanceof Error ? error.message : 'Unknown error',
      };
    }
  });

  /**
   * Batch export photos handler
   * Copies selected photos to a destination directory
   */
  ipcMain.handle(
    'batch-export-photos',
    async (_event, photoPaths: string[]) => {
      try {
        // Show directory picker for destination
        const result = await dialog.showOpenDialog({
          properties: ['openDirectory'],
          title: 'Select Destination Folder',
        });

        if (result.canceled || result.filePaths.length === 0) {
          return {
            success: false,
            error: 'No destination selected',
            results: [],
          };
        }

        const destinationDir = result.filePaths[0];
        const results = [];
        let successCount = 0;
        let errorCount = 0;

        for (const photoPath of photoPaths) {
          if (existsSync(photoPath)) {
            try {
              const filename = basename(photoPath);
              const destPath = join(destinationDir, filename);
              await copyFile(photoPath, destPath);
              results.push({ path: photoPath, success: true, error: null });
              successCount++;
            } catch (error) {
              results.push({
                path: photoPath,
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
              });
              errorCount++;
            }
          } else {
            results.push({
              path: photoPath,
              success: false,
              error: 'File not found',
            });
            errorCount++;
          }
        }

        return {
          success: errorCount === 0,
          results,
          successCount,
          errorCount,
        };
      } catch (error) {
        console.error('Error batch exporting photos:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          results: [],
        };
      }
    }
  );

  /**
   * Batch delete photos handler
   * Deletes selected photos from disk (with confirmation)
   */
  ipcMain.handle(
    'batch-delete-photos',
    async (_event, photoPaths: string[]) => {
      try {
        // Show confirmation dialog
        const result = await dialog.showMessageBox({
          type: 'warning',
          buttons: ['Cancel', 'Delete'],
          defaultId: 0,
          cancelId: 0,
          title: 'Delete Photos',
          message: `Are you sure you want to delete ${photoPaths.length} photo(s)?`,
          detail:
            'This action cannot be undone. The photos will be permanently deleted from your disk.',
        });

        if (result.response === 0) {
          // User cancelled
          return { success: false, error: 'User cancelled', results: [] };
        }

        const recentDirectories =
          (await storage.get<string[]>('recentDirectories')) || [];
        const indexedPhotos =
          await photoIndex.getStoredForDirectories(recentDirectories);
        const approvedPhotoPaths = new Set([
          ...currentPhotos.map((photo) => photo.path),
          ...indexedPhotos.map((photo) => photo.path),
        ]);
        const libraryRoots = [currentDirectory, ...recentDirectories].filter(
          (directory): directory is string => Boolean(directory)
        );
        const results = [];
        let successCount = 0;
        let errorCount = 0;

        for (const photoPath of photoPaths) {
          if (
            !isApprovedLibraryPhotoPath(
              photoPath,
              libraryRoots,
              approvedPhotoPaths
            )
          ) {
            results.push({
              path: photoPath,
              success: false,
              error: 'File is not an approved photo in the current library',
            });
            errorCount++;
          } else if (existsSync(photoPath)) {
            try {
              await unlink(photoPath);
              results.push({ path: photoPath, success: true, error: null });
              successCount++;

              // Remove from current photos
              currentPhotos = currentPhotos.filter((p) => p.path !== photoPath);
              for (const directory of libraryRoots) {
                await photoIndex.remove(directory, photoPath);
              }
              await removeFaceDataForPhoto(photoPath);

              // Notify renderer
              const windows = BrowserWindow.getAllWindows();
              windows.forEach((window) => {
                window.webContents.send('photo-removed', photoPath);
              });
            } catch (error) {
              results.push({
                path: photoPath,
                success: false,
                error: error instanceof Error ? error.message : 'Unknown error',
              });
              errorCount++;
            }
          } else {
            results.push({
              path: photoPath,
              success: false,
              error: 'File not found',
            });
            errorCount++;
          }
        }

        return {
          success: errorCount === 0,
          results,
          successCount,
          errorCount,
        };
      } catch (error) {
        console.error('Error batch deleting photos:', error);
        return {
          success: false,
          error: error instanceof Error ? error.message : 'Unknown error',
          results: [],
        };
      }
    }
  );
};
