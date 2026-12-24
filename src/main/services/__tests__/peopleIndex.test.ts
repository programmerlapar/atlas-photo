import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const { getUserDataPath } = vi.hoisted(() => ({ getUserDataPath: vi.fn() }));
vi.mock('electron', () => ({ app: { getPath: getUserDataPath } }));

import { PeopleIndex } from '../peopleIndex';

let userDataPath: string;

beforeEach(() => {
  userDataPath = mkdtempSync(join(tmpdir(), 'atlas-people-index-'));
  getUserDataPath.mockReturnValue(userDataPath);
});

afterEach(() => rmSync(userDataPath, { recursive: true, force: true }));

describe('PeopleIndex', () => {
  it('migrates existing people data and queues photos without saved scan status', async () => {
    const storageDirectory = join(userDataPath, 'storage');
    mkdirSync(storageDirectory);
    writeFileSync(
      join(storageDirectory, 'people-index-v1.json'),
      JSON.stringify({ version: 1, faces: [], names: {} })
    );
    const photo = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };

    await expect(new PeopleIndex().getFaceScanQueue([photo])).resolves.toEqual({
      photos: [photo],
      total: 1,
      checked: 0,
      failed: 0,
    });
    expect(
      JSON.parse(
        readFileSync(join(storageDirectory, 'people-index-v1.json'), 'utf8')
      ).version
    ).toBe(5);
  });

  it('moves existing per-photo scan markers from v2 into the compact journal', async () => {
    const storageDirectory = join(userDataPath, 'storage');
    mkdirSync(storageDirectory);
    writeFileSync(
      join(storageDirectory, 'people-index-v1.json'),
      JSON.stringify({
        version: 2,
        faces: [],
        names: {},
        photoScanStates: {
          '/library/one.jpg': { photoId: 'photo-1', status: 'complete' },
        },
      })
    );
    const photo = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };

    await expect(new PeopleIndex().getFaceScanQueue([photo])).resolves.toEqual({
      photos: [],
      total: 1,
      checked: 1,
      failed: 0,
    });
    expect(
      existsSync(join(storageDirectory, 'people-scan-index-v1.jsonl'))
    ).toBe(true);
    expect(
      JSON.parse(
        readFileSync(join(storageDirectory, 'people-index-v1.json'), 'utf8')
      ).version
    ).toBe(5);
  });

  it('adds empty person thumbnail metadata when migrating version 3 data', async () => {
    const storageDirectory = join(userDataPath, 'storage');
    mkdirSync(storageDirectory);
    writeFileSync(
      join(storageDirectory, 'people-index-v1.json'),
      JSON.stringify({ version: 3, faces: [], names: {} })
    );

    await expect(new PeopleIndex().getGroups()).resolves.toEqual([]);

    const migrated = JSON.parse(
      readFileSync(join(storageDirectory, 'people-index-v1.json'), 'utf8')
    );
    expect(migrated.version).toBe(5);
    expect(migrated.coverPhotoPaths).toEqual({});
  });

  it('remembers zero-face scans without rewriting the face index', async () => {
    const photo = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };
    const index = new PeopleIndex();

    await expect(index.savePhotoFaces(photo.path, photo.id, [])).resolves.toBe(
      null
    );

    await expect(new PeopleIndex().getFaceScanQueue([photo])).resolves.toEqual({
      photos: [],
      total: 1,
      checked: 1,
      failed: 0,
    });
    expect(
      existsSync(join(userDataPath, 'storage', 'people-index-v1.json'))
    ).toBe(false);
    expect(
      existsSync(join(userDataPath, 'storage', 'people-scan-index-v1.jsonl'))
    ).toBe(true);
  });

  it('removes old detections when a rescan finds no faces', async () => {
    const photo = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };
    const index = new PeopleIndex();
    await index.savePhotoFaces(photo.path, photo.id, [
      {
        photoPath: photo.path,
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);

    await expect(
      index.savePhotoFaces(photo.path, photo.id, [])
    ).resolves.toEqual([]);
    await expect(new PeopleIndex().getGroups()).resolves.toEqual([]);
  });

  it('forgets a person group without deleting photos or marking them unscanned', async () => {
    const photoPath = '/library/one.jpg';
    const index = new PeopleIndex();
    const groups = await index.savePhotoFaces(photoPath, 'photo-1', [
      {
        photoPath,
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    if (!groups) throw new Error('Expected detected faces to create a group');
    await index.renamePerson(groups[0].id, 'Alex');

    await index.forgetPerson(groups[0].id);

    await expect(new PeopleIndex().getGroups()).resolves.toEqual([]);
    await expect(
      new PeopleIndex().getFaceScanQueue([
        { id: 'photo-1', path: photoPath, filename: 'one.jpg' },
      ])
    ).resolves.toEqual({
      photos: [],
      total: 1,
      checked: 1,
      failed: 0,
    });
  });

  it('queues new and changed photos but keeps unchanged scans out of the queue', async () => {
    const index = new PeopleIndex();
    const unchanged = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };
    const changed = { ...unchanged, id: 'photo-2' };
    await index.savePhotoFaces(unchanged.path, unchanged.id, []);

    await expect(index.getFaceScanQueue([unchanged, changed])).resolves.toEqual(
      {
        photos: [changed],
        total: 2,
        checked: 1,
        failed: 0,
      }
    );
  });

  it('keeps failed photos out of automatic scans and exposes an explicit retry', async () => {
    const index = new PeopleIndex();
    const photo = {
      id: 'photo-1',
      path: '/library/one.jpg',
      filename: 'one.jpg',
    };
    await index.recordPhotoScanFailure(photo.path, photo.id);

    await expect(index.getFaceScanQueue([photo])).resolves.toEqual({
      photos: [],
      total: 1,
      checked: 0,
      failed: 1,
    });
    await expect(
      index.getFaceScanQueue([photo], 'retry-failed')
    ).resolves.toEqual({
      photos: [photo],
      total: 1,
      checked: 0,
      failed: 1,
    });
    await expect(new PeopleIndex().getFaceScanQueue([photo])).resolves.toEqual({
      photos: [],
      total: 1,
      checked: 0,
      failed: 1,
    });
  });

  it('retries only failed photos, excluding unchecked and changed photos', async () => {
    const index = new PeopleIndex();
    const failed = {
      id: '1',
      path: '/library/failed.jpg',
      filename: 'failed.jpg',
    };
    const unchecked = {
      id: '2',
      path: '/library/new.jpg',
      filename: 'new.jpg',
    };
    const changed = {
      id: 'new-id',
      path: '/library/changed.jpg',
      filename: 'changed.jpg',
    };
    await index.recordPhotoScanFailure(failed.path, failed.id);
    await index.recordPhotoScanFailure(changed.path, 'old-id');
    expect(
      await index.getFaceScanQueue([failed, unchecked, changed], 'retry-failed')
    ).toEqual({
      photos: [failed],
      total: 3,
      checked: 0,
      failed: 1,
    });
  });

  it('preserves the failing step and diagnostic across restarts and clears it after success', async () => {
    const photo = {
      id: '1',
      path: '/library/image.png',
      filename: 'image.png',
    };
    const index = new PeopleIndex();
    await index.recordPhotoScanFailure(photo.path, photo.id, {
      stage: 'analysis',
      detail: 'GPU unavailable',
    });
    const restored = new PeopleIndex();
    expect(
      (await restored.getFaceScanQueue([photo], 'retry-failed')).failures
    ).toEqual({
      [photo.path]: { stage: 'analysis', detail: 'GPU unavailable' },
    });
    await restored.savePhotoFaces(photo.path, photo.id, []);
    expect(
      (await new PeopleIndex().getFaceScanQueue([photo], 'retry-failed'))
        .failures
    ).toBeUndefined();
  });

  it('persists face groups and user-assigned names across index instances', async () => {
    const firstIndex = new PeopleIndex();
    const groups = await firstIndex.savePhotoFaces(
      '/library/one.jpg',
      'photo-1',
      [
        {
          photoPath: '/library/one.jpg',
          box: [0.1, 0.2, 0.3, 0.4],
          descriptor: Array.from({ length: 64 }, (_, index) =>
            index === 0 ? 1 : 0
          ),
        },
      ]
    );
    if (!groups) throw new Error('Expected detected faces to create a group');
    await firstIndex.renamePerson(groups[0].id, 'Alex');

    const restoredGroups = await new PeopleIndex().getGroups();

    expect(restoredGroups).toEqual([
      {
        id: groups[0].id,
        name: 'Alex',
        photoPaths: ['/library/one.jpg'],
        faceCount: 1,
        favorite: false,
        reviewStatus: 'unreviewed',
      },
    ]);
  });

  it('persists a custom person thumbnail and rejects photos outside the group', async () => {
    const index = new PeopleIndex();
    const groups = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    if (!groups) throw new Error('Expected a detected person group');

    await index.setPersonCover(groups[0].id, '/library/one.jpg');

    await expect(new PeopleIndex().getGroups()).resolves.toEqual([
      {
        ...groups[0],
        coverPhotoPath: '/library/one.jpg',
      },
    ]);
    await expect(
      index.setPersonCover(groups[0].id, '/library/not-in-group.jpg')
    ).rejects.toThrow('Photo is not part of this person group');
  });

  it('rolls back a failed thumbnail write and allows a clean retry', async () => {
    const index = new PeopleIndex();
    const groups = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    if (!groups) throw new Error('Expected a detected person group');
    const temporaryPath = join(
      userDataPath,
      'storage',
      'people-index-v1.json.tmp'
    );
    mkdirSync(temporaryPath);

    await expect(
      index.setPersonCover(groups[0].id, '/library/one.jpg')
    ).rejects.toMatchObject({ code: 'EISDIR' });
    await expect(index.getGroups()).resolves.toEqual(groups);

    rmSync(temporaryPath, { recursive: true, force: true });
    await expect(
      index.setPersonCover(groups[0].id, '/library/one.jpg')
    ).resolves.toEqual([{ ...groups[0], coverPhotoPath: '/library/one.jpg' }]);
    await expect(new PeopleIndex().getGroups()).resolves.toEqual([
      { ...groups[0], coverPhotoPath: '/library/one.jpg' },
    ]);
  });

  it('merges two person groups while preserving every face and the chosen name', async () => {
    const index = new PeopleIndex();
    const first = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    const second = await index.savePhotoFaces('/library/two.jpg', 'photo-2', [
      {
        photoPath: '/library/two.jpg',
        box: [0.2, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 1 ? 1 : 0
        ),
      },
    ]);
    if (!first || !second) throw new Error('Expected both groups to exist');
    const firstGroup = first.find((group) =>
      group.photoPaths.includes('/library/one.jpg')
    );
    const secondGroup = second.find((group) =>
      group.photoPaths.includes('/library/two.jpg')
    );
    if (!firstGroup || !secondGroup)
      throw new Error('Expected separate groups');
    await index.renamePerson(firstGroup.id, 'Alex');
    await index.renamePerson(secondGroup.id, 'Alex');
    await index.setPersonCover(secondGroup.id, '/library/two.jpg');

    const merged = await index.mergePeople(secondGroup.id, firstGroup.id);

    expect(merged).toEqual([
      {
        id: firstGroup.id,
        name: 'Alex',
        photoPaths: ['/library/one.jpg', '/library/two.jpg'],
        faceCount: 2,
        favorite: false,
        reviewStatus: 'unreviewed',
        coverPhotoPath: '/library/two.jpg',
      },
    ]);
    expect(await new PeopleIndex().getGroups()).toEqual(merged);
  });

  it('preserves a named source when merging into an unnamed target', async () => {
    const index = new PeopleIndex();
    const first = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    const second = await index.savePhotoFaces('/library/two.jpg', 'photo-2', [
      {
        photoPath: '/library/two.jpg',
        box: [0.2, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 1 ? 1 : 0
        ),
      },
    ]);
    if (!first || !second) throw new Error('Expected both groups to exist');
    const source = first.find((group) =>
      group.photoPaths.includes('/library/one.jpg')
    );
    const target = second.find((group) =>
      group.photoPaths.includes('/library/two.jpg')
    );
    if (!source || !target) throw new Error('Expected separate groups');
    await index.renamePerson(source.id, 'Alex');

    const merged = await index.mergePeople(source.id, target.id);

    expect(merged).toEqual([
      {
        id: target.id,
        name: 'Alex',
        photoPaths: ['/library/one.jpg', '/library/two.jpg'],
        faceCount: 2,
        favorite: false,
        reviewStatus: 'unreviewed',
      },
    ]);
    const persisted = JSON.parse(
      readFileSync(
        join(userDataPath, 'storage', 'people-index-v1.json'),
        'utf8'
      )
    );
    expect(persisted.names).toEqual({ [target.id]: 'Alex' });
  });

  it('keeps the named target when merging an unnamed source into it', async () => {
    const index = new PeopleIndex();
    const first = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    const second = await index.savePhotoFaces('/library/two.jpg', 'photo-2', [
      {
        photoPath: '/library/two.jpg',
        box: [0.2, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 1 ? 1 : 0
        ),
      },
    ]);
    if (!first || !second) throw new Error('Expected both groups to exist');
    const source = first.find((group) =>
      group.photoPaths.includes('/library/one.jpg')
    );
    const target = second.find((group) =>
      group.photoPaths.includes('/library/two.jpg')
    );
    if (!source || !target) throw new Error('Expected separate groups');
    await index.renamePerson(target.id, 'Sam');

    const merged = await index.mergePeople(source.id, target.id);

    expect(merged).toEqual([
      {
        id: target.id,
        name: 'Sam',
        photoPaths: ['/library/one.jpg', '/library/two.jpg'],
        faceCount: 2,
        favorite: false,
        reviewStatus: 'unreviewed',
      },
    ]);
    const persisted = JSON.parse(
      readFileSync(
        join(userDataPath, 'storage', 'people-index-v1.json'),
        'utf8'
      )
    );
    expect(persisted.names).toEqual({ [target.id]: 'Sam' });
  });

  it('persists favorite and review state and exposes explainable person evidence', async () => {
    const index = new PeopleIndex();
    const first = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.1, 0.2, 0.2],
        descriptor: [1, 0, 0],
      },
    ]);
    const second = await index.savePhotoFaces('/library/two.jpg', 'photo-2', [
      {
        photoPath: '/library/two.jpg',
        box: [0.2, 0.2, 0.2, 0.2],
        descriptor: [0.7, 0.7, 0],
      },
    ]);
    if (!first || !second) throw new Error('Expected both people to exist');
    const firstPerson = first.find((group) =>
      group.photoPaths.includes('/library/one.jpg')
    );
    if (!firstPerson) throw new Error('Expected first person');

    await index.setPersonFavorite(firstPerson.id, true);
    await index.setPersonReviewStatus(firstPerson.id, 'reviewed');

    const restored = new PeopleIndex();
    const restoredGroup = (await restored.getGroups()).find(
      (group) => group.id === firstPerson.id
    );
    expect(restoredGroup).toMatchObject({
      favorite: true,
      reviewStatus: 'reviewed',
    });
    const details = await restored.getPersonDetails(firstPerson.id);
    expect(details.faces[0]).toMatchObject({
      photoPath: '/library/one.jpg',
      matchConfidence: null,
      confidenceLabel: 'not-scored',
    });
    expect(details.lastSeen[0].photoPath).toBe('/library/one.jpg');
    expect(details.possibleMatches).toHaveLength(1);
    expect(details.possibleMatches[0].explanation).toMatch(
      /similar face descriptors/i
    );
  });

  it('confirms a possible match only through an explicit merge action', async () => {
    const index = new PeopleIndex();
    const first = await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.1, 0.2, 0.2],
        descriptor: [1, 0, 0],
      },
    ]);
    const second = await index.savePhotoFaces('/library/two.jpg', 'photo-2', [
      {
        photoPath: '/library/two.jpg',
        box: [0.2, 0.2, 0.2, 0.2],
        descriptor: [0.7, 0.7, 0],
      },
    ]);
    if (!first || !second) throw new Error('Expected both people to exist');
    const source = first.find((group) =>
      group.photoPaths.includes('/library/one.jpg')
    );
    const target = second.find((group) =>
      group.photoPaths.includes('/library/two.jpg')
    );
    if (!source || !target) throw new Error('Expected separate people');

    const merged = await index.confirmPersonMatch(source.id, target.id);

    expect(merged).toContainEqual(
      expect.objectContaining({
        id: target.id,
        reviewStatus: 'reviewed',
        photoPaths: ['/library/one.jpg', '/library/two.jpg'],
      })
    );
    expect(await new PeopleIndex().getGroups()).toContainEqual(
      expect.objectContaining({ id: target.id, reviewStatus: 'reviewed' })
    );
  });

  it('deletes persisted face data when cleared', async () => {
    const index = new PeopleIndex();
    await index.savePhotoFaces('/library/one.jpg', 'photo-1', [
      {
        photoPath: '/library/one.jpg',
        box: [0.1, 0.2, 0.3, 0.4],
        descriptor: Array.from({ length: 64 }, (_, item) =>
          item === 0 ? 1 : 0
        ),
      },
    ]);
    const temporaryIndex = join(
      userDataPath,
      'storage',
      'people-index-v1.json.tmp'
    );
    writeFileSync(temporaryIndex, 'temporary face data');

    await index.clear();

    expect(
      existsSync(join(userDataPath, 'storage', 'people-index-v1.json'))
    ).toBe(false);
    expect(existsSync(temporaryIndex)).toBe(false);
    expect(await index.getGroups()).toEqual([]);
  });
});
