import { describe, expect, it } from 'vitest';
import type { Photo } from '../../shared/types/photo';
import { clusterPhotos, sortPhotosNewestFirst } from './clustering';

const makePhoto = (id: string, date?: Date, latitude = 0): Photo => ({
  id,
  path: `/photos/${id}.jpg`,
  filename: `${id}.jpg`,
  metadata: {
    ...(date ? { date } : {}),
    location: { latitude, longitude: 0 },
  },
});

describe('sortPhotosNewestFirst', () => {
  it('sorts valid dates newest first regardless of input order', () => {
    const newest = makePhoto('newest', new Date('2024-03-01'));
    const oldest = makePhoto('oldest', new Date('2024-01-01'));

    expect(sortPhotosNewestFirst([oldest, newest])).toEqual([newest, oldest]);
  });

  it('places missing and invalid dates last with a deterministic tie-breaker', () => {
    const missing = makePhoto('a-missing');
    const invalid = makePhoto('z-invalid', new Date('not-a-date'));
    const valid = makePhoto('valid', new Date('2024-01-01'));

    expect(sortPhotosNewestFirst([invalid, valid, missing])).toEqual([
      valid,
      missing,
      invalid,
    ]);
  });

  it('uses the photo id to make equal dates deterministic and does not mutate input', () => {
    const laterById = makePhoto('z-photo', new Date('2024-01-01'));
    const earlierById = makePhoto('a-photo', new Date('2024-01-01'));
    const photos = [laterById, earlierById];

    expect(sortPhotosNewestFirst(photos).map((photo) => photo.id)).toEqual([
      'a-photo',
      'z-photo',
    ]);
    expect(photos).toEqual([laterById, earlierById]);
  });
});

describe('clusterPhotos', () => {
  it('uses the same newest-first ordering for cluster seeds and members', () => {
    const newest = makePhoto('newest', new Date('2024-03-01'));
    const oldest = makePhoto('oldest', new Date('2024-01-01'));

    const [cluster] = clusterPhotos([oldest, newest]);

    expect(cluster.photos).toEqual([newest, oldest]);
    expect(cluster.count).toBe(2);
  });
});
