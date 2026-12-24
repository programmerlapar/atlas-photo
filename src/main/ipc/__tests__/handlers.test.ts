import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Photo } from '../../../shared/types/photo';

type IpcHandler = (event: unknown, ...args: unknown[]) => unknown;

const mocks = vi.hoisted(() => {
  const handlers = new Map<string, IpcHandler>();
  const watcherCallbacks = new Map<
    string,
    {
      onAdded?: (photo: Photo) => Promise<void>;
      onRemoved?: (path: string) => Promise<void>;
    }
  >();
  let activeWatcherPath: string | null = null;

  return {
    handlers,
    watcherCallbacks,
    get activeWatcherPath() {
      return activeWatcherPath;
    },
    set activeWatcherPath(path: string | null) {
      activeWatcherPath = path;
    },
    mockHandle: vi.fn((channel: string, handler: IpcHandler) => {
      handlers.set(channel, handler);
    }),
    mockProcessPhotos: vi.fn(),
    mockStorageGet: vi.fn().mockResolvedValue(null),
    mockStorageSet: vi.fn().mockResolvedValue(undefined),
    mockPhotoIndexGet: vi.fn().mockResolvedValue(null),
    mockPhotoIndexSave: vi.fn().mockResolvedValue(undefined),
    mockPhotoIndexUpsert: vi.fn().mockResolvedValue(undefined),
    mockPhotoIndexRemove: vi.fn().mockResolvedValue(undefined),
    mockFileWatcherStart: vi.fn(
      (
        path: string,
        onAdded?: (photo: Photo) => Promise<void>,
        onRemoved?: (photoPath: string) => Promise<void>
      ) => {
        activeWatcherPath = path;
        watcherCallbacks.set(path, { onAdded, onRemoved });
      }
    ),
    mockFileWatcherStop: vi.fn(() => {
      activeWatcherPath = null;
    }),
    mockExtractPhotoMetadata: vi.fn().mockResolvedValue(null),
    mockGetThumbnail: vi.fn().mockResolvedValue(null),
  };
});

vi.mock('electron', () => ({
  ipcMain: { handle: mocks.mockHandle },
  BrowserWindow: { getAllWindows: vi.fn(() => []) },
  shell: { openPath: vi.fn(), showItemInFolder: vi.fn() },
  clipboard: { writeText: vi.fn() },
  dialog: {
    showOpenDialog: vi.fn(),
    showMessageBox: vi.fn(),
  },
  app: { getPath: vi.fn(() => '/tmp/atlas-photo-test') },
}));

vi.mock('../../services/photoProcessor', () => ({
  processPhotos: mocks.mockProcessPhotos,
}));
vi.mock('../../services/fileWatcher', () => ({
  FileWatcher: vi.fn(function () {
    return {
      startWatching: mocks.mockFileWatcherStart,
      stopWatching: mocks.mockFileWatcherStop,
    };
  }),
}));
vi.mock('../../utils/storage', () => ({
  Storage: vi.fn(function () {
    return { get: mocks.mockStorageGet, set: mocks.mockStorageSet };
  }),
}));
vi.mock('../../services/photoIndex', () => ({
  PhotoIndex: vi.fn(function () {
    return {
      get: mocks.mockPhotoIndexGet,
      save: mocks.mockPhotoIndexSave,
      upsert: mocks.mockPhotoIndexUpsert,
      remove: mocks.mockPhotoIndexRemove,
      getStoredForDirectories: vi.fn().mockResolvedValue([]),
    };
  }),
}));
vi.mock('../../ipc/cache/ImageCacheService', () => ({
  ImageCacheService: vi.fn(function () {
    return { getThumbnail: mocks.mockGetThumbnail };
  }),
}));
vi.mock('../../services/peopleIndex', () => ({
  PeopleIndex: vi.fn(function () {
    return {
      removePhoto: vi.fn().mockResolvedValue(undefined),
      getFaceScanQueue: vi.fn().mockResolvedValue({
        photos: [],
        total: 0,
        checked: 0,
        failed: 0,
      }),
      getGroups: vi.fn().mockResolvedValue([]),
    };
  }),
}));
vi.mock('../../services/exifExtractor', () => ({
  extractPhotoMetadata: mocks.mockExtractPhotoMetadata,
}));
vi.mock('../../utils/protocol', () => ({
  addAllowedLibraryRoot: vi.fn(),
}));

import { setupIpcHandlers } from '../handlers';

const createDeferred = <T>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const createPhoto = (path: string): Photo => ({
  id: path,
  path,
  filename: path.split('/').pop() ?? path,
});

const getHandler = (channel: string): IpcHandler => {
  const handler = mocks.handlers.get(channel);
  if (!handler) throw new Error(`Missing IPC handler: ${channel}`);
  return handler;
};

describe('scan-directory IPC handler', () => {
  beforeEach(() => {
    mocks.handlers.clear();
    mocks.watcherCallbacks.clear();
    mocks.activeWatcherPath = null;
    vi.clearAllMocks();
    mocks.mockStorageGet.mockResolvedValue(null);
    mocks.mockPhotoIndexGet.mockResolvedValue(null);
    mocks.mockProcessPhotos.mockReset();
    mocks.mockFileWatcherStart.mockImplementation(
      (
        path: string,
        onAdded?: (photo: Photo) => Promise<void>,
        onRemoved?: (photoPath: string) => Promise<void>
      ) => {
        mocks.activeWatcherPath = path;
        mocks.watcherCallbacks.set(path, { onAdded, onRemoved });
      }
    );
    setupIpcHandlers();
  });

  it('keeps the latest photos and watcher after an older scan finishes last', async () => {
    const firstPath = '/photos/first';
    const secondPath = '/photos/second';
    const firstScan = createDeferred<Photo[]>();
    const secondScan = createDeferred<Photo[]>();
    mocks.mockProcessPhotos.mockImplementation((path: string) =>
      path === firstPath ? firstScan.promise : secondScan.promise
    );

    const scanDirectory = getHandler('scan-directory');
    const getPhotos = getHandler('get-photos');
    const firstRequest = scanDirectory(
      undefined,
      firstPath
    ) as Promise<unknown>;
    const secondRequest = scanDirectory(
      undefined,
      secondPath
    ) as Promise<unknown>;

    await vi.waitFor(() =>
      expect(mocks.mockProcessPhotos).toHaveBeenCalledTimes(2)
    );

    const secondPhoto = createPhoto(`${secondPath}/second.jpg`);
    secondScan.resolve([secondPhoto]);
    await expect(secondRequest).resolves.toEqual({
      photos: [secondPhoto],
      error: null,
    });

    const firstPhoto = createPhoto(`${firstPath}/first.jpg`);
    firstScan.resolve([firstPhoto]);
    await expect(firstRequest).resolves.toEqual({
      photos: [firstPhoto],
      error: null,
    });

    expect(await getPhotos(undefined)).toEqual([secondPhoto]);
    expect(mocks.activeWatcherPath).toBe(secondPath);

    const firstWatcher = mocks.watcherCallbacks.get(firstPath);
    await firstWatcher?.onAdded?.(createPhoto(`${firstPath}/late.jpg`));
    expect(await getPhotos(undefined)).toEqual([secondPhoto]);

    const secondWatcher = mocks.watcherCallbacks.get(secondPath);
    await secondWatcher?.onAdded?.(createPhoto(`${secondPath}/new.jpg`));

    expect(await getPhotos(undefined)).toEqual([
      secondPhoto,
      createPhoto(`${secondPath}/new.jpg`),
    ]);
    expect(mocks.activeWatcherPath).toBe(secondPath);
  });
});
