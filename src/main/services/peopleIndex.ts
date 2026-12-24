import { app } from 'electron';
import { existsSync } from 'fs';
import {
  appendFile,
  mkdir,
  readFile,
  rename,
  unlink,
  writeFile,
} from 'fs/promises';
import { join } from 'path';
import type {
  DetectedFace,
  FaceScanMode,
  FaceScanFailure,
  FaceScanQueue,
  PersonDetails,
  PersonFace,
  PersonGroup,
  PersonLastSeen,
  PersonMatchSuggestion,
  PersonPhotoMembership,
  PersonReviewStatus,
  StoredFace,
} from '../../shared/types/people';
import type { Photo } from '../../shared/types/photo';
import {
  assignFacesToPeople,
  cosineSimilarity,
} from './peopleGrouping';

interface PeopleIndexData {
  version: 5;
  faces: StoredFace[];
  names: Record<string, string>;
  coverPhotoPaths: Record<string, string>;
  metadata: Record<string, PersonMetadata>;
}

interface PersonMetadata {
  favorite: boolean;
  reviewStatus: PersonReviewStatus;
  reviewedAt?: string;
}

interface LegacyPeopleIndexData {
  version: 1;
  faces: StoredFace[];
  names: Record<string, string>;
}

interface PeopleIndexV2Data {
  version: 2;
  faces: StoredFace[];
  names: Record<string, string>;
  photoScanStates: Record<
    string,
    { photoId: string; status: 'complete' | 'failed' }
  >;
}

interface PeopleIndexV3Data {
  version: 3;
  faces: StoredFace[];
  names: Record<string, string>;
}

interface PeopleIndexV4Data {
  version: 4;
  faces: StoredFace[];
  names: Record<string, string>;
  coverPhotoPaths: Record<string, string>;
}

interface PhotoScanState {
  photoId: string;
  status: 'complete' | 'failed';
  failure?: FaceScanFailure;
}

type PhotoScanJournalEvent = {
  photoPath: string;
  photoId: string;
  status: 'complete' | 'failed' | 'removed';
  failure?: FaceScanFailure;
};

const MAX_SCAN_JOURNAL_BYTES = 1024 * 1024;
const POSSIBLE_MATCH_THRESHOLD = 0.6;

const emptyIndex = (): PeopleIndexData => ({
  version: 5,
  faces: [],
  names: {},
  coverPhotoPaths: {},
  metadata: {},
});

const defaultPersonMetadata = (): PersonMetadata => ({
  favorite: false,
  reviewStatus: 'unreviewed',
});

const getConfidenceLabel = (
  confidence: number | null
): PersonFace['confidenceLabel'] => {
  if (confidence === null) return 'not-scored';
  if (confidence >= 0.9) return 'high';
  if (confidence >= 0.8) return 'medium';
  return 'low';
};

const getConfidenceExplanation = (confidence: number | null): string => {
  if (confidence === null) return 'This face has not been matched to another face.';
  return `Matched from face descriptor similarity (${Math.round(confidence * 100)}%). Review before merging if this looks uncertain.`;
};

const getSuggestionExplanation = (confidence: number): string => {
  if (confidence >= 0.9) return 'Very similar face descriptors across these people.';
  if (confidence >= 0.8) return 'Similar face descriptors suggest these people may be the same.';
  return 'Somewhat similar face descriptors; confirm carefully before merging.';
};

const ensureMetadata = (data: PeopleIndexData): void => {
  const personIds = new Set(data.faces.map((face) => face.personId));
  data.metadata = Object.fromEntries(
    Object.entries(data.metadata ?? {})
      .filter(
        ([personId, metadata]) =>
          personIds.has(personId) &&
          Boolean(metadata) &&
          typeof metadata === 'object'
      )
      .map(([personId, metadata]) => [
        personId,
        {
          ...defaultPersonMetadata(),
          ...(metadata as Partial<PersonMetadata>),
          favorite: (metadata as Partial<PersonMetadata>).favorite === true,
          reviewStatus:
            (metadata as Partial<PersonMetadata>).reviewStatus === 'reviewed'
              ? 'reviewed'
              : 'unreviewed',
        },
      ])
  );
  for (const personId of personIds) {
    data.metadata[personId] ??= defaultPersonMetadata();
  }
};

const pruneCoverPhotoPaths = (data: PeopleIndexData) => {
  const photoPathsByPerson = new Map<string, Set<string>>();
  for (const face of data.faces) {
    const paths = photoPathsByPerson.get(face.personId) ?? new Set<string>();
    paths.add(face.photoPath);
    photoPathsByPerson.set(face.personId, paths);
  }
  data.coverPhotoPaths = Object.fromEntries(
    Object.entries(data.coverPhotoPaths).filter(
      ([personId, photoPath]) =>
        photoPathsByPerson.get(personId)?.has(photoPath) ?? false
    )
  );
};

export class PeopleIndex {
  private readonly indexPath = join(
    app.getPath('userData'),
    'storage',
    'people-index-v1.json'
  );
  private readonly scanStatePath = join(
    app.getPath('userData'),
    'storage',
    'people-scan-index-v1.jsonl'
  );
  private data: PeopleIndexData | null = null;
  private committedSnapshot: string | null = null;
  private writeQueue: Promise<void> = Promise.resolve();
  private scanWriteQueue: Promise<void> = Promise.resolve();
  private scanStates: Map<string, PhotoScanState> | null = null;
  private scanJournalBytes = 0;
  private scanSnapshotBytes = 0;

  async getGroups(): Promise<PersonGroup[]> {
    const data = await this.load();
    const groups = new Map<string, StoredFace[]>();
    for (const face of data.faces) {
      const group = groups.get(face.personId) ?? [];
      group.push(face);
      groups.set(face.personId, group);
    }

    return Array.from(groups, ([id, faces]) => {
      const photoPaths = Array.from(
        new Set(faces.map((face) => face.photoPath))
      );
      const coverPhotoPath = data.coverPhotoPaths[id];
      const metadata = data.metadata[id] ?? defaultPersonMetadata();
      return {
        id,
        name: data.names[id] ?? '',
        photoPaths,
        faceCount: faces.length,
        favorite: metadata.favorite,
        reviewStatus: metadata.reviewStatus,
        ...(metadata.reviewedAt ? { reviewedAt: metadata.reviewedAt } : {}),
        ...(coverPhotoPath && photoPaths.includes(coverPhotoPath)
          ? { coverPhotoPath }
          : {}),
      };
    }).sort((a, b) => b.faceCount - a.faceCount || a.id.localeCompare(b.id));
  }

  async getFaceScanQueue(
    photos: Photo[],
    mode: FaceScanMode = 'new'
  ): Promise<FaceScanQueue> {
    await this.load();
    const scanStates = await this.loadScanStates();
    let checked = 0;
    let failed = 0;

    for (const photo of photos) {
      const state = scanStates.get(photo.path);
      if (state?.photoId !== photo.id) continue;
      if (state.status === 'complete') checked++;
      else if (state.status === 'failed') failed++;
    }

    const queuedPhotos = photos.filter((photo) => {
      const state = scanStates.get(photo.path);
      if (mode === 'all') return true;
      if (mode === 'retry-failed') {
        return state?.photoId === photo.id && state.status === 'failed';
      }
      if (
        state?.photoId !== photo.id ||
        (state.status !== 'complete' && state.status !== 'failed')
      ) {
        return true;
      }
      return false;
    });

    const failures = Object.fromEntries(
      photos.flatMap((photo) => {
        const state = scanStates.get(photo.path);
        return state?.photoId === photo.id &&
          state.status === 'failed' &&
          state.failure
          ? [[photo.path, state.failure]]
          : [];
      })
    );
    return {
      photos: queuedPhotos,
      total: photos.length,
      checked,
      failed,
      ...(Object.keys(failures).length ? { failures } : {}),
    };
  }

  async savePhotoFaces(
    photoPath: string,
    photoId: string,
    detectedFaces: DetectedFace[]
  ): Promise<PersonGroup[] | null> {
    const data = await this.load();
    const hasExistingFaces = data.faces.some(
      (face) => face.photoPath === photoPath
    );
    if (detectedFaces.length === 0 && !hasExistingFaces) {
      await this.appendScanState(photoPath, photoId, 'complete');
      return null;
    }

    const existingFaces = data.faces.filter(
      (face) => face.photoPath !== photoPath
    );
    const seenAt = new Date().toISOString();
    const photoFaces = detectedFaces.map((face) => ({
      ...face,
      photoPath,
      seenAt,
    }));
    const faces = assignFacesToPeople(existingFaces, photoFaces, () =>
      crypto.randomUUID()
    );
    const personIds = new Set(faces.map((face) => face.personId));
    data.faces = faces;
    data.names = Object.fromEntries(
      Object.entries(data.names).filter(([id]) => personIds.has(id))
    );
    ensureMetadata(data);
    pruneCoverPhotoPaths(data);
    await this.persist();
    await this.appendScanState(photoPath, photoId, 'complete');
    return this.getGroups();
  }

  async recordPhotoScanFailure(
    photoPath: string,
    photoId: string,
    failure?: FaceScanFailure
  ): Promise<void> {
    await this.appendScanState(photoPath, photoId, 'failed', failure);
  }

  async renamePerson(personId: string, name: string): Promise<PersonGroup[]> {
    const data = await this.load();
    if (!data.faces.some((face) => face.personId === personId)) {
      throw new Error('Person group no longer exists');
    }
    const normalizedName = name.trim().slice(0, 60);
    if (normalizedName) data.names[personId] = normalizedName;
    else delete data.names[personId];
    await this.persist();
    return this.getGroups();
  }

  async setPersonFavorite(
    personId: string,
    favorite: boolean
  ): Promise<PersonGroup[]> {
    const data = await this.load();
    if (!data.faces.some((face) => face.personId === personId)) {
      throw new Error('Person group no longer exists');
    }
    data.metadata[personId] = {
      ...(data.metadata[personId] ?? defaultPersonMetadata()),
      favorite,
    };
    await this.persist();
    return this.getGroups();
  }

  async setPersonReviewStatus(
    personId: string,
    reviewStatus: PersonReviewStatus
  ): Promise<PersonGroup[]> {
    const data = await this.load();
    if (!data.faces.some((face) => face.personId === personId)) {
      throw new Error('Person group no longer exists');
    }
    data.metadata[personId] = {
      ...(data.metadata[personId] ?? defaultPersonMetadata()),
      reviewStatus,
      ...(reviewStatus === 'reviewed'
        ? { reviewedAt: new Date().toISOString() }
        : { reviewedAt: undefined }),
    };
    await this.persist();
    return this.getGroups();
  }

  async getPersonDetails(
    personId: string,
    photoMembership?: PersonPhotoMembership[]
  ): Promise<PersonDetails> {
    const data = await this.load();
    const groupFaces = data.faces.filter((face) => face.personId === personId);
    if (!groupFaces.length) throw new Error('Person group no longer exists');
    const groups = await this.getGroups();
    const group = groups.find((item) => item.id === personId);
    if (!group) throw new Error('Person group no longer exists');

    const faces: PersonFace[] = groupFaces.map((face) => ({
      photoPath: face.photoPath,
      box: [...face.box],
      matchConfidence: face.matchConfidence ?? null,
      confidenceLabel: getConfidenceLabel(face.matchConfidence ?? null),
      matchExplanation: getConfidenceExplanation(face.matchConfidence ?? null),
      ...(face.seenAt ? { seenAt: face.seenAt } : {}),
    }));
    const lastSeen = Array.from(
      new Map(
        groupFaces
          .filter((face): face is StoredFace & { seenAt: string } =>
            typeof face.seenAt === 'string'
          )
          .map((face) => [face.photoPath, { photoPath: face.photoPath, seenAt: face.seenAt }])
      ).values()
    ).sort((left, right) => right.seenAt.localeCompare(left.seenAt));

    const otherGroups = new Map<string, StoredFace[]>();
    for (const face of data.faces) {
      if (face.personId === personId) continue;
      const facesForPerson = otherGroups.get(face.personId) ?? [];
      facesForPerson.push(face);
      otherGroups.set(face.personId, facesForPerson);
    }
    const possibleMatches: PersonMatchSuggestion[] = [];
    for (const [otherPersonId, otherFaces] of otherGroups) {
      let bestSimilarity = 0;
      for (const left of groupFaces) {
        for (const right of otherFaces) {
          bestSimilarity = Math.max(
            bestSimilarity,
            cosineSimilarity(left.descriptor, right.descriptor)
          );
        }
      }
      if (bestSimilarity < POSSIBLE_MATCH_THRESHOLD) continue;
      const otherGroup = groups.find((item) => item.id === otherPersonId);
      if (!otherGroup) continue;
      possibleMatches.push({
        personId: otherPersonId,
        name: otherGroup.name,
        faceCount: otherGroup.faceCount,
        confidence: bestSimilarity,
        explanation: getSuggestionExplanation(bestSimilarity),
      });
    }
    possibleMatches.sort((left, right) => right.confidence - left.confidence);

    return {
      group,
      faces,
      photoMembership:
        photoMembership ??
        group.photoPaths.map((photoPath) => ({
          photoPath,
          filename: photoPath.split(/[/\\]/).pop() || photoPath,
          albumPath: photoPath.slice(
            0,
            Math.max(photoPath.lastIndexOf('/'), photoPath.lastIndexOf('\\'))
          ),
          available: false,
        })),
      lastSeen: lastSeen as PersonLastSeen[],
      possibleMatches,
    };
  }

  async confirmPersonMatch(
    sourcePersonId: string,
    targetPersonId: string
  ): Promise<PersonGroup[]> {
    return this.mergePeople(sourcePersonId, targetPersonId, true);
  }

  async setPersonCover(
    personId: string,
    photoPath: string
  ): Promise<PersonGroup[]> {
    const data = await this.load();
    if (!data.faces.some((face) => face.personId === personId)) {
      throw new Error('Person group no longer exists');
    }
    if (
      !data.faces.some(
        (face) => face.personId === personId && face.photoPath === photoPath
      )
    ) {
      throw new Error('Photo is not part of this person group');
    }
    data.coverPhotoPaths = {
      ...data.coverPhotoPaths,
      [personId]: photoPath,
    };
    await this.persist();
    return this.getGroups();
  }

  async mergePeople(
    sourcePersonId: string,
    targetPersonId: string,
    markReviewed = false
  ): Promise<PersonGroup[]> {
    if (sourcePersonId === targetPersonId) {
      throw new Error('Choose two different people to merge');
    }
    const data = await this.load();
    const personIds = new Set(data.faces.map((face) => face.personId));
    if (!personIds.has(sourcePersonId) || !personIds.has(targetPersonId)) {
      throw new Error('Person group no longer exists');
    }

    data.names = { ...data.names };
    data.coverPhotoPaths = { ...data.coverPhotoPaths };
    data.metadata = { ...data.metadata };
    data.faces = data.faces.map((face) =>
      face.personId === sourcePersonId
        ? { ...face, personId: targetPersonId }
        : face
    );
    const sourceName = data.names[sourcePersonId]?.trim();
    if (!data.names[targetPersonId]?.trim() && sourceName) {
      data.names[targetPersonId] = sourceName;
    }
    delete data.names[sourcePersonId];
    const sourceMetadata = data.metadata[sourcePersonId];
    const targetMetadata = data.metadata[targetPersonId] ?? defaultPersonMetadata();
    data.metadata[targetPersonId] = {
      favorite: targetMetadata.favorite || sourceMetadata?.favorite === true,
      reviewStatus: markReviewed
        ? 'reviewed'
        : targetMetadata.reviewStatus === 'reviewed' &&
            sourceMetadata?.reviewStatus === 'reviewed'
          ? 'reviewed'
          : 'unreviewed',
      ...(markReviewed
        ? { reviewedAt: new Date().toISOString() }
        : targetMetadata.reviewedAt && sourceMetadata?.reviewedAt
        ? {
            reviewedAt:
              targetMetadata.reviewedAt > sourceMetadata.reviewedAt
                ? targetMetadata.reviewedAt
                : sourceMetadata.reviewedAt,
          }
        : {}),
    };
    delete data.metadata[sourcePersonId];
    if (
      !data.coverPhotoPaths[targetPersonId] &&
      data.coverPhotoPaths[sourcePersonId]
    ) {
      data.coverPhotoPaths[targetPersonId] =
        data.coverPhotoPaths[sourcePersonId];
    }
    delete data.coverPhotoPaths[sourcePersonId];
    await this.persist();
    return this.getGroups();
  }

  async forgetPerson(personId: string): Promise<PersonGroup[]> {
    const data = await this.load();
    if (!data.faces.some((face) => face.personId === personId)) {
      throw new Error('Person group no longer exists');
    }
    data.faces = data.faces.filter((face) => face.personId !== personId);
    delete data.names[personId];
    delete data.coverPhotoPaths[personId];
    delete data.metadata[personId];
    await this.persist();
    return this.getGroups();
  }

  async removePhoto(photoPath: string): Promise<void> {
    const data = await this.load();
    const scanStates = await this.loadScanStates();
    const hasFaces = data.faces.some((face) => face.photoPath === photoPath);
    if (!hasFaces && !scanStates.has(photoPath)) return;
    if (hasFaces) {
      data.faces = data.faces.filter((face) => face.photoPath !== photoPath);
      const personIds = new Set(data.faces.map((face) => face.personId));
      data.names = Object.fromEntries(
        Object.entries(data.names).filter(([id]) => personIds.has(id))
      );
      ensureMetadata(data);
      pruneCoverPhotoPaths(data);
      await this.persist();
    }
    await this.appendScanState(photoPath, '', 'removed');
  }

  async clear(): Promise<void> {
    this.data = emptyIndex();
    await this.writeQueue.catch(() => undefined);
    await this.scanWriteQueue.catch(() => undefined);
    for (const filePath of [
      this.indexPath,
      `${this.indexPath}.tmp`,
      this.scanStatePath,
      `${this.scanStatePath}.tmp`,
    ]) {
      try {
        await unlink(filePath);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      }
    }
    this.scanStates = new Map();
    this.scanJournalBytes = 0;
    this.scanSnapshotBytes = 0;
    this.committedSnapshot = JSON.stringify(this.data);
  }

  private async load(): Promise<PeopleIndexData> {
    if (this.data) return this.data;
    if (!existsSync(this.indexPath)) {
      this.data = emptyIndex();
      this.committedSnapshot = JSON.stringify(this.data);
      return this.data;
    }
    const parsed = JSON.parse(await readFile(this.indexPath, 'utf8')) as
      | PeopleIndexData
       | PeopleIndexV3Data
       | PeopleIndexV4Data
      | PeopleIndexV2Data
      | LegacyPeopleIndexData;
    if (!Array.isArray(parsed.faces) || !parsed.names) {
      throw new Error(
        'People data could not be read. Disable and re-enable face grouping to clear it.'
      );
    }
    if (
      parsed.version === 1 ||
      parsed.version === 2 ||
      parsed.version === 3 ||
      parsed.version === 4
    ) {
      this.data = {
        version: 5,
        faces: parsed.faces,
        names: parsed.names,
        coverPhotoPaths:
          parsed.version === 4 && parsed.coverPhotoPaths
            ? parsed.coverPhotoPaths
            : {},
        metadata: {},
      };
      ensureMetadata(this.data);
      this.committedSnapshot = JSON.stringify(this.data);
      if (parsed.version === 2) {
        const states = new Map<string, PhotoScanState>(
          Object.entries(parsed.photoScanStates)
        );
        await this.persistScanStateSnapshot(states);
        this.scanStates = states;
      }
      await this.persist();
      return this.data;
    }
    if (parsed.version !== 5) {
      throw new Error(
        'People data could not be read. Disable and re-enable face grouping to clear it.'
      );
    }
    const covers = parsed.coverPhotoPaths;
    this.data = {
      ...parsed,
      metadata:
        parsed.metadata && typeof parsed.metadata === 'object'
          ? parsed.metadata
          : {},
      coverPhotoPaths:
        covers && typeof covers === 'object' && !Array.isArray(covers)
          ? Object.fromEntries(
              Object.entries(covers).filter(
                ([personId, photoPath]) =>
                  typeof personId === 'string' && typeof photoPath === 'string'
              )
            )
          : {},
    };
    ensureMetadata(this.data);
    pruneCoverPhotoPaths(this.data);
    this.committedSnapshot = JSON.stringify(this.data);
    return this.data;
  }

  private async persist(): Promise<void> {
    const data = await this.load();
    const snapshot = JSON.stringify(data);
    const nextWrite = this.writeQueue
      .catch(() => undefined)
      .then(async () => {
        const directory = join(app.getPath('userData'), 'storage');
        await mkdir(directory, { recursive: true });
        const temporaryPath = `${this.indexPath}.tmp`;
        await writeFile(temporaryPath, snapshot, 'utf8');
        await rename(temporaryPath, this.indexPath);
        this.committedSnapshot = snapshot;
      });
    this.writeQueue = nextWrite;
    try {
      await nextWrite;
    } catch (error) {
      if (this.data === data && this.committedSnapshot) {
        this.data = JSON.parse(this.committedSnapshot) as PeopleIndexData;
      }
      throw error;
    }
  }

  private async loadScanStates(): Promise<Map<string, PhotoScanState>> {
    if (this.scanStates) return this.scanStates;
    const states = new Map<string, PhotoScanState>();
    try {
      const journal = await readFile(this.scanStatePath, 'utf8');
      this.scanJournalBytes = Buffer.byteLength(journal);
      this.scanSnapshotBytes = this.scanJournalBytes;
      for (const line of journal.split('\n')) {
        if (!line) continue;
        try {
          const event = JSON.parse(line) as Partial<PhotoScanJournalEvent>;
          if (typeof event.photoPath !== 'string') continue;
          if (event.status === 'removed') {
            states.delete(event.photoPath);
          } else if (
            typeof event.photoId === 'string' &&
            (event.status === 'complete' || event.status === 'failed')
          ) {
            states.set(event.photoPath, {
              photoId: event.photoId,
              status: event.status,
              ...(event.status === 'failed' &&
              event.failure &&
              ['preview', 'analysis', 'save'].includes(event.failure.stage) &&
              (event.failure.detail === undefined ||
                typeof event.failure.detail === 'string')
                ? { failure: event.failure }
                : {}),
            });
          }
        } catch {
          // Ignore a partial trailing journal record and keep valid earlier entries.
        }
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
    }
    this.scanStates = states;
    return states;
  }

  private async appendScanState(
    photoPath: string,
    photoId: string,
    status: PhotoScanJournalEvent['status'],
    failure?: FaceScanFailure
  ): Promise<void> {
    const states = await this.loadScanStates();
    const event: PhotoScanJournalEvent = {
      photoPath,
      photoId,
      status,
      ...(failure ? { failure } : {}),
    };
    const line = `${JSON.stringify(event)}\n`;
    const write = this.scanWriteQueue.then(async () => {
      const directory = join(app.getPath('userData'), 'storage');
      await mkdir(directory, { recursive: true });
      await appendFile(this.scanStatePath, line, 'utf8');
      if (status === 'removed') states.delete(photoPath);
      else
        states.set(photoPath, {
          photoId,
          status,
          ...(failure ? { failure } : {}),
        });
      this.scanJournalBytes += Buffer.byteLength(line);
      if (
        this.scanJournalBytes - this.scanSnapshotBytes >
        MAX_SCAN_JOURNAL_BYTES
      ) {
        await this.persistScanStateSnapshot(states);
      }
    });
    this.scanWriteQueue = write.catch(() => undefined);
    await write;
  }

  private async persistScanStateSnapshot(
    states: Map<string, PhotoScanState>
  ): Promise<void> {
    const directory = join(app.getPath('userData'), 'storage');
    await mkdir(directory, { recursive: true });
    const snapshot = Array.from(states, ([photoPath, state]) =>
      JSON.stringify({ photoPath, ...state })
    ).join('\n');
    const temporaryPath = `${this.scanStatePath}.tmp`;
    await writeFile(temporaryPath, snapshot ? `${snapshot}\n` : '', 'utf8');
    await rename(temporaryPath, this.scanStatePath);
    this.scanJournalBytes = Buffer.byteLength(snapshot);
    this.scanSnapshotBytes = this.scanJournalBytes;
  }
}
