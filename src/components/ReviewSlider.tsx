import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, BadgeCheck, Star, X } from 'lucide-react';
import { useAppStore } from '../context/AppStoreContext';
import { useLanguage } from '../context/LanguageContext';
import { useServiceReviews } from '../hooks/useServiceReviews';
import { ScrollReveal } from './ScrollReveal';
import { StudioModal } from './StudioModal';
import { ReviewLikeButton } from './ReviewLikeButton';

const REVIEWS_PER_PAGE = 6;

function formatReviewDate(value: string, language: 'en' | 'tl'): string {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return language === 'tl' ? 'Hindi available ang petsa' : 'Date unavailable';
  return date.toLocaleDateString(language === 'tl' ? 'fil-PH' : 'en-PH', {
    year: 'numeric',
    month: 'short',
    day: 'numeric',
  });
}

export function ReviewSlider({ variant = 'default' }: { variant?: 'default' | 'homepage' }) {
  const { language, t } = useLanguage();
  const { services } = useAppStore();
  const { reviews, loading, error, likeError, refresh, pendingLikeIds } = useServiceReviews();
  const homepageLayout = variant === 'homepage';
  const [activePage, setActivePage] = useState(0);
  const [selectedReviewId, setSelectedReviewId] = useState<string | null>(null);
  const [selectedPhoto, setSelectedPhoto] = useState<{ url: string; index: number } | null>(null);
  const [hoveredId, setHoveredId] = useState<string | null>(null);
  const photoTriggerRef = useRef<HTMLButtonElement | null>(null);
  const photoViewerCloseRef = useRef<HTMLButtonElement | null>(null);

  const total = reviews.length;
  const pageCount = Math.ceil(total / REVIEWS_PER_PAGE);
  const serviceRatingSummaries = useMemo(() => {
    const totals = new Map<string, { ratingTotal: number; reviewCount: number }>();
    for (const review of reviews) {
      const current = totals.get(review.serviceId) ?? { ratingTotal: 0, reviewCount: 0 };
      current.ratingTotal += review.rating;
      current.reviewCount += 1;
      totals.set(review.serviceId, current);
    }
    return new Map([...totals].map(([serviceId, summary]) => [serviceId, {
      averageRating: summary.ratingTotal / summary.reviewCount,
      reviewCount: summary.reviewCount,
    }]));
  }, [reviews]);
  const selectedReview = reviews.find((review) => review.id === selectedReviewId) ?? null;

  useEffect(() => {
    if (!selectedPhoto) return;
    const previousFocus = photoTriggerRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopImmediatePropagation();
        setSelectedPhoto(null);
      } else if (event.key === 'Tab') {
        event.preventDefault();
        photoViewerCloseRef.current?.focus();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    photoViewerCloseRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown, true);
      if (previousFocus?.isConnected) previousFocus.focus();
    };
  }, [selectedPhoto]);

  useEffect(() => {
    setActivePage((current) => Math.min(current, Math.max(0, pageCount - 1)));
  }, [pageCount]);

  function handlePrev() {
    if (pageCount <= 1) return;
    setSelectedReviewId(null);
    setHoveredId(null);
    setActivePage((previous) => (previous - 1 + pageCount) % pageCount);
  }

  function handleNext() {
    if (pageCount <= 1) return;
    setSelectedReviewId(null);
    setHoveredId(null);
    setActivePage((previous) => (previous + 1) % pageCount);
  }

  const pageStartIndex = activePage * REVIEWS_PER_PAGE;
  const defaultLeadId = reviews[pageStartIndex]?.id ?? '';
  const highlightedId = hoveredId ?? selectedReviewId ?? defaultLeadId;
  const currentNumber = pageCount > 0 ? activePage + 1 : 0;
  const progressWidth = pageCount > 0 ? `${(currentNumber / pageCount) * 100}%` : '0%';

  return (
    <section className="bg-[var(--paper)] py-14 sm:py-16 lg:py-[4.375rem]">
      <ScrollReveal>
        <div className="mx-auto max-w-[75rem] px-4 sm:px-6">
          <div className="flex flex-col items-center justify-between gap-6 sm:flex-row sm:items-end">
            <h2 className="heading-style-h2 max-w-lg text-center sm:text-left">
              {t('Customer reviews')}
            </h2>
          </div>
          {likeError && <p role="status" className="mt-4 rounded-lg border border-[#F2C5B9] bg-[#FFF0EA] px-4 py-2 text-sm text-[#A63A27]">{likeError}</p>}

          {loading ? (
            <div className={`mt-10 grid min-w-0 ${homepageLayout ? 'grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3' : 'grid-cols-2 gap-3 sm:gap-6 md:grid-cols-3'}`} role="status">
              {[0, 1, 2, 3, 4, 5].map((item) => <div key={item} className={`${homepageLayout ? 'h-[390px] sm:h-[420px] lg:h-[430px]' : 'min-h-[230px] sm:min-h-[270px]'} animate-pulse rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)]`} />)}
              <span className="sr-only">{t('Loading service reviews…')}</span>
            </div>
          ) : error ? (
            <div className="mt-10 flex flex-wrap items-center justify-between gap-3 rounded-[10px] border border-[#F2C5B9] bg-[#FFF0EA] px-5 py-4 text-sm text-[#A63A27]" role="alert">
              <span>{error}</span>
              <button type="button" onClick={() => { void refresh(); }} className="min-h-10 rounded-lg border border-[#E7B4A9] bg-white px-3 text-xs font-semibold">{t('Try again')}</button>
            </div>
          ) : total === 0 ? (
            <div className="mt-10 rounded-[10px] border border-[var(--line)] bg-[var(--surface-soft)] px-6 py-12 text-center">
              <p className="text-base font-medium text-black">{t('No customer reviews yet.')}</p>
              <p className="mt-1 text-sm text-[var(--ink-muted)]">{t('Customers can leave a review after a completed order.')}</p>
            </div>
          ) : (
            <>
              <div className={`mt-10 grid min-w-0 ${homepageLayout ? 'grid-cols-1 gap-4 sm:grid-cols-2 sm:gap-6 lg:grid-cols-3' : 'grid-cols-2 gap-3 sm:gap-6 md:grid-cols-3'}`}>
                {reviews.slice(pageStartIndex, pageStartIndex + REVIEWS_PER_PAGE).map((review, offset) => {
                  const itemIndex = pageStartIndex + offset;
                  const isHighlighted = review.id === highlightedId;
                  const serviceName = services.find((service) => service.id === review.serviceId)?.serviceName ?? review.serviceId;
                  const serviceSummary = serviceRatingSummaries.get(review.serviceId);

                  return (
                    <article
                      key={review.id}
                      data-active={isHighlighted ? 'true' : 'false'}
                      onMouseEnter={() => setHoveredId(review.id)}
                      onMouseLeave={() => setHoveredId(null)}
                      className={`printula-review-card group flex w-full min-w-0 flex-col transition-shadow hover:shadow-[0_8px_24px_rgba(21,80,96,0.08)] ${homepageLayout ? 'h-[390px] p-4 sm:h-[420px] sm:p-6 lg:h-[430px]' : 'min-h-[230px] p-3 sm:min-h-[270px] sm:p-7'}`}
                    >
                    <button
                      type="button"
                      aria-haspopup="dialog"
                      aria-label={`${t('Open review details')}: ${review.authorName}, ${review.rating} ${t('out of 5 stars')}, ${t(serviceName)}`}
                      onFocus={() => setHoveredId(review.id)}
                      onBlur={() => setHoveredId(null)}
                      onClick={() => {
                        setActivePage(Math.floor(itemIndex / REVIEWS_PER_PAGE));
                        setSelectedReviewId(review.id);
                      }}
                      className="flex min-h-0 w-full flex-1 flex-col text-left focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0]"
                    >
                      {homepageLayout ? (
                        <span className="flex min-h-0 w-full flex-1 flex-col items-start">
                          <span className="mb-3 block truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-muted)] sm:text-xs sm:tracking-[0.1em]">{t(serviceName)}</span>
                          <span className="flex h-4 items-center gap-1" role="img" aria-label={`${review.rating} ${t('out of 5 stars')}`}>
                            {Array.from({ length: 5 }).map((__, starIndex) => <Star key={starIndex} className={`h-4 w-4 ${starIndex < review.rating ? 'printula-review-star' : 'fill-[#EFEFEF] text-[#EFEFEF]'}`} aria-hidden="true" />)}
                          </span>
                          <span className="mt-2 block h-8 w-full overflow-hidden break-words text-[11px] leading-4 text-[var(--ink-subtle)] sm:text-xs">
                            {serviceSummary && <>{t('Service average rating')}: <strong className="font-semibold text-[var(--ink-muted)]">{serviceSummary.averageRating.toFixed(1)} / 5</strong><span aria-hidden="true"> · </span>{serviceSummary.reviewCount} {t(serviceSummary.reviewCount === 1 ? 'review' : 'reviews')}</>}
                          </span>
                          <span className="mt-3 line-clamp-3 block h-[60px] w-full overflow-hidden break-words text-[13px] leading-5 text-[var(--ink-muted)] sm:mt-4 sm:text-sm sm:leading-5">{review.reviewText}</span>
                          <span aria-hidden="true" className={`mt-3 block h-24 w-24 shrink-0 overflow-hidden rounded-xl sm:mt-4 sm:h-32 sm:w-32 lg:h-36 lg:w-36 ${review.photoUrls[0] ? 'bg-[var(--surface-soft)]' : 'bg-transparent'}`}>
                            {review.photoUrls[0] && <img src={review.photoUrls[0]} alt="" loading="lazy" decoding="async" className="h-full w-full object-cover" />}
                          </span>
                        </span>
                      ) : (
                        <span className="block w-full min-w-0">
                          <span className="mb-3 block truncate text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--ink-muted)] sm:text-xs sm:tracking-[0.1em]">{t(serviceName)}</span>
                          <span className="flex items-center gap-1" role="img" aria-label={`${review.rating} ${t('out of 5 stars')}`}>
                            {Array.from({ length: 5 }).map((__, starIndex) => <Star key={starIndex} className={`h-4 w-4 ${starIndex < review.rating ? 'printula-review-star' : 'fill-[#EFEFEF] text-[#EFEFEF]'}`} aria-hidden="true" />)}
                          </span>
                          {serviceSummary && <span className="mt-2 block break-words text-[11px] leading-4 text-[var(--ink-subtle)] sm:text-xs sm:leading-normal">{t('Service average rating')}: <strong className="font-semibold text-[var(--ink-muted)]">{serviceSummary.averageRating.toFixed(1)} / 5</strong><span aria-hidden="true"> · </span>{serviceSummary.reviewCount} {t(serviceSummary.reviewCount === 1 ? 'review' : 'reviews')}</span>}
                          <span className="mt-3 line-clamp-4 block break-words text-[13px] leading-5 text-[var(--ink-muted)] sm:mt-4 sm:text-sm sm:leading-6">{review.reviewText}</span>
                          {review.photoUrls[0] && <span className="mt-3 block aspect-square w-full max-w-28 overflow-hidden rounded-xl bg-[var(--surface-soft)] sm:mt-4 sm:w-40 sm:max-w-none"><img src={review.photoUrls[0]} alt="" loading="lazy" className="h-full w-full object-cover" /></span>}
                        </span>
                      )}

                    </button>
                      <div className={`flex w-full min-w-0 items-center justify-between gap-2 ${homepageLayout ? 'mt-4 h-11 shrink-0' : 'mt-5 sm:mt-8'}`}>
                        <span className="flex min-w-0 items-center gap-2 sm:gap-3">
                          {review.authorAvatarUrl ? (
                            <img src={review.authorAvatarUrl} alt="" className={`${homepageLayout ? 'h-9 w-9 sm:h-11 sm:w-11' : 'h-8 w-8 sm:h-11 sm:w-11'} shrink-0 rounded-full border border-[var(--line)] object-cover`} />
                          ) : (
                            <span className={`inline-flex shrink-0 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--surface-soft)] font-semibold text-black ${homepageLayout ? 'h-9 w-9 text-[10px] sm:h-11 sm:w-11 sm:text-xs' : 'h-8 w-8 text-[10px] sm:h-11 sm:w-11 sm:text-xs'}`}>{review.authorName.trim().slice(0, 2).toUpperCase()}</span>
                          )}
                          <span className="block min-w-0 break-words">
                            <span className={`block ${homepageLayout ? 'truncate' : 'break-words'} text-xs font-semibold leading-4 sm:text-lg sm:font-medium sm:leading-[1.625rem]`}>{review.authorName}</span>
                            <span className={`block text-[10px] leading-4 text-[var(--ink-subtle)] sm:text-xs ${homepageLayout ? 'truncate' : ''}`}>
                              Verified customer
                            </span>
                          </span>
                        </span>
                        <ReviewLikeButton review={review} compact pending={pendingLikeIds.has(review.id)} />
                      </div>
                    </article>
                  );
                })}
              </div>

              {pageCount > 1 && (
                <nav aria-label={t('Review pages')} className="mt-8 flex items-center justify-center gap-4">
                  <button type="button" onClick={handlePrev} aria-label={t('Previous page')} className="inline-flex h-11 w-16 items-center justify-center rounded-[10px] border border-[var(--line)] bg-[var(--paper)] text-[var(--ink-muted)] transition-colors duration-200 hover:border-[#BAE6FD] hover:bg-[#38BDF8] hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#159ac0]">
                    <ArrowLeft className="h-4 w-4" aria-hidden="true" />
                  </button>
                  <div className="flex items-center gap-2.5" aria-live="polite">
                    <span className="font-sans text-sm font-medium text-black tabular-nums">{String(currentNumber).padStart(2, '0')}</span>
                    <div className="h-[2px] w-16 overflow-hidden bg-[var(--line)]"><div className="h-full bg-[#CBA3FF] transition-all duration-300" style={{ width: progressWidth }} /></div>
                    <span className="font-sans text-sm font-medium text-[var(--ink-subtle)] tabular-nums">{String(pageCount).padStart(2, '0')}</span>
                  </div>
                  <button type="button" onClick={handleNext} aria-label={t('Next page')} className="inline-flex h-11 w-16 items-center justify-center rounded-[10px] border border-[var(--line)] bg-[var(--paper)] text-[var(--ink-muted)] transition-colors duration-200 hover:border-[#BAE6FD] hover:bg-[#38BDF8] hover:text-black focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#159ac0]">
                    <ArrowRight className="h-4 w-4" aria-hidden="true" />
                  </button>
                </nav>
              )}
            </>
          )}
        </div>
      </ScrollReveal>

      <StudioModal open={Boolean(selectedReview)} onClose={() => setSelectedReviewId(null)} title={t('Review details')} variant="drawer" widthClass="max-w-[42rem]">
        {selectedReview && (
          <article className="space-y-5">
            <div className="flex flex-wrap items-start justify-between gap-4">
              <div className="flex min-w-0 items-center gap-3">
                {selectedReview.authorAvatarUrl ? <img src={selectedReview.authorAvatarUrl} alt="" className="h-12 w-12 shrink-0 rounded-full border border-[var(--line)] object-cover" /> : <span className="inline-flex h-12 w-12 shrink-0 items-center justify-center rounded-full border border-[var(--line)] bg-[var(--surface-soft)] text-sm font-semibold">{selectedReview.authorName.trim().slice(0, 2).toUpperCase()}</span>}
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-[0.12em] text-[var(--ink-muted)]">{t(services.find((service) => service.id === selectedReview.serviceId)?.serviceName ?? selectedReview.serviceId)}</p>
                  <h3 className="mt-1 break-words text-xl font-semibold text-black">{selectedReview.authorName}</h3>
                  {selectedReview.verifiedPurchase && <p className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-[#1683a2]"><BadgeCheck size={15} aria-hidden="true" />{t('Verified Customer')}</p>}
                </div>
              </div>
              <div className="text-right">
                <span className="flex items-center justify-end gap-0.5" aria-label={`${selectedReview.rating} ${t('out of 5 stars')}`}>
                  {[1, 2, 3, 4, 5].map((star) => <Star key={star} size={17} className={star <= selectedReview.rating ? 'fill-[#FFB731] text-[#FFB731]' : 'fill-[#EFEFEF] text-[#EFEFEF]'} aria-hidden="true" />)}
                </span>
                <time dateTime={selectedReview.createdAt} className="mt-1 block text-xs text-[var(--ink-subtle)]">{formatReviewDate(selectedReview.createdAt, language)}</time>
              </div>
            </div>
            <ReviewLikeButton review={selectedReview} pending={pendingLikeIds.has(selectedReview.id)} />
            <p className="whitespace-pre-wrap break-words rounded-xl border border-[var(--line)] bg-[var(--surface-soft)] p-4 text-sm leading-6 text-[var(--ink-muted)]">{selectedReview.reviewText}</p>
            {selectedReview.photoUrls.length > 0 && (
              <div>
                <h4 className="mb-3 text-sm font-semibold text-black">{t('Customer photos')}</h4>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {selectedReview.photoUrls.map((photoUrl, index) => <button key={`${selectedReview.id}-photo-${index}`} ref={index === selectedPhoto?.index ? photoTriggerRef : undefined} type="button" onClick={(event) => { photoTriggerRef.current = event.currentTarget; setSelectedPhoto({ url: photoUrl, index }); }} aria-label={`${t('Open customer review photo')} ${index + 1}`} className="cursor-zoom-in overflow-hidden rounded-xl border border-[var(--line)] bg-[var(--surface-soft)] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#159ac0]"><img src={photoUrl} alt={`${t('Review photo')} ${index + 1}`} className="aspect-square h-full w-full object-cover" loading="lazy" /></button>)}
                </div>
              </div>
            )}
          </article>
        )}
      </StudioModal>
      {selectedPhoto && typeof document !== 'undefined' && createPortal(
        <div
          role="dialog"
          aria-modal="true"
          aria-label={t('Image preview')}
          className="fixed inset-0 z-[120] flex items-center justify-center bg-black/85 p-4 backdrop-blur-sm"
          onClick={() => setSelectedPhoto(null)}
        >
          <div className="flex max-h-full w-full max-w-6xl flex-col items-center gap-3" onClick={(event) => event.stopPropagation()}>
            <div className="flex w-full justify-end">
              <button
                ref={photoViewerCloseRef}
                type="button"
                onClick={() => setSelectedPhoto(null)}
                aria-label={t('Close image preview')}
                className="inline-flex h-11 w-11 items-center justify-center rounded-full bg-white text-[#151515] shadow-lg hover:bg-[#F0FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#38BDF8]"
              >
                <X className="h-5 w-5" aria-hidden="true" />
              </button>
            </div>
            <img
              src={selectedPhoto.url}
              alt={`${t('Review photo')} ${selectedPhoto.index + 1}`}
              className="max-h-[calc(100dvh-6rem)] max-w-full rounded-xl object-contain shadow-2xl"
            />
          </div>
        </div>,
        document.body,
      )}
    </section>
  );
}
