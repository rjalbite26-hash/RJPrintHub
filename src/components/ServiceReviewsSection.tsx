import { useEffect, useMemo, useState } from 'react';
import { BadgeCheck, ChevronLeft, ChevronRight, Star } from 'lucide-react';
import { useServiceReviews } from '../hooks/useServiceReviews';
import { useLanguage } from '../context/LanguageContext';
import { ReviewLikeButton } from './ReviewLikeButton';
import { StudioModal } from './StudioModal';

const REVIEWS_PER_PAGE = 5;

function getPageItems(page: number, pageCount: number): Array<number | 'ellipsis-start' | 'ellipsis-end'> {
  if (pageCount <= 7) return Array.from({ length: pageCount }, (_, index) => index + 1);
  if (page <= 3) return [1, 2, 3, 4, 5, 'ellipsis-end', pageCount];
  if (page >= pageCount - 2) return [1, 'ellipsis-start', pageCount - 4, pageCount - 3, pageCount - 2, pageCount - 1, pageCount];
  return [1, 'ellipsis-start', page - 1, page, page + 1, 'ellipsis-end', pageCount];
}

function formatReviewDate(value: string, language: 'en' | 'tl'): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return language === 'tl' ? 'Hindi available ang petsa' : 'Date unavailable';
  return date.toLocaleDateString(language === 'tl' ? 'fil-PH' : 'en-PH', { year: 'numeric', month: 'short', day: 'numeric' });
}

export function ServiceReviewsSection({ serviceId }: { serviceId: string }) {
  const { language, t } = useLanguage();
  const { reviews, loading, error, likeError, refresh, pendingLikeIds } = useServiceReviews(serviceId);
  const [selectedRating, setSelectedRating] = useState<number | null>(null);
  const [page, setPage] = useState(1);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);

  useEffect(() => {
    setSelectedRating(null);
    setPage(1);
  }, [serviceId]);

  const averageRating = reviews.length ? reviews.reduce((sum, review) => sum + review.rating, 0) / reviews.length : null;
  const selectedReview = reviews.find((review) => review.id === selectedReviewId) ?? null;
  const ratingCounts = useMemo(() => {
    const counts = new Map<number, number>([[1, 0], [2, 0], [3, 0], [4, 0], [5, 0]]);
    reviews.forEach((review) => counts.set(review.rating, (counts.get(review.rating) ?? 0) + 1));
    return counts;
  }, [reviews]);
  const filteredReviews = selectedRating === null
    ? reviews
    : reviews.filter((review) => review.rating === selectedRating);
  const pageCount = Math.ceil(filteredReviews.length / REVIEWS_PER_PAGE);
  const currentPage = pageCount ? Math.min(page, pageCount) : 1;
  const visibleReviews = filteredReviews.slice((currentPage - 1) * REVIEWS_PER_PAGE, currentPage * REVIEWS_PER_PAGE);
  const pageItems = getPageItems(currentPage, pageCount);

  return (
    <section aria-labelledby={`service-reviews-title-${serviceId}`} className="mt-8 w-full min-w-0 border-t border-[#eeeeee] pt-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <p className="text-xs font-medium text-[#788991]">{t('Customer feedback')}</p>
          <h2 id={`service-reviews-title-${serviceId}`} className="mt-1 text-xl font-semibold text-[#222222]">{t('Service reviews')}</h2>
        </div>
        {!loading && !error && <div className="flex items-center gap-2" aria-label={`${averageRating?.toFixed(1) ?? t('No')} ${t('out of 5 stars')}, ${reviews.length} ${t(reviews.length === 1 ? 'review' : 'reviews')}`}>
          {averageRating !== null ? <>
            <span className="text-2xl font-bold text-[#222222]">{averageRating.toFixed(1)}</span>
            <span className="flex items-center gap-0.5 text-[#e5a91e]" aria-hidden="true">{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={15} className={star <= Math.round(averageRating) ? 'fill-[#f5b82e] text-[#e5a91e]' : 'text-[#d5dde1]'} />)}</span>
            <span className="text-xs text-[#687b84]">{reviews.length} {t(reviews.length === 1 ? 'review' : 'reviews')}</span>
          </> : <span className="text-xs text-[#687b84]">{t('No reviews yet')}</span>}
        </div>}
      </div>
      {likeError && <p role="status" className="mt-3 rounded-lg border border-[#f2c5b9] bg-[#fff0ea] px-4 py-2 text-sm text-[#a63a27]">{likeError}</p>}

      {loading ? (
        <p role="status" className="mt-4 rounded-xl bg-[#f5fafc] px-4 py-4 text-sm text-[#687b84]">{t('Loading service reviews…')}</p>
      ) : error ? (
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#f2c5b9] bg-[#fff0ea] px-4 py-3 text-sm text-[#a63a27]" role="alert">
          <span>{error}</span><button type="button" onClick={() => { void refresh(); }} className="min-h-9 rounded-lg border border-[#e7b4a9] bg-white px-3 text-xs font-semibold">{t('Try again')}</button>
        </div>
      ) : reviews.length ? (
        <>
        <div className="mt-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex max-w-full flex-nowrap gap-2 overflow-x-auto pb-1" role="group" aria-label={t('Filter reviews by star rating')}>
            <button type="button" aria-pressed={selectedRating === null} onClick={() => { setSelectedRating(null); setPage(1); }} className={`shrink-0 rounded-full border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0] ${selectedRating === null ? 'border-[#159ac0] bg-[#159ac0] text-white' : 'border-[#dce7eb] bg-white text-[#425761] hover:bg-[#f5fafc]'}`}>
              {t('All')} <span className={selectedRating === null ? 'text-white/80' : 'text-[#819098]'}>({reviews.length})</span>
            </button>
            {[1, 2, 3, 4, 5].map((rating) => {
              const active = selectedRating === rating;
              return <button key={rating} type="button" aria-pressed={active} onClick={() => { setSelectedRating(rating); setPage(1); }} className={`inline-flex shrink-0 items-center gap-1 rounded-full border px-3 py-2 text-xs font-semibold transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0] ${active ? 'border-[#159ac0] bg-[#159ac0] text-white' : 'border-[#dce7eb] bg-white text-[#425761] hover:bg-[#f5fafc]'}`}>
                <Star size={13} className={active ? 'fill-white text-white' : 'fill-[#f5b82e] text-[#e5a91e]'} aria-hidden="true" />
                {rating} {t(rating === 1 ? 'star' : 'stars')} <span className={active ? 'text-white/80' : 'text-[#819098]'}>({ratingCounts.get(rating) ?? 0})</span>
              </button>;
            })}
          </div>
          <p className="shrink-0 text-xs text-[#687b84]" aria-live="polite">
            {t('Showing')} {filteredReviews.length} {t('of')} {reviews.length} {t(reviews.length === 1 ? 'review' : 'reviews')}
          </p>
        </div>
        {visibleReviews.length ? <ul className="mt-3 grid w-full min-w-0 grid-cols-1 gap-3">
          {visibleReviews.map((review) => (
            <li key={review.id} className="w-full min-w-0 max-w-full overflow-hidden rounded-2xl border border-[#e6e6e6] bg-white p-4 sm:p-5">
              <article>
              <button type="button" aria-haspopup="dialog" aria-label={`${t('Open review details')}: ${review.authorName}, ${review.rating} ${t('out of 5 stars')}`} onClick={() => setSelectedReviewId(review.id)} className="block w-full min-w-0 text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0]">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div className="flex items-center gap-3">
                  {review.authorAvatarUrl ? (
                    <img
                      src={review.authorAvatarUrl}
                      alt={review.authorName}
                      className="h-10 w-10 shrink-0 rounded-full border border-[#e6e6e6] object-cover"
                    />
                  ) : (
                    <span className="inline-flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[#e6e6e6] bg-[#f5fafc] text-xs font-semibold text-[#222222]">
                      {review.authorName.trim().slice(0, 2).toUpperCase()}
                    </span>
                  )}
                  <div>
                    <p className="font-semibold text-[#222222]">{review.authorName}</p>
                    <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[#1683a2]"><BadgeCheck size={14} aria-hidden="true" />{t('Verified customer')}</p>
                  </div>
                </div>
                <div className="text-right">
                  <span className="flex items-center justify-end gap-0.5 text-[#e5a91e]" aria-label={`${review.rating} out of 5 stars`}>{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={15} className={star <= review.rating ? 'fill-[#f5b82e] text-[#e5a91e]' : 'text-[#d5dde1]'} aria-hidden="true" />)}</span>
                  <time dateTime={review.createdAt} className="mt-1 block text-[11px] text-[#819098]">{formatReviewDate(review.createdAt, language)}</time>
                </div>
              </div>
              <p className="mt-3 min-w-0 whitespace-pre-wrap text-sm leading-6 text-[#425761] [overflow-wrap:anywhere]">{review.reviewText}</p>
              </button>
              {review.photoUrls.length > 0 && <ul className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4">
                {review.photoUrls.map((photoUrl, index) => <li key={`${review.id}-photo-${index}`}>
                  <a href={photoUrl} target="_blank" rel="noreferrer" aria-label={`${t('Open customer review photo')} ${index + 1}`} className="block overflow-hidden rounded-xl border border-[#dce7eb] bg-[#f5fafc] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0]">
                    <img src={photoUrl} alt={`${t('Photo shared by')} ${review.authorName}`} loading="lazy" className="aspect-square w-full object-cover transition-transform hover:scale-[1.03]" />
                  </a>
                </li>)}
              </ul>}
              <div className="mt-3 flex justify-end"><ReviewLikeButton review={review} pending={pendingLikeIds.has(review.id)} /></div>
              </article>
            </li>
          ))}
        </ul> : <p className="mt-3 rounded-xl border border-dashed border-[#cddce2] bg-[#f8fbfc] px-4 py-5 text-sm text-[#687b84]">{t('No reviews match this rating.')}</p>}
        {pageCount > 1 && <nav className="mt-5 flex flex-wrap items-center justify-center gap-1.5" aria-label={t('Review pages')}>
          <button type="button" aria-label={t('Previous page')} disabled={currentPage === 1} onClick={() => setPage((value) => Math.max(1, value - 1))} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#687b84] hover:bg-[#f1f8fa] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#159ac0]"><ChevronLeft size={18} aria-hidden="true" /></button>
          {pageItems.map((item, index) => typeof item === 'number' ? <button key={item} type="button" aria-label={`${t('Page')} ${item}`} aria-current={currentPage === item ? 'page' : undefined} onClick={() => setPage(item)} className={`h-9 min-w-9 rounded-lg px-2 text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#159ac0] ${currentPage === item ? 'bg-[#159ac0] font-semibold text-white' : 'text-[#425761] hover:bg-[#f1f8fa]'}`}>{item}</button> : <span key={`${item}-${index}`} className="px-1 text-sm text-[#819098]" aria-hidden="true">…</span>)}
          <button type="button" aria-label={t('Next page')} disabled={currentPage === pageCount} onClick={() => setPage((value) => Math.min(pageCount, value + 1))} className="inline-flex h-9 w-9 items-center justify-center rounded-lg text-[#687b84] hover:bg-[#f1f8fa] disabled:cursor-not-allowed disabled:opacity-40 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#159ac0]"><ChevronRight size={18} aria-hidden="true" /></button>
        </nav>}
        </>
      ) : (
        <p className="mt-4 rounded-xl border border-dashed border-[#cddce2] bg-[#f8fbfc] px-4 py-5 text-sm text-[#687b84]">{t('No verified reviews yet. Customers can review this service after their order is completed.')}</p>
      )}
      <StudioModal open={Boolean(selectedReview)} onClose={() => setSelectedReviewId(null)} title={t('Review details')} variant="drawer" widthClass="max-w-[42rem]">
        {selectedReview && <article className="space-y-5">
          <div className="flex flex-wrap items-start justify-between gap-4">
            <div className="flex min-w-0 items-center gap-3">
              {selectedReview.authorAvatarUrl ? <img src={selectedReview.authorAvatarUrl} alt="" className="h-12 w-12 shrink-0 rounded-full border border-[#e6e6e6] object-cover" /> : <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[#e6e6e6] bg-[#f5fafc] text-sm font-semibold text-[#222222]">{selectedReview.authorName.trim().slice(0, 2).toUpperCase()}</span>}
              <div className="min-w-0">
                <h3 className="break-words text-lg font-semibold text-[#222222]">{selectedReview.authorName}</h3>
                <p className="mt-0.5 inline-flex items-center gap-1 text-xs font-medium text-[#1683a2]"><BadgeCheck size={14} aria-hidden="true" />{t('Verified customer')}</p>
              </div>
            </div>
            <div className="text-right">
              <span className="flex items-center justify-end gap-0.5 text-[#e5a91e]" aria-label={`${selectedReview.rating} ${t('out of 5 stars')}`}>{[1, 2, 3, 4, 5].map((star) => <Star key={star} size={16} className={star <= selectedReview.rating ? 'fill-[#f5b82e] text-[#e5a91e]' : 'text-[#d5dde1]'} aria-hidden="true" />)}</span>
              <time dateTime={selectedReview.createdAt} className="mt-1 block text-xs text-[#819098]">{formatReviewDate(selectedReview.createdAt, language)}</time>
            </div>
          </div>
          <ReviewLikeButton review={selectedReview} pending={pendingLikeIds.has(selectedReview.id)} />
          <p className="min-w-0 whitespace-pre-wrap rounded-xl border border-[#e6e6e6] bg-[#f8fbfc] p-4 text-sm leading-6 text-[#425761] [overflow-wrap:anywhere]">{selectedReview.reviewText}</p>
          {selectedReview.photoUrls.length > 0 && <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">{selectedReview.photoUrls.map((photoUrl, index) => <img key={`${selectedReview.id}-detail-${index}`} src={photoUrl} alt={`${t('Photo shared by')} ${selectedReview.authorName}`} loading="lazy" className="aspect-square w-full rounded-xl border border-[#dce7eb] object-cover" />)}</div>}
        </article>}
      </StudioModal>
    </section>
  );
}
