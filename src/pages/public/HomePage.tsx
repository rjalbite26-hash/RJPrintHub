import { useEffect, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import {
  ArrowRight,
  ClipboardCheck,
  Coffee,
  FileText,
  Gift,
  Layers,
  Magnet,
  Printer,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { CtaBanner } from '../../components/CtaBanner';
import { DuotoneClockIcon } from '../../components/DuotoneIcons';
import { HomeProductCarousel } from '../../components/HomeProductCarousel';
import { ReviewSlider } from '../../components/ReviewSlider';
import { ScrollReveal } from '../../components/ScrollReveal';
import { ServiceCatalogCard } from '../../components/ServiceCatalogCard';
import { useAppStore } from '../../context/AppStoreContext';
import { useLanguage } from '../../context/LanguageContext';
import { useServiceReviews } from '../../hooks/useServiceReviews';
import './services-page.css';

const MARQUEE_ICONS = {
  lamination: Layers,
  'souvenir-making': Gift,
  'document-printing': FileText,
  'refrigerator-magnets': Magnet,
  'laser-engraving': Sparkles,
  'mug-customization': Coffee,
} as const;

const FEATURED_SERVICE_ORDER = [
  'document-printing',
  'sintra-board',
  'mug-customization',
  'custom-keychains',
];

function isShopOpenNow() {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Manila',
    hour: 'numeric',
    minute: 'numeric',
    hourCycle: 'h23',
  }).formatToParts(new Date());
  const hour = Number(parts.find((part) => part.type === 'hour')?.value ?? 0);
  return hour >= 7 && hour < 20;
}

export function HomePage() {
  const { t } = useLanguage();
  const { services, completedRequestCount, customerSession, session } = useAppStore();
  const navigate = useNavigate();
  const [shopOpen, setShopOpen] = useState(isShopOpenNow);
  const { reviews } = useServiceReviews();
  const satisfactionRate = reviews.length
    ? Math.round((reviews.reduce((total, review) => total + review.rating, 0) / (reviews.length * 5)) * 100)
    : null;
  const isSignedIn = Boolean(customerSession || session);

  useEffect(() => {
    const updateShopStatus = () => setShopOpen(isShopOpenNow());
    const intervalId = window.setInterval(updateShopStatus, 30_000);
    return () => window.clearInterval(intervalId);
  }, []);

  const reversedServices = [...services.slice(3), ...services.slice(0, 3)];
  const featuredServices = [...services].sort((first, second) => {
    const firstRank = FEATURED_SERVICE_ORDER.indexOf(first.id);
    const secondRank = FEATURED_SERVICE_ORDER.indexOf(second.id);
    return (firstRank < 0 ? Number.MAX_SAFE_INTEGER : firstRank)
      - (secondRank < 0 ? Number.MAX_SAFE_INTEGER : secondRank);
  }).slice(0, 8);

  const openServiceRequest = (serviceId: string) => {
    const service = services.find((item) => item.id === serviceId);
    if (!service) return;
    const requestState = {
      serviceId: service.id,
      draft: {
        text: `${service.serviceName}\n${service.description}\n${service.inquiryGuidance}`,
        quantity: 1,
        serviceNames: [service.serviceName],
      },
    };
    if (!customerSession) {
      navigate('/login', { state: { returnTo: '/request', returnState: requestState } });
      return;
    }
    navigate('/request', { state: requestState });
  };

  return (
    <div className="min-w-0 w-full">
      {/* Hero */}
      <section className="home-hero-section pt-7 pb-12 sm:pt-10 sm:pb-14 lg:pt-12 lg:pb-16">
        <div className="home-hero-layout mx-auto grid w-full min-w-0 max-w-[75rem] grid-cols-1 items-center gap-8 px-4 sm:px-6 lg:grid-cols-12 lg:gap-10">
          <div className="w-full min-w-0 max-w-[44rem] lg:col-span-6">
            <div
              className="mb-5 inline-flex w-fit min-w-0 max-w-full flex-wrap items-center gap-x-3 gap-y-1 rounded-full border border-[#d7e8ed] bg-white/85 px-4 py-2 text-xs text-[#536d77] shadow-[0_6px_18px_rgba(24,55,69,0.06)] sm:text-sm"
              aria-label={`Shop is ${shopOpen ? 'open' : 'closed'}. Hours: Monday to Sunday, 7 AM to 8 PM.`}
            >
              <DuotoneClockIcon className="h-4 w-4 text-[#078eaf]" aria-hidden="true" />
              <span className="font-medium text-[#54727d]">Shop hours</span>
              <span className={`font-semibold ${shopOpen ? 'text-[#15803d]' : 'text-[#b91c1c]'}`}>
                {shopOpen ? 'Open now' : 'Closed'}
              </span>
              <span className="min-w-0 break-words font-medium text-[#17242b]">Mon–Sun, 7:00 AM–8:00 PM</span>
            </div>
            <h1 className="heading-style-h1 home-hero-title printula-rise max-w-full break-words">
              {t('Your ideas, ')}<span className="home-hero-title__cyan">{t('printed')}</span>{' '}
              <span className="home-hero-title__magenta">{t('your way.')}</span>
            </h1>

            <p className="text-size-regular home-hero-copy printula-rise printula-delay-1 mt-6 w-full min-w-0 max-w-md break-words">
              {t('Lamination, souvenirs, documents, magnets, laser engraving, and mugs—submit an order request online and track updates in your account.')}
            </p>

            <div className="printula-rise printula-delay-2 mt-8 flex min-w-0 flex-wrap items-center gap-4">
              <Link id="hero-services-cta" to={isSignedIn ? '/services' : '/login'} className="btn-printula max-w-full">
                {t(isSignedIn ? 'Explore Services' : 'Get Started')}
              </Link>
              <Link to={isSignedIn ? '/requests' : '/login'} className="btn-printula-soft max-w-full">
                {t(isSignedIn ? 'View Request' : 'Log In')}
              </Link>
            </div>

            {/* Printula Hero Metrics spaced below CTA like .hero-left-content-wrapper (gap 7.5rem) */}
            <div className="printula-rise printula-delay-3 mt-10 grid w-full min-w-0 grid-cols-2 items-stretch gap-x-3 gap-y-5 sm:mt-20 sm:flex sm:w-auto sm:gap-16 lg:mt-28">
              <div className="flex min-w-0 items-stretch gap-3 sm:gap-6">
                <span className="w-[2px] shrink-0 bg-[#38BDF8]" aria-hidden="true" />
                <div className="min-w-0 py-1.5">
                  <p className="heading-style-h3 tabular-nums">{satisfactionRate === null ? '—' : `${satisfactionRate}%`}</p>
                  <p className="mt-2.5 break-words text-sm leading-5 sm:text-base sm:leading-6">{t('Satisfaction Rate')}</p>
                </div>
              </div>

              <div className="flex min-w-0 items-stretch gap-3 sm:gap-6">
                <span className="w-[2px] shrink-0 bg-[#38BDF8]" aria-hidden="true" />
                <div className="min-w-0 py-1.5">
                  <p className="heading-style-h3 tabular-nums">{completedRequestCount}</p>
                  <p className="mt-2.5 break-words text-sm leading-5 sm:text-base sm:leading-6">{t('Requests Completed')}</p>
                </div>
              </div>
            </div>
          </div>

          <div className="w-full min-w-0 lg:col-span-6">
            <HomeProductCarousel />
          </div>
        </div>
      </section>

      {/* Full-bleed light-blue 2-row opposing marquee */}
      <section aria-label="Available printing services" className="home-services-marquee-surrounding py-8 sm:py-10">
        <div className="mx-auto max-w-[75rem] px-4 sm:px-6">
          <div className="printula-marquee printula-marquee-mask space-y-5">
            {/* Row 1: left scroll */}
            <div className="printula-marquee-track">
              <div className="flex items-center gap-14 sm:gap-20 pr-14 sm:pr-20">
                {services.map((service) => {
                  const Icon = MARQUEE_ICONS[service.id as keyof typeof MARQUEE_ICONS] ?? Layers;
                  return (
                    <button
                      key={`r1a-${service.id}`}
                      type="button"
                      onClick={() => openServiceRequest(service.id)}
                      className="inline-flex items-center gap-3 whitespace-nowrap text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#334155] transition-colors hover:text-black cursor-pointer"
                    >
                      <Icon className="h-6 w-6 shrink-0 text-[#475569]" aria-hidden="true" />
                      {t(service.serviceName)}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-14 sm:gap-20 pr-14 sm:pr-20" aria-hidden="true">
                {services.map((service) => {
                  const Icon = MARQUEE_ICONS[service.id as keyof typeof MARQUEE_ICONS] ?? Layers;
                  return (
                    <span
                      key={`r1b-${service.id}`}
                      className="inline-flex items-center gap-3 whitespace-nowrap text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#334155]"
                    >
                      <Icon className="h-6 w-6 shrink-0 text-[#475569]" />
                      {t(service.serviceName)}
                    </span>
                  );
                })}
              </div>
            </div>

            {/* Row 2: reverse scroll */}
            <div className="printula-marquee-track-reverse">
              <div className="flex items-center gap-14 sm:gap-20 pr-14 sm:pr-20">
                {reversedServices.map((service) => {
                  const Icon = MARQUEE_ICONS[service.id as keyof typeof MARQUEE_ICONS] ?? Layers;
                  return (
                    <button
                      key={`r2a-${service.id}`}
                      type="button"
                      onClick={() => openServiceRequest(service.id)}
                      className="inline-flex items-center gap-3 whitespace-nowrap text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#334155] transition-colors hover:text-black cursor-pointer"
                    >
                      <Icon className="h-6 w-6 shrink-0 text-[#475569]" aria-hidden="true" />
                      {t(service.serviceName)}
                    </button>
                  );
                })}
              </div>
              <div className="flex items-center gap-14 sm:gap-20 pr-14 sm:pr-20" aria-hidden="true">
                {reversedServices.map((service) => {
                  const Icon = MARQUEE_ICONS[service.id as keyof typeof MARQUEE_ICONS] ?? Layers;
                  return (
                    <span
                      key={`r2b-${service.id}`}
                      className="inline-flex items-center gap-3 whitespace-nowrap text-xl sm:text-2xl font-semibold tracking-[-0.02em] text-[#334155]"
                    >
                      <Icon className="h-6 w-6 shrink-0 text-[#475569]" />
                      {t(service.serviceName)}
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Featured catalog services */}
      <ScrollReveal delayMs={60}>
        <section className="home-services-showcase py-14 sm:py-16 lg:py-[4.375rem]" aria-labelledby="home-what-we-print-title">
        <div className="what-we-print-container px-4 sm:px-6">
          <header className="what-we-print-header">
            <div className="what-we-print-intro">
              <p className="what-we-print-eyebrow">{t('What we print')}</p>
              <h2 id="home-what-we-print-title">{t('A good idea, in any format.')}</h2>
              <p className="what-we-print-description">
                {t('From the page to the perfect little gift, find the print that fits what you have in mind.')}
              </p>
            </div>
          </header>

          <div className="what-we-print-grid services-page__grid">
            {featuredServices.map((service, idx) => (
              <ScrollReveal key={service.id} delayMs={(idx % 4) * 45} className="what-we-print-grid__item">
                <ServiceCatalogCard service={service} imageSource="request-options" />
              </ScrollReveal>
            ))}
          </div>
          <div className="home-services-showcase__more-wrap">
            <Link to="/services" className="home-services-showcase__more">
              {t('More Services')}
              <ArrowRight size={17} aria-hidden="true" />
            </Link>
          </div>
        </div>
        </section>
      </ScrollReveal>

      {/* Simple 3-Step Order Request Process */}
      <ScrollReveal delayMs={80}>
        <section className="py-14 sm:py-16 lg:py-[4.375rem]">
        <div className="mx-auto grid max-w-[75rem] gap-10 px-4 sm:px-6 lg:grid-cols-12 lg:items-start lg:gap-12">
          <div className="lg:col-span-4">
            <h2 className="heading-style-h2">
              {t('How order requests work')}
            </h2>
            <p className="text-size-regular mt-4">
              {t('Choose a service, add your order details, and submit your request. Our team reviews it and updates you before production begins.')}
            </p>
            <div className="mt-6">
              <Link to="/services" className="btn-printula">{t('Browse Services')}</Link>
            </div>
          </div>

          <div className="grid gap-5 sm:grid-cols-3 lg:col-span-8">
            <ScrollReveal delayMs={0} className="h-full">
              <div className="h-full rounded-xl border border-[var(--line)] bg-[var(--surface-soft)] p-6">
                <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#FFE73D] text-black">
                  <ShoppingBag className="h-6 w-6" aria-hidden="true" />
                </span>
                <h3 className="heading-style-h5 mt-8">{t('Choose a service')}</h3>
                <p className="text-size-small mt-2">
                  {t('Browse the catalog and select the size, quantity, finish, and other options for your order.')}
                </p>
              </div>
            </ScrollReveal>

            <ScrollReveal delayMs={70} className="h-full">
              <div className="h-full rounded-xl border border-[var(--line)] bg-[var(--surface-soft)] p-6">
                <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#8BF2FF] text-black">
                  <ClipboardCheck className="h-6 w-6" aria-hidden="true" />
                </span>
                <h3 className="heading-style-h5 mt-8">{t('Submit your request')}</h3>
                <p className="text-size-small mt-2">
                  {t('Add your order details and upload artwork or files when needed, then send your order request.')}
                </p>
              </div>
            </ScrollReveal>

            <ScrollReveal delayMs={140} className="h-full">
              <div className="h-full rounded-xl border border-[var(--line)] bg-[var(--surface-soft)] p-6">
                <span className="inline-flex h-14 w-14 items-center justify-center rounded-full bg-[#E0F2FE] text-black">
                  <Printer className="h-6 w-6" aria-hidden="true" />
                </span>
                <h3 className="heading-style-h5 mt-8">{t('Track and fulfill')}</h3>
                <p className="text-size-small mt-2">
                  {t('Check your request status and updates in View Request. We’ll confirm the details before pickup or delivery.')}
                </p>
              </div>
            </ScrollReveal>
          </div>
        </div>
        </section>
      </ScrollReveal>

      <ReviewSlider variant="homepage" />
      <ScrollReveal delayMs={60}>
        <CtaBanner />
      </ScrollReveal>
    </div>
  );
}
