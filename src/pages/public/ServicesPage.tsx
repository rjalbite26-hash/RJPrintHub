import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, ChevronDown, Search, X } from 'lucide-react';
import { DuotoneHeartIcon } from '../../components/DuotoneIcons';
import { FilterTabs, type FilterTabItem } from '../../components/FilterTabs';
import { ScrollReveal } from '../../components/ScrollReveal';
import { ServiceCatalogCard } from '../../components/ServiceCatalogCard';
import { ReviewSlider } from '../../components/ReviewSlider';
import { useAppStore } from '../../context/AppStoreContext';
import { useLanguage } from '../../context/LanguageContext';
import type { ServiceCategory } from '../../types/domain';
import './services-page.css';

type ServiceFilter = 'all' | 'favorites';
type CategoryFilter = ServiceCategory | 'all';

const FIRST_ROW_ORDER = [
  'document-printing',
  'sintra-board',
  'mug-customization',
  'custom-keychains',
];

export function ServicesPage() {
  const { t } = useLanguage();
  const { services, favoriteServiceIds } = useAppStore();
  const [filter, setFilter] = useState<ServiceFilter>('all');
  const [categoryFilter, setCategoryFilter] = useState<CategoryFilter>('all');
  const [categoryMenuOpen, setCategoryMenuOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const mobileCategoryMenuRef = useRef<HTMLDivElement>(null);
  const mobileCategoryTriggerRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!categoryMenuOpen) return;

    const closeOnOutsidePointer = (event: PointerEvent) => {
      if (event.target instanceof Node && !mobileCategoryMenuRef.current?.contains(event.target)) {
        setCategoryMenuOpen(false);
      }
    };
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setCategoryMenuOpen(false);
      mobileCategoryTriggerRef.current?.focus();
    };

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [categoryMenuOpen]);

  const orderedServices = useMemo(() => {
    const ranks = new Map(FIRST_ROW_ORDER.map((serviceId, index) => [serviceId, index]));
    return [...services].sort((first, second) =>
      (ranks.get(first.id) ?? Number.MAX_SAFE_INTEGER) - (ranks.get(second.id) ?? Number.MAX_SAFE_INTEGER),
    );
  }, [services]);

  const categories = useMemo(() => {
    const byId = new Map<ServiceCategory, string>();
    orderedServices.forEach((service) => {
      if (!byId.has(service.category)) byId.set(service.category, service.categoryLabel);
    });
    return [...byId.entries()].map(([id, label]) => ({ id, label }));
  }, [orderedServices]);

  const categoryTabs = useMemo<FilterTabItem<CategoryFilter>[]>(() => [
    { id: 'all', label: 'All' },
    ...categories,
  ], [categories]);

  const visibleServices = useMemo(() => {
    const query = searchQuery.trim().toLocaleLowerCase();
    return orderedServices.filter((service) => {
      if (filter === 'favorites' && !favoriteServiceIds.includes(service.id)) return false;
      if (categoryFilter !== 'all' && service.category !== categoryFilter) return false;
      if (!query) return true;
      const searchable = [
        service.serviceName,
        service.categoryLabel,
        service.description,
        service.sizeNote,
        service.pricePhp,
        t(service.serviceName),
        t(service.categoryLabel),
      ].filter(Boolean).join(' ').toLocaleLowerCase();
      return searchable.includes(query);
    });
  }, [categoryFilter, favoriteServiceIds, filter, orderedServices, searchQuery, t]);

  const physicalServices = visibleServices.filter((service) => service.category === 'physical-services');
  const otherServices = visibleServices.filter((service) => service.category !== 'physical-services');
  const renderServiceGrid = (items: typeof visibleServices) => (
    <div className="services-page__grid grid min-w-0 grid-cols-2 gap-4 sm:gap-6 lg:grid-cols-3 xl:grid-cols-4">
      {items.map((service, index) => (
        <ScrollReveal key={service.id} delayMs={(index % 3) * 50} className="h-full min-w-0">
          <ServiceCatalogCard service={service} imageSource="request-options" />
        </ScrollReveal>
      ))}
    </div>
  );

  return (
    <main className="py-8 pb-24 sm:py-16 sm:pb-16 lg:py-[4.375rem]">
      <section aria-labelledby="what-we-print-title">
        <div className="mx-auto max-w-[90rem] px-4 sm:px-6">
          <header className="mx-auto max-w-xl text-center">
            <h1 id="what-we-print-title" className="heading-style-h1">
              {t('A good idea, in any format.')}
            </h1>
            <p className="text-size-regular mt-4">
              {t('From the page to the perfect little gift, find the print that fits what you have in mind.')}
            </p>
          </header>

          <div className="mt-8 flex flex-col items-center gap-4">
            <FilterTabs
              tabs={categoryTabs}
              active={categoryFilter}
              onChange={setCategoryFilter}
              ariaLabel={t('Service categories')}
              className="hidden justify-center sm:flex"
            />
            <div className="relative w-full max-w-md sm:hidden" ref={mobileCategoryMenuRef}>
              <button
                ref={mobileCategoryTriggerRef}
                type="button"
                onClick={() => setCategoryMenuOpen((open) => !open)}
                aria-label={`${t('Service categories')}: ${t(categoryTabs.find((tab) => tab.id === categoryFilter)?.label ?? 'All')}`}
                aria-expanded={categoryMenuOpen}
                aria-controls="mobile-service-category-options"
                className="flex min-h-11 w-full items-center justify-between rounded-xl border border-[var(--line)] bg-white px-4 py-2 text-sm font-medium text-black shadow-sm transition-colors hover:border-[#BAE6FD] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf]"
              >
                <span>{t(categoryTabs.find((tab) => tab.id === categoryFilter)?.label ?? 'All')}</span>
                <ChevronDown size={16} aria-hidden="true" className={`transition-transform ${categoryMenuOpen ? 'rotate-180' : ''}`} />
              </button>
              {categoryMenuOpen && (
                <div
                  id="mobile-service-category-options"
                  role="group"
                  aria-label={t('Service categories')}
                  className="absolute left-0 right-0 top-full z-30 mt-2 max-h-64 overflow-y-auto rounded-xl border border-[var(--line)] bg-white p-1.5 shadow-[0_12px_28px_rgba(21,21,21,0.14)]"
                >
                  {categoryTabs.map((tab) => {
                    const selected = categoryFilter === tab.id;
                    return (
                      <button
                        key={tab.id}
                        type="button"
                        aria-pressed={selected}
                        onClick={() => {
                          setCategoryFilter(tab.id);
                          setCategoryMenuOpen(false);
                          mobileCategoryTriggerRef.current?.focus();
                        }}
                        className={`flex min-h-10 w-full items-center justify-between rounded-lg px-3 py-2 text-left text-sm transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#0799bf] ${selected ? 'bg-[#E8F8FC] font-semibold text-[#087fa1]' : 'text-[var(--ink-muted)] hover:bg-[var(--surface-soft)] hover:text-black'}`}
                      >
                        <span>{t(tab.label)}</span>
                        {selected && <Check size={16} aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="what-we-print-finder">
              <label className="what-we-print-search max-w-md">
                <Search size={18} aria-hidden="true" />
                <span className="sr-only">{t('Search services')}</span>
                <input
                  type="search"
                  value={searchQuery}
                  onChange={(event) => setSearchQuery(event.target.value)}
                  placeholder={t('Search by service, size, or product')}
                  autoComplete="off"
                />
                {searchQuery && (
                  <button
                    type="button"
                    onClick={() => setSearchQuery('')}
                    aria-label={t('Clear search')}
                    title={t('Clear search')}
                  >
                    <X size={18} aria-hidden="true" />
                  </button>
                )}
              </label>

              <div className="what-we-print-filters" role="group" aria-label={t('Filter services')}>
                <button
                  type="button"
                  className={filter === 'all' ? 'is-selected' : ''}
                  onClick={() => setFilter('all')}
                  aria-label={t('All services')}
                  aria-pressed={filter === 'all'}
                >
                  <span className="what-we-print-filter-desktop-label" aria-hidden="true">{t('All services')}</span>
                  <span className="what-we-print-filter-mobile-label" aria-hidden="true">{t('All')}</span>
                </button>
                <button
                  type="button"
                  className={filter === 'favorites' ? 'is-selected' : ''}
                  onClick={() => setFilter('favorites')}
                  aria-label={`${t('Favorites')}: ${favoriteServiceIds.length}`}
                  aria-pressed={filter === 'favorites'}
                >
                  <DuotoneHeartIcon className="h-4 w-4" aria-hidden="true" />
                  <span className="what-we-print-filter-favorites-label" aria-hidden="true">{t('Favorites')}</span>
                  <span className="what-we-print-favorites-count" aria-hidden="true">{favoriteServiceIds.length}</span>
                </button>
              </div>
            </div>
          </div>

          <p className="mt-6 text-sm text-[var(--ink-muted)]" aria-live="polite">
            {t('Showing')} <strong>{visibleServices.length}</strong> {t(visibleServices.length === 1 ? 'service' : 'services')}
          </p>

          {visibleServices.length === 0 ? (
            <div className="what-we-print-empty mt-8" role="status">
              <span className="what-we-print-empty__icon"><DuotoneHeartIcon className="h-5 w-5" aria-hidden="true" /></span>
              <h2>{t(filter === 'favorites' && favoriteServiceIds.length === 0 ? 'No favorites saved yet' : 'No services found')}</h2>
              <p>{t(filter === 'favorites' && favoriteServiceIds.length === 0 ? 'Tap the heart on any service card to keep it here for later.' : 'Try a different search or category.')}</p>
              <button
                type="button"
                onClick={() => { setFilter('all'); setCategoryFilter('all'); setSearchQuery(''); }}
              >
                {t('Clear filters')}
              </button>
            </div>
          ) : (
            <div className="mt-8 space-y-14">
              {otherServices.length > 0 && renderServiceGrid(otherServices)}
              {physicalServices.length > 0 && (
                <section className="border-t border-[#DCE8ED] pt-10" aria-labelledby="physical-services-title">
                  <header className="mb-6 max-w-2xl">
                    <h2 id="physical-services-title" className="text-2xl font-bold tracking-tight text-[#17242b] sm:text-3xl">
                      {t('Physical service')}
                    </h2>
                    <p className="mt-2 text-sm leading-6 text-[#687b84]">
                      {t('These services are available in person at the shop. Prices are shown on each card.')}
                    </p>
                  </header>
                  {renderServiceGrid(physicalServices)}
                </section>
              )}
            </div>
          )}
        </div>
      </section>
      <ReviewSlider variant="homepage" />
    </main>
  );
}
