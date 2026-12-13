import { useEffect, useMemo, useSyncExternalStore } from 'react';
import type { ServiceReview } from '../types/domain';
import { apiUrl, fetchWithTimeout } from '../lib/api';
import { startVisiblePolling } from '../lib/visiblePolling';

const VOTER_STORAGE_KEY = 'rjhub:service-review-voter:v1';
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type ReviewsPayload = { reviews?: ServiceReview[]; error?: string };
type ReviewState = {
  reviews: ServiceReview[];
  loading: boolean;
  error: string;
  likeError: string;
  hasLoaded: boolean;
  pendingLikeIds: ReadonlySet<string>;
};
type PendingLike = { desired: boolean; previous: boolean };

const listeners = new Set<() => void>();
const pendingLikes = new Set<string>();
const optimisticLikes = new Map<string, PendingLike>();
let refreshPromise: Promise<void> | null = null;
let consumerCount = 0;
let stopPolling: (() => void) | null = null;
let state: ReviewState = {
  reviews: [],
  loading: true,
  error: '',
  likeError: '',
  hasLoaded: false,
  pendingLikeIds: new Set(),
};

function subscribeToReviews(listener: () => void) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

function createVoterId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((value) => value.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function sortReviews(reviews: ServiceReview[]): ServiceReview[] {
  return [...reviews].sort((first, second) =>
    (second.likeCount ?? 0) - (first.likeCount ?? 0)
      || Date.parse(second.createdAt) - Date.parse(first.createdAt),
  );
}

function updateState(next: Partial<ReviewState>) {
  state = { ...state, ...next };
  listeners.forEach((listener) => listener());
}

function getVoterId(): string {
  try {
    const existing = window.localStorage.getItem(VOTER_STORAGE_KEY);
    if (existing && UUID_PATTERN.test(existing)) return existing;
    const created = createVoterId();
    window.localStorage.setItem(VOTER_STORAGE_KEY, created);
    return created;
  } catch {
    return createVoterId();
  }
}

function applyPendingLike(review: ServiceReview): ServiceReview {
  const pending = optimisticLikes.get(review.id);
  if (!pending) return review;
  const serverLiked = Boolean(review.likedByViewer);
  const count = Math.max(0, Number(review.likeCount ?? 0) + Number(pending.desired) - Number(serverLiked));
  return { ...review, likedByViewer: pending.desired, likeCount: count };
}

async function refreshServiceReviews(showLoading = false): Promise<void> {
  if (refreshPromise) return refreshPromise;
  if (showLoading && !state.hasLoaded) updateState({ loading: true, error: '' });
  refreshPromise = (async () => {
    try {
      const voterId = getVoterId();
      const response = await fetchWithTimeout(
        apiUrl(`/api/service-reviews?scope=all&voterId=${encodeURIComponent(voterId)}`),
        { cache: 'no-store', credentials: 'include' },
      );
      const payload = await response.json().catch(() => ({})) as ReviewsPayload;
      if (!response.ok) throw new Error(payload.error || 'Reviews are temporarily unavailable.');
      const reviews = Array.isArray(payload.reviews) ? payload.reviews.map(applyPendingLike) : [];
      updateState({ reviews: sortReviews(reviews), loading: false, error: '', hasLoaded: true });
    } catch (error) {
      if (!state.hasLoaded) {
        updateState({ loading: false, error: error instanceof Error ? error.message : 'Reviews are temporarily unavailable.' });
      }
    }
  })().finally(() => { refreshPromise = null; });
  return refreshPromise;
}

function connect() {
  consumerCount += 1;
  if (consumerCount === 1) {
    void refreshServiceReviews(true);
    stopPolling = startVisiblePolling(() => refreshServiceReviews(), 30_000);
  }
  return () => {
    consumerCount = Math.max(0, consumerCount - 1);
    if (consumerCount === 0) {
      stopPolling?.();
      stopPolling = null;
    }
  };
}

export function useServiceReviews(serviceId?: string) {
  const snapshot = useSyncExternalStore(
    subscribeToReviews,
    () => state,
    () => state,
  );

  useEffect(() => connect(), []);

  const reviews = useMemo(
    () => serviceId ? snapshot.reviews.filter((review) => review.serviceId === serviceId) : snapshot.reviews,
    [serviceId, snapshot.reviews],
  );

  return {
    reviews,
    loading: snapshot.loading,
    error: snapshot.error,
    likeError: snapshot.likeError,
    pendingLikeIds: snapshot.pendingLikeIds,
    refresh: () => refreshServiceReviews(true),
  };
}

export async function setServiceReviewLike(reviewId: string, liked: boolean): Promise<void> {
  if (pendingLikes.has(reviewId)) return;
  const currentReview = state.reviews.find((review) => review.id === reviewId);
  if (!currentReview) return;

  const previous = Boolean(currentReview.likedByViewer);
  if (previous === liked) return;
  pendingLikes.add(reviewId);
  optimisticLikes.set(reviewId, { desired: liked, previous });
  updateState({
    reviews: sortReviews(state.reviews.map((review) => review.id === reviewId
      ? { ...review, likedByViewer: liked, likeCount: Math.max(0, Number(review.likeCount ?? 0) + (liked ? 1 : -1)) }
      : review)),
    pendingLikeIds: new Set(pendingLikes),
    likeError: '',
  });

  try {
    const response = await fetchWithTimeout(apiUrl(`/api/service-reviews/${encodeURIComponent(reviewId)}/like`), {
      method: 'PUT',
      credentials: 'include',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ liked, voterId: getVoterId() }),
    });
    const payload = await response.json().catch(() => ({})) as { likeCount?: unknown; likedByViewer?: unknown; error?: string };
    if (!response.ok) throw new Error(payload.error || 'Unable to save your like. Please try again.');
    optimisticLikes.delete(reviewId);
    updateState({
      reviews: sortReviews(state.reviews.map((review) => review.id === reviewId
        ? {
          ...review,
          likeCount: typeof payload.likeCount === 'number' && Number.isFinite(payload.likeCount) ? payload.likeCount : review.likeCount,
          likedByViewer: typeof payload.likedByViewer === 'boolean' ? payload.likedByViewer : liked,
        }
        : review)),
      likeError: '',
    });
  } catch (error) {
    optimisticLikes.delete(reviewId);
    updateState({
      reviews: sortReviews(state.reviews.map((review) => review.id === reviewId
        ? { ...review, likedByViewer: previous, likeCount: Math.max(0, Number(review.likeCount ?? 0) + (previous ? 1 : -1)) }
        : review)),
      likeError: error instanceof Error ? error.message : 'Unable to save your like. Please try again.',
    });
    void refreshServiceReviews();
  } finally {
    pendingLikes.delete(reviewId);
    updateState({ pendingLikeIds: new Set(pendingLikes) });
  }
}
