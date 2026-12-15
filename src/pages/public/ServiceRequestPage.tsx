import { useEffect, useMemo, useState } from 'react';
import { ArrowLeft, PackageCheck } from 'lucide-react';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router-dom';
import { InquiryForm } from '../../components/InquiryForm';
import { ServiceReviewsSection } from '../../components/ServiceReviewsSection';
import { MagnetStyleImagePreview } from '../../components/MagnetStyleArtwork';
import { KEYCHAIN_SIZE_OPTIONS } from '../../data/keychainSizeOptions';
import { getLaserEngravingItem, LASER_ENGRAVING_ITEMS } from '../../data/laserEngravingItems';
import { getServiceImageOptions } from '../../data/serviceImageOptions';
import { getServiceOrderFields } from '../../data/serviceOrderFields';
import { InquiryConfirmationDialog } from './InquiryConfirmationPage';
import { useAppStore } from '../../context/AppStoreContext';
import { useLanguage } from '../../context/LanguageContext';
import type { ChatDraftPayload } from '../../types/domain';
import type { Inquiry } from '../../types/domain';
import { getSintraBoardSizeImage, SINTRA_BOARD_SIZE_ITEMS } from '../../data/sintraBoardSizeOptions';
import './service-request-page.css';

interface RequestPageState {
  serviceId?: string;
  draft?: ChatDraftPayload;
}

export function ServiceRequestPage() {
  const { t } = useLanguage();
  const location = useLocation();
  const navigate = useNavigate();
  const { serviceSlug } = useParams<{ serviceSlug?: string }>();
  const { services, customerSession } = useAppStore();
  const state = location.state as RequestPageState | null;
  const routeService = services.find((item) => item.id === state?.serviceId)
    ?? services.find((item) => item.slug === serviceSlug);
  const [shareNotice, setShareNotice] = useState('');
  const [mugPackaging, setMugPackaging] = useState<string>('no-box');
  const [keychainSize, setKeychainSize] = useState<string>(KEYCHAIN_SIZE_OPTIONS[0].value);
  const [laserEngravingItem, setLaserEngravingItem] = useState<string>(LASER_ENGRAVING_ITEMS[0].value);
  const [selectedMagnetStyle, setSelectedMagnetStyle] = useState(() => routeService
    ? (getServiceOrderFields(routeService).find((field) => field.key === 'magnetStyle')?.defaultValue ?? '')
    : '');
  const [selectedCalendarTemplateId, setSelectedCalendarTemplateId] = useState(() => routeService?.calendarTemplates?.find((template) => template.isActive)?.id ?? '');
  const [selectedSintraBoardSize, setSelectedSintraBoardSize] = useState<string>(SINTRA_BOARD_SIZE_ITEMS[0].value);
  const [submittedInquiry, setSubmittedInquiry] = useState<Inquiry | null>(null);
  const [selectedServiceId, setSelectedServiceId] = useState(routeService?.id ?? '');
  const service = services.find((item) => item.id === selectedServiceId) ?? routeService;
  const isMugOrder = service?.id === 'mug-customization';
  const isSintraBoardOrder = service?.id === 'sintra-board';
  const isKeychainOrder = service?.id === 'custom-keychains';
  const isLaserEngravingOrder = service?.id === 'laser-engraving';
  const isCalendarOrder = service?.id === 'a4-calendar';
  const isMagnetOrder = service?.id === 'refrigerator-magnets';
  const magnetStyleField = useMemo(() => getServiceOrderFields(service).find((field) => field.key === 'magnetStyle'), [service]);
  const magnetStyleOptions = magnetStyleField?.options ?? [];
  const magnetImageOptions = getServiceImageOptions(service, 'magnetStyle');
  const selectedMagnetImageOption = magnetImageOptions.find((option) => option.label === selectedMagnetStyle) ?? magnetImageOptions[0];
  const mugImageOptions = getServiceImageOptions(service, 'mugPackaging');
  const selectedMugOption = mugImageOptions.find((option) => option.id === mugPackaging || option.label === mugPackaging) ?? mugImageOptions[0];
  const keychainImageOptions = getServiceImageOptions(service, 'keychainDimensions');
  const selectedKeychainOption = keychainImageOptions.find((option) => option.label === keychainSize) ?? keychainImageOptions[0];
  const engravingImageOptions = getServiceImageOptions(service, 'engravingItem');
  const selectedEngravingOption = engravingImageOptions.find((option) => option.label === laserEngravingItem) ?? engravingImageOptions[0];
  const boardImageOptions = getServiceImageOptions(service, 'boardSize');
  const selectedBoardOption = boardImageOptions.find((option) => option.label === selectedSintraBoardSize) ?? boardImageOptions[0];
  const magnetStyleIndex = Math.max(0, magnetStyleOptions.indexOf(selectedMagnetStyle));
  const activeCalendarTemplates = useMemo(() => service?.calendarTemplates?.filter((template) => template.isActive) ?? [], [service?.calendarTemplates]);
  const selectedCalendarTemplate = activeCalendarTemplates.find((template) => template.id === selectedCalendarTemplateId)
    ?? activeCalendarTemplates[0];
  const sintraBoardSizeField = isSintraBoardOrder
    ? getServiceOrderFields(service).find((field) => field.key === 'boardSize')
    : undefined;
  const sintraBoardSizeOptions = sintraBoardSizeField?.options ?? [];
  const defaultSintraBoardSize = sintraBoardSizeField?.defaultValue ?? sintraBoardSizeOptions[0] ?? SINTRA_BOARD_SIZE_ITEMS[0].value;
  const draft = state?.draft ?? (routeService ? {
    text: `${routeService.serviceName}\n${routeService.description}\n${routeService.inquiryGuidance}`,
    quantity: 1,
    serviceNames: [routeService.serviceName],
  } : undefined);
  const defaultDraftText = routeService
    ? `${routeService.serviceName}\n${routeService.description}\n${routeService.inquiryGuidance}`
    : '';
  const initialMessage = draft && draft.text.trim() !== defaultDraftText.trim() ? draft.text : '';
  useEffect(() => {
    setSelectedServiceId(routeService?.id ?? '');
  }, [location.key, routeService?.id]);

  useEffect(() => {
    setMugPackaging(mugImageOptions[0]?.id ?? 'no-box');
  }, [location.key, service?.id]);

  useEffect(() => {
    setKeychainSize(keychainImageOptions[0]?.label ?? KEYCHAIN_SIZE_OPTIONS[0].value);
  }, [location.key, service?.id]);

  useEffect(() => {
    setLaserEngravingItem(engravingImageOptions[0]?.label ?? LASER_ENGRAVING_ITEMS[0].value);
  }, [location.key, service?.id]);

  useEffect(() => {
    setSelectedSintraBoardSize(isSintraBoardOrder ? defaultSintraBoardSize : 'A4');
  }, [isSintraBoardOrder, defaultSintraBoardSize, location.key]);

  useEffect(() => {
    if (!isCalendarOrder) {
      setSelectedCalendarTemplateId('');
      return;
    }
    if (!activeCalendarTemplates.some((template) => template.id === selectedCalendarTemplateId)) {
      setSelectedCalendarTemplateId(activeCalendarTemplates[0]?.id ?? '');
    }
  }, [isCalendarOrder, activeCalendarTemplates, selectedCalendarTemplateId, location.key]);

  useEffect(() => {
    if (!isMagnetOrder) {
      setSelectedMagnetStyle('');
      return;
    }
    if (!magnetStyleOptions.includes(selectedMagnetStyle)) {
      setSelectedMagnetStyle(magnetStyleOptions[0] ?? '');
    }
  }, [isMagnetOrder, magnetStyleOptions, selectedMagnetStyle, location.key]);

  if (!service || !draft || service.category === 'physical-services') return <Navigate to="/services" replace />;

  const productTitle = service.serviceName;
  const activeOptionPrice = isMugOrder ? selectedMugOption?.pricePhp
    : isKeychainOrder ? selectedKeychainOption?.pricePhp
      : isLaserEngravingOrder ? selectedEngravingOption?.pricePhp
        : isSintraBoardOrder ? selectedBoardOption?.pricePhp
          : isCalendarOrder ? selectedCalendarTemplate?.pricePhp
            : isMagnetOrder ? selectedMagnetImageOption?.pricePhp
            : undefined;
  const priceGuide = activeOptionPrice !== undefined
    ? `₱${activeOptionPrice} ${isMugOrder ? 'per mug' : 'per item'}`
    : service.id === 'document-printing' ? '₱5–₱10 per page' : service.pricePhp;
  const customPreviewImage = service.id === routeService?.id ? draft.imageDataUrl : '';
  const serviceImage = customPreviewImage
    ? customPreviewImage
    : isMugOrder
      ? selectedMugOption?.imageSrc ?? service.imageSrc ?? ''
      : isKeychainOrder
        ? selectedKeychainOption?.imageSrc ?? service.imageSrc ?? ''
      : isLaserEngravingOrder
        ? selectedEngravingOption?.imageSrc ?? getLaserEngravingItem(laserEngravingItem, service?.engravingItemImages).image
      : isSintraBoardOrder
        ? selectedBoardOption?.imageSrc ?? getSintraBoardSizeImage(selectedSintraBoardSize, service?.sintraBoardSizeImages, service?.imageSrc || '/services/sintra-board.jpg')
      : isMagnetOrder
        ? selectedMagnetImageOption?.imageSrc ?? service.imageSrc ?? ''
      : isCalendarOrder
        ? selectedCalendarTemplate?.imageSrc || service.imageSrc || ''
      : service.imageSrc || '';
  const shareUrl = `${window.location.origin}/services/${service.slug}`;

  const copyShareLink = async () => {
    try {
      await navigator.clipboard.writeText(shareUrl);
      setShareNotice(t('Link copied.'));
    } catch {
      setShareNotice(t('Could not copy link. Please copy the address manually.'));
    }
  };

  const shareWithDeviceApps = async (appName: 'Messenger' | 'Instagram') => {
    try {
      if (navigator.share) {
        await navigator.share({ title: productTitle, url: shareUrl });
        setShareNotice('');
        return;
      }

      await navigator.clipboard.writeText(shareUrl);
      setShareNotice(t(appName === 'Messenger'
        ? 'Link copied. Open Messenger and paste it.'
        : 'Link copied. Open Instagram and paste it.'));
    } catch (error) {
      if (error instanceof DOMException && error.name === 'AbortError') return;
      setShareNotice(t('Could not share the link. Please copy it and try again.'));
    }
  };

  const shareOnFacebook = () => {
    const facebookShareUrl = `https://www.facebook.com/sharer/sharer.php?u=${encodeURIComponent(shareUrl)}`;
    window.open(facebookShareUrl, '_blank', 'noopener,noreferrer');
  };

  return (
    <>
    <main className="mx-auto w-full max-w-[100rem] flex-1 bg-[#f5f5f5] px-3 py-5 sm:px-6 sm:py-8">
      <Link
        to="/services"
        className="mb-4 inline-flex min-h-11 items-center gap-2 rounded-lg px-2 text-sm font-semibold text-[#52707b] transition-colors hover:text-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-[#0799bf]"
      >
        <ArrowLeft size={16} aria-hidden="true" />
        {t('Back to services')}
      </Link>

      <div className="service-request-article grid min-w-0 grid-cols-1 gap-4 lg:gap-4">
        <section aria-label={t('Product preview')} className="service-request-preview-panel min-w-0 rounded-md border border-[#e6e6e6] bg-white p-3 shadow-[0_8px_28px_rgba(0,0,0,0.06)] sm:p-5 lg:p-6">
          <div className="service-request-preview-frame flex aspect-square max-h-[38rem] items-center justify-center overflow-hidden rounded-sm border border-[#eeeeee] bg-[#fafafa]">
            {isSintraBoardOrder ? (
              <img
                src={serviceImage}
                alt={`${productTitle}, ${t(selectedSintraBoardSize)} board preview`}
                className="h-full w-full object-contain"
              />
            ) : isKeychainOrder ? (
              <div className="flex h-full w-full items-center justify-center bg-[linear-gradient(145deg,#f8fbfc,#edf4f6)] p-3 sm:p-5">
                <div className="flex h-full max-h-[92%] w-full items-center justify-center overflow-hidden rounded-lg border-[7px] border-white bg-white shadow-[0_16px_34px_rgba(34,61,72,0.22)] sm:border-[9px]">
                  <img src={serviceImage} alt={`${productTitle}, ${keychainSize} keychain preview`} className="h-full w-full object-contain" />
                </div>
              </div>
            ) : isLaserEngravingOrder ? (
              <div className="flex h-full w-full items-center justify-center bg-[linear-gradient(145deg,#f8fbfc,#edf4f6)] p-3 sm:p-5">
                <div className="flex h-full max-h-[92%] w-full items-center justify-center overflow-hidden rounded-lg border-[7px] border-white bg-white shadow-[0_16px_34px_rgba(34,61,72,0.22)] sm:border-[9px]">
                  <img src={serviceImage} alt={`${t(laserEngravingItem)} ${t('preview')}`} className="h-full w-full object-contain" />
                </div>
              </div>
            ) : isMagnetOrder && !customPreviewImage ? (
              <MagnetStyleImagePreview styleName={selectedMagnetStyle || magnetStyleOptions[0] || 'Magnet'} variantIndex={magnetStyleIndex} imageSrc={selectedMagnetImageOption?.imageSrc} defaultImageSrc={selectedMagnetImageOption?.defaultImageSrc} className="p-5 sm:p-8" />
            ) : isCalendarOrder ? (
              <img
                src={serviceImage}
                alt={selectedCalendarTemplate ? `${productTitle}, ${selectedCalendarTemplate.name} template preview` : `${productTitle} preview`}
                className="h-full w-full object-contain"
              />
            ) : (
              <img
                src={serviceImage}
                alt={isMugOrder ? `${productTitle} — ${t(selectedMugOption?.label ?? '')}` : `${productTitle} ${t('preview')}`}
                className="h-full w-full object-contain"
              />
            )}
          </div>
          {isMugOrder ? (
            <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label={t('Mug packaging images')}>
              {mugImageOptions.map((option) => {
                const isSelected = selectedMugOption?.id === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${t('View')} ${t(option.label)} ${t('mug image')}`}
                    onClick={() => setMugPackaging(option.id)}
                    className={`w-24 rounded-lg border p-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${isSelected ? 'border-[#0799bf] bg-[#eaf8fc]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9]'}`}
                  >
                    <span className="flex h-[4.25rem] w-full items-center justify-center overflow-hidden rounded-md bg-white">
                      <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full w-full object-contain" />
                    </span>
                    <span className="mt-1.5 block text-xs font-semibold text-[#303030]">{t(option.label)}</span>
                    <span className="mt-0.5 block text-[10px] text-[#68747a]">₱{option.pricePhp} {t('per mug')}</span>
                  </button>
                );
              })}
            </div>
          ) : isSintraBoardOrder ? (
            <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label={t('Board size images')}>
              {boardImageOptions.map((option) => {
                const isSelected = selectedBoardOption?.label === option.label;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${t('View')} ${t(option.label)} ${t('image')}`}
                    onClick={() => setSelectedSintraBoardSize(option.label)}
                    className={`w-24 rounded-lg border p-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${isSelected ? 'border-[#0799bf] bg-[#eaf8fc]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9]'}`}
                  >
                    <span className="flex h-[4.25rem] w-full items-center justify-center overflow-hidden rounded-md bg-white">
                      <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full w-full object-contain" />
                    </span>
                    <span className="mt-1.5 block text-xs font-semibold text-[#303030]">{t(option.label)}</span>
                    <span className="mt-0.5 block text-[10px] text-[#68747a]">₱{option.pricePhp} {t('per item')}</span>
                  </button>
                );
              })}
            </div>
          ) : isKeychainOrder ? (
            <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label={t('Keychain size images')}>
              {keychainImageOptions.map((option) => {
                const isSelected = selectedKeychainOption?.id === option.id;
                return (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${t('View')} ${option.label} ${t('keychain image')}`}
                    onClick={() => setKeychainSize(option.label)}
                    className={`w-24 rounded-lg border p-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${isSelected ? 'border-[#0799bf] bg-[#eaf8fc]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9]'}`}
                  >
                    <span className="flex h-[4.25rem] w-full items-center justify-center overflow-hidden rounded-md bg-white">
                      <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full w-full object-contain" />
                    </span>
                    <span className="mt-1.5 block text-xs font-semibold text-[#303030]">{option.label}</span>
                    <span className="mt-0.5 block text-[10px] text-[#68747a]">₱{option.pricePhp}</span>
                  </button>
                );
              })}
            </div>
          ) : isLaserEngravingOrder ? (
            <div className="mt-3 flex flex-wrap gap-3" role="group" aria-label={t('Engraving item images')}>
              {engravingImageOptions.map((item) => {
                const isSelected = selectedEngravingOption?.id === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    aria-pressed={isSelected}
                    aria-label={`${t('View')} ${t(item.label)} ${t('image')}`}
                    onClick={() => setLaserEngravingItem(item.label)}
                    className={`w-24 rounded-lg border p-1.5 text-left transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${isSelected ? 'border-[#0799bf] bg-[#eaf8fc]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9]'}`}
                  >
                    <span className="flex h-[4.25rem] w-full items-center justify-center overflow-hidden rounded-md bg-white">
                      <img src={item.imageSrc} alt="" aria-hidden="true" className="h-full w-full object-contain" />
                    </span>
                    <span className="mt-1.5 block text-xs font-semibold leading-tight text-[#303030]">{t(item.label)}</span>
                    <span className="mt-0.5 block text-[10px] text-[#68747a]">₱{item.pricePhp}</span>
                  </button>
                );
              })}
            </div>
          ) : isMagnetOrder ? (
            <div className="mt-3 flex items-center gap-3">
              <span className="h-16 w-16 overflow-hidden rounded-sm border-2 border-[#0799bf] bg-[#fafafa] p-1">
                <MagnetStyleImagePreview styleName={selectedMagnetStyle || magnetStyleOptions[0] || 'Magnet'} variantIndex={magnetStyleIndex} imageSrc={selectedMagnetImageOption?.imageSrc} defaultImageSrc={selectedMagnetImageOption?.defaultImageSrc} />
              </span>
              <div>
                <p className="text-sm font-semibold text-[#303030]">{selectedMagnetStyle || magnetStyleOptions[0] || t('Magnet style')}</p>
                <p className="mt-0.5 text-xs text-[#777777]">{t('Preview updates with your selected magnet style.')}</p>
              </div>
            </div>
          ) : !isSintraBoardOrder ? (
            <div className="mt-3 flex items-center gap-3">
              <div className="h-16 w-16 overflow-hidden rounded-sm border-2 border-[#0799bf] bg-[#fafafa] p-1">
                <img src={serviceImage} alt="" aria-hidden="true" className="h-full w-full object-contain" />
              </div>
              <div>
                <p className="text-sm font-semibold text-[#303030]">{t('Service image')}</p>
                <p className="mt-0.5 text-xs text-[#777777]">{t('Your 3D preview is included with the request.')}</p>
              </div>
            </div>
          ) : null}
        </section>

        <section className="service-request-details min-w-0 rounded-md border border-[#e6e6e6] bg-white p-3 shadow-[0_8px_28px_rgba(0,0,0,0.06)] sm:p-5 lg:p-6" aria-label={t('Service request details')}>
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="text-xs font-medium text-[#788991]">{t(service.categoryLabel)}</p>
              <h1 className="mt-2 text-2xl font-semibold leading-tight text-[#222222] sm:text-[1.75rem]">{t(productTitle)}</h1>
            </div>
            <div className="flex shrink-0 flex-col items-end">
              <div className="flex items-center gap-2 text-sm text-[#222222]">
                <span>{t('Share:')}</span>
                <button
                  type="button"
                  onClick={() => void copyShareLink()}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0084ff]"
                  aria-label={t('Copy link')}
                  title={t('Copy link')}
                >
                  <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
                    <circle cx="16" cy="16" r="16" fill="#0084ff" />
                    <path d="M17.5 11h3a2 2 0 0 1 2 2v7a2 2 0 0 1-2 2h-7a2 2 0 0 1-2-2v-1" fill="none" stroke="#ffffff" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" />
                    <rect x="9.5" y="9" width="9" height="11" rx="1.5" fill="none" stroke="#ffffff" strokeWidth="2" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={shareOnFacebook}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1877F2]"
                  aria-label={t('Share to Facebook')}
                  title={t('Share to Facebook')}
                >
                  <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
                    <circle cx="16" cy="16" r="16" fill="#1877F2" />
                    <path d="M18 27V17.2h3.3l.5-3.8H18v-2.4c0-1.1.3-1.9 1.9-1.9H22V5.7c-.4-.1-1.7-.2-3.2-.2-3.2 0-5.4 1.9-5.4 5.5v2.4h-3.6v3.8h3.6V27H18Z" fill="#fff" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => void shareWithDeviceApps('Messenger')}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0084FF]"
                  aria-label={t('Share to Messenger')}
                  title={t('Share to Messenger')}
                >
                  <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
                    <circle cx="16" cy="16" r="16" fill="#0866FF" />
                    <path d="M16 5.5c-6.2 0-11.2 4.5-11.2 10.1 0 3.1 1.6 5.8 4.1 7.6v3.3l3.8-2.1c1 .3 2.1.4 3.3.4 6.2 0 11.2-4.5 11.2-10.1S22.2 5.5 16 5.5Z" fill="#fff" />
                    <path d="m9.8 18.4 5.1-5.4 3 2.4 4.3-2.4-5.1 5.4-3-2.4-4.3 2.4Z" fill="#0866FF" />
                  </svg>
                </button>
                <button
                  type="button"
                  onClick={() => void shareWithDeviceApps('Instagram')}
                  className="inline-flex h-9 w-9 items-center justify-center rounded-full transition-transform hover:scale-110 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#C13584]"
                  aria-label={t('Share to Instagram')}
                  title={t('Share to Instagram')}
                >
                  <svg viewBox="0 0 32 32" className="h-7 w-7" aria-hidden="true">
                    <defs>
                      <linearGradient id="instagram-share-gradient" x1="4" y1="28" x2="28" y2="4" gradientUnits="userSpaceOnUse">
                        <stop stopColor="#FFB900" />
                        <stop offset=".45" stopColor="#F04F50" />
                        <stop offset="1" stopColor="#9B36B7" />
                      </linearGradient>
                    </defs>
                    <rect x="3" y="3" width="26" height="26" rx="8" fill="url(#instagram-share-gradient)" />
                    <rect x="8.2" y="8.2" width="15.6" height="15.6" rx="4.8" fill="none" stroke="#fff" strokeWidth="2" />
                    <circle cx="16" cy="16" r="3.7" fill="none" stroke="#fff" strokeWidth="2" />
                    <circle cx="21.2" cy="10.9" r="1.2" fill="#fff" />
                  </svg>
                </button>
              </div>
              {shareNotice && <p className="mt-1 max-w-48 text-right text-xs text-[#52707b]" role="status">{shareNotice}</p>}
            </div>
          </div>
          <div className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-[#eeeeee] pb-4 text-sm text-[#52707b]">
            <span className="font-semibold text-[#1285a3]">{t('Custom order request')}</span>
            <span className="hidden h-4 border-l border-[#dddddd] sm:block" aria-hidden="true" />
            <span>{t('Details confirmed directly with the shop')}</span>
          </div>

          <div className="mt-4">
            <p className="text-sm leading-6 text-[#687b84]">{t(service.description)}</p>
            {service.sizeNote && <p className="mt-2 text-xs font-medium leading-5 text-[#52707b]">{t(service.sizeNote)}</p>}
          </div>

          <div className="mt-4 bg-[#fafafa] px-4 py-4 sm:px-5">
            <span className="text-sm text-[#777777]">{t('Price guide')}</span>
            <p className="mt-1 text-2xl font-semibold text-[#087fa1]">{priceGuide}</p>
          </div>

          <div className="mt-6 border-t border-[#eeeeee] pt-5">
            <div className="mb-4 flex items-center gap-2 text-sm font-semibold text-[#303030]">
              <PackageCheck size={18} className="text-[#1683a2]" aria-hidden="true" />
              <h2>{t('Your request details')}</h2>
            </div>
            <InquiryForm
              key={location.key}
              initialServiceId={routeService?.id ?? service.id}
              initialMessage={initialMessage}
              initialQuantity={draft.quantity ?? 1}
              initialImageDataUrl={draft.imageDataUrl}
              initialOrderFieldAnswers={draft.orderFieldAnswers}
              hideServiceSelect
              showServiceOrderFields
              showQuantity
              showAddressControl
              isMugOrder={isMugOrder}
              selectedMugPackaging={mugPackaging}
              onMugPackagingChange={setMugPackaging}
              selectedKeychainSize={keychainSize}
              onKeychainSizeChange={setKeychainSize}
              selectedLaserEngravingItem={laserEngravingItem}
              onLaserEngravingItemChange={setLaserEngravingItem}
              onCalendarTemplateChange={setSelectedCalendarTemplateId}
              onMagnetStyleChange={setSelectedMagnetStyle}
              onBoardSizeChange={setSelectedSintraBoardSize}
              onServiceChange={setSelectedServiceId}
              messageLabel={isMugOrder ? 'Instruction (Optional)' : undefined}
              submitText={t(customerSession ? 'Request Now' : 'Sign Up')}
              submitClassName="w-full rounded-[4px] border border-[#0799bf] bg-[#0799bf] px-5 py-3 text-sm font-semibold text-white transition-colors hover:border-[#087fa1] hover:bg-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
              onSubmitted={(inquiry: Inquiry) => setSubmittedInquiry(inquiry)}
              successTitle={t('Request submitted')}
              onGuestSubmit={!customerSession ? () => navigate('/login?mode=signup', {
                state: { returnTo: location.pathname, returnState: location.state },
              }) : undefined}
            />
          </div>

          <ServiceReviewsSection serviceId={service.id} />

        </section>
      </div>
    </main>
    {submittedInquiry && <InquiryConfirmationDialog inquiry={submittedInquiry} onClose={() => setSubmittedInquiry(null)} />}
    </>
  );
}
