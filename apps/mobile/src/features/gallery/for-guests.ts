import type { Photo } from '@eventshare/shared';

/** A host looking at the event as a guest: without hidden photos and ones still waiting for review. */
export function forGuests(photos: Photo[]) {
  return photos.filter((p) => p.visibility === 'visible' && !p.pendingReview);
}
