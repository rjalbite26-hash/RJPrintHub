import { ThumbsUp } from 'lucide-react';
import type { ServiceReview } from '../types/domain';
import { setServiceReviewLike } from '../hooks/useServiceReviews';

export function ReviewLikeButton({ review, compact = false, pending = false }: { review: ServiceReview; compact?: boolean; pending?: boolean }) {
  const liked = Boolean(review.likedByViewer);

  return (
    <button
      type="button"
      aria-pressed={liked}
      aria-label={`${liked ? 'Unlike' : 'Like'} review by ${review.authorName} (${review.likeCount ?? 0} likes)`}
      disabled={pending}
      onClick={() => { void setServiceReviewLike(review.id, !liked); }}
      className={`inline-flex min-h-9 shrink-0 items-center justify-center gap-1.5 rounded-full border px-2.5 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0] disabled:cursor-wait disabled:opacity-70 ${liked ? 'border-[#159ac0] bg-[#eaf8fc] text-[#087d9f]' : 'border-[var(--line)] bg-white/80 text-[var(--ink-muted)] hover:border-[#9bd7e8] hover:bg-[#f4fbfd]'}`}
    >
      <ThumbsUp size={compact ? 14 : 15} className={liked ? 'fill-current' : ''} aria-hidden="true" />
      <span>{review.likeCount ?? 0}</span>
    </button>
  );
}
