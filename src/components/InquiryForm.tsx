import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, CheckCircle2, FileText, MapPin, Minus, Plus, Upload, X } from 'lucide-react';
import { Link } from 'react-router-dom';
import { CustomerAddressMapPicker } from './CustomerAddressMapPicker';
import { ContainedDropdown } from './ContainedDropdown';
import { useAppStore } from '../context/AppStoreContext';
import { useLanguage } from '../context/LanguageContext';
import { getInitialServiceOrderValues, getServiceOrderFields, isServiceOrderFieldRequired, getVisibleServiceOrderFields } from '../data/serviceOrderFields';
import {
  hasValidationErrors,
  isValidPhPhone,
  sanitizePhPhone,
  validateInquiryDraft,
} from '../lib/validation';
import { SHOP_DELIVERY_ORIGIN } from '../data/services';
import { getLaserEngravingItem } from '../data/laserEngravingItems';
import { getServiceImageOptions, IMAGE_OPTION_FIELD_BY_SERVICE } from '../data/serviceImageOptions';
import { getSintraBoardSizeImage } from '../data/sintraBoardSizeOptions';
import { MagnetStyleImagePreview } from './MagnetStyleArtwork';
import type { CustomerAddress, Inquiry, InquiryAttachmentDraft, InquiryDraft, ServiceOrderFieldAnswer, ValidationErrors } from '../types/domain';
import { StatusBadge } from './StatusBadge';

interface InquiryFormProps {
  initialServiceId?: string;
  initialMessage?: string;
  initialQuantity?: number;
  initialImageDataUrl?: string;
  initialOrderFieldAnswers?: ServiceOrderFieldAnswer[];
  hideServiceSelect?: boolean;
  showQuantity?: boolean;
  messageLabel?: string;
  submitText?: string;
  submitClassName?: string;
  onGuestSubmit?: () => void;
  successTitle?: string;
  successLinkTo?: string;
  successLinkLabel?: string;
  mode?: 'contact' | 'inquiry';
  showAddressControl?: boolean;
  showServiceOrderFields?: boolean;
  isMugOrder?: boolean;
  selectedMugPackaging?: string;
  onMugPackagingChange?: (packaging: string) => void;
  selectedKeychainSize?: string;
  onKeychainSizeChange?: (size: string) => void;
  selectedLaserEngravingItem?: string;
  onLaserEngravingItemChange?: (item: string) => void;
  onCalendarTemplateChange?: (templateId: string) => void;
  onMagnetStyleChange?: (style: string) => void;
  onBoardSizeChange?: (size: string) => void;
  onServiceChange?: (serviceId: string) => void;
  existingInquiry?: Inquiry;
  onSubmitted?: (inquiry: Inquiry) => void;
  onCancelEdit?: () => void;
}

function splitContactSnapshot(snapshot: string): { phone: string; email: string } {
  const parts = snapshot.split('·').map((part) => part.trim());
  const phonePart = parts.find((part) => !part.includes('@')) ?? '';
  const emailPart = parts.find((part) => part.includes('@')) ?? '';
  return { phone: sanitizePhPhone(phonePart), email: emailPart };
}

function formatPhAddressPhone(value: string): string {
  const digits = value.replace(/\D/g, '');
  const localNumber = digits.startsWith('63') && digits.length === 12
    ? `0${digits.slice(2)}`
    : digits;
  return /^09\d{9}$/.test(localNumber)
    ? `+63 ${localNumber.slice(1, 4)} ${localNumber.slice(4, 7)} ${localNumber.slice(7)}`
    : value;
}

function getLocalDateInputValue(date = new Date()): string {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function createRequestSubmissionKey(): string {
  if (typeof globalThis.crypto?.randomUUID === 'function') return globalThis.crypto.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof globalThis.crypto?.getRandomValues === 'function') globalThis.crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

function createAttachmentId(): string {
  const bytes = new Uint8Array(16);
  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') crypto.getRandomValues(bytes);
  else for (let index = 0; index < bytes.length; index += 1) bytes[index] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

const MAX_INLINE_IMAGE_LENGTH = 4_000_000;

function optimizeImageForRequest(dataUrl: string): Promise<string | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => {
      const longestSide = Math.max(image.naturalWidth, image.naturalHeight);
      if (!longestSide) {
        resolve(null);
        return;
      }

      let scale = Math.min(1, 2600 / longestSide);
      const qualities = [0.92, 0.88, 0.84, 0.8];
      for (let sizeAttempt = 0; sizeAttempt < 4; sizeAttempt += 1) {
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
        const context = canvas.getContext('2d');
        if (!context) {
          resolve(null);
          return;
        }
        context.drawImage(image, 0, 0, canvas.width, canvas.height);

        for (const quality of qualities) {
          const optimized = canvas.toDataURL('image/webp', quality);
          if (!optimized.startsWith('data:image/webp;base64,')) {
            resolve(null);
            return;
          }
          if (optimized.length <= MAX_INLINE_IMAGE_LENGTH) {
            resolve(optimized);
            return;
          }
        }
        scale *= 0.82;
      }
      resolve(null);
    };
    image.onerror = () => resolve(null);
    image.src = dataUrl;
  });
}

function distanceInKilometers(from: { latitude: number; longitude: number }, to: { latitude: number; longitude: number }): number {
  const toRadians = (degrees: number) => degrees * (Math.PI / 180);
  const latitudeDelta = toRadians(to.latitude - from.latitude);
  const longitudeDelta = toRadians(to.longitude - from.longitude);
  const haversine = Math.sin(latitudeDelta / 2) ** 2
    + Math.cos(toRadians(from.latitude))
    * Math.cos(toRadians(to.latitude))
    * Math.sin(longitudeDelta / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(haversine), Math.sqrt(1 - haversine));
}

function isAndiliAddress(address?: CustomerAddress | string): boolean {
  const addressText = typeof address === 'string' ? address : address?.address;
  return Boolean(addressText && /\bandili\b/i.test(addressText));
}

function PhilippinesFlagIcon() {
  return (
    <svg
      viewBox="0 0 28 20"
      className="h-4 w-5 shrink-0 rounded-[3px] border border-[#E5E5E5]"
      aria-hidden="true"
    >
      <rect width="28" height="10" fill="#0038A8" />
      <rect y="10" width="28" height="10" fill="#CE1126" />
      <polygon points="0,0 13,10 0,20" fill="#FFFFFF" />
      <circle cx="4.8" cy="10" r="2" fill="#FCD116" />
      <circle cx="1.9" cy="3.8" r="0.7" fill="#FCD116" />
      <circle cx="1.9" cy="16.2" r="0.7" fill="#FCD116" />
      <circle cx="9.6" cy="10" r="0.7" fill="#FCD116" />
    </svg>
  );
}

export function InquiryForm({
  initialServiceId = '',
  initialMessage,
  initialQuantity = 1,
  initialImageDataUrl,
  initialOrderFieldAnswers,
  hideServiceSelect = false,
  showQuantity = false,
  messageLabel,
  submitText,
  submitClassName,
  onGuestSubmit,
  successTitle,
  successLinkTo,
  successLinkLabel,
  mode = 'inquiry',
  showAddressControl = false,
  showServiceOrderFields = false,
  isMugOrder: initialIsMugOrder = false,
  selectedMugPackaging,
  onMugPackagingChange,
  selectedKeychainSize,
  onKeychainSizeChange,
  selectedLaserEngravingItem,
  onLaserEngravingItemChange,
  onCalendarTemplateChange,
  onMagnetStyleChange,
  onBoardSizeChange,
  onServiceChange,
  existingInquiry,
  onSubmitted,
  onCancelEdit,
}: InquiryFormProps) {
  const { t } = useLanguage();
  const { services, customerSession, customerProfileStatus, createInquiry, updateInquiry, saveCustomerAddress } = useAppStore();
  const normalizedProfilePhone = sanitizePhPhone(customerSession?.phoneNumber ?? '');
  const customerPhoneNumber = isValidPhPhone(normalizedProfilePhone) ? normalizedProfilePhone : '';
  const isContact = mode === 'contact';
  const hideContactFields = showAddressControl && Boolean(customerSession);
  const showCustomerPhoneField = !hideContactFields || (customerProfileStatus === 'loaded' && !customerPhoneNumber);
  const customerAddresses = customerSession?.addresses ?? [];
  const parsedExistingContact = existingInquiry
    ? splitContactSnapshot(existingInquiry.customerContactSnapshot)
    : { phone: '', email: '' };

  const resolvedInitialService = existingInquiry
    ? existingInquiry.serviceId
    : isContact
      ? 'General Inquiry'
      : services.some((s) => s.id === initialServiceId)
        ? initialServiceId
        : '';

  const [draft, setDraft] = useState<InquiryDraft>({
    customerName: existingInquiry?.customerNameSnapshot ?? customerSession?.fullName ?? '',
    contactInfo: parsedExistingContact.phone || (showAddressControl ? customerPhoneNumber : '') || '',
    email: parsedExistingContact.email || customerSession?.email || '',
    serviceId: resolvedInitialService,
    message: existingInquiry?.message ?? (initialIsMugOrder ? '' : initialMessage ?? ''),
    quantity: existingInquiry?.quantity ?? initialQuantity,
    imageDataUrl: initialImageDataUrl,
  });
  const [errors, setErrors] = useState<ValidationErrors<InquiryDraft>>({});
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [isSaving, setIsSaving] = useState(false);
  const saveInFlightRef = useRef(false);
  const submissionKeyRef = useRef<string | null>(null);
  const submissionFingerprintRef = useRef<string | null>(null);
  const [submittedInquiry, setSubmittedInquiry] = useState<Inquiry | null>(null);
  const [reviewOpen, setReviewOpen] = useState(false);
  const [reviewPayload, setReviewPayload] = useState<InquiryDraft | null>(null);
  const [reviewedServiceSettingsSignature, setReviewedServiceSettingsSignature] = useState('');
  const [serviceFieldValues, setServiceFieldValues] = useState<Record<string, Record<string, string>>>(() => {
    const existingAnswers = existingInquiry?.orderFieldAnswers?.[resolvedInitialService ?? ''];
    return resolvedInitialService
      ? {
        [resolvedInitialService]: existingAnswers
          ? Object.fromEntries(existingAnswers.map((answer) => [answer.key, answer.value]))
          : getInitialServiceOrderValues(getServiceOrderFields(services.find((service) => service.id === resolvedInitialService)))
      }
      : {};
  });
  const [serviceFieldErrors, setServiceFieldErrors] = useState<Record<string, string>>({});
  const [addressChooserOpen, setAddressChooserOpen] = useState(false);
  const [addingAddress, setAddingAddress] = useState(false);
  const [localMugPackaging, setLocalMugPackaging] = useState<string>('no-box');
  const mugPackaging = selectedMugPackaging ?? localMugPackaging;
  const mugOrderCardClass = 'rounded-xl border border-[#e5e7eb] bg-white p-4 shadow-sm';
  const [paymentMethod, setPaymentMethod] = useState<'cash'>('cash');
  const [fulfillmentMethod, setFulfillmentMethod] = useState<'delivery' | 'pickup'>(() =>
    isAndiliAddress(customerAddresses[0]) ? 'delivery' : 'pickup',
  );
  const [typedDeliveryAddress, setTypedDeliveryAddress] = useState('');
  const [deliveryAddressError, setDeliveryAddressError] = useState<string | null>(null);
  const [uploadedDesigns, setUploadedDesigns] = useState<InquiryAttachmentDraft[]>([]);
  const uploadedDesign = uploadedDesigns[0]
    ? { dataUrl: uploadedDesigns[0].dataUrl, name: uploadedDesigns[0].fileName, id: uploadedDesigns[0].id }
    : null;
  const [activeInitialImageDataUrl, setActiveInitialImageDataUrl] = useState(initialImageDataUrl);
  const [uploadErrors, setUploadErrors] = useState<string[]>([]);
  const [isReadingUploads, setIsReadingUploads] = useState(false);
  const uploadInputRef = useRef<HTMLInputElement>(null);
  const documentUploadInputRef = useRef<HTMLInputElement>(null);
  const [selectedAddressIndex, setSelectedAddressIndex] = useState<number | null>(
    customerAddresses.length ? 0 : null,
  );
  const isMugOrder = showServiceOrderFields && draft.serviceId === 'mug-customization';
  const isDocumentPrintingOrder = showServiceOrderFields && draft.serviceId === 'document-printing';
  const isSintraBoardOrder = showServiceOrderFields && draft.serviceId === 'sintra-board';
  const isKeychainOrder = showServiceOrderFields && draft.serviceId === 'custom-keychains';
  const isLaserEngravingOrder = showServiceOrderFields && draft.serviceId === 'laser-engraving';
  const isCalendarOrder = showServiceOrderFields && draft.serviceId === 'a4-calendar';
  const isMagnetOrder = showServiceOrderFields && draft.serviceId === 'refrigerator-magnets';

  useEffect(() => {
    if (addressChooserOpen) {
      const closeOnEscape = (event: KeyboardEvent) => {
        if (event.key === 'Escape') setAddressChooserOpen(false);
      };
      window.addEventListener('keydown', closeOnEscape);
      return () => window.removeEventListener('keydown', closeOnEscape);
    }
  }, [addressChooserOpen]);

  useEffect(() => {
    if (!reviewOpen) return;
    const closeOnEscape = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setReviewOpen(false);
    };
    window.addEventListener('keydown', closeOnEscape);
    return () => window.removeEventListener('keydown', closeOnEscape);
  }, [reviewOpen]);

  useEffect(() => {
    if (selectedAddressIndex === null && customerAddresses.length > 0) {
      setSelectedAddressIndex(0);
    }
  }, [customerAddresses.length, selectedAddressIndex]);

  useEffect(() => {
    if (!showAddressControl || !customerSession) return;
    setDraft((current) => ({
      ...current,
      customerName: current.customerName || customerSession.fullName,
      contactInfo: current.contactInfo || customerPhoneNumber,
      email: current.email || customerSession.email,
    }));
  }, [showAddressControl, customerSession?.fullName, customerPhoneNumber, customerSession?.email]);

  useEffect(() => {
    if (existingInquiry) {
      const nextContact = splitContactSnapshot(existingInquiry.customerContactSnapshot);
      const existingAnswers = existingInquiry.orderFieldAnswers?.[existingInquiry.serviceId];
      setServiceFieldValues((current) => ({
        ...current,
        [existingInquiry.serviceId]: Object.fromEntries((existingAnswers ?? []).map((answer) => [answer.key, answer.value])),
      }));
      setDraft({
        customerName: existingInquiry.customerNameSnapshot,
        contactInfo: nextContact.phone,
        email: nextContact.email,
        serviceId: existingInquiry.serviceId,
        message: existingInquiry.message,
        quantity: existingInquiry.quantity ?? 1,
      });
      return;
    }
    if (isContact) {
      setDraft((prev) => ({ ...prev, serviceId: 'General Inquiry' }));
      return;
    }
    setDraft((prev) => ({
      ...prev,
      ...(resolvedInitialService ? { serviceId: resolvedInitialService } : {}),
      ...(initialMessage !== undefined && resolvedInitialService !== 'mug-customization' ? { message: initialMessage } : {}),
      ...(initialQuantity !== undefined ? { quantity: initialQuantity } : {}),
      ...(initialImageDataUrl !== undefined ? { imageDataUrl: initialImageDataUrl } : {}),
    }));
  }, [existingInquiry, isContact, resolvedInitialService, initialMessage, initialQuantity, initialImageDataUrl]);

  const selectedService = !isContact
    ? services.find((service) => service.id === draft.serviceId)
    : undefined;
  const calendarTemplateCount = selectedService?.calendarTemplates?.filter((template) => template.isActive).length ?? 0;
  const serviceOrderFields = useMemo(() => showServiceOrderFields
    ? getServiceOrderFields(selectedService)
    : [], [selectedService, showServiceOrderFields]);
  const serviceSettingsSignature = selectedService
    ? JSON.stringify({
      id: selectedService.id,
      serviceName: selectedService.serviceName,
      category: selectedService.category,
      categoryLabel: selectedService.categoryLabel,
      description: selectedService.description,
      inquiryGuidance: selectedService.inquiryGuidance,
      pricePhp: selectedService.pricePhp,
      basePricePhp: selectedService.basePricePhp,
      imageSrc: selectedService.imageSrc,
      imageOptions: selectedService.imageOptions,
      calendarTemplates: selectedService.calendarTemplates,
      orderFields: serviceOrderFields,
    })
    : '';
  const hasVisualServiceOptions = isMugOrder || isSintraBoardOrder || isKeychainOrder || isLaserEngravingOrder
    || isMagnetOrder || (isCalendarOrder && calendarTemplateCount > 0);
  const activeServiceFieldValues = serviceFieldValues[draft.serviceId]
    ?? getInitialServiceOrderValues(serviceOrderFields);
  const mugImageOptions = getServiceImageOptions(selectedService, 'mugPackaging');
  const selectedMugOption = mugImageOptions.find((option) => option.id === mugPackaging || option.label === mugPackaging)
    ?? mugImageOptions.find((option) => option.label === activeServiceFieldValues.mugPackaging)
    ?? mugImageOptions[0];
  const mugPricePerUnit = selectedMugOption?.pricePhp ?? 0;
  const mugQuantity = Math.max(1, Math.min(999, Math.round(Number(draft.quantity) || 1)));
  const mugEstimatedTotal = mugPricePerUnit * mugQuantity;
  const keychainImageOptions = getServiceImageOptions(selectedService, 'keychainDimensions');
  const engravingImageOptions = getServiceImageOptions(selectedService, 'engravingItem');
  const magnetImageOptions = getServiceImageOptions(selectedService, 'magnetStyle');
  const imageOptionFieldKey = IMAGE_OPTION_FIELD_BY_SERVICE[selectedService?.id ?? ''];
  const keychainSizeValue = selectedKeychainSize && keychainImageOptions.some((option) => option.label === selectedKeychainSize)
    ? selectedKeychainSize
    : activeServiceFieldValues.keychainDimensions ?? keychainImageOptions[0]?.label ?? '';
  const laserEngravingItem = selectedLaserEngravingItem && engravingImageOptions.some((option) => option.label === selectedLaserEngravingItem)
    ? selectedLaserEngravingItem
    : activeServiceFieldValues.engravingItem && engravingImageOptions.some((option) => option.label === activeServiceFieldValues.engravingItem)
      ? activeServiceFieldValues.engravingItem
      : engravingImageOptions[0]?.label ?? getLaserEngravingItem('').value;
  const selectedImageOptionLabel = imageOptionFieldKey === 'mugPackaging'
    ? selectedMugOption?.label
    : imageOptionFieldKey === 'keychainDimensions'
      ? keychainSizeValue
      : imageOptionFieldKey === 'engravingItem'
        ? laserEngravingItem
        : imageOptionFieldKey
          ? activeServiceFieldValues[imageOptionFieldKey]
          : undefined;
  const selectedConfiguredImageOption = imageOptionFieldKey
    ? getServiceImageOptions(selectedService, imageOptionFieldKey).find((option) => option.label === selectedImageOptionLabel)
    : undefined;
  const selectedCalendarTemplate = selectedService?.calendarTemplates?.find((template) => template.isActive && template.name === activeServiceFieldValues.calendarTemplate);
  const imageOptionQuantity = Math.max(1, Math.min(999, Math.round(Number(draft.quantity) || 1)));
  const selectedOptionLabel = selectedConfiguredImageOption?.label ?? selectedCalendarTemplate?.name;
  const selectedOptionUnitPrice = selectedConfiguredImageOption?.pricePhp ?? selectedCalendarTemplate?.pricePhp;
  const imageOptionEstimatedTotal = (selectedOptionUnitPrice ?? 0) * imageOptionQuantity;
  const laserEngravingPlacementOptions: readonly string[] = getLaserEngravingItem(
    laserEngravingItem,
    selectedService?.engravingItemImages,
  ).placementOptions;
  const currentLaserEngravingPlacement = activeServiceFieldValues.engravingPlacement ?? '';
  const laserEngravingPlacement = laserEngravingPlacementOptions.includes(currentLaserEngravingPlacement)
    ? currentLaserEngravingPlacement
    : laserEngravingPlacementOptions[0] ?? '';
  const displayedServiceOrderFields = isLaserEngravingOrder
    ? serviceOrderFields.map((field) => field.key === 'engravingPlacement'
      ? {
          ...field,
          options: [...getLaserEngravingItem(laserEngravingItem).placementOptions],
          helperText: 'Choose where to engrave the selected item.',
        }
      : field)
    : serviceOrderFields;
  const visibleServiceOrderFields = getVisibleServiceOrderFields(displayedServiceOrderFields, activeServiceFieldValues);
  const documentPrintPages = Number(activeServiceFieldValues.pageCount);
  const documentPrintColoredPages = Number(activeServiceFieldValues.coloredPageCount);
  const documentPrintCopies = Number(activeServiceFieldValues.numberOfCopies);
  const isValidDocumentPrintPaperType = ['A2', 'A4', 'A3', 'Short', 'Long'].includes(activeServiceFieldValues.paperType ?? '');
  const hasDocumentPrintEstimate = isDocumentPrintingOrder
    && isValidDocumentPrintPaperType
    && /^\d+$/.test(activeServiceFieldValues.pageCount ?? '')
    && /^\d+$/.test(activeServiceFieldValues.coloredPageCount ?? '')
    && /^\d+$/.test(activeServiceFieldValues.numberOfCopies ?? '')
    && documentPrintPages >= 1
    && documentPrintPages <= 9999
    && documentPrintColoredPages >= 0
    && documentPrintColoredPages <= documentPrintPages
    && documentPrintCopies >= 1
    && documentPrintCopies <= 999;
  const documentPrintBlackAndWhitePages = Math.max(0, documentPrintPages - documentPrintColoredPages);
  const documentPrintPricePerCopy = documentPrintBlackAndWhitePages * 5 + documentPrintColoredPages * 10;
  const documentPrintEstimatedTotal = documentPrintPricePerCopy * documentPrintCopies;
  const artworkField = visibleServiceOrderFields.find((field) => field.kind === 'artwork');
  const mugPackagingServiceField = visibleServiceOrderFields.find((field) => field.key === 'mugPackaging')
    ?? (isMugOrder ? {
      key: 'mugPackaging',
      label: 'Mug Packaging',
      kind: 'select' as const,
      options: ['No Box', 'With Box'],
      required: true,
      defaultValue: 'No Box',
    } : undefined);
  const hasAttachedArtwork = [...uploadedDesigns.map((attachment) => attachment.dataUrl), draft.imageDataUrl, activeInitialImageDataUrl]
    .some((imageDataUrl) => imageDataUrl?.startsWith('data:'));
  const hasCustomerUpload = uploadedDesigns.length > 0;
  const artworkUploadIsRequired = Boolean(
    artworkField && isServiceOrderFieldRequired(artworkField, activeServiceFieldValues)
    && !(artworkField.requiredWithoutArtwork && hasAttachedArtwork),
  );
  const emptyArtworkPrompt = artworkUploadIsRequired
    ? 'Upload a photo or file to submit this request.'
    : 'A photo or design is optional for this request.';
  const canUploadDocuments = Boolean(
    selectedService && showServiceOrderFields
    && (artworkField?.artworkAccept === 'documents-and-images'
      || (!selectedService.orderFormConfigured && isDocumentPrintingOrder)),
  );
  const maxArtworkFileSizeMb = artworkField?.maxFileSizeMb ?? 5;
  const maxDocumentFileSizeMb = Math.min(maxArtworkFileSizeMb, 3);
  const uploadSizeNote = canUploadDocuments
    ? `Images up to ${maxArtworkFileSizeMb} MB; documents up to ${maxDocumentFileSizeMb} MB.`
    : `Maximum file size: ${maxArtworkFileSizeMb} MB. Large images are optimized for sending.`;
  const documentPrintDetailsField = isDocumentPrintingOrder
    ? visibleServiceOrderFields.find((field) => field.key === 'artworkDetails' && field.kind === 'textarea')
    : undefined;
  const renderedServiceOrderFields = visibleServiceOrderFields.filter((field) =>
    field.kind !== 'artwork'
    && field !== documentPrintDetailsField
    && !(isMugOrder && field.key === 'mugPackaging'),
  );
  useEffect(() => {
    if (!draft.serviceId || !showServiceOrderFields) return;
    const defaults = getInitialServiceOrderValues(serviceOrderFields);
    setServiceFieldValues((current) => {
      const existing = current[draft.serviceId];
      const merged = { ...defaults, ...existing };
      for (const field of serviceOrderFields) {
        if (field.kind === 'select' && field.options?.length && !field.options.includes(merged[field.key] ?? '')) {
          merged[field.key] = field.defaultValue ?? field.options[0] ?? '';
        }
      }
      if (existing && Object.keys(merged).length === Object.keys(existing).length
        && Object.entries(merged).every(([key, value]) => existing[key] === value)) return current;
      return { ...current, [draft.serviceId]: merged };
    });
  }, [draft.serviceId, serviceOrderFields, showServiceOrderFields]);
  useEffect(() => {
    if (!isKeychainOrder || !keychainSizeValue) return;
    setServiceFieldValues((current) => {
      const existing = current[draft.serviceId] ?? activeServiceFieldValues;
      if (existing.keychainDimensions === keychainSizeValue) return current;
      return {
        ...current,
        [draft.serviceId]: { ...existing, keychainDimensions: keychainSizeValue },
      };
    });
  }, [activeServiceFieldValues, draft.serviceId, isKeychainOrder, keychainSizeValue]);
  useEffect(() => {
    if (!isLaserEngravingOrder || !selectedLaserEngravingItem) return;
    const itemPlacements: readonly string[] = getLaserEngravingItem(selectedLaserEngravingItem).placementOptions;
    setServiceFieldValues((current) => {
      const existing = current[draft.serviceId] ?? activeServiceFieldValues;
      const currentPlacement = existing.engravingPlacement ?? '';
      const placement = itemPlacements.includes(currentPlacement)
        ? currentPlacement
        : itemPlacements[0] ?? '';
      if (existing.engravingItem === selectedLaserEngravingItem && existing.engravingPlacement === placement) return current;
      return {
        ...current,
        [draft.serviceId]: {
          ...existing,
          engravingItem: selectedLaserEngravingItem,
          engravingPlacement: placement,
        },
      };
    });
  }, [activeServiceFieldValues, draft.serviceId, isLaserEngravingOrder, selectedLaserEngravingItem]);
  const reviewService = services.find((service) => service.id === reviewPayload?.serviceId);
  const reviewDeliveryAddress = reviewPayload?.orderFieldAnswers?.find((answer) => answer.key === 'requestDeliveryAddress')?.value;
  const selectedSavedAddress = selectedAddressIndex === null
    ? undefined
    : customerAddresses[selectedAddressIndex];
  const isDeliveryAvailable = isAndiliAddress(selectedSavedAddress ?? typedDeliveryAddress);
  const effectiveFulfillmentMethod = fulfillmentMethod;
  const deliveryDistanceKm = selectedSavedAddress && typeof selectedSavedAddress !== 'string'
    && Number.isFinite(selectedSavedAddress.latitude)
    && Number.isFinite(selectedSavedAddress.longitude)
    ? distanceInKilometers(SHOP_DELIVERY_ORIGIN, selectedSavedAddress)
    : null;
  const deliveryBilledKilometers = deliveryDistanceKm === null
    ? null
    : Math.max(1, Math.ceil(deliveryDistanceKm));
  const mugDeliveryFee = Math.max(5, (deliveryBilledKilometers ?? 1) * 5);
  const mugEstimatedTotalWithDelivery = mugEstimatedTotal
    + (effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable ? mugDeliveryFee : 0);
  const selectedDeliveryPhone = selectedSavedAddress && typeof selectedSavedAddress !== 'string'
    ? selectedSavedAddress.phoneNumber?.replace(/\D/g, '').match(/^09\d{9}$/)?.[0] || customerPhoneNumber
    : customerPhoneNumber;

  function fulfillmentRestrictionMessage(): string {
    if (isDeliveryAvailable) return '';
    if (!selectedSavedAddress && !typedDeliveryAddress.trim()) {
      return t('Enter or choose an address in Andili, Mawab to enable delivery.');
    }
    return t('Delivery is available only in Andili, Mawab. This address can only use pick-up.');
  }

  function updateFulfillmentMethod(method: 'delivery' | 'pickup') {
    setFulfillmentMethod(method);
    setSubmitError(null);
    if (method === 'pickup') setDeliveryAddressError(null);
  }

  function renderFulfillmentChoices() {
    const restrictionMessage = fulfillmentRestrictionMessage();
    return (
      <fieldset className="flex flex-col gap-2" aria-describedby={effectiveFulfillmentMethod === 'delivery' && restrictionMessage ? `fulfillment-help-${mode}` : undefined}>
        <legend className="text-sm font-semibold text-[#222222]">{t('Delivery or pick-up')}</legend>
        <div className="grid grid-cols-2 gap-2">
          {([
            { value: 'pickup', label: t('Pick-up') },
            { value: 'delivery', label: t('Delivery') },
          ] as const).map((choice) => {
            const selected = effectiveFulfillmentMethod === choice.value;
            return (
              <label
                key={choice.value}
                className={`flex min-h-12 cursor-pointer items-center gap-2.5 rounded-lg border px-3 py-2.5 text-sm font-semibold transition-colors focus-within:outline focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] text-[#087fa1]' : 'border-[#dedede] bg-white text-[#303030] hover:border-[#9ccbd9]'} ${choice.value === 'delivery' && deliveryAddressError ? 'border-[#C8004B]' : ''}`}
              >
                <input
                  type="radio"
                  name={`fulfillmentMethod-${mode}`}
                  value={choice.value}
                  checked={selected}
                  onChange={() => updateFulfillmentMethod(choice.value)}
                  aria-describedby={effectiveFulfillmentMethod === 'delivery' && restrictionMessage ? `fulfillment-help-${mode}` : undefined}
                  className="h-4 w-4 shrink-0 accent-[#087fa1]"
                />
                <span>{choice.label}</span>
              </label>
            );
          })}
        </div>
        {effectiveFulfillmentMethod === 'delivery' && restrictionMessage && (
          <p id={`fulfillment-help-${mode}`} role="status" className="text-xs font-medium leading-5 text-[#b42318]">
            {restrictionMessage}
          </p>
        )}
      </fieldset>
    );
  }

  function handleChange<K extends keyof InquiryDraft>(field: K, value: InquiryDraft[K]) {
    setDraft((prev) => ({ ...prev, [field]: value }));
    setErrors((prev) => {
      if (!prev[field]) return prev;
      const next = { ...prev };
      delete next[field];
      return next;
    });
    if (submitError) setSubmitError(null);
  }

  function handleServiceChange(serviceId: string) {
    const nextService = services.find((service) => service.id === serviceId);
    if (!nextService || serviceId === draft.serviceId) return;

    const nextInitialImage = serviceId === resolvedInitialService ? initialImageDataUrl : undefined;
    setServiceFieldValues((current) => current[serviceId]
      ? current
      : {
        ...current,
        [serviceId]: getInitialServiceOrderValues(getServiceOrderFields(nextService)),
      });
    setServiceFieldErrors({});
    setErrors({});
    setDraft((current) => ({
      ...current,
      serviceId,
      message: '',
      imageDataUrl: nextInitialImage,
    }));
    setActiveInitialImageDataUrl(nextInitialImage);
    setUploadedDesigns([]);
    setUploadErrors([]);
    setServiceFieldErrors({});
    setSubmitError(null);
    onServiceChange?.(serviceId);
  }

  function handleServiceFieldChange(key: string, value: string) {
    if (key === 'mugPackaging') handleMugPackagingChange(value);
    if (key === 'boardSize') onBoardSizeChange?.(value);
    if (key === 'keychainDimensions') onKeychainSizeChange?.(value);
    if (key === 'engravingItem') onLaserEngravingItemChange?.(value);
    if (key === 'calendarTemplate') {
      const template = selectedService?.calendarTemplates?.find((item) => item.isActive && item.name === value);
      if (template) onCalendarTemplateChange?.(template.id);
    }
    if (key === 'magnetStyle') onMagnetStyleChange?.(value);
    const nextValues = {
      ...(serviceFieldValues[draft.serviceId] ?? activeServiceFieldValues),
      [key]: value,
    };
    if (key === 'engravingItem') {
      const placements: readonly string[] = getLaserEngravingItem(value).placementOptions;
      if (!placements.includes(nextValues.engravingPlacement ?? '')) {
        nextValues.engravingPlacement = placements[0] ?? '';
      }
    }
    setServiceFieldValues((current) => ({
      ...current,
      [draft.serviceId]: nextValues,
    }));
    setServiceFieldErrors((current) => {
      const next = { ...current };
      delete next[key];
      if (key === 'engravingItem') delete next.engravingPlacement;
      if (draft.serviceId === 'document-printing' && ['pageCount', 'coloredPageCount'].includes(key)) {
        const pageText = nextValues.pageCount ?? '';
        const coloredText = nextValues.coloredPageCount ?? '';
        if (/^\d+$/.test(pageText) && /^\d+$/.test(coloredText) && Number(coloredText) > Number(pageText)) {
          next.coloredPageCount = 'Colored pages cannot exceed the total page count.';
        } else {
          delete next.coloredPageCount;
        }
      }
      if (Object.keys(next).length === Object.keys(current).length
        && Object.entries(next).every(([errorKey, error]) => current[errorKey] === error)) return current;
      return next;
    });
    if (submitError) setSubmitError(null);
  }

  function handlePhoneChange(rawValue: string) {
    const hasNonDigit = /\D/.test(rawValue);
    const digitCount = rawValue.replace(/\D/g, '').length;
    const cleaned = sanitizePhPhone(rawValue);
    setDraft((prev) => ({ ...prev, contactInfo: cleaned }));
    if (submitError) setSubmitError(null);

    if (hasNonDigit) {
      setErrors((prev) => ({
        ...prev,
        contactInfo: 'Numbers only (0–9) — letters and special characters are not allowed.',
      }));
    } else if (digitCount > 11) {
      setErrors((prev) => ({
        ...prev,
        contactInfo: 'Phone number cannot exceed 11 digits.',
      }));
    } else {
      setErrors((prev) => {
        if (!prev.contactInfo) return prev;
        const next = { ...prev };
        delete next.contactInfo;
        return next;
      });
    }
  }

  function handlePhoneBlur() {
    const cleaned = draft.contactInfo.trim();
    if (!cleaned) return;
    if (!/^09\d{9}$/.test(cleaned)) {
      setErrors((prev) => ({
        ...prev,
        contactInfo:
          'Enter a valid 11-digit Philippine mobile number starting with 09 (e.g., 09171234567).',
      }));
    }
  }

  function handleEmailChange(rawValue: string) {
    setDraft((prev) => ({ ...prev, email: rawValue }));
    if (submitError) setSubmitError(null);
    const trimmed = rawValue.trim();
    if (trimmed && !trimmed.includes('@')) {
      setErrors((prev) => ({ ...prev, email: "Email address must include '@'." }));
    } else {
      setErrors((prev) => {
        if (!prev.email) return prev;
        const next = { ...prev };
        delete next.email;
        return next;
      });
    }
  }

  function handleEmailBlur() {
    const trimmed = (draft.email ?? '').trim();
    if (!trimmed) return;
    if (!trimmed.includes('@')) {
      setErrors((prev) => ({ ...prev, email: "Email address must include '@'." }));
    } else if (!/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed)) {
      setErrors((prev) => ({ ...prev, email: 'Enter a valid email address (e.g., name@gmail.com).' }));
    }
  }

  function handleMessageBlur() {
    const trimmed = draft.message.trim();
    if ((!showServiceOrderFields || isContact) && !isMugOrder && trimmed && trimmed.length < 10) {
      setErrors((prev) => ({
        ...prev,
        message: 'Describe your printing request in at least 10 characters.',
      }));
    }
  }

  async function handleDesignUpload(files: FileList | File[] | undefined, uploadKind: 'image' | 'file' | 'mixed' = 'image') {
    const selectedFiles = Array.from(files ?? []);
    if (!selectedFiles.length) return;
    if (isReadingUploads) {
      if (uploadInputRef.current) uploadInputRef.current.value = '';
      if (documentUploadInputRef.current) documentUploadInputRef.current.value = '';
      return;
    }
    const imageTypeByExtension: Record<string, string> = {
      jpg: 'image/jpeg', jpeg: 'image/jpeg', png: 'image/png', webp: 'image/webp',
      gif: 'image/gif', avif: 'image/avif', bmp: 'image/bmp',
    };
    const documentTypeByExtension: Record<string, string> = {
      pdf: 'application/pdf', doc: 'application/msword',
      docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      txt: 'text/plain',
    };
    const supportedImageTypes = new Set(Object.values(imageTypeByExtension));
    const supportedDocumentTypes = new Set(Object.values(documentTypeByExtension));
    const maxUploadMb = visibleServiceOrderFields.find((field) => field.kind === 'artwork')?.maxFileSizeMb ?? 5;
    const allowDocumentUploads = canUploadDocuments;
    const names = selectedFiles.map((file) => file.name);
    setUploadErrors((current) => current.filter((error) => !names.some((name) => error.startsWith(`${name}:`))));
    setIsReadingUploads(true);
    if (uploadInputRef.current) uploadInputRef.current.value = '';
    if (documentUploadInputRef.current) documentUploadInputRef.current.value = '';
    const errors: string[] = [];
    const accepted: InquiryAttachmentDraft[] = [];
    for (const file of selectedFiles) {
      const extension = file.name.split('.').pop()?.toLowerCase() ?? '';
      const isSupportedImage = supportedImageTypes.has(file.type) || Boolean(imageTypeByExtension[extension]);
      const isSupportedDocument = allowDocumentUploads && (supportedDocumentTypes.has(file.type) || Boolean(documentTypeByExtension[extension]));
      const fileKind = uploadKind === 'mixed'
        ? isSupportedImage ? 'image' : isSupportedDocument ? 'file' : null
        : uploadKind;
      if (!fileKind || (uploadKind === 'image' && !isSupportedImage) || (uploadKind === 'file' && !isSupportedDocument)) {
        const allowedTypes = 'Choose a JPG, JPEG, PNG, WEBP, GIF, AVIF, or BMP image.';
        errors.push(`${file.name}: ${uploadKind === 'mixed'
          ? `${allowedTypes} For documents, choose PDF, DOC, DOCX, or TXT.`
          : uploadKind === 'image' ? allowedTypes : 'Choose a PDF, DOC, DOCX, or TXT document.'}`);
        continue;
      }
      const allowedFileSizeMb = fileKind === 'file' ? Math.min(maxUploadMb, 3) : maxUploadMb;
      if (file.size > allowedFileSizeMb * 1024 * 1024) {
        errors.push(`${file.name}: ${fileKind === 'image' ? `Image must be ${allowedFileSizeMb} MB or smaller.` : `File must be ${allowedFileSizeMb} MB or smaller so it can be sent safely.`}`);
        continue;
      }
      try {
        const rawDataUrl = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => typeof reader.result === 'string' ? resolve(reader.result) : reject(new Error('Unable to read this file.'));
          reader.onerror = () => reject(new Error('Unable to read this file.'));
          reader.onabort = () => reject(new Error('File reading was interrupted. Choose the file again when you’re ready.'));
          reader.readAsDataURL(file);
        });
        const detectedType = fileKind === 'image'
          ? (supportedImageTypes.has(file.type) ? file.type : imageTypeByExtension[extension])
          : (supportedDocumentTypes.has(file.type) ? file.type : documentTypeByExtension[extension]);
        const dataSeparatorIndex = rawDataUrl.indexOf(',');
        if (dataSeparatorIndex < 0 || !detectedType) throw new Error('Unable to read this file.');
        let dataUrl = `data:${detectedType};base64,${rawDataUrl.slice(dataSeparatorIndex + 1)}`;
        if (fileKind === 'image' && dataUrl.length > MAX_INLINE_IMAGE_LENGTH) {
          const optimized = await optimizeImageForRequest(dataUrl);
          if (!optimized) throw new Error('This image is too large to send after optimization. Please choose a smaller image.');
          dataUrl = optimized;
        }
        accepted.push({ id: createAttachmentId(), dataUrl, fileName: file.name });
      } catch (error) {
        errors.push(`${file.name}: ${error instanceof Error ? error.message : 'Unable to read this file. Please choose another one.'}`);
      }
    }
    if (accepted.length) {
      const combined = [...uploadedDesigns, ...accepted];
      setUploadedDesigns(combined);
      const artworkFields = visibleServiceOrderFields.filter((field) => field.kind === 'artwork');
      if (artworkFields.length) {
        setServiceFieldValues((current) => ({
          ...current,
          [draft.serviceId]: {
            ...(current[draft.serviceId] ?? activeServiceFieldValues),
            ...Object.fromEntries(artworkFields.map((field) => [field.key, combined.map((attachment) => attachment.fileName).join(', ').slice(0, 500)])),
          },
        }));
      }
      setServiceFieldErrors((current) => {
        const next = { ...current };
        serviceOrderFields.filter((field) => field.requiredWithoutArtwork || field.kind === 'artwork').forEach((field) => delete next[field.key]);
        return next;
      });
      if (submitError) setSubmitError(null);
    }
    if (errors.length) setUploadErrors((current) => [...current, ...errors]);
    setIsReadingUploads(false);
  }

  function removeUploadedDesign(attachmentId = uploadedDesigns[0]?.id) {
    if (!attachmentId) return;
    const remaining = uploadedDesigns.filter((attachment) => attachment.id !== attachmentId);
    setUploadedDesigns(remaining);
    setServiceFieldValues((current) => ({
      ...current,
      [draft.serviceId]: {
        ...(current[draft.serviceId] ?? activeServiceFieldValues),
        ...Object.fromEntries(serviceOrderFields.filter((field) => field.kind === 'artwork').map((field) => [field.key, remaining.map((attachment) => attachment.fileName).join(', ').slice(0, 500)])),
      },
    }));
  }

  function handleMugPackagingChange(packaging: string) {
    const option = mugImageOptions.find((candidate) => candidate.id === packaging || candidate.label === packaging) ?? mugImageOptions[0];
    setLocalMugPackaging(option?.id ?? packaging);
    setServiceFieldValues((current) => ({
      ...current,
      [draft.serviceId]: {
        ...(current[draft.serviceId] ?? activeServiceFieldValues),
        mugPackaging: option?.label ?? packaging,
      },
    }));
    setServiceFieldErrors((current) => {
      if (!current.mugPackaging) return current;
      const next = { ...current };
      delete next.mugPackaging;
      return next;
    });
    if (submitError) setSubmitError(null);
    onMugPackagingChange?.(option?.id ?? packaging);
  }

  async function handleSaveDeliveryAddress(address: CustomerAddress) {
    if (!customerSession) return;
    const addresses = customerSession.addresses ?? [];
    if (addresses.length >= 5) return;
    try {
      await saveCustomerAddress(address);
      setSelectedAddressIndex(addresses.length);
      setDeliveryAddressError(isAndiliAddress(address) ? null : t('Delivery is available only for addresses in Andili, Mawab. Pick-up is available for other locations.'));
      setSubmitError(null);
      setAddingAddress(false);
      setAddressChooserOpen(false);
    } catch (error) {
      setSubmitError(error instanceof Error ? error.message : 'Unable to save this address. Please try again.');
      throw error;
    }
  }

  function focusFirstInvalidControl(form: HTMLFormElement) {
    window.requestAnimationFrame(() => {
      const firstInvalid = form.querySelector<HTMLElement>('[aria-invalid="true"]');
      if (!firstInvalid) return;
      const behavior: ScrollBehavior = window.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches ? 'auto' : 'smooth';
      firstInvalid.scrollIntoView?.({ behavior, block: 'center' });
      firstInvalid.focus({ preventScroll: true });
    });
  }

  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    const form = event.currentTarget;
    event.preventDefault();

    if (isReadingUploads) {
      setSubmitError(t('Please wait until the selected files finish loading before continuing.'));
      return;
    }

    if (hideContactFields && customerProfileStatus !== 'loaded') {
      setSubmitError(t(customerProfileStatus === 'error'
        ? 'We could not load your customer profile, so we cannot confirm the phone number for this request. Refresh the page and try again.'
        : 'Loading your customer profile. Please wait before submitting your request.'));
      return;
    }

    const selectedAddress = selectedAddressIndex === null ? null : customerAddresses[selectedAddressIndex] ?? null;
    const deliveryAddressValue = selectedAddress
      ? typeof selectedAddress === 'string'
        ? selectedAddress
        : selectedAddress.address
      : typedDeliveryAddress.trim();
    if (showAddressControl && effectiveFulfillmentMethod === 'delivery' && (!isDeliveryAvailable || !deliveryAddressValue)) {
      const message = !deliveryAddressValue
        ? t('Enter or choose an address in Andili, Mawab to enable delivery.')
        : t('Delivery is available only for addresses in Andili, Mawab. Pick-up is available for other locations.');
      setDeliveryAddressError(message);
      setSubmitError(message);
      focusFirstInvalidControl(form);
      return;
    }
    setDeliveryAddressError(null);

    const orderFieldAnswers = visibleServiceOrderFields.map((field) => ({
      key: field.key,
      label: field.label,
      value: field.key === 'mugPackaging'
        ? selectedMugOption?.label ?? ''
        : field.key === 'engravingItem'
          ? laserEngravingItem
        : field.key === 'engravingPlacement'
          ? laserEngravingPlacement
        : field.key === 'keychainDimensions'
          ? keychainSizeValue
          : activeServiceFieldValues[field.key] ?? (field.kind === 'checkbox' ? 'false' : ''),
    }));
    const serviceDetails = visibleServiceOrderFields
      .map((field) => {
        const value = (field.key === 'engravingItem'
          ? laserEngravingItem
          : field.key === 'engravingPlacement'
            ? laserEngravingPlacement
          : field.key === 'keychainDimensions'
            ? keychainSizeValue
          : activeServiceFieldValues[field.key])?.trim();
        return value ? `${t(field.label)}: ${value}` : '';
      })
      .filter(Boolean);
  const pricedOptionDetail = selectedOptionLabel && selectedOptionUnitPrice !== undefined
    ? `Selected option price: ${selectedOptionLabel} — ₱${selectedOptionUnitPrice} × ${imageOptionQuantity} = ₱${imageOptionEstimatedTotal}`
    : '';
  const serviceDetailsText = serviceDetails.length || pricedOptionDetail
      ? `${selectedService?.serviceName ?? t('Service')} details:\n${[...serviceDetails, pricedOptionDetail].filter(Boolean).map((detail) => `• ${detail}`).join('\n')}`
      : '';
    const addressText = showAddressControl && effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable
      ? selectedAddress
        ? typeof selectedAddress === 'string'
          ? selectedAddress
          : `${selectedAddress.label}: ${selectedAddress.address}${selectedAddress.phoneNumber ? `\n${t('Phone number')}: ${selectedAddress.phoneNumber}` : ''}`
        : deliveryAddressValue
      : '';
    const fulfillmentAnswers = showServiceOrderFields && !isContact
      ? [
        { key: 'requestFulfillmentMethod', label: 'Delivery or pick-up', value: effectiveFulfillmentMethod === 'delivery' ? 'Delivery' : 'Pick-up' },
        ...(effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable && deliveryAddressValue
          ? [{ key: 'requestDeliveryAddress', label: 'Delivery Address', value: deliveryAddressValue }]
          : []),
      ]
      : [];
    const orderDetails = isMugOrder
      ? [
        'Product: Quaff Mug - Customize',
        'Mug specifications: 8 cm diameter · 9.5 cm tall; 20 × 8 cm curved wrap print area',
        `Mug packaging: ${t(selectedMugOption?.label ?? '')} (₱${mugPricePerUnit} per mug)`,
        `Payment method: ${paymentMethod === 'cash' ? 'Cash' : paymentMethod}`,
        `Fulfillment: ${effectiveFulfillmentMethod === 'delivery' ? 'Delivery' : 'Pick-up'}`,
        `Estimated product total: ₱${mugEstimatedTotal}`,
        ...(effectiveFulfillmentMethod === 'delivery'
          ? [
            `Shipping fee estimate: ₱${mugDeliveryFee}${deliveryBilledKilometers === null ? ' (minimum fee)' : ` (${deliveryBilledKilometers} km × ₱5)`}`,
            `Estimated total including delivery: ₱${mugEstimatedTotalWithDelivery}`,
          ]
          : []),
      ].join('\n')
      : showServiceOrderFields ? [
        serviceDetailsText,
        ...(isDocumentPrintingOrder && hasDocumentPrintEstimate
          ? [
            `Black-and-white pages: ${documentPrintBlackAndWhitePages} × ₱5 per page`,
            `Colored pages: ${documentPrintColoredPages} × ₱10 per page`,
            `Estimated price per copy: ₱${documentPrintPricePerCopy}`,
            `Estimated print total: ₱${documentPrintPricePerCopy} × ${documentPrintCopies} copies = ₱${documentPrintEstimatedTotal}`,
          ]
          : []),
        ...(isDocumentPrintingOrder && uploadedDesigns.some((attachment) => /^(data:application\/|data:text\/plain;)/i.test(attachment.dataUrl))
          ? [`${t('Attached print files:')} ${uploadedDesigns.filter((attachment) => /^(data:application\/|data:text\/plain;)/i.test(attachment.dataUrl)).map((attachment) => attachment.fileName.replace(/[^A-Za-z0-9._-]/g, '_').replace(/-+$/g, '_').slice(0, 120)).join(', ').slice(0, 400)}`]
          : []),
        `Payment method: ${paymentMethod === 'cash' ? 'Cash' : paymentMethod}`,
        `Fulfillment: ${effectiveFulfillmentMethod === 'delivery' ? 'Delivery' : 'Pick-up'}`,
        ...(effectiveFulfillmentMethod === 'delivery'
          ? [`Shipping fee estimate: ₱${mugDeliveryFee}${deliveryBilledKilometers === null ? ' (minimum fee)' : ` (${deliveryBilledKilometers} km × ₱5)`}`]
          : []),
      ].filter(Boolean).join('\n') : '';
    const payload: InquiryDraft = {
      ...draft,
      contactInfo: hideContactFields && customerPhoneNumber ? customerPhoneNumber : draft.contactInfo,
      serviceId: isContact ? 'General Inquiry' : draft.serviceId,
      quantity: isDocumentPrintingOrder && Number.isInteger(documentPrintCopies) && documentPrintCopies >= 1
        ? Math.min(999, documentPrintCopies)
        : Math.max(1, Math.min(999, Math.round(Number(draft.quantity) || 1))),
      imageDataUrl: uploadedDesigns[0]?.dataUrl ?? draft.imageDataUrl ?? activeInitialImageDataUrl,
      attachmentFileName: uploadedDesigns[0]?.fileName,
      attachments: uploadedDesigns.length ? uploadedDesigns : undefined,
      orderFieldAnswers: [
        ...orderFieldAnswers,
        ...(initialOrderFieldAnswers ?? []).filter((answer) => answer.key.startsWith('bambooEngraving')),
        ...fulfillmentAnswers,
      ],
      message: [draft.message.trim(), orderDetails, addressText ? `${t('Delivery/pickup address')}: ${addressText}` : '']
        .filter(Boolean)
        .join('\n\n'),
    };

    const validation = validateInquiryDraft(payload, {
      requireService: !isContact,
      requireEmail: isContact,
      requirePhPhone: !hideContactFields || showCustomerPhoneField,
    });
    setErrors(validation);
    let hasServiceFieldErrors = false;

    if (showServiceOrderFields) {
      const nextFieldErrors: Record<string, string> = {};
      visibleServiceOrderFields.forEach((field) => {
        const value = (field.key === 'mugPackaging'
          ? selectedMugOption?.label ?? ''
          : field.key === 'engravingItem'
            ? laserEngravingItem
          : field.key === 'engravingPlacement'
            ? laserEngravingPlacement
          : field.key === 'keychainDimensions'
            ? keychainSizeValue
            : activeServiceFieldValues[field.key] ?? '').trim();
        const isRequired = isServiceOrderFieldRequired(field, activeServiceFieldValues);
        if (isRequired && !(field.requiredWithoutArtwork && hasAttachedArtwork) && (field.kind === 'artwork' ? !hasCustomerUpload : field.kind === 'checkbox' ? value !== 'true' : !value)) {
          nextFieldErrors[field.key] = field.kind === 'artwork'
            ? 'Upload a photo or file before submitting this request.'
            : 'This field is required.';
        } else if (value && field.kind === 'number' && !Number.isFinite(Number(value))) {
          nextFieldErrors[field.key] = 'Enter a valid number.';
        } else if (value && field.kind === 'number' && ((field.min !== undefined && Number(value) < field.min) || (field.max !== undefined && Number(value) > field.max))) {
          nextFieldErrors[field.key] = 'Enter a value within the allowed range.';
        } else if (value && field.validation === 'whole-number' && !/^\d+$/.test(value)) {
          nextFieldErrors[field.key] = 'Enter a whole number.';
        } else if (value && field.validation === 'positive-whole-number' && (!/^\d+$/.test(value) || Number(value) < 1)) {
          nextFieldErrors[field.key] = 'Enter a whole number greater than zero.';
        } else if (value && field.kind === 'select' && !field.options?.includes(value)) {
          nextFieldErrors[field.key] = 'Choose one of the listed options.';
        } else if (value && field.validation === 'calendar-year' && !/^\d{4}$/.test(value)) {
          nextFieldErrors[field.key] = 'Enter a four-digit year.';
        } else if (value && field.maxLength !== undefined && value.length > field.maxLength) {
          nextFieldErrors[field.key] = `Use ${field.maxLength} characters or fewer.`;
        } else if (value && field.kind === 'date' && (!/^\d{4}-\d{2}-\d{2}$/.test(value) || Number.isNaN(new Date(`${value}T00:00:00.000Z`).getTime()) || new Date(`${value}T00:00:00.000Z`).toISOString().slice(0, 10) !== value)) {
          nextFieldErrors[field.key] = 'Enter a valid date.';
        } else if (value && field.kind === 'date' && field.validation === 'today-or-future' && value < getLocalDateInputValue()) {
          nextFieldErrors[field.key] = 'Choose today or a future date.';
        }
      });
      if (isDocumentPrintingOrder
        && /^\d+$/.test(activeServiceFieldValues.pageCount ?? '')
        && /^\d+$/.test(activeServiceFieldValues.coloredPageCount ?? '')
        && Number(activeServiceFieldValues.coloredPageCount) > Number(activeServiceFieldValues.pageCount)) {
        nextFieldErrors.coloredPageCount = 'Colored pages cannot exceed the total page count.';
      }
      setServiceFieldErrors(nextFieldErrors);
      hasServiceFieldErrors = Object.keys(nextFieldErrors).length > 0;
    }

    if (hideContactFields && (validation.customerName || validation.email)) {
      setSubmitError('Please complete your customer account details before submitting your request.');
      focusFirstInvalidControl(form);
      return;
    }
    if (hasServiceFieldErrors || hasValidationErrors(validation)) {
      setSubmitError('Please correct the highlighted fields before continuing.');
      focusFirstInvalidControl(form);
      return;
    }

    if (payload.message.length > 2000) {
      setSubmitError('Shorten your request so it fits with the selected address.');
      return;
    }

    if (!customerSession && onGuestSubmit) {
      onGuestSubmit();
      return;
    }

    if (!existingInquiry && !isContact) {
      const fingerprint = JSON.stringify({
        customerName: payload.customerName,
        contactInfo: payload.contactInfo,
        email: payload.email,
        serviceId: payload.serviceId,
        message: payload.message,
        orderFieldAnswers: payload.orderFieldAnswers,
        quantity: payload.quantity,
        reservationFee: payload.reservationFee,
        imageDataUrl: payload.imageDataUrl,
        attachmentFileName: payload.attachmentFileName,
        attachments: payload.attachments?.map(({ id, fileName }) => ({ id, fileName })),
      });
      if (submissionFingerprintRef.current !== fingerprint || !submissionKeyRef.current) {
        submissionKeyRef.current = createRequestSubmissionKey();
        submissionFingerprintRef.current = fingerprint;
      }
      payload.submissionKey = submissionKeyRef.current;
    }

    if (submitText && !isContact && !existingInquiry) {
      setReviewPayload(payload);
      setReviewedServiceSettingsSignature(serviceSettingsSignature);
      setSubmitError(null);
      setReviewOpen(true);
      return;
    }

    void saveInquiry(payload);
  }

  async function saveInquiry(payload: InquiryDraft) {
    if (saveInFlightRef.current) return;
    saveInFlightRef.current = true;
    setIsSaving(true);
    setSubmitError(null);
    try {
      const saved = existingInquiry
        ? updateInquiry(existingInquiry.id, payload)
        : await createInquiry(payload);
      if (!existingInquiry && !onSubmitted) setSubmittedInquiry(saved);
      setReviewOpen(false);
      onSubmitted?.(saved);
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to save inquiry.');
    } finally {
      saveInFlightRef.current = false;
      setIsSaving(false);
    }
  }

  function handleConfirmRequest() {
    if (!reviewPayload) return;
    if (reviewedServiceSettingsSignature !== serviceSettingsSignature) {
      setReviewOpen(false);
      setSubmitError(t('This service was updated while you were reviewing. Please review the latest details and prices before submitting.'));
      return;
    }
    void saveInquiry(reviewPayload);
  }

  function handleReset() {
    submissionKeyRef.current = null;
    submissionFingerprintRef.current = null;
    const resetServiceId = draft.serviceId || resolvedInitialService;
    const resetToInitialService = resetServiceId === resolvedInitialService;
    setSubmittedInquiry(null);
    setDraft({
      customerName: customerSession?.fullName ?? '',
      contactInfo: showAddressControl ? customerPhoneNumber : '',
      email: customerSession?.email ?? '',
      serviceId: resetServiceId,
      message: isMugOrder ? '' : resetToInitialService ? initialMessage ?? '' : '',
      quantity: initialQuantity,
      imageDataUrl: resetToInitialService ? initialImageDataUrl : undefined,
    });
    setActiveInitialImageDataUrl(resetToInitialService ? initialImageDataUrl : undefined);
    setServiceFieldValues((current) => ({
      ...current,
      [resetServiceId]: getInitialServiceOrderValues(getServiceOrderFields(services.find((service) => service.id === resetServiceId))),
    }));
    setServiceFieldErrors({});
    setLocalMugPackaging(mugImageOptions[0]?.id ?? 'no-box');
    onMugPackagingChange?.(mugImageOptions[0]?.id ?? 'no-box');
    setPaymentMethod('cash');
    setFulfillmentMethod(isAndiliAddress(customerAddresses[0]) ? 'delivery' : 'pickup');
    setTypedDeliveryAddress('');
    setDeliveryAddressError(null);
    setUploadedDesigns([]);
    setUploadErrors([]);
    setIsReadingUploads(false);
    setErrors({});
    setSubmitError(null);
  }

  function renderSelectedAttachments(skipFirst = false) {
    return uploadedDesigns.slice(skipFirst ? 1 : 0).map((attachment) => (
      <div key={attachment.id} className="flex min-w-0 flex-col gap-3 rounded-xl border border-[#e5e7eb] bg-white p-3 sm:flex-row sm:items-center">
        {attachment.dataUrl.startsWith('data:image/')
          ? <img src={attachment.dataUrl} alt={`${t('Preview')}: ${attachment.fileName}`} loading="lazy" className="h-20 w-20 shrink-0 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
          : <div className="grid h-20 w-20 shrink-0 place-items-center rounded-lg border border-[#e5e7eb] bg-[#f8fafc] text-[#087fa1]"><FileText size={28} aria-hidden="true" /></div>}
        <div className="min-w-0 flex-1">
          <p className="break-all text-sm font-medium text-[#333333]">{attachment.fileName}</p>
          <p className="mt-1 text-xs text-[#6b7280]">{t(attachment.dataUrl.startsWith('data:image/') ? 'Image attached to your request.' : 'File attached to your request.')}</p>
        </div>
        <button type="button" onClick={() => removeUploadedDesign(attachment.id)} aria-label={`${t('Remove')} ${attachment.fileName}`} className="min-h-11 shrink-0 rounded-lg border border-[#d1d5db] px-3 py-2 text-sm font-medium text-[#333333] transition-colors hover:bg-[#f7f7f7]">{t('Remove')}</button>
      </div>
    ));
  }

  function renderUploadActions(fieldErrorId?: string) {
    const isFieldInvalid = Boolean(artworkField && serviceFieldErrors[artworkField.key]);
    return (
      <>
        <div className="flex flex-wrap gap-2">
          <button type="button" disabled={isReadingUploads} aria-invalid={isFieldInvalid} aria-describedby={isFieldInvalid ? fieldErrorId : undefined} onClick={() => uploadInputRef.current?.click()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-[#0799bf] bg-white px-3.5 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#eefaff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] disabled:cursor-wait disabled:opacity-60">
            <Upload size={16} aria-hidden="true" />{t(canUploadDocuments ? uploadedDesigns.length ? 'Add images or files' : 'Choose images or files' : uploadedDesigns.length ? 'Add images' : 'Choose images')}
          </button>
          {canUploadDocuments && <button type="button" disabled={isReadingUploads} aria-invalid={isFieldInvalid} aria-describedby={isFieldInvalid ? fieldErrorId : undefined} onClick={() => documentUploadInputRef.current?.click()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-[#0799bf] bg-white px-3.5 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#eefaff] disabled:cursor-wait disabled:opacity-60">{t(uploadedDesigns.length ? 'Add files' : 'Choose files')}</button>}
        </div>
        {isReadingUploads && <p role="status" className="text-xs text-[#6b7280]">{t('Reading selected files…')}</p>}
        {uploadErrors.map((error, index) => <p key={`${error}-${index}`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(error)}</p>)}
      </>
    );
  }

  const reviewAttachments = reviewPayload
    ? reviewPayload.attachments?.length
      ? reviewPayload.attachments
      : reviewPayload.imageDataUrl
        ? [{ id: 'request-preview', dataUrl: reviewPayload.imageDataUrl, fileName: reviewPayload.attachmentFileName ?? t('Product preview attached to request') }]
        : []
    : [];

  if (submittedInquiry) {
    const service = services.find((s) => s.id === submittedInquiry.serviceId);
    return (
      <div
        className={
          isContact
            ? 'rounded-[12px] border border-[#EAEAEA] bg-white p-6 sm:p-[1.875rem] shadow-[0_8px_30px_-18px_rgba(0,0,0,0.08)]'
            : 'rounded-xl border border-[#EAEAEA] bg-[var(--surface-soft)] p-5'
        }
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#38BDF8] text-black">
              <CheckCircle2 className="h-4 w-4" aria-hidden="true" />
            </span>
            <div>
              <h2 className="heading-style-h6">
                {t(successTitle ?? (isContact ? 'Message Sent' : 'Order request submitted'))}
              </h2>
              <p className="font-mono-code text-xs text-[var(--ink-muted)]">
                {submittedInquiry.referenceCode}
              </p>
            </div>
          </div>
          <StatusBadge status={submittedInquiry.status} />
        </div>

        <dl className="mt-4 space-y-2 border-t border-[var(--line)] pt-3 text-sm">
          <div className="flex justify-between gap-3">
            <dt className="text-[var(--ink-muted)]">{t('Customer')}</dt>
            <dd className="font-medium text-black">{submittedInquiry.customerNameSnapshot}</dd>
          </div>
          {service && (
            <div className="flex justify-between gap-3">
              <dt className="text-[var(--ink-muted)]">{t('Service')}</dt>
              <dd className="font-medium text-black">{t(service.serviceName)}</dd>
            </div>
          )}
        </dl>

        <div className="mt-5">
          <div className="space-y-2">
            {successLinkTo && successLinkLabel && (
              <Link to={successLinkTo} className="btn-lime-clean flex w-full items-center justify-center">
                {t(successLinkLabel)}
              </Link>
            )}
            <button type="button" onClick={handleReset} className="btn-lime-clean w-full">
              {t(successTitle ? 'Start another request' : isContact ? 'Send Another Message' : 'New order request')}
            </button>
          </div>
        </div>
      </div>
    );
  }

  const inputClass = (hasErr: boolean) =>
    `h-11 w-full rounded-[10px] border bg-[#FEFEFE] px-4 py-2 text-sm text-black placeholder:text-[#9CA3AF] ${hasErr ? 'border-[#C8004B]' : 'border-[#DCDCDC]'
    }`;

  return (
    <form
      onSubmit={handleSubmit}
      noValidate
      className={
        isContact
          ? 'rounded-[12px] border border-[#EAEAEA] bg-white p-6 sm:p-[1.875rem] shadow-[0_8px_30px_-18px_rgba(0,0,0,0.08)]'
          : 'space-y-5'
      }
    >
      {submitError && (
        <div
          role="alert"
          className="mb-4 rounded-[10px] border border-[#C8004B] bg-[#FFF5F8] px-4 py-2.5 text-sm font-medium text-[#A3003D]"
        >
          {t(submitError)}
        </div>
      )}

      <input
        ref={uploadInputRef}
        type="file"
        multiple
        accept={canUploadDocuments
          ? "image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp,.jpg,.jpeg,.png,.webp,.gif,.avif,.bmp,.pdf,.doc,.docx,.txt,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
          : "image/jpeg,image/png,image/webp,image/gif,image/avif,image/bmp,.jpg,.jpeg,.png,.webp,.gif,.avif,.bmp"}
        className="sr-only"
        aria-label={t('Upload Photo / Design')}
        onChange={(event) => void handleDesignUpload(event.target.files ?? undefined, canUploadDocuments ? 'mixed' : 'image')}
      />
      <input
        ref={documentUploadInputRef}
        type="file"
        multiple
        accept=".pdf,.doc,.docx,.txt,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,text/plain"
        disabled={!canUploadDocuments}
        className="sr-only"
        aria-label={t('Upload a document file')}
        onChange={(event) => void handleDesignUpload(event.target.files ?? undefined, 'file')}
      />

      <div className="space-y-5">
        {onCancelEdit && (
          <button
            type="button"
            onClick={onCancelEdit}
            className="inline-flex items-center gap-1.5 text-sm font-medium text-[var(--ink-muted)] transition-colors hover:text-black cursor-pointer"
          >
            <ArrowLeft className="h-4 w-4" aria-hidden="true" />
            {t('Back to chat')}
          </button>
        )}

        {!hideContactFields && <div className="flex flex-col gap-2">
          <label htmlFor={`inquiry-name-${mode}`} className="text-sm font-medium text-[#222222]">
            {t('Full name')}
          </label>
          <input
            id={`inquiry-name-${mode}`}
            name="customerName"
            type="text"
            autoComplete="name"
            maxLength={100}
            value={draft.customerName}
            onChange={(e) => handleChange('customerName', e.target.value)}
            aria-invalid={Boolean(errors.customerName)}
            aria-describedby={errors.customerName ? `inquiry-name-${mode}-error` : undefined}
            placeholder={t('Your name')}
            className={inputClass(Boolean(errors.customerName))}
          />
          {errors.customerName && (
            <p id={`inquiry-name-${mode}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(errors.customerName)}</p>
          )}
        </div>}

        {hideContactFields && customerProfileStatus === 'loading' && (
          <p role="status" className="rounded-lg border border-[#DCE8ED] bg-[#F5FAFC] px-3 py-2 text-sm text-[#536F79]">
            {t('Loading your customer profile. Please wait before submitting your request.')}
          </p>
        )}
        {hideContactFields && customerProfileStatus === 'error' && (
          <p role="alert" className="rounded-lg border border-[#FECACA] bg-[#FEF2F2] px-3 py-2 text-sm text-[#B91C1C]">
            {t('We could not load your customer profile, so we cannot confirm the phone number for this request. Refresh the page and try again.')}
          </p>
        )}

        {showCustomerPhoneField && <div className="flex flex-col gap-2">
          <label htmlFor={`inquiry-phone-${mode}`} className="text-sm font-medium text-[#222222]">
            {t('Phone number')}
            {hideContactFields && !customerPhoneNumber && customerProfileStatus === 'loaded' && <span className="ml-1 text-[#C8004B" aria-hidden="true">*</span>}
          </label>
          <div
            data-invalid={errors.contactInfo ? 'true' : 'false'}
            className={`ph-phone-field flex h-11 w-full items-center overflow-hidden rounded-[10px] border bg-[#FEFEFE] ${errors.contactInfo ? 'border-[#C8004B]' : 'border-[#DCDCDC]'
              }`}
          >
            <div className="flex h-full items-center gap-1.5 border-r border-[#DCDCDC] bg-[#FAFAFA] px-3 text-xs font-medium text-[#444444] shrink-0">
              <PhilippinesFlagIcon />
              <span>PH</span>
            </div>
            <input
              id={`inquiry-phone-${mode}`}
              name="contactInfo"
              type="tel"
              inputMode="numeric"
              autoComplete="tel-national"
              maxLength={24}
              value={draft.contactInfo}
              onChange={(e) => handlePhoneChange(e.target.value)}
              onBlur={handlePhoneBlur}
              required={hideContactFields && !customerPhoneNumber && customerProfileStatus === 'loaded'}
              aria-invalid={Boolean(errors.contactInfo)}
              aria-describedby={errors.contactInfo ? `inquiry-phone-${mode}-error` : undefined}
              placeholder={t('Your phone number')}
              className="h-full min-w-0 flex-1 border-0 bg-transparent px-3.5 text-sm text-black placeholder:text-[#9CA3AF] tabular-nums focus:outline-none"
            />
          </div>
          {errors.contactInfo && (
            <p id={`inquiry-phone-${mode}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(errors.contactInfo)}</p>
          )}
        </div>}

        {!hideContactFields && <div className="flex flex-col gap-2">
          <label htmlFor={`inquiry-email-${mode}`} className="text-sm font-medium text-[#222222]">
            {t('Email Address')}
          </label>
          <input
            id={`inquiry-email-${mode}`}
            name="email"
            type="email"
            autoComplete="email"
            maxLength={120}
            value={draft.email ?? ''}
            onChange={(e) => handleEmailChange(e.target.value)}
            onBlur={handleEmailBlur}
            aria-invalid={Boolean(errors.email)}
            aria-describedby={errors.email ? `inquiry-email-${mode}-error` : undefined}
            placeholder={t('Your email')}
            className={inputClass(Boolean(errors.email))}
          />
          {errors.email && (
            <p id={`inquiry-email-${mode}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(errors.email)}</p>
          )}
        </div>}

        {!isContact && !hideServiceSelect && (
          <div className="flex flex-col gap-2">
            <label id={`inquiry-service-label-${mode}`} htmlFor={`inquiry-service-${mode}`} className="text-sm font-medium text-[#222222]">
              {t('Service of Interest')}
            </label>
            <ContainedDropdown
              id={`inquiry-service-${mode}`}
              name="serviceId"
              value={draft.serviceId}
              onChange={handleServiceChange}
              ariaLabelledBy={`inquiry-service-label-${mode}`}
              ariaDescribedBy={errors.serviceId ? `inquiry-service-${mode}-error` : undefined}
              invalid={Boolean(errors.serviceId)}
              placeholder={t('Select a service...')}
              options={services.map((service) => ({
                value: service.id,
                label: `${t(service.serviceName)} (${service.pricePhp})`,
              }))}
              className={inputClass(Boolean(errors.serviceId))}
            />
            {errors.serviceId && <p id={`inquiry-service-${mode}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(errors.serviceId)}</p>}
            {selectedService && !errors.serviceId && (
              <p className="text-xs text-[var(--ink-muted)] tabular-nums">
                {selectedService.pricePhp} · {selectedService.reservationFeePhp}
              </p>
            )}
          </div>
        )}

        {isMugOrder && (
          <section className="space-y-4" aria-label={t('Mug order options')}>
            <header>
              <h3 className="text-base font-semibold text-[#222222]">{t('Customize your mug')}</h3>
              <p className="mt-1 text-sm leading-5 text-[#6b7280]">{t('Add a design and include any optional instructions.')}</p>
            </header>
            {mugPackagingServiceField && (
              <fieldset className={`${mugOrderCardClass} space-y-3`}>
                <legend className="text-sm font-semibold text-[#222222]">
                  {t(mugPackagingServiceField.label)}
                  {isServiceOrderFieldRequired(mugPackagingServiceField, activeServiceFieldValues) && <span className="ml-1 text-[#087fa1]">*</span>}
                </legend>
                <div className="grid grid-cols-2 gap-2" role="group" aria-label={t(mugPackagingServiceField.label)}>
                  {mugImageOptions.map((option) => {
                    const selected = selectedMugOption?.id === option.id;
                    const optionEnabled = !mugPackagingServiceField.options?.length || mugPackagingServiceField.options.includes(option.label);
                    if (!optionEnabled) return null;
                    return (
                      <button
                        key={option.id}
                        type="button"
                        aria-label={`${t(option.label)}, ₱${option.pricePhp} ${t('per mug')}`}
                        aria-pressed={selected}
                        aria-invalid={Boolean(serviceFieldErrors[mugPackagingServiceField.key])}
                        aria-describedby={serviceFieldErrors[mugPackagingServiceField.key] ? `service-order-${mode}-mugPackaging-error` : undefined}
                        onClick={() => handleMugPackagingChange(option.id)}
                        className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${serviceFieldErrors[mugPackagingServiceField.key] ? 'border-[#C8004B]' : ''}`}
                      >
                        <span className="flex h-[4.6rem] w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb]">
                          <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full max-w-full object-contain" />
                        </span>
                        <span className={`text-sm font-semibold ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{t(option.label)}</span>
                        <span className="text-xs text-[#68747a]">₱{option.pricePhp} {t('per mug')}</span>
                      </button>
                    );
                  })}
                </div>
                {serviceFieldErrors[mugPackagingServiceField.key] && (
                  <p id={`service-order-${mode}-mugPackaging-error`} role="alert" className="text-xs font-medium text-[#A3003D]">
                    {t(serviceFieldErrors[mugPackagingServiceField.key] ?? '')}
                  </p>
                )}
              </fieldset>
            )}

            <div className="space-y-4">
              <div
                className={`${mugOrderCardClass} space-y-3 ${artworkField && serviceFieldErrors[artworkField.key] ? 'border-[#C8004B] ring-1 ring-[#C8004B]/20' : ''}`}
              >
                <div>
                  <p className="text-sm font-semibold text-[#222222]">{t(artworkField?.label ?? 'Upload image or file')}{!artworkUploadIsRequired && <span className="ml-2 text-xs font-normal text-[#6b7280]">{t('Optional')}</span>}</p>
                  {artworkField?.helperText && <p id={`mug-upload-help-${mode}`} className="mt-1 text-xs leading-5 text-[#6b7280]">{t(artworkField.helperText)}</p>}
                  <p className="mt-1 text-xs leading-5 text-[#6b7280]">{t(uploadSizeNote)}</p>
                </div>
                <div aria-live="polite" className="space-y-2">{renderSelectedAttachments()}</div>
                {renderUploadActions(`service-order-${mode}-${artworkField?.key ?? 'artwork'}-error`)}
                {artworkField && serviceFieldErrors[artworkField.key] && <p id={`service-order-${mode}-${artworkField.key}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(serviceFieldErrors[artworkField.key] ?? '')}</p>}
              </div>

              <div className={`${mugOrderCardClass} flex flex-col gap-3`}>
                <label htmlFor={`inquiry-message-${mode}`} className="block text-sm font-semibold text-[#222222]">
                  {t(messageLabel ?? 'Instruction (Optional)')}
                </label>
                <textarea
                  id={`inquiry-message-${mode}`}
                  name="message"
                  rows={4}
                  maxLength={2000}
                  value={draft.message}
                  onChange={(event) => handleChange('message', event.target.value)}
                  onBlur={handleMessageBlur}
                  aria-invalid={Boolean(errors.message)}
                  placeholder={t('Add a name, message, or design instructions (optional).')}
                  className={`min-h-32 w-full flex-1 rounded-xl border bg-white px-4 py-3 text-sm leading-6 text-[#333333] placeholder:text-[#9ca3af] transition-colors focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/20 ${errors.message ? 'border-[#C8004B]' : 'border-[#dedede]'}`}
                />
                {errors.message && <p className="text-xs font-medium text-[#A3003D]">{t(errors.message)}</p>}
              </div>

              <div className={`${mugOrderCardClass} space-y-3`}>
                <label htmlFor={`inquiry-quantity-${mode}`} className="block text-sm font-semibold text-[#222222]">
                  {t('Quantity')}
                </label>
                <div className="inline-flex h-11 w-fit overflow-hidden rounded-lg border border-[#dedede] bg-white">
                  <button
                    type="button"
                    aria-label={t('Decrease quantity')}
                    disabled={(draft.quantity ?? 1) <= 1}
                    onClick={() => handleChange('quantity', Math.max(1, (draft.quantity ?? 1) - 1))}
                    className="inline-flex w-11 items-center justify-center text-[#777777] transition-colors hover:bg-[#f7f7f7] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Minus size={14} aria-hidden="true" />
                  </button>
                  <input
                    id={`inquiry-quantity-${mode}`}
                    name="quantity"
                    type="number"
                    min={1}
                    max={999}
                    step={1}
                    value={draft.quantity ?? 1}
                    onChange={(event) => handleChange('quantity', Math.max(1, Math.min(999, Math.round(Number(event.target.value) || 1))))}
                    className="quantity-input h-full w-14 border-x border-[#dedede] bg-transparent text-center text-sm font-medium text-[#333333] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#0799bf]"
                  />
                  <button
                    type="button"
                    aria-label={t('Increase quantity')}
                    disabled={(draft.quantity ?? 1) >= 999}
                    onClick={() => handleChange('quantity', Math.min(999, (draft.quantity ?? 1) + 1))}
                    className="inline-flex w-11 items-center justify-center text-[#777777] transition-colors hover:bg-[#f7f7f7] disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    <Plus size={14} aria-hidden="true" />
                  </button>
                </div>
              </div>
            </div>

            <div className={`${mugOrderCardClass} space-y-2`}>
              <label htmlFor={`mug-payment-${mode}`} className="block text-sm font-semibold text-[#222222]">{t('Payment method')}</label>
              <ContainedDropdown
                id={`mug-payment-${mode}`}
                name="mugPayment"
                value={paymentMethod}
                onChange={(nextValue) => setPaymentMethod(nextValue as 'cash')}
                options={[{ value: 'cash', label: t('Cash') }]}
                className="h-11 w-full rounded-lg border border-[#dedede] bg-white px-3 text-sm text-[#333333] outline-none transition-colors focus:border-[#0799bf] focus:ring-2 focus:ring-[#0799bf]/20"
              />
            </div>

            <div className={`${mugOrderCardClass} space-y-2`}>
              {renderFulfillmentChoices()}
            </div>

          </section>
        )}

        {showServiceOrderFields && selectedService && renderedServiceOrderFields.length > 0 && (
          <section className={`${mugOrderCardClass} space-y-4`} aria-labelledby={`service-order-fields-title-${mode}`}>
            <header>
              <h3 id={`service-order-fields-title-${mode}`} className="text-base font-semibold text-[#222222]">{t('Service options')}</h3>
              <p className="mt-1 text-sm leading-5 text-[#6b7280]">{t(isSintraBoardOrder ? 'Choose a board size and orientation, then describe or attach your artwork.' : selectedService.inquiryGuidance)}</p>
              {isCalendarOrder && calendarTemplateCount === 0 && <p role="status" className="mt-3 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] px-3.5 py-3 text-sm leading-5 text-[#536F79]">{t('No calendar templates are available right now. You can still send your calendar details, and the shop can confirm a design with you.')}</p>}
            </header>
            {!hasVisualServiceOptions && selectedService.imageSrc && (
              <figure className="flex min-w-0 items-center gap-3 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] p-2.5">
                <img src={selectedService.imageSrc} alt={`${selectedService.serviceName} service example`} className="h-20 w-28 shrink-0 rounded-lg bg-white object-cover" />
                <figcaption className="min-w-0">
                  <span className="block text-xs font-semibold text-[#536F79]">{t('Service photo')}</span>
                  <span className="mt-1 block text-sm font-semibold text-[#303030]">{t(selectedService.serviceName)}</span>
                </figcaption>
              </figure>
            )}
            <div className="grid gap-4 sm:grid-cols-2">
              {renderedServiceOrderFields.map((field) => {
                const fieldId = `service-order-${mode}-${field.key}`;
                const fieldValue = field.key === 'mugPackaging'
                  ? selectedMugOption?.label ?? ''
                  : field.key === 'engravingItem'
                    ? laserEngravingItem
                  : field.key === 'engravingPlacement'
                    ? laserEngravingPlacement
                  : field.key === 'keychainDimensions'
                    ? keychainSizeValue
                    : activeServiceFieldValues[field.key] ?? '';
                const fieldError = serviceFieldErrors[field.key];
                const fieldRequired = isServiceOrderFieldRequired(field, activeServiceFieldValues)
                  && !(field.requiredWithoutArtwork && hasAttachedArtwork);
                return (
                  <div key={field.key} className={`flex min-w-0 flex-col gap-2 ${field.kind === 'textarea' || field.kind === 'artwork' ? 'sm:col-span-2' : ''}`}>
                    {field.kind !== 'checkbox' && ((field.key === 'boardSize' && isSintraBoardOrder) || (field.key === 'mugPackaging' && isMugOrder) || (field.key === 'keychainDimensions' && isKeychainOrder) || (field.key === 'engravingItem' && isLaserEngravingOrder) || (field.key === 'calendarTemplate' && selectedService.id === 'a4-calendar') || (field.key === 'magnetStyle' && isMagnetOrder) ? (
                      <span id={`${fieldId}-label`} className="text-sm font-semibold text-[#222222]">
                        {t(field.label)}{fieldRequired && <span className="ml-1 text-[#087fa1]">*</span>}
                      </span>
                    ) : (
                      <label id={`${fieldId}-label`} htmlFor={fieldId} className="text-sm font-semibold text-[#222222]">
                        {t(field.label)}{fieldRequired && <span className="ml-1 text-[#087fa1]">*</span>}
                      </label>
                    ))}
                    {field.key === 'boardSize' && isSintraBoardOrder ? (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-labelledby={`${fieldId}-label`}>
                        {field.options?.map((option) => {
                          const selected = fieldValue === option;
                          return (
                            <button
                              key={option}
                              type="button"
                              aria-label={`${t('Select board size')} ${t(option)}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleServiceFieldChange(field.key, option)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-[4.6rem] w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb]">
                                <img src={getServiceImageOptions(selectedService, 'boardSize').find((imageOption) => imageOption.label === option)?.imageSrc ?? getSintraBoardSizeImage(option, selectedService.sintraBoardSizeImages, selectedService.imageSrc || '/services/sintra-board.jpg')} alt="" aria-hidden="true" className="h-full max-w-full object-contain" />
                              </span>
                              <span className={`text-xs font-semibold ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{t(option)}</span>
                              <span className="text-[11px] text-[#68747a]">₱{getServiceImageOptions(selectedService, 'boardSize').find((imageOption) => imageOption.label === option)?.pricePhp ?? selectedService.basePricePhp ?? 0} {t('per item')}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : field.key === 'mugPackaging' && isMugOrder ? (
                      <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby={`${fieldId}-label`}>
                        {mugImageOptions.map((option) => {
                          const selected = selectedMugOption?.id === option.id;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              aria-label={`${t(option.label)}, ₱${option.pricePhp} ${t('per mug')}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleMugPackagingChange(option.id)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-[4.6rem] w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb]">
                                <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full max-w-full object-contain" />
                              </span>
                              <span className={`text-sm font-semibold ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{t(option.label)}</span>
                              <span className="text-xs text-[#68747a]">₱{option.pricePhp} {t('per mug')}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : field.key === 'keychainDimensions' && isKeychainOrder ? (
                      <div className="grid grid-cols-2 gap-2" role="group" aria-labelledby={`${fieldId}-label`}>
                        {keychainImageOptions.map((option) => {
                          const selected = fieldValue === option.label;
                          return (
                            <button
                              key={option.id}
                              type="button"
                              aria-label={`${t('Select keychain size')} ${option.label}, ₱${option.pricePhp}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleServiceFieldChange(field.key, option.label)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-[4.6rem] w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb] p-1">
                                <img src={option.imageSrc} alt="" aria-hidden="true" className="h-full max-w-full rounded-md object-contain" />
                              </span>
                              <span className={`text-sm font-semibold ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{option.label}</span>
                              <span className="text-[11px] text-[#68747a]">₱{option.pricePhp} {t('per item')}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : field.key === 'engravingItem' && isLaserEngravingOrder ? (
                      <div className="grid grid-cols-3 gap-2" role="group" aria-labelledby={`${fieldId}-label`}>
                        {engravingImageOptions.map((item) => {
                          const selected = laserEngravingItem === item.label;
                          return (
                            <button
                              key={item.id}
                              type="button"
                              aria-label={`${t('Select item to engrave')}: ${t(item.label)}, ₱${item.pricePhp}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleServiceFieldChange(field.key, item.label)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-[4.6rem] w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb] p-1">
                                <img src={item.imageSrc} alt="" aria-hidden="true" className="h-full max-w-full object-contain" />
                              </span>
                              <span className={`text-xs font-semibold leading-tight ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{t(item.label)}</span>
                              <span className="text-[11px] text-[#68747a]">₱{item.pricePhp} {t('per item')}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : field.key === 'calendarTemplate' && selectedService.id === 'a4-calendar' ? (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-labelledby={`${fieldId}-label`}>
                        {(selectedService.calendarTemplates ?? []).filter((template) => template.isActive).map((template) => {
                          const selected = fieldValue === template.name;
                          return (
                            <button
                              key={template.id}
                              type="button"
                              aria-label={`${t('Select calendar template')}: ${template.name}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleServiceFieldChange(field.key, template.name)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-20 w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb] p-1">
                                <img src={template.imageSrc} alt="" aria-hidden="true" className="h-full max-w-full rounded-md object-contain" />
                              </span>
                              <span className={`text-sm font-semibold leading-tight ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{template.name}</span>
                              <span className="text-[11px] text-[#68747a]">₱{template.pricePhp ?? selectedService.basePricePhp ?? 0} {t('per item')}</span>
                            </button>
                          );
                        })}
                      </div>
                    ) : field.key === 'magnetStyle' && isMagnetOrder ? (
                      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3" role="group" aria-labelledby={`${fieldId}-label`}>
                        {field.options?.map((option, index) => {
                          const selected = fieldValue === option;
                          const imageOption = magnetImageOptions.find((item) => item.label === option);
                          return (
                            <button
                              key={`${option}-${index}`}
                              type="button"
                              aria-label={`${t('Select magnet style')}: ${t(option)}`}
                              aria-pressed={selected}
                              aria-invalid={Boolean(fieldError)}
                              aria-describedby={fieldError ? `${fieldId}-error` : undefined}
                              onClick={() => handleServiceFieldChange(field.key, option)}
                              className={`flex min-w-0 flex-col items-center gap-2 rounded-xl border p-2 text-center transition-colors focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] ${selected ? 'border-[#0799bf] bg-[#eaf8fc] shadow-[0_0_0_1px_rgba(7,153,191,0.14)]' : 'border-[#dedede] bg-white hover:border-[#9ccbd9] hover:bg-[#f8fcfd]'} ${fieldError ? 'border-[#C8004B]' : ''}`}
                            >
                              <span className="flex h-20 w-full items-center justify-center overflow-hidden rounded-lg bg-[#f7fafb] p-1">
                                <MagnetStyleImagePreview styleName={option} variantIndex={index} imageSrc={imageOption?.imageSrc} defaultImageSrc={imageOption?.defaultImageSrc} />
                              </span>
                              <span className={`text-sm font-semibold leading-tight ${selected ? 'text-[#087fa1]' : 'text-[#303030]'}`}>{t(option)}</span>
                              {imageOption && <span className="text-[10px] text-[#68747a]">₱{imageOption.pricePhp} {t('per item')}</span>}
                            </button>
                          );
                        })}
                      </div>
                    ) : field.kind === 'checkbox' ? (
                      <label htmlFor={fieldId} className={`flex min-h-11 items-center gap-3 rounded-xl border px-3.5 py-2.5 text-sm text-[#333333] ${fieldError ? 'border-[#C8004B]' : 'border-[#DCDCDC]'}`}>
                        <input id={fieldId} name={field.key} type="checkbox" checked={fieldValue === 'true'} onChange={(event) => handleServiceFieldChange(field.key, event.target.checked ? 'true' : 'false')} aria-invalid={Boolean(fieldError)} aria-required={fieldRequired} className="h-4 w-4 accent-[#0799bf]" />
                        <span>{t(field.label)}</span>
                      </label>
                    ) : field.kind === 'select' ? (
                      <>
                        <ContainedDropdown
                          id={fieldId}
                          name={field.key}
                          value={fieldValue}
                          onChange={(nextValue) => handleServiceFieldChange(field.key, nextValue)}
                          ariaLabelledBy={`${fieldId}-label`}
                          ariaDescribedBy={fieldError ? `${fieldId}-error` : undefined}
                          invalid={Boolean(fieldError)}
                          required={fieldRequired}
                          placeholder={t('Select an option')}
                          options={(field.options ?? []).map((option) => ({ value: option, label: t(option) }))}
                          className={inputClass(Boolean(fieldError))}
                        />
                      </>
                    ) : field.kind === 'textarea' ? (
                      <textarea
                        id={fieldId}
                        name={field.key}
                        rows={3}
                        maxLength={field.maxLength ?? 500}
                        value={fieldValue}
                        onChange={(event) => handleServiceFieldChange(field.key, event.target.value)}
                        aria-invalid={Boolean(fieldError)}
                        aria-required={fieldRequired}
                        placeholder={field.placeholder ? t(field.placeholder) : undefined}
                        className={`min-h-24 w-full rounded-[10px] border bg-[#FEFEFE] px-4 py-3 text-sm leading-6 text-black placeholder:text-[#9CA3AF] focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/20 ${fieldError ? 'border-[#C8004B]' : 'border-[#DCDCDC]'}`}
                      />
                    ) : (
                      <input
                        id={fieldId}
                        name={field.key}
                        type={field.validation === 'calendar-year' ? 'text' : field.kind === 'date' ? 'date' : field.kind === 'number' ? 'number' : 'text'}
                        inputMode={field.validation === 'calendar-year' || (field.kind === 'number' && field.validation) ? 'numeric' : field.kind === 'number' ? 'decimal' : undefined}
                        pattern={field.validation === 'calendar-year' ? '[0-9]{4}' : undefined}
                        maxLength={field.kind === 'date' || field.kind === 'number' ? undefined : field.maxLength ?? 160}
                        min={field.kind === 'date' && field.validation === 'today-or-future' ? getLocalDateInputValue() : field.min}
                        max={field.key === 'coloredPageCount' && Number.isInteger(documentPrintPages) ? documentPrintPages : field.max}
                        step={field.kind === 'number' && ['whole-number', 'positive-whole-number'].includes(field.validation ?? '') ? 1 : field.kind === 'number' ? 'any' : undefined}
                        value={fieldValue}
                        onChange={(event) => handleServiceFieldChange(field.key, event.target.value)}
                        aria-invalid={Boolean(fieldError)}
                        aria-required={fieldRequired}
                        placeholder={field.placeholder ? t(field.placeholder) : undefined}
                        className={inputClass(Boolean(fieldError))}
                      />
                    )}
                    {field.helperText && <p className="text-xs leading-5 text-[#6b7280]">{t(field.helperText)}</p>}
                    {field.kind === 'artwork' && <p className="text-xs leading-5 text-[#6b7280]">{t(uploadSizeNote)}</p>}
                    {fieldError && <p id={`${fieldId}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(fieldError)}</p>}
                  </div>
                );
              })}
            </div>
          </section>
        )}

        {showServiceOrderFields && !isMugOrder && selectedService && (
          <section
            className={`${mugOrderCardClass} space-y-3 ${artworkField && serviceFieldErrors[artworkField.key] ? 'border-[#C8004B] ring-1 ring-[#C8004B]/20' : ''}`}
            aria-labelledby={`service-design-title-${mode}`}
          >
            <header>
              <h3 id={`service-design-title-${mode}`} className="text-sm font-semibold text-[#222222]">{t(artworkField?.label ?? (isDocumentPrintingOrder ? 'Upload File or Image' : 'Upload image or file'))}{!artworkUploadIsRequired && <span className="ml-2 text-xs font-normal text-[#6b7280]">{t('Optional')}</span>}</h3>
              {artworkField?.helperText && <p id={`service-upload-help-${mode}`} className="mt-1 text-xs leading-5 text-[#6b7280]">{t(artworkField.helperText)}</p>}
              <p className="mt-1 text-xs leading-5 text-[#6b7280]">{t(uploadSizeNote)}</p>
            </header>
            {canUploadDocuments ? (
              <div className="flex flex-col gap-3 rounded-xl border border-[#e5e7eb] bg-white p-3 sm:flex-row sm:items-center">
                {uploadedDesign?.dataUrl.startsWith('data:image/') ? (
                  <img src={uploadedDesign.dataUrl} alt={t('Uploaded design preview')} className="h-20 w-20 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
                ) : uploadedDesign ? (
                  <div className="grid h-20 w-20 shrink-0 place-items-center rounded-lg border border-[#e5e7eb] bg-[#f8fafc] text-[#087fa1]">
                    <FileText size={28} aria-hidden="true" />
                  </div>
                ) : draft.imageDataUrl ? (
                  <img src={draft.imageDataUrl} alt={t('Product preview attached to request')} className="h-20 w-20 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
                ) : null}
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#333333]">{uploadedDesign?.name ?? (draft.imageDataUrl ? t('Product preview attached to request') : t('No file or image selected'))}</p>
                  <p className="mt-1 text-xs text-[#6b7280]">{uploadedDesign ? t(uploadedDesign.dataUrl.startsWith('data:image/') ? 'Image attached to your request.' : 'File attached to your request.') : t(emptyArtworkPrompt)}</p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={isReadingUploads} aria-invalid={Boolean(artworkField && serviceFieldErrors[artworkField.key])} aria-describedby={artworkField && serviceFieldErrors[artworkField.key] ? `service-order-${mode}-${artworkField.key}-error` : undefined} onClick={() => uploadInputRef.current?.click()} className="min-h-11 rounded-lg border border-[#0799bf] px-3 py-2 text-sm font-semibold text-[#087fa1] hover:bg-[#eefaff] disabled:opacity-60">{t(canUploadDocuments ? uploadedDesigns.length ? 'Add images or files' : 'Choose images or files' : uploadedDesigns.length ? 'Add images' : 'Choose images')}</button>
                  <button type="button" disabled={isReadingUploads} aria-invalid={Boolean(artworkField && serviceFieldErrors[artworkField.key])} aria-describedby={artworkField && serviceFieldErrors[artworkField.key] ? `service-order-${mode}-${artworkField.key}-error` : undefined} onClick={() => documentUploadInputRef.current?.click()} className="min-h-11 rounded-lg border border-[#0799bf] px-3 py-2 text-sm font-semibold text-[#087fa1] hover:bg-[#eefaff] disabled:opacity-60">{t(uploadedDesigns.length ? 'Add files' : 'Choose files')}</button>
                  {uploadedDesign && <button type="button" onClick={() => removeUploadedDesign()} aria-label={`${t('Remove')} ${uploadedDesign.name}`} className="min-h-11 rounded-lg border border-[#d1d5db] px-3 py-2 text-sm font-medium text-[#333333] hover:bg-[#f7f7f7]">{t('Remove')}</button>}
                </div>
              </div>
            ) : uploadedDesign ? (
              <div className="flex flex-col gap-3 rounded-xl border border-[#e5e7eb] bg-white p-3 sm:flex-row sm:items-center">
                <img src={uploadedDesign.dataUrl} alt={t('Uploaded design preview')} className="h-20 w-20 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-[#333333]">{uploadedDesign.name}</p>
                  <p className="mt-1 text-xs text-[#6b7280]">{t('Image attached to your request.')}</p>
                </div>
                <div className="flex gap-2">
                  <button type="button" disabled={isReadingUploads} onClick={() => uploadInputRef.current?.click()} className="rounded-lg border border-[#d1d5db] px-3 py-2 text-sm font-medium text-[#333333] hover:bg-[#f7f7f7] disabled:opacity-60">{t('Add images')}</button>
                  <button type="button" onClick={() => removeUploadedDesign()} aria-label={`${t('Remove')} ${uploadedDesign.name}`} className="rounded-lg border border-[#d1d5db] px-3 py-2 text-sm font-medium text-[#333333] hover:bg-[#f7f7f7]">{t('Remove')}</button>
                </div>
              </div>
            ) : draft.imageDataUrl ? (
              <div className="flex flex-col gap-3 rounded-xl border border-[#e5e7eb] bg-white p-3 sm:flex-row sm:items-center">
                <img src={draft.imageDataUrl} alt={t('Product preview attached to request')} className="h-20 w-20 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-medium text-[#333333]">{t('Product preview attached to request')}</p>
                  <p className="mt-1 text-xs text-[#6b7280]">{t(emptyArtworkPrompt)}</p>
                </div>
                <div className="flex flex-wrap gap-2"><button type="button" disabled={isReadingUploads} aria-invalid={Boolean(artworkField && serviceFieldErrors[artworkField.key])} aria-describedby={artworkField && serviceFieldErrors[artworkField.key] ? `service-order-${mode}-${artworkField.key}-error` : undefined} onClick={() => uploadInputRef.current?.click()} className="rounded-lg border border-[#0799bf] px-3 py-2 text-sm font-semibold text-[#087fa1] hover:bg-[#eefaff] disabled:opacity-60">{t('Add images')}</button>{canUploadDocuments && <button type="button" disabled={isReadingUploads} onClick={() => documentUploadInputRef.current?.click()} className="rounded-lg border border-[#0799bf] px-3 py-2 text-sm font-semibold text-[#087fa1] hover:bg-[#eefaff] disabled:opacity-60">{t('Add files')}</button>}</div>
              </div>
            ) : (
              <div className="flex flex-wrap gap-2">
                <button type="button" disabled={isReadingUploads} aria-invalid={Boolean(artworkField && serviceFieldErrors[artworkField.key])} aria-describedby={artworkField && serviceFieldErrors[artworkField.key] ? `service-order-${mode}-${artworkField.key}-error` : undefined} onClick={() => uploadInputRef.current?.click()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-[#0799bf] bg-white px-3.5 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#eefaff] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] disabled:opacity-60">
                  <Upload size={16} aria-hidden="true" />{t(canUploadDocuments ? 'Choose images or files' : 'Choose images')}
                </button>
                {canUploadDocuments && <button type="button" disabled={isReadingUploads} aria-invalid={Boolean(artworkField && serviceFieldErrors[artworkField.key])} aria-describedby={artworkField && serviceFieldErrors[artworkField.key] ? `service-order-${mode}-${artworkField.key}-error` : undefined} onClick={() => documentUploadInputRef.current?.click()} className="inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-dashed border-[#0799bf] bg-white px-3.5 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#eefaff] disabled:opacity-60">{t('Choose files')}</button>}
              </div>
            )}
            {uploadedDesigns.length > 1 && <div aria-live="polite" className="space-y-2">{renderSelectedAttachments(true)}</div>}
            {isReadingUploads && <p role="status" className="text-xs text-[#6b7280]">{t('Reading selected files…')}</p>}
            {uploadErrors.map((error, index) => <p key={`${error}-${index}`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(error)}</p>)}
            {artworkField && serviceFieldErrors[artworkField.key] && <p id={`service-order-${mode}-${artworkField.key}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(serviceFieldErrors[artworkField.key] ?? '')}</p>}
            {documentPrintDetailsField && (
              <div className="flex flex-col gap-2">
                <label htmlFor={`service-order-${mode}-${documentPrintDetailsField.key}`} className="text-sm font-semibold text-[#222222]">
                  {t(documentPrintDetailsField.label)}
                </label>
                <textarea
                  id={`service-order-${mode}-${documentPrintDetailsField.key}`}
                  name={documentPrintDetailsField.key}
                  rows={3}
                  maxLength={documentPrintDetailsField.maxLength ?? 500}
                  value={activeServiceFieldValues[documentPrintDetailsField.key] ?? ''}
                  onChange={(event) => handleServiceFieldChange(documentPrintDetailsField.key, event.target.value)}
                  aria-invalid={Boolean(serviceFieldErrors[documentPrintDetailsField.key])}
                  aria-describedby={serviceFieldErrors[documentPrintDetailsField.key] ? `service-order-${mode}-${documentPrintDetailsField.key}-error` : undefined}
                  placeholder={documentPrintDetailsField.placeholder ? t(documentPrintDetailsField.placeholder) : undefined}
                  className={`min-h-24 w-full rounded-[10px] border bg-[#FEFEFE] px-4 py-3 text-sm leading-6 text-black placeholder:text-[#9CA3AF] focus:border-[#0799bf] focus:outline-none focus:ring-2 focus:ring-[#0799bf]/20 ${serviceFieldErrors[documentPrintDetailsField.key] ? 'border-[#C8004B]' : 'border-[#DCDCDC]'}`}
                />
                {documentPrintDetailsField.helperText && <p className="text-xs leading-5 text-[#6b7280]">{t(documentPrintDetailsField.helperText)}</p>}
                {serviceFieldErrors[documentPrintDetailsField.key] && <p id={`service-order-${mode}-${documentPrintDetailsField.key}-error`} role="alert" className="text-xs font-medium text-[#A3003D]">{t(serviceFieldErrors[documentPrintDetailsField.key] ?? '')}</p>}
              </div>
            )}
          </section>
        )}

        {showQuantity && !isMugOrder && !isDocumentPrintingOrder && (
          <div className={`flex flex-col gap-3 ${showServiceOrderFields ? mugOrderCardClass : ''}`}>
            <label htmlFor={`inquiry-quantity-${mode}`} className="text-sm font-medium text-[#222222]">
              {t('Quantity')}
            </label>
            <div className="inline-flex h-11 w-fit overflow-hidden rounded-[4px] border border-[#dedede] bg-white">
              <button
                type="button"
                aria-label={t('Decrease quantity')}
                disabled={(draft.quantity ?? 1) <= 1}
                onClick={() => handleChange('quantity', Math.max(1, (draft.quantity ?? 1) - 1))}
                className="inline-flex w-11 items-center justify-center text-[#777777] transition-colors hover:bg-[#f7f7f7] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Minus size={15} aria-hidden="true" />
              </button>
              <input
                id={`inquiry-quantity-${mode}`}
                name="quantity"
                type="number"
                min={1}
                max={999}
                step={1}
                value={draft.quantity ?? 1}
                onChange={(event) =>
                  handleChange('quantity', Math.max(1, Math.min(999, Math.round(Number(event.target.value) || 1))))
                }
                className="quantity-input h-full w-16 border-x border-[#dedede] text-center text-sm text-[#333333] outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-[#159ac0]"
              />
              <button
                type="button"
                aria-label={t('Increase quantity')}
                disabled={(draft.quantity ?? 1) >= 999}
                onClick={() => handleChange('quantity', Math.min(999, (draft.quantity ?? 1) + 1))}
                className="inline-flex w-11 items-center justify-center text-[#777777] transition-colors hover:bg-[#f7f7f7] disabled:cursor-not-allowed disabled:opacity-40"
              >
                <Plus size={15} aria-hidden="true" />
              </button>
            </div>
            <p className="text-xs text-[var(--ink-muted)]">{t('You can confirm the final quantity with the shop.')}</p>
          </div>
        )}

        {showServiceOrderFields && !isMugOrder && !isDocumentPrintingOrder && selectedOptionLabel && selectedOptionUnitPrice !== undefined && (
          <section className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[#DCE8ED] bg-[#F8FBFC] px-4 py-3 text-sm" aria-live="polite" aria-label={t('Selected option estimate')}>
            <div className="min-w-0">
              <p className="font-semibold text-[#222222]">{t(selectedOptionLabel)}</p>
              <p className="mt-1 text-xs text-[#6b7280]">{imageOptionQuantity} × ₱{selectedOptionUnitPrice}</p>
            </div>
            <p className="shrink-0 font-bold tabular-nums text-[#087fa1]">₱{imageOptionEstimatedTotal.toLocaleString('en-PH')}</p>
          </section>
        )}

        {!isMugOrder && !showServiceOrderFields && <div className="flex flex-col gap-2">
          <label
            htmlFor={`inquiry-message-${mode}`}
            className="text-sm font-medium text-[#222222]"
          >
            {t(messageLabel ?? 'Leave Us a Message')}
          </label>
          <textarea
            id={`inquiry-message-${mode}`}
            name="message"
            rows={4}
            maxLength={2000}
            value={draft.message}
            onChange={(e) => handleChange('message', e.target.value)}
            onBlur={handleMessageBlur}
            aria-invalid={Boolean(errors.message)}
            placeholder={t('Write Your Message here...')}
            className={`h-[7.5rem] w-full rounded-[10px] border bg-[#FEFEFE] px-4 py-3 text-sm leading-6 text-black placeholder:text-[#9CA3AF] ${errors.message ? 'border-[#C8004B]' : 'border-[#DCDCDC]'
              }`}
          />
          {errors.message && (
            <p className="text-xs font-medium text-[#A3003D]">{t(errors.message)}</p>
          )}
        </div>}

        {showServiceOrderFields && !isMugOrder && (
          <>
            <section className={`${mugOrderCardClass} space-y-4`} aria-label={t('Order fulfillment')}>
              <header>
                <h3 className="text-base font-semibold text-[#222222]">{t('Order fulfillment')}</h3>
                <p className="mt-1 text-sm leading-5 text-[#6b7280]">{t('Choose how you would like to pay and receive your order.')}</p>
              </header>
              <div className="grid gap-4 sm:grid-cols-2">
                <div className="flex flex-col gap-2">
                  <label htmlFor={`service-payment-${mode}`} className="text-sm font-semibold text-[#222222]">{t('Payment method')}</label>
                  <ContainedDropdown
                    id={`service-payment-${mode}`}
                    name="paymentMethod"
                    value={paymentMethod}
                    onChange={(nextValue) => setPaymentMethod(nextValue as 'cash')}
                    options={[{ value: 'cash', label: t('Cash') }]}
                    className={inputClass(false)}
                  />
                  <p className="text-xs leading-5 text-[#6b7280]">{t('No payment is due when you send this request.')}</p>
                </div>
                <div className="flex flex-col gap-2">
                  {renderFulfillmentChoices()}
                </div>
              </div>
            </section>
            {effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable && (
              <div className={`${mugOrderCardClass} flex items-center justify-between gap-4`}>
                <div>
                  <p className="text-sm font-semibold text-[#222222]">{t('Estimated delivery fee')}</p>
                  <p className="mt-1 text-xs leading-5 text-[#6b7280]">{t('₱5 per kilometer · minimum ₱5')}{deliveryBilledKilometers !== null ? ` · ${deliveryDistanceKm?.toFixed(1)} km (${deliveryBilledKilometers} km billed)` : ''}</p>
                </div>
                <span className="shrink-0 text-base font-semibold tabular-nums text-[#087fa1]">₱{mugDeliveryFee.toLocaleString('en-PH')}</span>
              </div>
            )}
          </>
        )}

        {showAddressControl && effectiveFulfillmentMethod === 'delivery' && (
          <div className="flex flex-col gap-2">
            <p className="inline-flex items-center gap-2 text-sm font-semibold text-[var(--ink-strong)]">
              <MapPin className="h-4 w-4 text-[#1683a2]" aria-hidden="true" />
              {t('Delivery Address')}
            </p>
            <div className={`rounded-xl border bg-[var(--surface-soft)] p-4 ${deliveryAddressError ? 'border-[#C8004B] ring-1 ring-[#C8004B]/20' : 'border-[var(--line)]'}`}>
              {customerSession ? (
                <div className="grid gap-3 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center">
                  {selectedSavedAddress ? (
                    <button
                      type="button"
                      onClick={() => setAddressChooserOpen(true)}
                      aria-invalid={Boolean(deliveryAddressError)}
                      aria-describedby={deliveryAddressError ? `delivery-address-error-${mode}` : undefined}
                      aria-label={`${t('Delivery Address')}: ${typeof selectedSavedAddress === 'string' ? selectedSavedAddress : selectedSavedAddress.address}. ${t('Change')}`}
                      aria-haspopup="dialog"
                      className="grid w-full min-w-0 appearance-none gap-3 rounded-lg border-0 bg-transparent p-0 text-left font-[inherit] text-inherit cursor-pointer transition-colors hover:bg-white/60 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf] sm:grid-cols-[minmax(8rem,0.85fr)_minmax(0,2fr)_auto] sm:items-center sm:gap-4"
                    >
                      <span className="min-w-0">
                        <span className="block text-sm font-semibold text-[var(--ink-strong)]">
                          {draft.customerName || customerSession.fullName || t('Customer')}
                        </span>
                        {selectedDeliveryPhone && (
                          <span className="mt-1 block text-sm text-[var(--ink-muted)]">
                            {formatPhAddressPhone(selectedDeliveryPhone)}
                          </span>
                        )}
                      </span>
                      <span className="min-w-0 break-words text-sm leading-5 text-[var(--ink-strong)]">
                        {typeof selectedSavedAddress === 'string' ? selectedSavedAddress : selectedSavedAddress.address}
                      </span>
                      {selectedAddressIndex === 0 && (
                        <span className="w-fit rounded-md border border-[#1683a2]/30 bg-[#38BDF8]/15 px-2 py-1 text-xs font-semibold text-[#087da5]">
                          {t('Default')}
                        </span>
                      )}
                    </button>
                  ) : (
                    <p className="min-w-0 text-sm text-[var(--ink-muted)]">{t('No saved address selected.')}</p>
                  )}
                  <button
                    type="button"
                    onClick={() => customerAddresses.length > 0 ? setAddressChooserOpen(true) : setAddingAddress(true)}
                    aria-invalid={Boolean(deliveryAddressError)}
                    aria-describedby={deliveryAddressError ? `delivery-address-error-${mode}` : undefined}
                    className="inline-flex min-h-10 shrink-0 items-center justify-center gap-2 rounded-lg border border-[#1683a2]/30 bg-white px-4 text-sm font-semibold text-[#087da5] transition-colors hover:border-[#1683a2] hover:bg-[#38BDF8]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
                  >
                    {customerAddresses.length > 0 ? t('Change') : <><Plus className="h-4 w-4" aria-hidden="true" />{t('Add Address')}</>}
                  </button>
                </div>
              ) : (
                <label htmlFor={`guest-delivery-address-${mode}`} className="block text-sm font-semibold text-[var(--ink-strong)]">
                  {t('Enter delivery address')}
                  <textarea
                    id={`guest-delivery-address-${mode}`}
                    name="deliveryAddress"
                    rows={3}
                    maxLength={500}
                    value={typedDeliveryAddress}
                    onChange={(event) => {
                      const value = event.target.value;
                      setTypedDeliveryAddress(value);
                      if (isAndiliAddress(value)) setDeliveryAddressError(null);
                      setSubmitError(null);
                    }}
                    aria-invalid={Boolean(deliveryAddressError)}
                    aria-describedby={deliveryAddressError ? `delivery-address-error-${mode}` : `delivery-address-help-${mode}`}
                    placeholder={t('House number, street, barangay, Andili, Mawab')}
                    className={`mt-1.5 min-h-24 w-full rounded-lg border bg-white px-3 py-2.5 text-sm font-normal text-[#303030] outline-none transition-colors focus:border-[#0799bf] focus:ring-2 focus:ring-[#0799bf]/20 ${deliveryAddressError ? 'border-[#C8004B]' : 'border-[#dedede]'}`}
                  />
                  {!deliveryAddressError && <span id={`delivery-address-help-${mode}`} className="mt-1 block text-xs font-normal leading-5 text-[var(--ink-muted)]">{t('Delivery is available only for addresses in Andili, Mawab. Pick-up is available for other locations.')}</span>}
                </label>
              )}
            </div>
            {deliveryAddressError && <p id={`delivery-address-error-${mode}`} role="alert" className="text-xs font-medium leading-5 text-[#A3003D]">{deliveryAddressError}</p>}
            {customerSession && selectedSavedAddress && !isDeliveryAvailable && (
              <p role="status" className="text-xs font-medium leading-5 text-[#b42318]">{t('Delivery is available only in Andili, Mawab. This address can only use pick-up.')}</p>
            )}
          </div>
        )}

        {isMugOrder && (
          <div className="space-y-3 rounded-xl border border-[#e5e7eb] bg-[#f8fafc] px-4 py-4 text-sm">
            <div className="flex items-center justify-between gap-4">
              <div>
                <p className="font-medium text-[#555555]">{t('Estimated product total')}</p>
                <p className="mt-1 text-xs text-[#6b7280]">{mugQuantity} × ₱{mugPricePerUnit}</p>
              </div>
              <span className="font-semibold tabular-nums text-[#087fa1]">₱{mugEstimatedTotal.toLocaleString('en-PH')}</span>
            </div>
            {effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable && (
              <div className="flex items-center justify-between gap-4 border-t border-[#e5e7eb] pt-3">
                <div>
                  <p className="font-medium text-[#333333]">{t('Shipping fee')}</p>
                  <p className="mt-1 text-xs text-[#6b7280]">{t('₱5 per kilometer · minimum ₱5')}</p>
                  {deliveryBilledKilometers !== null && (
                    <p className="mt-1 text-xs text-[#6b7280]">{t('Straight-line distance')}: {deliveryDistanceKm?.toFixed(1)} km ({deliveryBilledKilometers} km billed)</p>
                  )}
                  {deliveryBilledKilometers === null && (
                    <p className="mt-1 text-xs text-[#6b7280]">{t('Minimum fee applied')}</p>
                  )}
                </div>
                <span className="font-semibold tabular-nums text-[#333333]">₱{mugDeliveryFee.toLocaleString('en-PH')}</span>
              </div>
            )}
            <div className="flex items-center justify-between gap-4 border-t border-[#d7e1e7] pt-3">
              <span className="font-semibold text-[#222222]">{t('Estimated total')}</span>
              <span className="text-base font-bold tabular-nums text-[#087fa1]">₱{mugEstimatedTotalWithDelivery.toLocaleString('en-PH')}</span>
            </div>
          </div>
        )}

        {isDocumentPrintingOrder && (
          <section className="space-y-3 rounded-xl border border-[#e5e7eb] bg-[#f8fafc] px-4 py-4 text-sm" aria-live="polite" aria-label={t('Estimated print price')}>
            <div className="flex items-start justify-between gap-4">
              <div>
                <p className="font-semibold text-[#222222]">{t('Estimated print price')}</p>
                <p className="mt-1 text-xs leading-5 text-[#6b7280]">
                  {hasDocumentPrintEstimate
                    ? `${documentPrintBlackAndWhitePages} ${t('black-and-white pages')} × ₱5 + ${documentPrintColoredPages} ${t('color pages')} × ₱10 = ₱${documentPrintPricePerCopy} ${t('per copy')}`
                    : t('Enter the page counts and number of copies to calculate the price.')}
                </p>
                <p className="mt-1 text-xs text-[#6b7280]">{t('Price is calculated per page for all paper sizes.')}</p>
              </div>
              <span className="shrink-0 text-base font-bold tabular-nums text-[#087fa1]">
                {hasDocumentPrintEstimate ? `₱${documentPrintEstimatedTotal.toLocaleString('en-PH')}` : '—'}
              </span>
            </div>
            {hasDocumentPrintEstimate && (
              <div className="flex items-center justify-between gap-4 border-t border-[#d7e1e7] pt-3 text-xs text-[#536F79]">
                <span>{t('Price per copy')} × {documentPrintCopies} {t('copies')}</span>
                <span className="font-semibold tabular-nums text-[#222222]">₱{documentPrintPricePerCopy.toLocaleString('en-PH')} × {documentPrintCopies}</span>
              </div>
            )}
          </section>
        )}

        <div className={`pt-1 ${submitText && !isContact ? 'flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between' : ''}`}>
          {submitText && !isContact && (
            <div className="flex min-w-0 flex-1 items-center gap-3 text-sm leading-5 text-[var(--ink-muted)]">
              <span className="grid h-11 w-11 shrink-0 place-items-center rounded-full bg-[#eaf8fd] text-[#087fa1]">
                <FileText size={20} aria-hidden="true" />
              </span>
              <p>
                <span className="font-semibold text-[#087fa1]">{t('Next step:')}</span>{' '}
                {onGuestSubmit
                  ? t('Sign up or log in to submit this request. Add your order details after signing in.')
                  : t('Review your order before submitting.')}
              </p>
            </div>
          )}
          <button
            type="submit"
            disabled={isSaving}
            className={`${submitClassName ?? 'btn-lime-clean w-full'} ${submitText && !isContact ? 'sm:w-1/2' : ''} disabled:cursor-not-allowed disabled:opacity-60 ${isSaving ? 'cursor-wait' : ''}`}
          >
            {t(isSaving ? 'Saving request…' : existingInquiry ? 'Save changes' : submitText ?? (isContact ? 'Send message' : 'Submit order request'))}
          </button>
        </div>
      </div>
      {reviewOpen && reviewPayload && createPortal(
        <div
          className="fixed inset-0 z-[110] flex items-center justify-center bg-black/45 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-labelledby="request-review-title"
          onClick={() => setReviewOpen(false)}
        >
          <section
            className="flex max-h-[min(90dvh,52rem)] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-[#e5e7eb] bg-white shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <header className="flex items-start justify-between gap-4 border-b border-[#e5e7eb] px-5 py-4 sm:px-6">
              <div className="flex min-w-0 items-start gap-3">
                <span className="grid h-10 w-10 shrink-0 place-items-center rounded-xl bg-[#eaf8fd] text-[#087fa1]">
                  <FileText size={19} aria-hidden="true" />
                </span>
                <div>
                  <h2 id="request-review-title" className="text-lg font-semibold text-[#222222]">{t('Order summary')}</h2>
                  <p className="mt-1 text-sm leading-5 text-[#6b7280]">{t('Review your order details before submitting.')}</p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setReviewOpen(false)}
                aria-label={t('Close')}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[#6b7280] transition-colors hover:bg-[#f3f4f6] hover:text-[#222222]"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </header>

            <div className="space-y-4 overflow-y-auto px-5 py-4 sm:px-6">
              {submitError && (
                <p role="alert" className="rounded-lg border border-[#f3b7c3] bg-[#fff5f8] px-3 py-2 text-sm font-medium text-[#A3003D]">
                  {t(submitError)}
                </p>
              )}

              <dl className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                  <dt className="text-xs font-medium text-[#6b7280]">{t('Service')}</dt>
                  <dd className="mt-1 text-sm font-semibold text-[#222222]">{t(reviewService?.serviceName ?? reviewPayload.serviceId)}</dd>
                </div>
                <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                  <dt className="text-xs font-medium text-[#6b7280]">{t(isDocumentPrintingOrder ? 'Number of copies' : 'Quantity')}</dt>
                  <dd className="mt-1 text-sm font-semibold text-[#222222]">{reviewPayload.quantity ?? 1}</dd>
                </div>
                {!isMugOrder && selectedOptionLabel && selectedOptionUnitPrice !== undefined && (
                  <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                    <dt className="text-xs font-medium text-[#6b7280]">{t('Selected option')}</dt>
                    <dd className="mt-1 text-sm font-semibold text-[#222222]">{t(selectedOptionLabel)} · ₱{selectedOptionUnitPrice} × {reviewPayload.quantity ?? 1} = ₱{(selectedOptionUnitPrice * (reviewPayload.quantity ?? 1)).toLocaleString('en-PH')}</dd>
                  </div>
                )}
                {!isContact && (
                  <>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Full name')}</dt>
                      <dd className="mt-1 break-words text-sm font-medium text-[#333333]">{reviewPayload.customerName}</dd>
                    </div>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Phone number')}</dt>
                      <dd className="mt-1 break-words text-sm font-medium text-[#333333]">{reviewPayload.contactInfo}</dd>
                    </div>
                    {reviewPayload.email && (
                      <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3 sm:col-span-2">
                        <dt className="text-xs font-medium text-[#6b7280]">{t('Email Address')}</dt>
                        <dd className="mt-1 break-words text-sm font-medium text-[#333333]">{reviewPayload.email}</dd>
                      </div>
                    )}
                  </>
                )}
                {showServiceOrderFields && visibleServiceOrderFields.map((field) => {
                  if (isDocumentPrintingOrder && field.key === 'numberOfCopies') return null;
                  const value = reviewPayload?.orderFieldAnswers?.find((answer) => answer.key === field.key)?.value?.trim();
                  return value ? (
                    <div key={field.key} className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t(field.label)}</dt>
                      <dd className="mt-1 whitespace-pre-wrap break-words text-sm font-medium text-[#333333]">{value}</dd>
                    </div>
                  ) : null;
                })}
                {showServiceOrderFields && !isMugOrder && (
                  <>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Payment method')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-[#222222]">{t('Cash')}</dd>
                    </div>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Delivery or pick-up')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-[#222222]">
                        {t(effectiveFulfillmentMethod === 'delivery' ? 'Delivery' : 'Pick-up')}
                      </dd>
                    </div>
                  </>
                )}
                {isMugOrder && (
                  <>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Mug Packaging')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-[#222222]">
                        {t(selectedMugOption?.label ?? '')} · ₱{mugPricePerUnit} {t('per mug')}
                      </dd>
                    </div>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Payment method')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-[#222222]">{t('Cash')}</dd>
                    </div>
                    <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3 sm:col-span-2">
                      <dt className="text-xs font-medium text-[#6b7280]">{t('Delivery or pick-up')}</dt>
                      <dd className="mt-1 text-sm font-semibold text-[#222222]">
                        {t(effectiveFulfillmentMethod === 'delivery' ? 'Delivery' : 'Pick-up')}
                      </dd>
                    </div>
                  </>
                )}
                {showAddressControl && reviewDeliveryAddress && effectiveFulfillmentMethod === 'delivery' && (
                  <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3 sm:col-span-2">
                    <dt className="text-xs font-medium text-[#6b7280]">{t('Delivery Address')}</dt>
                    <dd className="mt-1 break-words text-sm font-medium text-[#333333]">{reviewDeliveryAddress}</dd>
                  </div>
                )}
                {!isMugOrder && !isDocumentPrintingOrder && selectedService && (
                  <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                    <dt className="text-xs font-medium text-[#6b7280]">{t('Price guide')}</dt>
                    <dd className="mt-1 text-sm font-semibold text-[#222222]">{selectedOptionUnitPrice !== undefined ? `₱${selectedOptionUnitPrice} ${t('per item')}` : t(selectedService.id === 'document-printing' ? '₱5–₱10 per page' : selectedService.pricePhp)}</dd>
                  </div>
                )}
              </dl>

              {isMugOrder && (
                <div className="rounded-xl border border-[#d7e1e7] bg-white p-4">
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <span className="text-[#555555]">{t('Estimated product total')}</span>
                    <span className="font-semibold tabular-nums text-[#333333]">₱{mugEstimatedTotal.toLocaleString('en-PH')}</span>
                  </div>
                  {effectiveFulfillmentMethod === 'delivery' && (
                    <div className="mt-3 flex items-center justify-between gap-4 border-t border-[#e5e7eb] pt-3 text-sm">
                      <span className="text-[#555555]">{t('Shipping fee')} · {t('₱5 per kilometer · minimum ₱5')}</span>
                      <span className="font-semibold tabular-nums text-[#333333]">₱{mugDeliveryFee.toLocaleString('en-PH')}</span>
                    </div>
                  )}
                  <div className="mt-3 flex items-center justify-between gap-4 border-t border-[#d7e1e7] pt-3">
                    <span className="text-sm font-semibold text-[#222222]">{t('Estimated total')}</span>
                    <span className="text-base font-bold tabular-nums text-[#087fa1]">₱{mugEstimatedTotalWithDelivery.toLocaleString('en-PH')}</span>
                  </div>
                </div>
              )}
              {isDocumentPrintingOrder && (
                <div className="rounded-xl border border-[#d7e1e7] bg-white p-4">
                  <div className="flex items-center justify-between gap-4 text-sm">
                    <span className="text-[#555555]">{t('Estimated price per copy')}</span>
                    <span className="font-semibold tabular-nums text-[#333333]">{hasDocumentPrintEstimate ? `₱${documentPrintPricePerCopy.toLocaleString('en-PH')}` : '—'}</span>
                  </div>
                  <div className="mt-3 flex items-center justify-between gap-4 border-t border-[#e5e7eb] pt-3">
                    <span className="text-sm font-semibold text-[#222222]">{t('Estimated print total')}</span>
                    <span className="text-base font-bold tabular-nums text-[#087fa1]">{hasDocumentPrintEstimate ? `₱${documentPrintEstimatedTotal.toLocaleString('en-PH')}` : '—'}</span>
                  </div>
                  <p className="mt-2 text-xs leading-5 text-[#6b7280]">
                    {t('Price calculation')}: {documentPrintBlackAndWhitePages} × ₱5 + {documentPrintColoredPages} × ₱10 {t('per copy')}, × {documentPrintCopies} {t('copies')}.
                  </p>
                </div>
              )}
        {showServiceOrderFields && !isMugOrder && effectiveFulfillmentMethod === 'delivery' && isDeliveryAvailable && (
                <div className="rounded-xl border border-[#d7e1e7] bg-white p-4">
                  <div className="flex items-center justify-between gap-4">
                    <div>
                      <p className="text-sm font-semibold text-[#222222]">{t('Estimated delivery fee')}</p>
                      <p className="mt-1 text-xs text-[#6b7280]">{t('₱5 per kilometer · minimum ₱5')}{deliveryBilledKilometers !== null ? ` · ${deliveryDistanceKm?.toFixed(1)} km (${deliveryBilledKilometers} km billed)` : ''}</p>
                    </div>
                    <span className="text-base font-bold tabular-nums text-[#087fa1]">₱{mugDeliveryFee.toLocaleString('en-PH')}</span>
                  </div>
                  <p className="mt-3 border-t border-[#e5e7eb] pt-3 text-xs leading-5 text-[#6b7280]">{t('Product price is confirmed by the shop after reviewing your request.')}</p>
                </div>
              )}

              {reviewAttachments.map((attachment) => (
                <div key={attachment.id} className="flex min-w-0 items-center gap-3 rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                  {/^data:(?:application\/|text\/plain;)/i.test(attachment.dataUrl) ? (
                    <div className="grid h-16 w-16 shrink-0 place-items-center rounded-lg border border-[#e5e7eb] bg-white text-[#087fa1]"><FileText size={24} aria-hidden="true" /></div>
                  ) : (
                    <img src={attachment.dataUrl} alt={`${t('Preview')}: ${attachment.fileName}`} className="h-16 w-16 shrink-0 rounded-lg border border-[#e5e7eb] bg-white object-contain" />
                  )}
                  <div className="min-w-0">
                    <p className="break-all text-sm font-semibold text-[#333333]">{attachment.fileName}</p>
                    <p className="mt-1 text-xs text-[#6b7280]">{t(/^(data:application\/|data:text\/plain;)/i.test(attachment.dataUrl) ? 'File attached to your request.' : 'Image attached to your request.')}</p>
                  </div>
                </div>
              ))}

              {draft.message.trim() && (
                <div className="rounded-xl border border-[#e5e7eb] bg-[#f8fafc] p-3">
                  <p className="text-xs font-medium text-[#6b7280]">{t(isMugOrder ? 'Instruction (Optional)' : showServiceOrderFields ? 'Customer message' : messageLabel ?? 'Leave Us a Message')}</p>
                  <p className="mt-1 whitespace-pre-wrap break-words text-sm leading-5 text-[#333333]">{draft.message.trim()}</p>
                </div>
              )}
            </div>

            <footer className="flex flex-col-reverse gap-2 border-t border-[#e5e7eb] px-5 py-4 sm:flex-row sm:justify-end sm:px-6">
              <button
                type="button"
                onClick={() => setReviewOpen(false)}
                className="inline-flex h-11 items-center justify-center rounded-lg border border-[#d1d5db] bg-white px-5 text-sm font-semibold text-[#333333] transition-colors hover:bg-[#f8fafc]"
              >
                {t('Back to edit')}
              </button>
              <button
                type="button"
                onClick={handleConfirmRequest}
                disabled={isSaving}
                className="inline-flex h-11 items-center justify-center rounded-lg border border-[#0799bf] bg-[#0799bf] px-5 text-sm font-semibold text-white transition-colors hover:border-[#087fa1] hover:bg-[#087fa1] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
              >
                {t(isSaving ? 'Saving request…' : 'Submit Request')}
              </button>
            </footer>
          </section>
        </div>,
        document.body,
      )}
      {addressChooserOpen && customerAddresses.length > 0 && createPortal(
        <div
          className="fixed inset-0 z-[90] flex items-center justify-center bg-black/40 p-4 backdrop-blur-sm"
          role="dialog"
          aria-modal="true"
          aria-label={t('Choose an address')}
          onClick={() => setAddressChooserOpen(false)}
        >
          <div
            className="flex max-h-[calc(100dvh-2rem)] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-black/5 bg-white shadow-2xl"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-center justify-between gap-4 border-b border-[var(--line)] px-5 py-4 sm:px-6">
              <div>
                <h2 className="text-lg font-semibold text-[var(--ink-strong)]">{t('Choose an address')}</h2>
                <p className="mt-1 text-sm text-[var(--ink-muted)]">{t('Choose a saved address')}</p>
              </div>
              <button
                type="button"
                onClick={() => setAddressChooserOpen(false)}
                aria-label={t('Close')}
                className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-[var(--ink-muted)] transition-colors hover:bg-[var(--surface-soft)] hover:text-[var(--ink-strong)]"
              >
                <X size={18} aria-hidden="true" />
              </button>
            </div>
            <div className="min-h-0 flex-1 max-h-[min(55dvh,28rem)] space-y-2 overflow-y-auto p-4 sm:p-5">
              {customerAddresses.map((address, index) => {
                const addressId = typeof address === 'string' ? `${index}-${address}` : address.id;
                const addressLabel = typeof address === 'string' ? t('Saved address') : address.label;
                const isSelected = selectedAddressIndex === index;
                return (
                  <button
                    key={addressId}
                    type="button"
                    aria-pressed={isSelected}
                    onClick={() => {
                      setSelectedAddressIndex(index);
                      setDeliveryAddressError(isAndiliAddress(address)
                        ? null
                        : t('Delivery is available only for addresses in Andili, Mawab. Pick-up is available for other locations.'));
                      setAddressChooserOpen(false);
                    }}
                    className={`flex w-full items-start justify-between gap-4 rounded-xl border p-4 text-left transition-colors ${isSelected ? 'border-[#1683a2] bg-[#38BDF8]/10' : 'border-[var(--line)] bg-white hover:bg-[var(--surface-soft)]'}`}
                  >
                    <span className="min-w-0">
                      <span className="block text-sm font-semibold text-[var(--ink-strong)]">{addressLabel}</span>
                      <span className="mt-1 block text-sm leading-5 text-[var(--ink-muted)]">
                        {typeof address === 'string' ? address : address.address}
                      </span>
                      {typeof address !== 'string' && address.phoneNumber && (
                        <span className="mt-1 block text-xs text-[var(--ink-muted)]">
                          {t('Phone number')}: {address.phoneNumber}
                        </span>
                      )}
                    </span>
                    {isSelected && <CheckCircle2 size={19} className="mt-0.5 shrink-0 text-[#1683a2]" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>
            <div className="border-t border-[var(--line)] px-4 py-3 sm:px-5">
              {customerSession && customerAddresses.length < 5 ? (
                <button
                  type="button"
                  onClick={() => setAddingAddress(true)}
                  className="inline-flex items-center gap-2 rounded-lg px-3 py-2 text-sm font-semibold text-[#087fa1] transition-colors hover:bg-[#38BDF8]/10 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#0799bf]"
                >
                  <Plus size={16} aria-hidden="true" />
                  {t('Add Address')}
                </button>
              ) : (
                <p className="px-3 py-2 text-xs text-[var(--ink-muted)]">{t('You can save up to five addresses.')}</p>
              )}
            </div>
          </div>
        </div>,
        document.body,
      )}
      {addingAddress && customerSession && (
        <CustomerAddressMapPicker
          initialPhoneNumber={selectedDeliveryPhone ?? customerSession.phoneNumber}
          onSave={handleSaveDeliveryAddress}
          onCancel={() => setAddingAddress(false)}
        />
      )}
    </form>
  );
}
