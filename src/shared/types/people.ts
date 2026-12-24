import type { Photo } from './photo';

export interface DetectedFace {
  photoPath: string;
  box: [number, number, number, number];
  descriptor: number[];
}

export interface StoredFace extends DetectedFace {
  personId: string;
  /** Similarity to the person centroid when this face was assigned. */
  matchConfidence?: number;
  /** The scan timestamp is deliberately separate from photo metadata dates. */
  seenAt?: string;
}

export type PersonReviewStatus = 'unreviewed' | 'reviewed';

export interface PersonGroup {
  id: string;
  name: string;
  photoPaths: string[];
  faceCount: number;
  coverPhotoPath?: string;
  favorite?: boolean;
  reviewStatus?: PersonReviewStatus;
  reviewedAt?: string;
}

export interface PersonFace {
  photoPath: string;
  box: [number, number, number, number];
  cropPath?: string;
  matchConfidence: number | null;
  confidenceLabel: 'high' | 'medium' | 'low' | 'not-scored';
  matchExplanation: string;
  seenAt?: string;
}

export interface PersonPhotoMembership {
  photoPath: string;
  photoId?: string;
  filename: string;
  albumPath: string;
  available: boolean;
}

export interface PersonLastSeen {
  photoPath: string;
  seenAt: string;
}

export interface PersonMatchSuggestion {
  personId: string;
  name: string;
  faceCount: number;
  confidence: number;
  explanation: string;
}

export interface PersonDetails {
  group: PersonGroup;
  faces: PersonFace[];
  photoMembership: PersonPhotoMembership[];
  lastSeen: PersonLastSeen[];
  possibleMatches: PersonMatchSuggestion[];
}

export type FaceScanMode = 'new' | 'retry-failed' | 'all';

export interface FaceScanFailure {
  stage: 'preview' | 'analysis' | 'save';
  detail?: string;
}

export interface FaceScanQueue {
  photos: Photo[];
  total: number;
  checked: number;
  failed: number;
  failures?: Record<string, FaceScanFailure>;
}
