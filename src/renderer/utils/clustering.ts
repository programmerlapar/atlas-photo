import type { Photo } from '../../shared/types/photo';

export interface Cluster {
  center: { latitude: number; longitude: number };
  photos: Photo[];
  count: number;
}

/** Returns a finite capture timestamp, or null when the date is unavailable. */
export const getPhotoTimestamp = (photo: Photo): number | null => {
  const date = photo.metadata?.date;
  if (!date) return null;

  const timestamp = new Date(date).getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
};

const compareText = (left: string, right: string): number => {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
};

/**
 * Orders photos newest first. Photos without a valid capture date are last,
 * and unavailable dates use stable photo identity ordering. The input is not
 * mutated so every map-facing boundary can enforce the same contract.
 */
export const sortPhotosNewestFirst = (photos: Photo[]): Photo[] =>
  [...photos].sort((left, right) => {
    const leftTimestamp = getPhotoTimestamp(left);
    const rightTimestamp = getPhotoTimestamp(right);

    if (
      leftTimestamp !== null &&
      rightTimestamp !== null &&
      leftTimestamp !== rightTimestamp
    ) {
      return rightTimestamp - leftTimestamp;
    }
    if (leftTimestamp !== null) return -1;
    if (rightTimestamp !== null) return 1;

    return compareText(left.id, right.id) || compareText(left.path, right.path);
  });

/**
 * Simple location clustering algorithm
 * Groups photos that are within a specified distance of each other
 */
export const clusterPhotos = (
  photos: Photo[],
  maxDistance: number = 0.01
): Cluster[] => {
  const photosWithLocation = sortPhotosNewestFirst(photos).filter(
    (photo) => photo.metadata?.location !== undefined
  );

  if (photosWithLocation.length === 0) return [];

  const clusters: Cluster[] = [];
  const processed = new Set<string>();

  photosWithLocation.forEach((photo) => {
    if (processed.has(photo.id)) return;

    const location = photo.metadata!.location!;
    const cluster: Cluster = {
      center: { latitude: location.latitude, longitude: location.longitude },
      photos: [photo],
      count: 1,
    };

    processed.add(photo.id);

    // Find nearby photos
    photosWithLocation.forEach((otherPhoto) => {
      if (processed.has(otherPhoto.id)) return;

      const otherLocation = otherPhoto.metadata!.location!;
      const distance = Math.sqrt(
        Math.pow(location.latitude - otherLocation.latitude, 2) +
          Math.pow(location.longitude - otherLocation.longitude, 2)
      );

      if (distance <= maxDistance) {
        cluster.photos.push(otherPhoto);
        cluster.count++;
        processed.add(otherPhoto.id);
      }
    });

    // Calculate cluster center
    if (cluster.photos.length > 1) {
      cluster.center = {
        latitude:
          cluster.photos.reduce(
            (sum, p) => sum + p.metadata!.location!.latitude,
            0
          ) / cluster.photos.length,
        longitude:
          cluster.photos.reduce(
            (sum, p) => sum + p.metadata!.location!.longitude,
            0
          ) / cluster.photos.length,
      };
    }

    clusters.push(cluster);
  });

  return clusters;
};
