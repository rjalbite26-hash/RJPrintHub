import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import type {
  ActivityLogRecord,
  BlogPostOverrideRecord,
  BlogPhotoRecord,
  AdminRecord,
  AdminSessionRecord,
  BackendStore,
  ClientOrderStatus,
  CustomerAccountRecord,
  CustomerAccountStatus,
  CustomerAccountRestriction,
  CustomerAddressInput,
  CustomerAddressRecord,
  CustomerAddressImportResult,
  CustomerSessionRecord,
  CustomerEmailOtpRecord,
  CustomerRecord,
  HistoricalOrderRecord,
  InquiryRecord,
  OrderTransactionRecord,
  OrderTransactionStatus,
  WalkInOrderRecord,
  ShopHourDayRecord,
  ShopHoursRecord,
  InquiryResponseRecord,
  InquiryStatus,
  ReviewRecord,
  ServiceReviewRecord,
  ServiceReviewLikeSummary,
  SecurityLogRecord,
  ServiceOrderFieldAnswerRecord,
  ServiceRecord,
} from './types.js';
import { redactSecrets } from '../security/crypto.js';
import { logBackgroundDiagnostic } from '../utils/diagnostics.js';

const SERVICE_META: Record<string, { name: string; unit: number | null; reservation: number | null }> = {
  lamination: { name: 'Lamination', unit: 20, reservation: 100 },
  'photo-copy': { name: 'Photo Copy', unit: null, reservation: null },
  'document-photo-scan': { name: 'Document or Photo Scan', unit: null, reservation: null },
  't-shirt-logo-printing': { name: 'T-Shirt Logo Print', unit: null, reservation: null },
  'souvenir-making': { name: 'Acrylic Medal - Customize', unit: 45, reservation: 300 },
  'document-printing': { name: 'Document Print', unit: 5, reservation: 50 },
  'sintra-board': { name: 'A4 Stand Sintra Board', unit: 180, reservation: 200 },
  'laser-engraving': { name: 'Engraving Laser - Customize', unit: 150, reservation: 250 },
  'mug-customization': { name: 'Quaff Mug - Customize', unit: 120, reservation: 150 },
  'custom-keychains': { name: 'Keychain - Customize', unit: 35, reservation: 100 },
  'a4-calendar': { name: 'A4 Calendar', unit: 85, reservation: 150 },
  'refrigerator-magnets': { name: 'Acrylic Magnet & Ordinary Magnet', unit: 35, reservation: 150 },
  'sticker-printing': { name: 'Sticker - Customize', unit: null, reservation: null },
  'id-picture-printing': { name: 'ID Picture', unit: null, reservation: null },
  'customized-printing-services': { name: 'Sintra Plaque - Customize', unit: null, reservation: null },
};

const SERVICE_IMAGE_BUCKET = 'rjhub-service-images';
const MAX_SERVICE_IMAGE_BYTES = 450 * 1024;

function decodeServiceImageDataUrl(imageDataUrl: string): { mimeType: string; extension: string; bytes: Buffer } | null {
  const match = /^data:(image\/(?:jpeg|png|webp));base64,([A-Za-z0-9+/]+={0,2})$/i.exec(imageDataUrl);
  if (!match || match[2]!.length % 4 !== 0) return null;
  const mimeType = match[1]!.toLowerCase();
  const bytes = Buffer.from(match[2]!, 'base64');
  if (bytes.length === 0 || bytes.length > MAX_SERVICE_IMAGE_BYTES) return null;
  const hasSignature = mimeType === 'image/jpeg'
    ? bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff
    : mimeType === 'image/png'
      ? bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
      : bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (!hasSignature) return null;
  const extension = mimeType === 'image/jpeg' ? 'jpg' : mimeType.split('/')[1]!;
  return { mimeType, extension, bytes };
}

const CUSTOMER_SERVICE_IDS = new Set(Object.keys(SERVICE_META));
const HIDDEN_SERVICE_IDS = new Set([
  't-shirt-printing',
  'invitation-souvenir-printing',
  'business-cards-flyers',
  'other-digital-printing-services',
]);
const PHYSICAL_SERVICE_IDS = new Set([
  'lamination',
  'photo-copy',
  'document-photo-scan',
  't-shirt-logo-printing',
]);

function isMissingOrderFieldAnswersColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  const message = error?.message?.toLowerCase() ?? '';
  return Boolean(
    error
      && (error.code === '42703' || error.code === 'PGRST204')
      && message.includes('order_field_answers'),
  );
}

function isMissingAttachmentFileNameColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  const message = error?.message?.toLowerCase() ?? '';
  return Boolean(
    error
      && (error.code === '42703' || error.code === 'PGRST204')
      && message.includes('attachment_file_name'),
  );
}

function isMissingCustomerEmailColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  const message = error?.message?.toLowerCase() ?? '';
  return (error.code === '42703' || error.code === 'PGRST204')
    && message.includes('customer_email');
}

function normalizeServiceRecord(service: ServiceRecord): ServiceRecord {
  const canonicalName = SERVICE_META[service.id]?.name;
  return {
    ...service,
    serviceName: typeof service.serviceName === 'string' && service.serviceName.trim()
      ? service.serviceName
      : canonicalName ?? service.id,
    ...(PHYSICAL_SERVICE_IDS.has(service.id)
      ? { category: 'physical-services', categoryLabel: 'Physical Service' }
      : {}),
    ...(HIDDEN_SERVICE_IDS.has(service.id) ? { isActive: false } : {}),
  };
}

function resolveServiceDisplayName(
  raw: string,
  serviceOverrides: Readonly<Record<string, ServiceRecord>> = {},
): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const override = serviceOverrides[trimmed];
  if (override) return override.serviceName;
  const renamedService = Object.values(serviceOverrides).find(
    (service) => service.serviceName.toLowerCase() === trimmed.toLowerCase(),
  );
  if (renamedService) return renamedService.serviceName;
  return SERVICE_META[trimmed]?.name ?? SERVICE_META[trimmed.toLowerCase()]?.name ?? trimmed;
}

function mergeServiceItems(
  existing?: string,
  incoming?: string | string[],
  serviceOverrides: Readonly<Record<string, ServiceRecord>> = {},
): string {
  const parts: string[] = [];
  const pushFrom = (val?: string | string[]) => {
    if (!val) return;
    const arr = Array.isArray(val) ? val : [val];
    for (const chunk of arr) {
      for (const token of chunk.split(/\s*(?:&|,|\n)\s*/)) {
        const mapped = resolveServiceDisplayName(token, serviceOverrides);
        if (mapped) parts.push(mapped);
      }
    }
  };
  pushFrom(existing);
  pushFrom(incoming);

  const unique: string[] = [];
  const seen = new Set<string>();
  for (const name of parts) {
    const key = name.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      unique.push(name);
    }
  }
  const concrete = unique.filter((n) => n.toLowerCase() !== 'general inquiry');
  return (concrete.length > 0 ? concrete : unique).join(' & ');
}

function extractServiceNamesFromText(
  text: string,
  serviceOverrides: Readonly<Record<string, ServiceRecord>> = {},
): string[] {
  const lower = text.toLowerCase();
  const matched: Array<{ idx: number; name: string }> = [];
  const serviceNames = new Set([
    ...Object.values(SERVICE_META).map((meta) => meta.name),
    ...Object.values(serviceOverrides).map((service) => service.serviceName),
  ]);
  for (const name of serviceNames) {
    const idx = lower.indexOf(name.toLowerCase());
    if (idx >= 0) matched.push({ idx, name });
  }
  matched.sort((a, b) => a.idx - b.idx);
  return matched.map((m) => m.name);
}

function extractQtyFromMessage(msg: string): number {
  const m =
    /Qty:\s*(\d+)/i.exec(msg) ??
    /×\s*(\d+)/.exec(msg) ??
    /(\d+)\s*(?:pcs|pc|pieces|mugs|sheets|sets|items)\b/i.exec(msg);
  if (m?.[1]) {
    const n = Number(m[1]);
    if (Number.isFinite(n) && n >= 1) return Math.min(9999, Math.round(n));
  }
  return 1;
}

function computeInquiryPricing(input: {
  serviceId: string;
  message: string;
  quantity?: number;
  totalPrice?: number;
  reservationFee?: number | null;
  wantsReservation?: boolean;
  orderFieldAnswers?: ServiceOrderFieldAnswerRecord[];
}, serviceOverrides: Readonly<Record<string, ServiceRecord>> = {}) {
  if (input.serviceId === 'General Inquiry') {
    return { quantity: 0, totalPrice: 0, reservationFee: null, orderItem: 'General Inquiry' };
  }
  const meta = SERVICE_META[input.serviceId];
  const override = serviceOverrides[input.serviceId];
  const orderAnswers = new Map((input.orderFieldAnswers ?? []).map((answer) => [answer.key, answer.value]));
  const colorMode = orderAnswers.get('colorMode');
  const mugPackaging = input.orderFieldAnswers?.find((answer) => answer.key === 'mugPackaging')?.value;
  const selectedImageOption = override?.imageOptions?.find((option) =>
    option.fieldKey && orderAnswers.get(option.fieldKey) === option.label,
  );
  const selectedCalendarTemplate = input.serviceId === 'a4-calendar'
    ? override?.calendarTemplates?.find((template) => template.isActive && template.name === orderAnswers.get('calendarTemplate'))
    : undefined;
  const configuredOptionPrice = selectedImageOption?.pricePhp ?? selectedCalendarTemplate?.pricePhp;
  const printPages = Number(orderAnswers.get('pageCount'));
  const coloredPrintPages = Number(orderAnswers.get('coloredPageCount'));
  const documentPrintCopies = Number(orderAnswers.get('numberOfCopies'));
  const hasDocumentPrintCounts = input.serviceId === 'document-printing'
    && ['A2', 'A4', 'A3', 'Short', 'Long'].includes(orderAnswers.get('paperType') ?? '')
    && /^\d+$/.test(orderAnswers.get('pageCount') ?? '')
    && /^\d+$/.test(orderAnswers.get('coloredPageCount') ?? '')
    && /^\d+$/.test(orderAnswers.get('numberOfCopies') ?? '')
    && Number.isInteger(printPages)
    && printPages >= 1
    && Number.isInteger(coloredPrintPages)
    && coloredPrintPages >= 0
    && coloredPrintPages <= printPages
    && Number.isInteger(documentPrintCopies)
    && documentPrintCopies >= 1
    && documentPrintCopies <= 999;
  const documentPrintTotal = hasDocumentPrintCounts
    ? ((printPages - coloredPrintPages) * 5 + coloredPrintPages * 10) * documentPrintCopies
    : null;
  const unitPrice = input.serviceId === 'document-printing' && colorMode === 'Full color'
    ? 10
    : input.serviceId === 'document-printing' && colorMode === 'Black & white'
      ? 5
      : configuredOptionPrice ?? (input.serviceId === 'mug-customization' && mugPackaging === 'With Box'
        ? 150
        : override ? override.basePricePhp : meta?.unit ?? null);
  const reservationAmount = override ? override.reservationFeeAmount : meta?.reservation ?? null;
  const quantity =
    input.serviceId === 'document-printing' && hasDocumentPrintCounts
      ? Math.min(999, documentPrintCopies)
      : typeof input.quantity === 'number' && Number.isFinite(input.quantity) && input.quantity >= 1
      ? Math.min(9999, Math.round(input.quantity))
      : extractQtyFromMessage(input.message);
  const totalPrice =
    documentPrintTotal !== null
      ? documentPrintTotal
      : unitPrice !== null && unitPrice !== undefined
      ? unitPrice * quantity
      : typeof input.totalPrice === 'number' && Number.isFinite(input.totalPrice) && input.totalPrice >= 0
        ? input.totalPrice
        : 0;
  const reservationFee =
    input.reservationFee !== undefined
      ? input.reservationFee
      : input.wantsReservation && reservationAmount !== null && reservationAmount !== undefined
        ? reservationAmount
        : null;
  const extracted = extractServiceNamesFromText(input.message, serviceOverrides);
  const baseName = resolveServiceDisplayName(input.serviceId, serviceOverrides);
  const orderItem = mergeServiceItems(undefined, [baseName, ...extracted], serviceOverrides) || baseName;
  return { quantity, totalPrice, reservationFee, orderItem };
}

function extractEmailFromText(value: string): string {
  const match = /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(value);
  return match?.[0]?.toLowerCase() ?? '';
}

function extractPhoneDigits(value: string): string {
  const cleaned = value.replace(/[\s()-]/g, '').replace(/(?:\+?63)(9\d{9})/g, '0$1');
  const match = /0\d{9,10}/.exec(cleaned);
  return match?.[0] ?? '';
}

function mergePhoneIntoContact(existing: string, candidateText: string): string {
  const foundPhone = extractPhoneDigits(candidateText);
  if (!foundPhone) return existing;
  if (extractPhoneDigits(existing) === foundPhone || existing.includes(foundPhone)) {
    return existing;
  }
  return existing ? `${foundPhone} · ${existing}` : foundPhone;
}

function stripLegacyDotEmail(value: string): string {
  return value.replace(/google\.customer@gmail\.com/gi, 'googlecustomer@gmail.com');
}

function sameCustomerIdentity(
  a: { name?: string; email?: string; contact?: string },
  b: { name?: string; email?: string; contact?: string },
): boolean {
  const emailA = stripLegacyDotEmail(a.email || extractEmailFromText(a.contact || ''))
    .trim()
    .toLowerCase();
  const emailB = stripLegacyDotEmail(b.email || extractEmailFromText(b.contact || ''))
    .trim()
    .toLowerCase();
  if (emailA && emailB) return emailA === emailB;

  const phoneA = extractPhoneDigits(a.contact || '');
  const phoneB = extractPhoneDigits(b.contact || '');
  if (phoneA && phoneB && phoneA === phoneB) return true;

  return false;
}

function customerThreadKey(email?: string, contact?: string, inquiryId?: string): string {
  const em = stripLegacyDotEmail(email || extractEmailFromText(contact || ''))
    .trim()
    .toLowerCase();
  if (em) return `email:${em}`;
  const ph = extractPhoneDigits(contact || '');
  if (ph) return `phone:${ph}`;
  return `inquiry:${inquiryId || crypto.randomUUID()}`;
}

const ACTIVE_SERVICES: ServiceRecord[] = [
  { id: 'lamination', slug: 'lamination', code: '01', serviceName: 'Lamination', category: 'physical-services', categoryLabel: 'Physical Service', description: 'Matte or gloss protective film sealing for IDs, certificates, and menus.', pricePhp: '₱20 – ₱85 / sheet', reservationFeePhp: '₱100 reservation', imageSrc: '/services/lamination.jpg', sizeNote: 'A4 · Short · ID', inquiryGuidance: 'Include sheet dimensions, finish preference, and quantity.', orderFields: [
    { key: 'sheetSize', label: 'Sheet size', kind: 'select', options: ['A4', 'Short', 'ID'], required: true, defaultValue: 'A4' },
    { key: 'finish', label: 'Lamination finish', kind: 'select', options: ['Matte', 'Gloss'], required: true, defaultValue: 'Matte' },
    { key: 'artworkDetails', label: 'Document or artwork details', kind: 'textarea', placeholder: 'Describe the document to be laminated, or attach a photo.', required: true, requiredWithoutArtwork: true, helperText: 'Enter these details or attach a file or image.' },
  ], isActive: true },
  { id: 'photo-copy', slug: 'photo-copy', code: '18', serviceName: 'Photo Copy', category: 'physical-services', categoryLabel: 'Physical Service', description: 'Clear black-and-white or color photocopies of documents and photos.', pricePhp: 'Price on request', reservationFeePhp: 'Price confirmed with the shop', imageSrc: '/services/document-printing.jpg', sizeNote: 'A4 · A3 · Short · Legal', inquiryGuidance: 'Choose paper size, color, single- or double-sided, and page count.', orderFields: [
    { key: 'copySize', label: 'Copy size', kind: 'select', options: ['A4', 'A3', 'Short', 'Legal'], required: true, defaultValue: 'A4' },
    { key: 'copyColor', label: 'Copy color', kind: 'select', options: ['Black & white', 'Full color'], required: true, defaultValue: 'Black & white' },
    { key: 'copySides', label: 'Copy sides', kind: 'select', options: ['Single-sided', 'Double-sided'], required: true, defaultValue: 'Single-sided' },
    { key: 'copyPageCount', label: 'Number of pages', kind: 'number', placeholder: 'Enter the total number of pages.', required: true },
  ], isActive: true },
  { id: 'document-photo-scan', slug: 'document-photo-scan', code: '19', serviceName: 'Document or Photo Scan', category: 'physical-services', categoryLabel: 'Physical Service', description: 'Scan physical documents or photos into a digital file.', pricePhp: 'Price on request', reservationFeePhp: 'Price confirmed with the shop', imageSrc: '/services/document-printing.jpg', sizeNote: 'Documents · Photos', inquiryGuidance: 'Select what you need scanned, the file format, and the number of pages or photos.', orderFields: [
    { key: 'scanContent', label: 'What do you need scanned?', kind: 'select', options: ['Document', 'Photo', 'Both'], required: true, defaultValue: 'Document' },
    { key: 'scanFormat', label: 'Digital file format', kind: 'select', options: ['PDF', 'JPG', 'PNG'], required: true, defaultValue: 'PDF' },
    { key: 'scanCount', label: 'Number of pages or photos', kind: 'number', placeholder: 'Enter the total count.', required: true },
    { key: 'scanNotes', label: 'Scan instructions (optional)', kind: 'textarea', placeholder: 'Add any cropping, file naming, or quality notes.', required: false },
  ], isActive: true },
  { id: 't-shirt-logo-printing', slug: 't-shirt-logo-printing', code: '20', serviceName: 'T-Shirt Logo Print', category: 'physical-services', categoryLabel: 'Physical Service', description: 'Logo printing only. Please bring your own T-shirt; shirts are not provided.', pricePhp: 'Price on request', reservationFeePhp: 'Price confirmed with the shop', imageSrc: '/services/souvenir-making.jpg', sizeNote: 'Customer-provided T-shirt', inquiryGuidance: 'Choose print placement and shirt size, then attach or describe your logo. The customer supplies the T-shirt.', orderFields: [
    { key: 'logoPlacement', label: 'Logo placement', kind: 'select', options: ['Front', 'Back', 'Front and back', 'Confirm with shop'], required: true, defaultValue: 'Front' },
    { key: 'shirtSize', label: 'T-shirt size', kind: 'text', placeholder: 'Enter the size of the T-shirt you will bring.', required: true },
    { key: 'customerProvidesShirt', label: 'I will bring my own T-shirt (shirts are not provided)', kind: 'checkbox', required: true, helperText: 'This service covers logo printing only.' },
    { key: 'artworkDetails', label: 'Logo or artwork details', kind: 'textarea', placeholder: 'Describe the logo or attach your design.', required: true, requiredWithoutArtwork: true, helperText: 'Attach a logo file or describe the artwork.' },
  ], isActive: true },
  { id: 'souvenir-making', serviceName: 'Acrylic Medal - Customize', description: 'Customized event keepsakes and giveaways tailored for birthdays and milestones.', isActive: true },
  { id: 'document-printing', serviceName: 'Document Print', description: 'Clear black-and-white or full-color bond & photo prints.', pricePhp: '₱5–₱10 per page', isActive: true },
  { id: 'sintra-board', serviceName: 'A4 Stand Sintra Board', description: 'High-resolution mounted portrait and wall signage boards with rigid backing.', isActive: true },
  { id: 'laser-engraving', serviceName: 'Engraving Laser - Customize', description: 'Precision etched lettering, logos, and markings on wooden hair brushes, pens, and fans.', isActive: true },
  { id: 'mug-customization', serviceName: 'Quaff Mug - Customize', description: 'Vibrant heat-transferred ceramic mug prints for gifts and merchandise.', isActive: true },
  { id: 'custom-keychains', serviceName: 'Keychain - Customize', description: 'Clear double-sided acrylic photo keychains with metal split-ring loops.', isActive: true },
  { id: 'a4-calendar', serviceName: 'A4 Calendar', description: 'Custom family and brand wall calendars with photo headers.', isActive: true },
  { id: 'refrigerator-magnets', serviceName: 'Acrylic Magnet & Ordinary Magnet', description: 'Full-color custom acrylic magnets sized for event favors and keepsakes.', isActive: true },
  { id: 'sticker-printing', serviceName: 'Sticker - Customize', description: 'Colorful custom stickers for packaging, labels, and personal projects.', isActive: true },
  { id: 'id-picture-printing', serviceName: 'ID Picture', description: 'Clear ID photos and printed identification cards for school and work.', isActive: true },
  { id: 'customized-printing-services', serviceName: 'Sintra Plaque - Customize', description: 'A custom print solution for projects that need a personal touch.', isActive: true },
];

interface LocalSnapshot {
  admins: AdminRecord[];
  sessions: AdminSessionRecord[];
  customerSessions: CustomerSessionRecord[];
  customerAccounts: CustomerAccountRecord[];
  userManagementSeenAt?: Record<string, string>;
  removedCustomerRestrictions?: Array<{ emailHash: string; googleSubHash: string | null; sessionTokenHashes: string[]; reason: string | null; createdAt: string }>;
  customerAddresses: CustomerAddressRecord[];
  customerEmailOtps: Record<string, CustomerEmailOtpRecord>;
  customers: CustomerRecord[];
  walkInOrders: WalkInOrderRecord[];
  historicalOrders?: HistoricalOrderRecord[];
  shopHours?: ShopHoursRecord;
  inquiries: InquiryRecord[];
  serviceOverrides: Record<string, ServiceRecord>;
  totalInquirySubmissions?: number;
  activityLogs: ActivityLogRecord[];
  securityLogs: SecurityLogRecord[];
  reviews: ReviewRecord[];
  serviceReviews?: ServiceReviewRecord[];
  serviceReviewLikes?: Array<{ reviewId: string; voterHash: string; createdAt: string }>;
  blogPhotos: BlogPhotoRecord[];
  blogPostOverrides?: BlogPostOverrideRecord[];
  rateLimits: Record<string, { count: number; resetAt: string }>;
}

const EMPTY_SNAPSHOT: LocalSnapshot = {
  admins: [],
  sessions: [],
  customerSessions: [],
  customerAccounts: [],
  userManagementSeenAt: {},
  removedCustomerRestrictions: [],
  customerAddresses: [],
  customerEmailOtps: {},
  customers: [],
  walkInOrders: [],
  historicalOrders: [],
  shopHours: {
    timezone: 'Asia/Manila',
    schedule: (['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const).map((day) => ({
      day, isOpen: true, openingTime: '07:00', closingTime: '20:00',
    })),
    updatedAt: new Date(0).toISOString(),
  },
  inquiries: [],
  serviceOverrides: {},
  totalInquirySubmissions: 0,
  activityLogs: [],
  securityLogs: [],
  reviews: [],
  serviceReviews: [],
  serviceReviewLikes: [],
  blogPhotos: [],
  blogPostOverrides: [],
  rateLimits: {},
};

function paginate<T extends { createdAt: string }>(
  list: T[],
  page = 1,
  pageSize = 20,
): { items: T[]; total: number } {
  const safePage = Math.max(1, page);
  const safeSize = Math.min(100, Math.max(1, pageSize));
  const start = (safePage - 1) * safeSize;
  return {
    items: list.slice(start, start + safeSize),
    total: list.length,
  };
}

function makeRefCode(inquiries: InquiryRecord[]): string {
  const year = new Date().getFullYear();
  let maxSeq = 0;
  for (const inq of inquiries) {
    const m = /^RJH-\d{4}-(\d+)$/.exec(inq.referenceCode);
    if (m?.[1]) {
      maxSeq = Math.max(maxSeq, Number(m[1]));
    }
  }
  return `RJH-${year}-${String(maxSeq + 1).padStart(3, '0')}`;
}

function normalizeContact(value: string): string {
  const v = value.trim();
  return v.includes('@') ? v.toLowerCase() : v.replace(/\D/g, '');
}

function customerDisplayName(name: string, email: string): string {
  const cleanName = name.trim().slice(0, 100);
  if (cleanName.length >= 2) return cleanName;
  const emailPrefix = email.split('@')[0]?.trim().slice(0, 80) || 'Account';
  return emailPrefix.length >= 2 ? emailPrefix : `Customer ${emailPrefix}`;
}

function currentContactSnapshot(
  existing: string,
  input: { oldEmail: string; email: string; phoneNumber?: string | null; updatePhone: boolean },
): string {
  const parts = existing.split(/[·,;|]/).map((part) => part.trim()).filter(Boolean);
  const kept = parts.filter((part) => {
    if (part.toLowerCase() === input.oldEmail.toLowerCase()) return false;
    if (part.includes('@') && part.toLowerCase() === input.email.toLowerCase()) return false;
    if (input.updatePhone && /^\+?[\d\s().-]{7,}$/.test(part)) return false;
    return true;
  });
  const phone = input.phoneNumber?.trim();
  if (phone && !kept.some((part) => part.replace(/\D/g, '') === phone.replace(/\D/g, ''))) kept.push(phone);
  if (input.email && !kept.some((part) => part.toLowerCase() === input.email.toLowerCase())) kept.push(input.email);
  return kept.join(' · ');
}

export class LocalFileStore implements BackendStore {
  private data: LocalSnapshot;
  private readonly filePath: string | null;

  constructor(filePath: string | null = path.resolve(process.cwd(), '.local-data/store.json')) {
    this.filePath = filePath;
    this.data = structuredClone(EMPTY_SNAPSHOT);
    if (this.filePath && fs.existsSync(this.filePath)) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<LocalSnapshot>;
        this.data = { ...structuredClone(EMPTY_SNAPSHOT), ...parsed };
        this.data.serviceReviewLikes = Array.isArray(parsed.serviceReviewLikes) ? parsed.serviceReviewLikes : [];
        this.data.walkInOrders = Array.isArray(parsed.walkInOrders) ? parsed.walkInOrders : [];
        this.data.customerAccounts = this.data.customerAccounts.map((acc) => ({
          ...acc,
          email: stripLegacyDotEmail(acc.email),
        }));
        this.data.customers = this.data.customers.map((c) => ({
          ...c,
          contactInfo: stripLegacyDotEmail(c.contactInfo),
          orderStatus:
            (c.orderStatus as string | undefined) === 'In Progress'
              ? 'Pending'
              : (c.orderStatus ?? 'Pending'),
        }));
        const normalizedInqs = this.data.inquiries.map((inq) => ({
          ...inq,
          customerContactSnapshot: stripLegacyDotEmail(inq.customerContactSnapshot),
          customerEmail: inq.customerEmail
            ? stripLegacyDotEmail(inq.customerEmail)
            : extractEmailFromText(stripLegacyDotEmail(inq.customerContactSnapshot)) || undefined,
        }));
        // Collapse threads only when the same reliable email or phone identifies the customer.
        const sortedChron = [...normalizedInqs].sort(
          (a, b) => new Date(a.submittedAt).getTime() - new Date(b.submittedAt).getTime(),
        );
        const byCustomerKey = new Map<string, InquiryRecord>();
        for (const inq of sortedChron) {
          const key = customerThreadKey(inq.customerEmail, inq.customerContactSnapshot, inq.id);
          const existing = byCustomerKey.get(key);
          if (!existing) {
            byCustomerKey.set(key, { ...inq, responses: [...inq.responses] });
          } else {
            if (inq.message && inq.message !== existing.message) {
              existing.responses.push({
                id: `${inq.id}-msg`,
                inquiryId: existing.id,
                adminId: inq.customerId,
                adminDisplayName: inq.customerNameSnapshot,
                senderRole: 'customer',
                responseText: inq.message,
                respondedAt: inq.submittedAt,
              });
            }
            for (const r of inq.responses) {
              existing.responses.push({ ...r, inquiryId: existing.id });
            }
            existing.serviceId = inq.serviceId;
            existing.quantity = inq.quantity ?? existing.quantity;
            existing.totalPrice = inq.totalPrice ?? existing.totalPrice;
            existing.reservationFee = inq.reservationFee ?? existing.reservationFee;
            existing.updatedAt = inq.updatedAt;
            existing.customerAvatarUrl = inq.customerAvatarUrl || existing.customerAvatarUrl;
          }
        }
        this.data.inquiries = Array.from(byCustomerKey.values()).sort(
          (a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime(),
        );
        this.data.totalInquirySubmissions =
          typeof this.data.totalInquirySubmissions === 'number' &&
          this.data.totalInquirySubmissions >= normalizedInqs.length
            ? this.data.totalInquirySubmissions
            : normalizedInqs.length;
      } catch {
        this.data = structuredClone(EMPTY_SNAPSHOT);
      }
    }
  }

  private persist() {
    if (!this.filePath) return;
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    fs.writeFileSync(this.filePath, JSON.stringify(this.data, null, 2), 'utf8');
  }

  async getServices(): Promise<ServiceRecord[]> {
    return ACTIVE_SERVICES
      .map((service) => {
        const override = this.data.serviceOverrides[service.id];
        return normalizeServiceRecord({
          ...service,
          ...override,
          orderFormConfigured: Boolean(override && Object.prototype.hasOwnProperty.call(override, 'orderFields')),
        });
      })
      .filter((service) => service.isActive);
  }

  async getServiceOverrides(): Promise<ServiceRecord[]> {
    return Object.values(this.data.serviceOverrides).map((override) => normalizeServiceRecord({
      ...override,
      orderFormConfigured: Object.prototype.hasOwnProperty.call(override, 'orderFields'),
    }));
  }

  async savePublicImage(_folder: string, imageDataUrl: string): Promise<string> {
    if (!decodeServiceImageDataUrl(imageDataUrl)) throw new Error('The image could not be uploaded. Choose a valid JPG, PNG, or WebP image and try again.');
    return imageDataUrl;
  }

  async deletePublicImage(_imageUrl: string): Promise<void> {}

  async saveServiceOverride(service: ServiceRecord): Promise<void> {
    this.data.serviceOverrides[service.id] = structuredClone(service);
    this.persist();
  }

  async getShopHours(): Promise<ShopHoursRecord> {
    return structuredClone(this.data.shopHours ?? EMPTY_SNAPSHOT.shopHours!);
  }

  async saveShopHours(schedule: ShopHourDayRecord[], _updatedByAdminId: string): Promise<ShopHoursRecord> {
    const saved: ShopHoursRecord = { timezone: 'Asia/Manila', schedule: structuredClone(schedule), updatedAt: new Date().toISOString() };
    this.data.shopHours = saved;
    this.persist();
    return structuredClone(saved);
  }

  async listAdmins(): Promise<AdminRecord[]> {
    return [...this.data.admins];
  }

  async listCustomerAccounts(search = ''): Promise<CustomerAccountRecord[]> {
    const query = search.trim().toLowerCase();
    return this.data.customerAccounts
      .filter((account) => !query || [account.fullName, account.email, account.phoneNumber ?? ''].some((value) => value.toLowerCase().includes(query)))
      .sort((first, second) => new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime())
      .map((account) => ({ ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub), accountStatus: account.accountStatus ?? 'active' }));
  }

  async countNewCustomerAccounts(since: string | null): Promise<number> {
    const cutoff = since ? Date.parse(since) : 0;
    return this.data.customerAccounts.filter((account) => Date.parse(account.createdAt) > cutoff).length;
  }

  async getUserManagementSeenAt(adminId: string): Promise<string | null> {
    return this.data.userManagementSeenAt?.[adminId] ?? null;
  }

  async markUserManagementSeen(adminId: string, seenAt: string): Promise<void> {
    this.data.userManagementSeenAt ??= {};
    this.data.userManagementSeenAt[adminId] = seenAt;
    this.persist();
  }

  async setCustomerAccountStatus(id: string, status: CustomerAccountStatus, reason: string | null): Promise<CustomerAccountRecord | null> {
    const account = this.data.customerAccounts.find((candidate) => candidate.id === id);
    if (!account) return null;
    account.accountStatus = status;
    account.statusReason = status === 'banned' ? reason : null;
    account.statusUpdatedAt = new Date().toISOString();
    if (status === 'banned') {
      const now = account.statusUpdatedAt;
      this.data.customerSessions = this.data.customerSessions.map((session) =>
        session.customerAccountId === id && !session.revokedAt ? { ...session, revokedAt: now } : session,
      );
    }
    this.persist();
    return { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) };
  }

  async removeCustomerAccount(id: string): Promise<CustomerAccountRecord | null> {
    const index = this.data.customerAccounts.findIndex((candidate) => candidate.id === id);
    if (index < 0) return null;
    const account = this.data.customerAccounts[index]!;
    const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
    this.data.removedCustomerRestrictions ??= [];
    this.data.removedCustomerRestrictions.push({
      emailHash: hash(account.email.trim().toLowerCase()),
      googleSubHash: account.googleSub ? hash(account.googleSub) : null,
      sessionTokenHashes: this.data.customerSessions.filter((session) => session.customerAccountId === id).map((session) => session.tokenHash),
      reason: 'removed',
      createdAt: new Date().toISOString(),
    });
    this.data.customerAccounts.splice(index, 1);
    this.data.serviceReviews = (this.data.serviceReviews ?? []).map((review) => review.customerAccountId === id
      ? { ...review, customerAccountId: null }
      : review);
    this.data.customerSessions = this.data.customerSessions.filter((session) => session.customerAccountId !== id);
    this.data.customerAddresses = this.data.customerAddresses.filter((address) => address.customerAccountId !== id);
    this.data.customerEmailOtps = Object.fromEntries(Object.entries(this.data.customerEmailOtps).filter(([email]) => email !== account.email));
    this.persist();
    return { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) };
  }

  async findRemovedCustomerRestriction(input: { email?: string; googleSub?: string; sessionTokenHash?: string }): Promise<CustomerAccountRestriction | null> {
    const hash = (value: string) => crypto.createHash('sha256').update(value).digest('hex');
    const emailHash = input.email ? hash(input.email.trim().toLowerCase()) : null;
    const googleSubHash = input.googleSub ? hash(input.googleSub) : null;
    return (this.data.removedCustomerRestrictions ?? []).some((restriction) =>
      (emailHash && restriction.emailHash === emailHash) ||
      (googleSubHash && restriction.googleSubHash === googleSubHash) ||
      (input.sessionTokenHash && restriction.sessionTokenHashes.includes(input.sessionTokenHash)),
    ) ? { status: 'removed', reason: 'removed' } : null;
  }

  async linkCustomerAccountToCustomer(email: string, customerId: string): Promise<void> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    const account = this.data.customerAccounts.find((candidate) => candidate.email.toLowerCase() === normalized);
    if (!account || account.customerId === customerId) return;
    account.customerId = customerId;
    this.persist();
  }

  async findAdminByEmail(email: string): Promise<AdminRecord | null> {
    const needle = email.trim().toLowerCase();
    return this.data.admins.find((a) => a.email.toLowerCase() === needle) ?? null;
  }

  async findAdminById(id: string): Promise<AdminRecord | null> {
    return this.data.admins.find((a) => a.id === id) ?? null;
  }

  async upsertProvisionedAdmin(
    admin: Omit<AdminRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<AdminRecord> {
    const idx = this.data.admins.findIndex(
      (a) => a.email.toLowerCase() === admin.email.trim().toLowerCase(),
    );
    const now = new Date().toISOString();
    if (idx >= 0) {
      const updated: AdminRecord = { ...this.data.admins[idx]!, ...admin, id: this.data.admins[idx]!.id };
      this.data.admins[idx] = updated;
      this.persist();
      return updated;
    }
    const created: AdminRecord = {
      ...admin,
      id: admin.id ?? crypto.randomUUID(),
      createdAt: now,
    };
    this.data.admins.push(created);
    this.persist();
    return created;
  }

  async updateAdminSecurity(id: string, patch: Partial<AdminRecord>): Promise<void> {
    const idx = this.data.admins.findIndex((a) => a.id === id);
    if (idx >= 0) {
      this.data.admins[idx] = { ...this.data.admins[idx]!, ...patch };
      this.persist();
    }
  }

  async createSession(
    session: Omit<AdminSessionRecord, 'id' | 'createdAt'>,
  ): Promise<AdminSessionRecord> {
    const record: AdminSessionRecord = {
      ...session,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.data.sessions.push(record);
    this.persist();
    return record;
  }

  async findSessionByTokenHash(tokenHash: string): Promise<AdminSessionRecord | null> {
    return this.data.sessions.find((s) => s.tokenHash === tokenHash) ?? null;
  }

  async updateSession(
    id: string,
    patch: Partial<AdminSessionRecord>,
  ): Promise<AdminSessionRecord | null> {
    const idx = this.data.sessions.findIndex((s) => s.id === id);
    if (idx < 0) return null;
    const next = { ...this.data.sessions[idx]!, ...patch };
    this.data.sessions[idx] = next;
    this.persist();
    return next;
  }

  async listAdminSessions(adminId?: string): Promise<AdminSessionRecord[]> {
    return this.data.sessions
      .filter((s) => !adminId || s.adminId === adminId)
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async hasOnlineAdminSession(input: { now: string; activeAfter: string }): Promise<boolean> {
    const now = new Date(input.now).getTime();
    const activeAfter = new Date(input.activeAfter).getTime();
    return this.data.sessions.some((session) =>
      !session.revokedAt
      && (session.authStage === 'pin_ok' || session.authStage === 'mfa_verified')
      && new Date(session.expiresAt).getTime() > now
      && new Date(session.lastActiveAt).getTime() >= activeAfter,
    );
  }

  async revokeSession(id: string): Promise<void> {
    await this.updateSession(id, { revokedAt: new Date().toISOString() });
  }

  async revokeAllOtherSessions(adminId: string, exceptSessionId: string): Promise<number> {
    let count = 0;
    const now = new Date().toISOString();
    this.data.sessions = this.data.sessions.map((s) => {
      if (s.adminId === adminId && s.id !== exceptSessionId && !s.revokedAt) {
        count += 1;
        return { ...s, revokedAt: now };
      }
      return s;
    });
    this.persist();
    return count;
  }

  async findCustomerAccountById(id: string): Promise<CustomerAccountRecord | null> {
    const account = this.data.customerAccounts.find((candidate) => candidate.id === id);
    return account ? { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) } : null;
  }

  async findCustomerAccountByEmail(email: string): Promise<CustomerAccountRecord | null> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    const account = this.data.customerAccounts.find((candidate) => candidate.email.toLowerCase() === normalized);
    return account ? { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) } : null;
  }

  async findCustomerAccountByGoogleSub(googleSub: string): Promise<CustomerAccountRecord | null> {
    const account = this.data.customerAccounts.find((candidate) => candidate.googleSub === googleSub);
    return account ? { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) } : null;
  }

  async updateCustomerEmailVerified(email: string): Promise<void> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    const account = this.data.customerAccounts.find((candidate) => candidate.email.toLowerCase() === normalized);
    if (!account) throw new Error('Customer account was not found.');
    account.emailVerified = true;
    this.persist();
  }

  async updateCustomerOnboarding(input: {
    email: string;
    preferredLanguage?: 'en' | 'tl';
    phoneNumber?: string;
    onboardingCompletedAt?: string;
  }): Promise<void> {
    const normalizedEmail = stripLegacyDotEmail(input.email.trim().toLowerCase());
    const accountIndex = this.data.customerAccounts.findIndex(
      (candidate) => candidate.email.toLowerCase() === normalizedEmail,
    );
    if (accountIndex < 0) throw new Error('Customer account was not found.');
    const account = this.data.customerAccounts[accountIndex]!;
    if (input.preferredLanguage !== undefined) account.preferredLanguage = input.preferredLanguage;
    if (input.phoneNumber !== undefined) account.phoneNumber = input.phoneNumber;
    if (input.onboardingCompletedAt !== undefined) account.onboardingCompletedAt = input.onboardingCompletedAt;
    this.persist();
  }

  async updateCustomerProfileById(
    customerAccountId: string,
    patch: { fullName?: string; email?: string; phoneNumber?: string | null; avatarUrl?: string | null },
  ): Promise<CustomerAccountRecord | null> {
    const account = this.data.customerAccounts.find((candidate) => candidate.id === customerAccountId);
    if (!account) return null;
    const oldEmail = account.email.trim().toLowerCase();
    const email = patch.email === undefined ? oldEmail : stripLegacyDotEmail(patch.email.trim().toLowerCase());
    if (email !== oldEmail && this.data.customerAccounts.some((candidate) =>
      candidate.id !== customerAccountId && candidate.email.trim().toLowerCase() === email,
    )) throw new Error('An account with this email already exists.');

    const updatePhone = patch.phoneNumber !== undefined;
    if (patch.fullName !== undefined) account.fullName = patch.fullName;
    if (patch.email !== undefined) account.email = email;
    if (updatePhone) account.phoneNumber = patch.phoneNumber?.trim() || undefined;
    if (patch.avatarUrl !== undefined) account.avatarUrl = patch.avatarUrl ?? undefined;
    if (patch.email !== undefined) account.emailVerified = true;

    const customerIds = new Set<string>();
    if (account.customerId) customerIds.add(account.customerId);
    for (const inquiry of this.data.inquiries) {
      const matches = Boolean(account.customerId && inquiry.customerId === account.customerId)
        || (inquiry.customerEmail ?? extractEmailFromText(inquiry.customerContactSnapshot)).trim().toLowerCase() === oldEmail;
      if (!matches) continue;
      if (inquiry.customerId) customerIds.add(inquiry.customerId);
      inquiry.customerNameSnapshot = account.fullName;
      inquiry.customerEmail = email;
      inquiry.customerContactSnapshot = currentContactSnapshot(inquiry.customerContactSnapshot, {
        oldEmail,
        email,
        phoneNumber: account.phoneNumber,
        updatePhone,
      });
      if (patch.avatarUrl !== undefined) inquiry.customerAvatarUrl = account.avatarUrl;
    }

    for (const customer of this.data.customers) {
      const linkedById = customerIds.has(customer.id);
      const linkedByContact = customer.contactInfo.toLowerCase().includes(oldEmail);
      if (!linkedById && !linkedByContact) continue;
      customer.fullName = account.fullName;
      customer.contactInfo = currentContactSnapshot(customer.contactInfo, {
        oldEmail,
        email,
        phoneNumber: account.phoneNumber,
        updatePhone,
      });
      customer.updatedAt = new Date().toISOString();
    }

    this.data.serviceReviews = (this.data.serviceReviews ?? []).map((review) => review.customerAccountId === account.id
      ? { ...review, authorName: account.fullName, authorAvatarUrl: account.avatarUrl }
      : review);
    this.persist();
    return { ...account, emailVerified: account.emailVerified ?? Boolean(account.googleSub) };
  }

  async createPasswordCustomer(input: {
    email: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    phoneNumber?: string;
    passwordHash: string;
  }): Promise<CustomerAccountRecord> {
    const email = stripLegacyDotEmail(input.email.trim().toLowerCase());
    if (this.data.customerAccounts.some((account) => account.email.toLowerCase() === email)) {
      throw new Error('An account with this email already exists. Log in instead.');
    }
    const middleName = input.middleName?.trim() || undefined;
    const fullName = [input.firstName.trim(), middleName, input.lastName.trim()].filter(Boolean).join(' ');
    const now = new Date().toISOString();
    const account: CustomerAccountRecord = {
      id: crypto.randomUUID(),
      // Signup email is not verified; do not link this account to an existing CRM record.
      customerId: null,
      googleSub: null,
      emailVerified: false,
      email,
      fullName,
      middleName,
      phoneNumber: input.phoneNumber,
      preferredLanguage: null,
      onboardingCompletedAt: null,
      passwordHash: input.passwordHash,
      termsAcceptedAt: now,
      lastLoginAt: now,
      createdAt: now,
    };
    this.data.customerAccounts.push(account);
    this.persist();
    return account;
  }

  async updateCustomerPassword(email: string, passwordHash: string): Promise<boolean> {
    const account = await this.findCustomerAccountByEmail(email);
    if (!account) return false;
    account.passwordHash = passwordHash;
    account.lastLoginAt = new Date().toISOString();
    this.persist();
    return true;
  }

  async listCustomerAddresses(customerAccountId: string): Promise<CustomerAddressRecord[]> {
    return this.data.customerAddresses
      .filter((address) => address.customerAccountId === customerAccountId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  }

  async createCustomerAddress(customerAccountId: string, input: CustomerAddressInput): Promise<CustomerAddressRecord> {
    const existing = this.data.customerAddresses.filter((address) => address.customerAccountId === customerAccountId);
    if (existing.length >= 5) throw new Error('You can save up to five addresses.');
    const address: CustomerAddressRecord = {
      ...input,
      id: crypto.randomUUID(),
      customerAccountId,
      createdAt: new Date().toISOString(),
    };
    this.data.customerAddresses.push(address);
    this.persist();
    return address;
  }

  async deleteCustomerAddress(customerAccountId: string, addressId: string): Promise<boolean> {
    const index = this.data.customerAddresses.findIndex(
      (address) => address.customerAccountId === customerAccountId && address.id === addressId,
    );
    if (index < 0) return false;
    this.data.customerAddresses.splice(index, 1);
    this.persist();
    return true;
  }

  async importCustomerAddresses(
    customerAccountId: string,
    addresses: CustomerAddressInput[],
  ): Promise<CustomerAddressImportResult> {
    const existing = this.data.customerAddresses.filter((address) => address.customerAccountId === customerAccountId);
    if (existing.length > 0 || addresses.length === 0) return { addresses: existing, imported: false };
    const imported = addresses.slice(0, 5).map((input): CustomerAddressRecord => ({
      ...input,
      id: crypto.randomUUID(),
      customerAccountId,
      createdAt: new Date().toISOString(),
    }));
    this.data.customerAddresses.push(...imported);
    this.persist();
    return { addresses: imported, imported: true };
  }

  async createCustomerSession(
    session: Omit<CustomerSessionRecord, 'id' | 'createdAt'>,
  ): Promise<CustomerSessionRecord> {
    const record: CustomerSessionRecord = {
      ...session,
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.data.customerSessions = this.data.customerSessions.filter(
      (existing) => existing.customerAccountId !== session.customerAccountId || existing.revokedAt,
    );
    this.data.customerSessions.push(record);
    this.persist();
    return record;
  }

  async revokeCustomerSessionsForAccount(customerAccountId: string): Promise<void> {
    const now = new Date().toISOString();
    this.data.customerSessions = this.data.customerSessions.map((session) =>
      session.customerAccountId === customerAccountId && !session.revokedAt
        ? { ...session, revokedAt: now }
        : session,
    );
    this.persist();
  }

  async findCustomerSessionByTokenHash(tokenHash: string): Promise<CustomerSessionRecord | null> {
    return this.data.customerSessions.find((session) => session.tokenHash === tokenHash) ?? null;
  }

  async updateCustomerSession(
    id: string,
    patch: Partial<CustomerSessionRecord>,
  ): Promise<CustomerSessionRecord | null> {
    const index = this.data.customerSessions.findIndex((session) => session.id === id);
    if (index < 0) return null;
    const updated = { ...this.data.customerSessions[index]!, ...patch };
    this.data.customerSessions[index] = updated;
    this.persist();
    return updated;
  }

  async revokeCustomerSession(id: string): Promise<void> {
    await this.updateCustomerSession(id, { revokedAt: new Date().toISOString() });
  }

  async upsertGoogleCustomer(input: {
    googleSub: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<CustomerAccountRecord> {
    const now = new Date().toISOString();
    const emailNorm = input.email.trim().toLowerCase();
    const googleAccount = this.data.customerAccounts.find((c) => c.googleSub === input.googleSub);
    const existingAccount = googleAccount ?? this.data.customerAccounts.find((c) => c.email.toLowerCase() === emailNorm);
    const customer = this.data.customers.find(
      (c) => normalizeContact(c.contactInfo) === emailNorm,
    );

    if (existingAccount) {
      const updated: CustomerAccountRecord = {
        ...existingAccount,
        fullName: existingAccount.fullName,
        avatarUrl: existingAccount.avatarUrl,
        googleSub: existingAccount.googleSub ?? input.googleSub,
        email: existingAccount.email,
        emailVerified: true,
        customerId: existingAccount.customerId ?? customer?.id ?? null,
        lastLoginAt: now,
      };
      this.data.customerAccounts = this.data.customerAccounts.map((a) =>
        a.id === existingAccount.id ? updated : a,
      );
      this.persist();
      return updated;
    }

    const created: CustomerAccountRecord = {
      id: crypto.randomUUID(),
      customerId: customer?.id ?? null,
      googleSub: input.googleSub,
      emailVerified: true,
      email: emailNorm,
      fullName: customerDisplayName(input.fullName, emailNorm),
      preferredLanguage: null,
      onboardingCompletedAt: null,
      avatarUrl: input.avatarUrl,
      lastLoginAt: now,
      createdAt: now,
    };
    this.data.customerAccounts.push(created);
    this.persist();
    return created;
  }

  async saveCustomerEmailOtp(input: CustomerEmailOtpRecord): Promise<void> {
    const nowMs = Date.now();
    for (const [email, challenge] of Object.entries(this.data.customerEmailOtps ?? {})) {
      if (new Date(challenge.expiresAt).getTime() <= nowMs) {
        delete this.data.customerEmailOtps[email];
      }
    }
    this.data.customerEmailOtps[input.email.toLowerCase()] = input;
    this.persist();
  }

  async getCustomerEmailOtp(email: string): Promise<CustomerEmailOtpRecord | null> {
    return this.data.customerEmailOtps?.[email.trim().toLowerCase()] ?? null;
  }

  async consumeCustomerEmailOtp(email: string, codeHash: string): Promise<boolean> {
    const key = email.trim().toLowerCase();
    const challenge = this.data.customerEmailOtps?.[key];
    if (!challenge || challenge.codeHash !== codeHash) return false;
    delete this.data.customerEmailOtps[key];
    this.persist();
    return true;
  }

  async updateCustomerAvatar(input: {
    email?: string;
    fullName?: string;
    avatarUrl: string | null;
  }): Promise<void> {
    const emailNorm = stripLegacyDotEmail(input.email?.trim().toLowerCase() ?? '');
    let changed = false;

    if (emailNorm) {
      const existingAcc = this.data.customerAccounts.find((a) => a.email.toLowerCase() === emailNorm);
      if (existingAcc) {
        existingAcc.avatarUrl = input.avatarUrl ?? undefined;
        if (input.fullName?.trim()) existingAcc.fullName = input.fullName.trim();
        changed = true;
      } else {
        const now = new Date().toISOString();
        this.data.customerAccounts.push({
          id: crypto.randomUUID(),
          customerId: null,
          googleSub: `profile-${crypto.createHash('sha256').update(emailNorm).digest('hex').slice(0, 16)}`,
          email: emailNorm,
          fullName: input.fullName?.trim() || 'Google Customer',
          avatarUrl: input.avatarUrl ?? undefined,
          lastLoginAt: now,
          createdAt: now,
        });
        changed = true;
      }
    }

    for (const inq of this.data.inquiries) {
      const inqEmail = (inq.customerEmail ?? extractEmailFromText(inq.customerContactSnapshot)).toLowerCase();
      const matches = Boolean(emailNorm && inqEmail === emailNorm);
      if (matches) {
        inq.customerAvatarUrl = input.avatarUrl ?? undefined;
        changed = true;
      }
    }
    if (changed) this.persist();
  }

  private resolveLocalAvatar(
    contact: string,
    explicit?: string,
    email?: string,
  ): string | undefined {
    const emailNorm = (email || extractEmailFromText(contact)).toLowerCase();
    if (emailNorm) {
      const byEmail = this.data.customerAccounts.find((a) => a.email.toLowerCase() === emailNorm);
      if (byEmail?.avatarUrl) return byEmail.avatarUrl;
      return explicit;
    }
    if (explicit) return explicit;
    return undefined;
  }

  private syncCustomerFromInquiry(customer: CustomerRecord, inquiry: InquiryRecord, now: string) {
    const pricing = computeInquiryPricing({
      serviceId: inquiry.serviceId,
      message: inquiry.message,
      quantity: inquiry.quantity,
      totalPrice: inquiry.totalPrice,
      reservationFee: inquiry.reservationFee,
      orderFieldAnswers: Object.values(inquiry.orderFieldAnswers ?? {}).flat(),
    }, this.data.serviceOverrides);
    const combinedItem = mergeServiceItems(
      customer.orderStatus === 'Pending' ? customer.orderItem : undefined,
      inquiry.orderItem || pricing.orderItem,
      this.data.serviceOverrides,
    );
    customer.orderItem = combinedItem || inquiry.orderItem || pricing.orderItem;
    customer.quantity = inquiry.quantity ?? pricing.quantity;
    customer.totalPrice = inquiry.totalPrice ?? pricing.totalPrice;
    customer.reservationFee = inquiry.reservationFee !== undefined
      ? inquiry.reservationFee
      : pricing.reservationFee ?? customer.reservationFee ?? null;
    customer.orderDate = inquiry.submittedAt.slice(0, 10);
    const orderStatus: ClientOrderStatus = inquiry.status === 'Completed'
      ? 'Done'
      : inquiry.status === 'Cancelled'
        ? 'Cancelled'
        : 'Pending';
    if (customer.orderStatus !== orderStatus) {
      customer.orderStatus = orderStatus;
      customer.statusUpdatedAt = now;
    }
    customer.updatedAt = now;
  }

  async createInquiry(input: {
    customerName: string;
    contactInfo: string;
    email?: string;
    serviceId: string;
    message: string;
    referenceCode?: string;
    submissionKey?: string;
    avatarUrl?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    wantsReservation?: boolean;
    imageDataUrl?: string;
    attachmentFileName?: string;
    orderFieldAnswers?: ServiceOrderFieldAnswerRecord[];
  }): Promise<InquiryRecord> {
    const now = new Date().toISOString();
    const isGeneralInquiry = input.serviceId === 'General Inquiry';
    const emailNorm = input.email ? stripLegacyDotEmail(input.email.trim().toLowerCase()) : '';
    const pricing = computeInquiryPricing(input, this.data.serviceOverrides);
    const rawContactTrimmed = input.contactInfo.trim();
    const contactSnapshot = mergePhoneIntoContact(
      emailNorm && !rawContactTrimmed.toLowerCase().includes(emailNorm)
        ? `${rawContactTrimmed} · ${emailNorm}`
        : rawContactTrimmed || emailNorm,
      input.message,
    );

    const incomingIdentity = {
      name: input.customerName.trim(),
      email: emailNorm,
      contact: contactSnapshot,
    };

    if (input.submissionKey) {
      const previousSubmission = this.data.inquiries.find((inquiry) => inquiry.submissionKey === input.submissionKey);
      if (previousSubmission) return previousSubmission;
    }

    let customer = this.data.customers.find((c) =>
      sameCustomerIdentity({ name: c.fullName, contact: c.contactInfo }, incomingIdentity),
    );

    this.data.totalInquirySubmissions =
      (this.data.totalInquirySubmissions ?? this.data.inquiries.length) + 1;

    const existingIdx = input.submissionKey ? -1 : this.data.inquiries.findIndex((i) =>
      (i.serviceId === 'General Inquiry') === isGeneralInquiry &&
      i.status !== 'Completed' &&
      i.status !== 'Cancelled' &&
      !i.archivedToHistory &&
      !i.isArchived &&
      !i.isBlocked &&
      (isGeneralInquiry || !i.acceptedAt) &&
      sameCustomerIdentity(
        {
          name: i.customerNameSnapshot,
          email: i.customerEmail,
          contact: i.customerContactSnapshot,
        },
        incomingIdentity,
      ),
    );

    if (existingIdx >= 0) {
      const existingInq = this.data.inquiries[existingIdx]!;
      const mergedItems = mergeServiceItems(
        existingInq.orderItem || resolveServiceDisplayName(existingInq.serviceId, this.data.serviceOverrides),
        pricing.orderItem,
        this.data.serviceOverrides,
      );
      const appendedMsg: InquiryResponseRecord = {
        id: crypto.randomUUID(),
        inquiryId: existingInq.id,
        adminId: customer?.id ?? null,
        adminDisplayName: input.customerName.trim(),
        senderRole: 'customer',
        responseText: input.message.trim(),
        respondedAt: now,
        ...(input.imageDataUrl ? { imageDataUrl: input.imageDataUrl } : {}),
        ...(input.attachmentFileName ? { attachmentFileName: input.attachmentFileName } : {}),
      };
      if (isGeneralInquiry) {
        const updatedInq: InquiryRecord = {
          ...existingInq,
          customerId: existingInq.customerId ?? customer?.id ?? null,
          customerNameSnapshot: input.customerName.trim() || existingInq.customerNameSnapshot,
          customerContactSnapshot: contactSnapshot || existingInq.customerContactSnapshot,
          customerEmail: emailNorm || existingInq.customerEmail,
          customerAvatarUrl: this.resolveLocalAvatar(
            contactSnapshot,
            input.avatarUrl || existingInq.customerAvatarUrl,
            emailNorm,
          ),
          archivedToHistory: false,
          status: 'Pending',
          completedAt: null,
          updatedAt: now,
          responses: [...existingInq.responses, appendedMsg],
        };
        this.data.inquiries[existingIdx] = updatedInq;
        this.persist();
        return updatedInq;
      }
      const updatedInq: InquiryRecord = {
        ...existingInq,
        customerId: existingInq.customerId ?? customer?.id ?? null,
        customerNameSnapshot: input.customerName.trim() || existingInq.customerNameSnapshot,
        customerContactSnapshot: contactSnapshot || existingInq.customerContactSnapshot,
        customerEmail: emailNorm || existingInq.customerEmail,
        customerAvatarUrl: this.resolveLocalAvatar(
          contactSnapshot,
          input.avatarUrl || existingInq.customerAvatarUrl,
          emailNorm,
        ),
        serviceId: input.serviceId,
        orderFieldAnswers: {
          ...(existingInq.orderFieldAnswers ?? {}),
          [input.serviceId]: input.orderFieldAnswers ?? [],
        },
        orderItem: mergedItems,
        quantity: (existingInq.quantity ?? 0) + pricing.quantity,
        totalPrice: (existingInq.totalPrice ?? 0) + pricing.totalPrice,
        reservationFee:
          pricing.reservationFee !== null ? pricing.reservationFee : existingInq.reservationFee,
        archivedToHistory: false,
        status: 'Pending',
        completedAt: null,
        updatedAt: now,
        responses: [...existingInq.responses, appendedMsg],
      };
      this.data.inquiries[existingIdx] = updatedInq;
      this.persist();
      return updatedInq;
    }

    const ref =
      input.referenceCode && !this.data.inquiries.some((i) => i.referenceCode === input.referenceCode)
        ? input.referenceCode
        : makeRefCode(this.data.inquiries);

    const inquiryId = crypto.randomUUID();
    const initialResponses: InquiryResponseRecord[] = input.imageDataUrl
      ? [
          {
            id: crypto.randomUUID(),
            inquiryId,
            adminId: customer?.id ?? null,
            adminDisplayName: input.customerName.trim(),
            senderRole: 'customer',
            responseText: isGeneralInquiry ? input.message.trim() : 'Sent attachment',
            imageDataUrl: input.imageDataUrl,
            ...(input.attachmentFileName ? { attachmentFileName: input.attachmentFileName } : {}),
            respondedAt: now,
          },
        ]
      : [];

    const inquiry: InquiryRecord = {
      id: inquiryId,
      referenceCode: ref,
      ...(input.submissionKey ? { submissionKey: input.submissionKey } : {}),
      customerId: customer?.id ?? null,
      customerNameSnapshot: input.customerName.trim(),
      customerContactSnapshot: contactSnapshot,
      customerEmail: emailNorm || undefined,
      customerAvatarUrl: this.resolveLocalAvatar(
        contactSnapshot,
        input.avatarUrl,
        emailNorm,
      ),
      isCustomerArchived: false,
      serviceId: input.serviceId,
      orderItem: pricing.orderItem,
      message: input.message.trim(),
      orderFieldAnswers: { [input.serviceId]: input.orderFieldAnswers ?? [] },
      quantity: pricing.quantity,
      totalPrice: pricing.totalPrice,
      reservationFee: pricing.reservationFee,
      adminSeenAt: null,
      acceptedAt: null,
      archivedToHistory: false,
      status: 'Pending',
      submittedAt: now,
      updatedAt: now,
      responses: initialResponses,
    };
    this.data.inquiries.unshift(inquiry);
    this.persist();
    return inquiry;
  }

  async listInquiries(filters?: { search?: string; status?: 'All' | InquiryStatus }): Promise<InquiryRecord[]> {
    const q = filters?.search?.trim().toLowerCase() ?? '';
    const status = filters?.status ?? 'All';
    return this.data.inquiries
      .filter((i) => {
        if (status !== 'All' && i.status !== status) return false;
        if (!q) return true;
        return (
          i.customerNameSnapshot.toLowerCase().includes(q) ||
          i.referenceCode.toLowerCase().includes(q) ||
          i.message.toLowerCase().includes(q) ||
          i.serviceId.toLowerCase().includes(q)
        );
      })
      .map((i) => ({
        ...i,
        customerAvatarUrl: this.resolveLocalAvatar(
          i.customerContactSnapshot,
          i.customerAvatarUrl,
          i.customerEmail,
        ),
      }))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  async listCustomerInquiries(input: { email: string; customerId?: string | null; includeAttachments?: boolean }): Promise<InquiryRecord[]> {
    const email = input.email.trim().toLowerCase();
    const includeAttachments = input.includeAttachments !== false;
    const matches = this.data.inquiries
      .filter((inquiry) => (Boolean(input.customerId) && inquiry.customerId === input.customerId)
        || Boolean(email && (inquiry.customerEmail || extractEmailFromText(inquiry.customerContactSnapshot)).toLowerCase() === email))
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
    const results = await Promise.all(matches.map((inquiry) => this.getInquiryById(inquiry.id, { includeAttachments })));
    return results.filter((inquiry): inquiry is InquiryRecord => inquiry !== null);
  }

  async listInquirySummaries(filters?: { search?: string; status?: 'All' | InquiryStatus; serviceId?: string; includeResponses?: boolean }): Promise<InquiryRecord[]> {
    const inquiries = await this.listInquiries(filters);
    return inquiries.filter((inquiry) => !filters?.serviceId || inquiry.serviceId === filters.serviceId).map((inquiry) => {
      const responsesIncluded = filters?.includeResponses !== false;
      const lastResponse = responsesIncluded ? inquiry.responses[inquiry.responses.length - 1] : undefined;
      const hasAdminResponse = responsesIncluded && inquiry.responses.some((response) => response.senderRole === 'admin');
      const avatarUrl = inquiry.customerAvatarUrl?.startsWith('data:') ? undefined : inquiry.customerAvatarUrl;
      return {
        ...inquiry,
        ...(avatarUrl ? { customerAvatarUrl: avatarUrl } : { customerAvatarUrl: undefined }),
        orderFieldAnswers: {},
        hasAdminResponse,
        responses: lastResponse
          ? [{
              id: lastResponse.id,
              inquiryId: lastResponse.inquiryId,
              adminId: lastResponse.adminId,
              adminDisplayName: lastResponse.adminDisplayName,
              senderRole: lastResponse.senderRole,
              responseText: lastResponse.responseText.slice(0, 280),
              ...(lastResponse.attachmentFileName ? { attachmentFileName: lastResponse.attachmentFileName } : {}),
              respondedAt: lastResponse.respondedAt,
            }]
          : [],
      };
    });
  }

  async getInquiryById(id: string, options: { includeAttachments?: boolean } = {}): Promise<InquiryRecord | null> {
    const found = this.data.inquiries.find((i) => i.id === id);
    if (!found) return null;
    const customerEmail = found.customerEmail || extractEmailFromText(found.customerContactSnapshot);
    const customerAccount = this.data.customerAccounts.find((account) =>
      (found.customerId && account.customerId === found.customerId) ||
      (customerEmail && account.email.toLowerCase() === customerEmail.toLowerCase()),
    );
    const responses = options.includeAttachments === false
      ? found.responses.map(({ imageDataUrl: _imageDataUrl, ...response }) => ({ ...response }))
      : found.responses.map((response) => ({ ...response }));
    return {
      ...found,
      responses,
      customerAvatarUrl: this.resolveLocalAvatar(
        found.customerContactSnapshot,
        found.customerAvatarUrl,
        found.customerEmail,
      ),
      ...(customerAccount?.phoneNumber ? { customerPhoneNumber: customerAccount.phoneNumber } : {}),
    };
  }

  async getInquiryByRef(ref: string): Promise<InquiryRecord | null> {
    return this.data.inquiries.find((i) => i.referenceCode === ref) ?? null;
  }

  async findCustomerInquiry(input: { email?: string; name?: string; contact?: string; serviceId?: string }): Promise<InquiryRecord | null> {
    const isGeneralInquiry = input.serviceId === 'General Inquiry';
    const found = this.data.inquiries.find((i) =>
      (!input.serviceId || i.serviceId === input.serviceId) &&
      i.status !== 'Completed' &&
      i.status !== 'Cancelled' &&
      !i.archivedToHistory &&
      !i.isArchived &&
      !i.isBlocked &&
      (isGeneralInquiry || !i.acceptedAt) &&
      sameCustomerIdentity(
        {
          name: i.customerNameSnapshot,
          email: i.customerEmail,
          contact: i.customerContactSnapshot,
        },
        input,
      ),
    );
    if (!found) return null;
    return {
      ...found,
      customerAvatarUrl: this.resolveLocalAvatar(
        found.customerContactSnapshot,
        found.customerAvatarUrl,
        found.customerEmail,
      ),
    };
  }

  async getTotalInquirySubmissions(): Promise<number> {
    return this.data.totalInquirySubmissions ?? this.data.inquiries.length;
  }

  async getCompletedInquiryCount(): Promise<number> {
    return this.data.inquiries.filter((inquiry) => inquiry.status === 'Completed').length;
  }

  async updateInquiryStatus(id: string, status: InquiryStatus): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const isGeneralInquiry = prev.serviceId === 'General Inquiry';
    let linkedCustomer = !isGeneralInquiry && prev.customerId
      ? this.data.customers.find((customer) => customer.id === prev.customerId)
      : undefined;
    if (!linkedCustomer && !isGeneralInquiry && prev.customerEmail) {
      const normalizedEmail = stripLegacyDotEmail(prev.customerEmail.trim().toLowerCase());
      const account = this.data.customerAccounts.find((candidate) =>
        stripLegacyDotEmail(candidate.email.trim().toLowerCase()) === normalizedEmail,
      );
      if (account?.customerId) linkedCustomer = this.data.customers.find((customer) => customer.id === account.customerId);
    }
    if (!isGeneralInquiry) linkedCustomer ??= this.data.customers.find((customer) =>
      sameCustomerIdentity(
        { name: customer.fullName, contact: customer.contactInfo },
        {
          name: prev.customerNameSnapshot,
          email: prev.customerEmail,
          contact: prev.customerContactSnapshot,
        },
      ),
    );
    if (!linkedCustomer && status === 'Completed' && !isGeneralInquiry) {
      linkedCustomer = {
        id: crypto.randomUUID(),
        fullName: prev.customerNameSnapshot,
        contactInfo: prev.customerContactSnapshot,
        notes: '',
        orderItem: prev.orderItem ?? resolveServiceDisplayName(prev.serviceId, this.data.serviceOverrides),
        quantity: prev.quantity ?? 1,
        totalPrice: prev.totalPrice ?? 0,
        reservationFee: prev.reservationFee ?? null,
        orderDate: prev.submittedAt.slice(0, 10),
        orderStatus: 'Done',
        statusUpdatedAt: now,
        createdAt: now,
        updatedAt: now,
      };
      this.data.customers.unshift(linkedCustomer);
    }
    const next: InquiryRecord = {
      ...prev,
      customerId: isGeneralInquiry ? prev.customerId : linkedCustomer?.id ?? null,
      status,
      completedAt: status === 'Completed'
        ? (prev.completedAt ?? now)
        : prev.completedAt ?? null,
      adminSeenAt: prev.adminSeenAt ?? now,
      updatedAt: now,
    };
    this.data.inquiries[idx] = next;
    if (linkedCustomer && !isGeneralInquiry) {
      if (status === 'Completed') {
        const pricing = computeInquiryPricing({
          serviceId: prev.serviceId,
          message: prev.message,
          quantity: prev.quantity,
          totalPrice: prev.totalPrice,
          reservationFee: prev.reservationFee,
          orderFieldAnswers: Object.values(prev.orderFieldAnswers ?? {}).flat(),
        }, this.data.serviceOverrides);
        linkedCustomer.fullName = prev.customerNameSnapshot;
        linkedCustomer.contactInfo = prev.customerContactSnapshot;
        linkedCustomer.orderItem = prev.orderItem ?? pricing.orderItem;
        linkedCustomer.quantity = prev.quantity ?? pricing.quantity;
        linkedCustomer.totalPrice = prev.totalPrice ?? pricing.totalPrice;
        linkedCustomer.reservationFee = prev.reservationFee ?? pricing.reservationFee;
        linkedCustomer.orderDate = prev.submittedAt.slice(0, 10);
      }
      const linkedOrders = this.data.inquiries.filter((inquiry) =>
        inquiry.customerId === linkedCustomer!.id && inquiry.serviceId !== 'General Inquiry',
      );
      const hasOpenOrder = linkedOrders.some((inquiry) => inquiry.status === 'Pending' || inquiry.status === 'Answered');
      const hasCompletedOrder = linkedOrders.some((inquiry) => inquiry.status === 'Completed' || Boolean(inquiry.completedAt));
      const orderStatus: ClientOrderStatus = hasOpenOrder
        ? 'Pending'
        : hasCompletedOrder ? 'Done' : status === 'Cancelled' ? 'Cancelled' : 'Pending';
      if (linkedCustomer.orderStatus !== orderStatus) linkedCustomer.statusUpdatedAt = now;
      linkedCustomer.orderStatus = orderStatus;
      linkedCustomer.updatedAt = now;
      if (status === 'Completed' && prev.customerEmail) {
        await this.linkCustomerAccountToCustomer(prev.customerEmail, linkedCustomer.id);
      }
    }
    this.persist();
    return next;
  }

  async markInquirySeen(id: string): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const next: InquiryRecord = {
      ...prev,
      adminSeenAt: now,
    };
    this.data.inquiries[idx] = next;
    this.persist();
    return next;
  }

  async acceptInquiry(
    id: string,
  ): Promise<{ inquiry: InquiryRecord; client: CustomerRecord | null } | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const pricing = computeInquiryPricing({
      serviceId: prev.serviceId,
      message: prev.message,
      quantity: prev.quantity,
      totalPrice: prev.totalPrice,
      reservationFee: prev.reservationFee,
      orderFieldAnswers: Object.values(prev.orderFieldAnswers ?? {}).flat(),
    }, this.data.serviceOverrides);
    const combinedItem = prev.orderItem || pricing.orderItem;
    const nextInq: InquiryRecord = {
      ...prev,
      status: prev.status === 'Pending' ? 'Answered' : prev.status,
      orderItem: combinedItem,
      quantity: prev.quantity ?? pricing.quantity,
      totalPrice: prev.totalPrice ?? pricing.totalPrice,
      reservationFee: prev.reservationFee !== undefined ? prev.reservationFee : pricing.reservationFee,
      adminSeenAt: prev.adminSeenAt ?? now,
      acceptedAt: prev.acceptedAt ?? now,
      archivedToHistory: false,
      updatedAt: now,
    };
    this.data.inquiries[idx] = nextInq;

    let linkedClient = prev.serviceId !== 'General Inquiry' && prev.customerId
      ? (this.data.customers.find((c) => c.id === prev.customerId) ?? null)
      : (prev.serviceId !== 'General Inquiry' ? this.data.customers.find((c) =>
          sameCustomerIdentity(
            { name: c.fullName, contact: c.contactInfo },
            {
              name: prev.customerNameSnapshot,
              email: prev.customerEmail,
              contact: prev.customerContactSnapshot,
            },
          ),
        ) ?? null : null);
    nextInq.customerId = linkedClient?.id ?? prev.customerId ?? null;

    this.persist();
    return { inquiry: nextInq, client: linkedClient };
  }

  async archiveInquiryToHistory(id: string): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const next: InquiryRecord = {
      ...prev,
      adminSeenAt: prev.adminSeenAt ?? now,
      archivedToHistory: true,
      updatedAt: now,
    };
    this.data.inquiries[idx] = next;
    this.persist();
    return next;
  }

  async setInquiryArchive(id: string, archived: boolean): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const next: InquiryRecord = {
      ...prev,
      adminSeenAt: prev.adminSeenAt ?? now,
      isArchived: archived,
      archivedToHistory: archived ? prev.archivedToHistory : false,
      updatedAt: now,
    };
    this.data.inquiries[idx] = next;
    this.persist();
    return next;
  }

  async setInquiryBlock(id: string, blocked: boolean): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const next: InquiryRecord = {
      ...prev,
      adminSeenAt: prev.adminSeenAt ?? now,
      isBlocked: blocked,
      updatedAt: now,
    };
    this.data.inquiries[idx] = next;
    this.persist();
    return next;
  }

  async deleteInquiry(id: string): Promise<boolean> {
    const exists = this.data.inquiries.some((i) => i.id === id);
    if (!exists) return false;
    this.data.inquiries = this.data.inquiries.filter((i) => i.id !== id);
    this.persist();
    return true;
  }

  async isCustomerBlocked(input: { email?: string; name?: string; contact?: string }): Promise<boolean> {
    return this.data.inquiries.some(
      (i) =>
        Boolean(i.isBlocked) &&
        sameCustomerIdentity(
          {
            name: i.customerNameSnapshot,
            email: i.customerEmail,
            contact: i.customerContactSnapshot,
          },
          input,
        ),
    );
  }

  async setInquiryReservation(id: string, reservationFee: number | null): Promise<InquiryRecord | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === id);
    if (idx < 0) return null;
    const prev = this.data.inquiries[idx]!;
    const now = new Date().toISOString();
    const next: InquiryRecord = {
      ...prev,
      reservationFee,
      updatedAt: now,
    };
    this.data.inquiries[idx] = next;
    if (prev.customerId) {
      const client = this.data.customers.find((c) => c.id === prev.customerId);
      if (client) {
        client.reservationFee = reservationFee;
        client.updatedAt = now;
      }
    }
    this.persist();
    return next;
  }

  async addInquiryResponse(input: {
    inquiryId: string;
    responseId?: string;
    currentInquiry?: InquiryRecord;
    adminId: string | null;
    adminDisplayName: string;
    senderRole: 'admin' | 'customer';
    responseText: string;
    imageDataUrl?: string;
    attachmentFileName?: string;
    nextStatus?: InquiryStatus;
  }): Promise<{ inquiry: InquiryRecord; response: InquiryResponseRecord } | null> {
    const idx = this.data.inquiries.findIndex((i) => i.id === input.inquiryId);
    if (idx < 0) return null;
    const now = new Date().toISOString();
    const current = this.data.inquiries[idx]!;
    const existing = input.responseId
      ? current.responses.find((item) => item.id === input.responseId)
      : undefined;
    if (existing) return { inquiry: current, response: existing };
    const response: InquiryResponseRecord = {
      id: input.responseId ?? crypto.randomUUID(),
      inquiryId: current.id,
      adminId: input.adminId,
      adminDisplayName: input.adminDisplayName,
      senderRole: input.senderRole,
      responseText: input.responseText.trim(),
      respondedAt: now,
      ...(input.imageDataUrl ? { imageDataUrl: input.imageDataUrl } : {}),
      ...(input.attachmentFileName ? { attachmentFileName: input.attachmentFileName } : {}),
    };
    const nextStatus: InquiryStatus = current.status === 'Completed'
      ? 'Completed'
      : input.nextStatus ??
        (input.senderRole === 'customer'
          ? current.status
          : current.status === 'Pending'
            ? 'Answered'
            : current.status);

    let nextContactSnapshot = current.customerContactSnapshot;

    if (input.senderRole === 'customer') {
      nextContactSnapshot = mergePhoneIntoContact(nextContactSnapshot, input.responseText);
    }

    const updated: InquiryRecord = {
      ...current,
      customerContactSnapshot: nextContactSnapshot,
      status: nextStatus,
      orderItem: current.orderItem,
      quantity: current.quantity,
      totalPrice: current.totalPrice,
      adminSeenAt: input.senderRole === 'admin' ? now : current.adminSeenAt,
      acceptedAt: input.senderRole === 'admin' ? (current.acceptedAt ?? now) : current.acceptedAt,
      completedAt: nextStatus === 'Completed'
        ? (current.status === 'Completed' ? current.completedAt ?? now : now)
        : current.status === 'Completed' ? current.completedAt : null,
      archivedToHistory: input.senderRole === 'customer' && current.serviceId === 'General Inquiry' ? false : current.archivedToHistory,
      isArchived: input.senderRole === 'customer' && current.serviceId === 'General Inquiry' ? false : current.isArchived,
      updatedAt: now,
      responses: [...current.responses, response],
    };
    this.data.inquiries[idx] = updated;

    const targetClient = updated.customerId
      ? this.data.customers.find((c) => c.id === updated.customerId)
      : this.data.customers.find((c) =>
          sameCustomerIdentity(
            { name: c.fullName, contact: c.contactInfo },
            {
              name: updated.customerNameSnapshot,
              email: updated.customerEmail,
              contact: updated.customerContactSnapshot,
            },
          ),
        );
    if (targetClient) {
      if (nextContactSnapshot !== targetClient.contactInfo && extractPhoneDigits(nextContactSnapshot)) {
        targetClient.contactInfo = mergePhoneIntoContact(targetClient.contactInfo, nextContactSnapshot);
        targetClient.updatedAt = now;
      }
      if (input.senderRole === 'admin') {
        this.syncCustomerFromInquiry(targetClient, updated, now);
      }
    }

    this.persist();
    return { inquiry: updated, response };
  }

  async listClients(search = ''): Promise<CustomerRecord[]> {
    const q = search.trim().toLowerCase();
    return this.data.customers
      .filter((c) => !q || c.fullName.toLowerCase().includes(q) || c.contactInfo.toLowerCase().includes(q))
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());
  }

  async listOrderTransactions(): Promise<OrderTransactionRecord[]> {
    const orderInquiries = this.data.inquiries.filter((inquiry) => inquiry.serviceId !== 'General Inquiry');
    const linkedCustomerIds = new Set(orderInquiries.map((inquiry) => inquiry.customerId).filter((id): id is string => Boolean(id)));
    for (const inquiry of orderInquiries) {
      if (inquiry.customerId) continue;
      const matches = this.data.customers.filter((client) => sameCustomerIdentity(
        { contact: client.contactInfo },
        { email: inquiry.customerEmail, contact: inquiry.customerPhoneNumber ?? inquiry.customerContactSnapshot },
      ));
      // Treat the customer row as a projection of its linked requests only
      // when the available email/phone identifies exactly one profile.
      if (matches.length === 1) linkedCustomerIds.add(matches[0]!.id);
    }
    const online: OrderTransactionRecord[] = orderInquiries.map((inquiry) => ({
      id: `online:${inquiry.id}`,
      source: 'online',
      customerId: inquiry.customerId,
      customerKey: inquiry.customerId
        ? `customer:${inquiry.customerId}`
        : inquiry.customerEmail
          ? `email:${inquiry.customerEmail.trim().toLowerCase()}`
          : extractPhoneDigits(inquiry.customerPhoneNumber ?? inquiry.customerContactSnapshot)
            ? `phone:${extractPhoneDigits(inquiry.customerPhoneNumber ?? inquiry.customerContactSnapshot)}`
            : `inquiry:${inquiry.id}`,
      customerName: inquiry.customerNameSnapshot,
      contactInfo: inquiry.customerPhoneNumber ?? inquiry.customerContactSnapshot,
      customerEmail: inquiry.customerEmail,
      serviceId: inquiry.serviceId,
      referenceCode: inquiry.referenceCode,
      orderItem: inquiry.orderItem || inquiry.serviceId,
      quantity: inquiry.quantity ?? 1,
      totalAmount: typeof inquiry.totalPrice === 'number' ? inquiry.totalPrice : null,
      paymentStatus: null,
      paidAmount: null,
      status: inquiry.status === 'Answered' ? 'In Progress' : inquiry.status,
      orderDate: inquiry.submittedAt,
      statusUpdatedAt: inquiry.updatedAt,
      completedAt: inquiry.completedAt ?? null,
      createdAt: inquiry.submittedAt,
    }));
    const legacyClients: OrderTransactionRecord[] = this.data.customers
      .filter((client) => !linkedCustomerIds.has(client.id))
      .map((client) => ({
        id: `legacy:${client.id}`,
        source: 'legacy',
        customerId: client.id,
        customerKey: `customer:${client.id}`,
        customerName: client.fullName,
        contactInfo: client.contactInfo,
        referenceCode: `CL-${client.id.slice(0, 6).toUpperCase()}`,
        orderItem: client.orderItem || 'Legacy customer order',
        quantity: client.quantity ?? 1,
        totalAmount: typeof client.totalPrice === 'number' ? client.totalPrice : null,
        paymentStatus: null,
        paidAmount: null,
        status: client.orderStatus === 'Done' ? 'Completed' : client.orderStatus === 'Cancelled' ? 'Cancelled' : 'Pending',
        orderDate: client.orderDate ?? client.createdAt,
        statusUpdatedAt: client.statusUpdatedAt ?? client.updatedAt,
        completedAt: client.orderStatus === 'Done' ? client.statusUpdatedAt ?? client.updatedAt : null,
        createdAt: client.createdAt,
      }));
    const walkIns: OrderTransactionRecord[] = this.data.walkInOrders.map((order) => ({
      id: `walk-in:${order.id}`,
      source: 'walk-in',
      customerId: null,
      customerKey: extractPhoneDigits(order.contactNumber)
        ? `phone:${extractPhoneDigits(order.contactNumber)}`
        : `walk-in:${order.id}`,
      customerName: order.customerName,
      contactInfo: order.contactNumber,
      referenceCode: order.referenceCode,
      orderItem: order.productService,
      quantity: order.quantity,
      totalAmount: order.totalAmount,
      paymentStatus: order.paymentStatus,
      paidAmount: order.paymentStatus === 'Paid' ? order.totalAmount : null,
      status: order.completionStatus,
      orderDate: order.orderDate,
      statusUpdatedAt: order.statusUpdatedAt,
      completedAt: order.completedAt,
      createdAt: order.createdAt,
    }));
    const historical: OrderTransactionRecord[] = (this.data.historicalOrders ?? []).map((order) => {
      const converted = order.recordSource === 'walk-in' && Boolean(order.walkInId);
      return {
        id: converted ? `walk-in:historical:${order.id}:${order.walkInId}` : `historical:${order.id}`,
        source: converted ? 'walk-in' : 'historical',
        ...(converted ? { sourceHistoricalLogId: order.id } : {}),
        customerId: null,
        customerKey: `historical:${order.customerKey}`,
        customerName: order.customerName,
        contactInfo: order.contactNumber ?? '',
        referenceCode: order.referenceCode,
        orderItem: order.orderItem,
        quantity: order.quantity,
        totalAmount: order.totalAmount,
        paymentStatus: order.paymentStatus,
        paidAmount: order.paidAmount,
        status: order.status,
        orderDate: order.orderDate,
        statusUpdatedAt: order.statusUpdatedAt ?? order.createdAt,
        completedAt: order.completedAt ?? (order.status === 'Completed' ? order.orderDate : null),
        createdAt: order.createdAt,
      };
    });
    return [...online, ...legacyClients, ...walkIns, ...historical]
      .sort((first, second) => second.orderDate.localeCompare(first.orderDate) || second.createdAt.localeCompare(first.createdAt));
  }

  async deleteOrderTransaction(id: string): Promise<OrderTransactionRecord | null> {
    const order = (await this.listOrderTransactions()).find((candidate) => candidate.id === id);
    if (!order) return null;
    if (order.source === 'online') {
      const deleted = await this.deleteInquiry(id.slice('online:'.length));
      return deleted ? order : null;
    }
    if (order.source === 'walk-in') {
      const deleted = await this.deleteWalkInOrder(walkInOrderIdFromTransactionId(id));
      return deleted ? order : null;
    }
    if (order.source === 'historical') {
      const historicalId = id.slice('historical:'.length);
      const previous = this.data.historicalOrders ?? [];
      this.data.historicalOrders = previous.filter((candidate) => candidate.id !== historicalId);
      if (this.data.historicalOrders.length === previous.length) return null;
      this.persist();
      return order;
    }
    const clientId = id.slice('legacy:'.length);
    const previous = this.data.customers.length;
    this.data.customers = this.data.customers.filter((candidate) => candidate.id !== clientId);
    if (this.data.customers.length === previous) return null;
    this.persist();
    return order;
  }

  async deleteOrderTransactions(ids: string[]): Promise<OrderTransactionRecord[]> {
    const requested = new Set(ids);
    const records = (await this.listOrderTransactions()).filter((order) => requested.has(order.id));
    const deleted: OrderTransactionRecord[] = [];
    for (const order of records) {
      const result = await this.deleteOrderTransaction(order.id);
      if (result) deleted.push(result);
    }
    return deleted;
  }

  async listWalkInOrders(input: { search?: string; page?: number; pageSize?: number } = {}) {
    const q = input.search?.trim().toLowerCase() ?? '';
    const convertedHistory: WalkInOrderRecord[] = (this.data.historicalOrders ?? [])
      .filter((order) => order.recordSource === 'walk-in' && Boolean(order.walkInId))
      .map((order) => ({
        id: order.walkInId!,
        referenceCode: order.referenceCode,
        customerName: order.customerName,
        contactNumber: order.contactNumber ?? '',
        productService: order.orderItem,
        quantity: order.quantity,
        totalAmount: order.totalAmount,
        paymentStatus: order.paymentStatus,
        orderDate: order.orderDate,
        completionStatus: order.status,
        statusUpdatedAt: order.statusUpdatedAt ?? order.orderDate,
        completedAt: order.completedAt ?? (order.status === 'Completed' ? order.orderDate : null),
        idempotencyKey: order.walkInId!,
        createdByAdminId: null,
        sourceHistoricalLogId: order.id,
        createdAt: order.createdAt,
        updatedAt: order.updatedAt ?? order.createdAt,
      }));
    const matches = [...this.data.walkInOrders, ...convertedHistory]
      .filter((order) => !q || [order.referenceCode, order.customerName, order.contactNumber, order.productService]
        .some((value) => value.toLowerCase().includes(q)))
      .sort((first, second) => second.orderDate.localeCompare(first.orderDate) || second.createdAt.localeCompare(first.createdAt));
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 15));
    const start = (page - 1) * pageSize;
    return { orders: matches.slice(start, start + pageSize), total: matches.length };
  }

  async getWalkInOrderById(id: string): Promise<WalkInOrderRecord | null> {
    const regular = this.data.walkInOrders.find((order) => order.id === id);
    if (regular) return regular;
    const historical = (this.data.historicalOrders ?? []).find((order) => order.recordSource === 'walk-in' && order.walkInId === id);
    if (!historical) return null;
    return {
      id,
      referenceCode: historical.referenceCode,
      customerName: historical.customerName,
      contactNumber: historical.contactNumber ?? '',
      productService: historical.orderItem,
      quantity: historical.quantity,
      totalAmount: historical.totalAmount,
      paymentStatus: historical.paymentStatus,
      orderDate: historical.orderDate,
      completionStatus: historical.status,
      statusUpdatedAt: historical.statusUpdatedAt ?? historical.orderDate,
      completedAt: historical.completedAt ?? (historical.status === 'Completed' ? historical.orderDate : null),
      idempotencyKey: id,
      createdByAdminId: null,
      sourceHistoricalLogId: historical.id,
      createdAt: historical.createdAt,
      updatedAt: historical.updatedAt ?? historical.createdAt,
    };
  }

  async createWalkInOrder(input: Omit<WalkInOrderRecord, 'id' | 'referenceCode' | 'createdAt' | 'updatedAt' | 'statusUpdatedAt' | 'completedAt'>): Promise<WalkInOrderRecord> {
    const existing = this.data.walkInOrders.find((order) => order.idempotencyKey === input.idempotencyKey);
    if (existing) return existing;
    const now = new Date().toISOString();
    const order: WalkInOrderRecord = {
      ...input,
      id: crypto.randomUUID(),
      referenceCode: `WI-${new Date().getFullYear()}-${crypto.randomUUID().slice(0, 8).toUpperCase()}`,
      customerName: input.customerName.trim(),
      contactNumber: input.contactNumber.trim(),
      productService: input.productService.trim(),
      statusUpdatedAt: now,
      completedAt: input.completionStatus === 'Completed' ? now : null,
      createdAt: now,
      updatedAt: now,
    };
    this.data.walkInOrders.unshift(order);
    this.persist();
    return order;
  }

  async updateWalkInOrder(
    id: string,
    input: Partial<Pick<WalkInOrderRecord, 'customerName' | 'contactNumber' | 'productService' | 'quantity' | 'totalAmount' | 'paymentStatus' | 'orderDate' | 'completionStatus'>>,
  ): Promise<WalkInOrderRecord | null> {
    const index = this.data.walkInOrders.findIndex((order) => order.id === id);
    if (index < 0) {
      const historical = (this.data.historicalOrders ?? []).find((order) => order.recordSource === 'walk-in' && order.walkInId === id);
      if (!historical) return null;
      const completionChanged = input.completionStatus !== undefined && input.completionStatus !== historical.status;
      const now = new Date().toISOString();
      Object.assign(historical, {
        ...(input.customerName !== undefined ? { customerName: input.customerName.trim() } : {}),
        ...(input.contactNumber !== undefined ? { contactNumber: input.contactNumber.trim() } : {}),
        ...(input.productService !== undefined ? { orderItem: input.productService.trim() } : {}),
        ...(input.quantity !== undefined ? { quantity: input.quantity } : {}),
        ...(input.totalAmount !== undefined ? { totalAmount: input.totalAmount } : {}),
        ...(input.paymentStatus !== undefined ? { paymentStatus: input.paymentStatus } : {}),
        ...(input.orderDate !== undefined ? { orderDate: input.orderDate } : {}),
        ...(input.completionStatus !== undefined ? { status: input.completionStatus } : {}),
        ...(completionChanged ? { statusUpdatedAt: now, completedAt: input.completionStatus === 'Completed' ? now : null } : {}),
        updatedAt: now,
      });
      this.persist();
      return this.getWalkInOrderById(id);
    }
    const existing = this.data.walkInOrders[index]!;
    const completionChanged = input.completionStatus !== undefined && input.completionStatus !== existing.completionStatus;
    const now = new Date().toISOString();
    const updated: WalkInOrderRecord = {
      ...existing,
      ...input,
      customerName: input.customerName?.trim() ?? existing.customerName,
      contactNumber: input.contactNumber?.trim() ?? existing.contactNumber,
      productService: input.productService?.trim() ?? existing.productService,
      statusUpdatedAt: completionChanged ? now : existing.statusUpdatedAt,
      completedAt: completionChanged
        ? input.completionStatus === 'Completed' ? now : null
        : existing.completedAt,
      updatedAt: now,
    };
    this.data.walkInOrders[index] = updated;
    this.persist();
    return updated;
  }

  async deleteWalkInOrder(id: string): Promise<boolean> {
    const previousCount = this.data.walkInOrders.length;
    this.data.walkInOrders = this.data.walkInOrders.filter((order) => order.id !== id);
    if (this.data.walkInOrders.length === previousCount) {
      const histories = this.data.historicalOrders ?? [];
      const previousHistoryCount = histories.length;
      this.data.historicalOrders = histories.filter((order) => !(order.recordSource === 'walk-in' && order.walkInId === id));
      if (this.data.historicalOrders.length === previousHistoryCount) return false;
    }
    this.persist();
    return true;
  }

  async getClientById(id: string): Promise<CustomerRecord | null> {
    return this.data.customers.find((c) => c.id === id) ?? null;
  }

  async getClientInquiries(clientId: string): Promise<InquiryRecord[]> {
    return this.data.inquiries
      .filter((i) => i.customerId === clientId && i.serviceId !== 'General Inquiry')
      .map((inquiry) => ({
        ...inquiry,
        completedAt: inquiry.completedAt ?? (inquiry.status === 'Completed' ? inquiry.updatedAt : null),
      }))
      .sort((a, b) => new Date(b.submittedAt).getTime() - new Date(a.submittedAt).getTime());
  }

  async createClient(input: {
    fullName: string;
    contactInfo: string;
    notes: string;
    orderItem?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    orderDate?: string;
    orderStatus?: ClientOrderStatus;
  }): Promise<CustomerRecord> {
    const now = new Date().toISOString();
    const record: CustomerRecord = {
      id: crypto.randomUUID(),
      fullName: input.fullName.trim(),
      contactInfo: input.contactInfo.trim(),
      notes: input.notes.trim(),
      orderItem: input.orderItem?.trim() ?? '',
      quantity: input.quantity ?? 1,
      totalPrice: input.totalPrice ?? 0,
      reservationFee: input.reservationFee ?? null,
      orderDate: input.orderDate?.trim() || now.slice(0, 10),
      orderStatus: input.orderStatus ?? 'Pending',
      statusUpdatedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    this.data.customers.unshift(record);
    this.persist();
    return record;
  }

  async updateClient(
    id: string,
    input: {
      fullName: string;
      contactInfo: string;
      notes: string;
      orderItem?: string;
      quantity?: number;
      totalPrice?: number;
      reservationFee?: number | null;
      orderDate?: string;
      orderStatus?: ClientOrderStatus;
    },
  ): Promise<CustomerRecord | null> {
    const idx = this.data.customers.findIndex((c) => c.id === id);
    if (idx < 0) return null;
    const prev = this.data.customers[idx]!;
    const now = new Date().toISOString();
    const nextStatus = input.orderStatus ?? prev.orderStatus;
    const statusChanged = nextStatus !== prev.orderStatus;
    const next: CustomerRecord = {
      ...prev,
      fullName: input.fullName.trim(),
      contactInfo: input.contactInfo.trim(),
      notes: input.notes.trim(),
      orderItem: input.orderItem !== undefined ? input.orderItem.trim() : prev.orderItem,
      quantity: input.quantity !== undefined ? input.quantity : prev.quantity,
      totalPrice: input.totalPrice !== undefined ? input.totalPrice : prev.totalPrice,
      reservationFee:
        input.reservationFee !== undefined ? input.reservationFee : prev.reservationFee,
      orderDate: input.orderDate !== undefined ? input.orderDate.trim() : prev.orderDate,
      orderStatus: nextStatus,
      statusUpdatedAt: statusChanged ? now : (prev.statusUpdatedAt ?? prev.updatedAt),
      updatedAt: now,
    };
    this.data.customers[idx] = next;
    this.persist();
    return next;
  }

  async deleteClient(id: string): Promise<{ deletedClientId: string; archivedInquiryCount: number } | null> {
    const customer = this.data.customers.find((c) => c.id === id);
    if (!customer) return null;
    if (customer.orderStatus === 'Done' || this.data.inquiries.some((inquiry) =>
      inquiry.customerId === id && inquiry.serviceId !== 'General Inquiry' &&
      (inquiry.status === 'Completed' || Boolean(inquiry.completedAt)),
    )) return null;
    this.data.customers = this.data.customers.filter((c) => c.id !== id);
    let archivedInquiryCount = 0;
    // Preserve messages and customer identity in Message when deleting from Customer Records
    this.data.inquiries = this.data.inquiries.map((inq) => {
      if (inq.customerId === id) {
        archivedInquiryCount += 1;
        return {
          ...inq,
          customerId: null,
          status: inq.status === 'Completed' ? 'Answered' : inq.status,
        };
      }
      return inq;
    });
    this.persist();
    return { deletedClientId: id, archivedInquiryCount };
  }

  async deleteAllMessageHistory(): Promise<{ deletedCount: number }> {
    const historyIds = new Set(
      this.data.inquiries
        .filter(
          (i) =>
            i.serviceId === 'General Inquiry' &&
            (Boolean(i.archivedToHistory) ||
              Boolean(i.acceptedAt) ||
              i.responses.some((r) => r.senderRole === 'admin')),
        )
        .map((i) => i.id),
    );
    if (historyIds.size === 0) return { deletedCount: 0 };
    this.data.inquiries = this.data.inquiries.filter((i) => !historyIds.has(i.id));
    if (this.data.inquiries.length === 0) {
      this.data.totalInquirySubmissions = 0;
    }
    this.persist();
    return { deletedCount: historyIds.size };
  }

  async appendActivityLog(log: Omit<ActivityLogRecord, 'id' | 'createdAt'>): Promise<ActivityLogRecord> {
    const record: ActivityLogRecord = {
      ...log,
      metadata: redactSecrets(log.metadata),
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.data.activityLogs.unshift(record);
    this.persist();
    return record;
  }

  async listActivityLogs(filters?: {
    search?: string;
    category?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: ActivityLogRecord[]; total: number }> {
    const q = filters?.search?.trim().toLowerCase() ?? '';
    const cat = filters?.category?.trim() ?? '';
    const fromMs = filters?.from ? new Date(filters.from).getTime() : 0;
    const toMs = filters?.to ? new Date(filters.to).getTime() + 86400_000 : Infinity;

    const filtered = this.data.activityLogs.filter((l) => {
      if (cat && cat !== 'all' && l.category !== cat) return false;
      const t = new Date(l.createdAt).getTime();
      if (t < fromMs || t > toMs) return false;
      if (!q) return true;
      return (
        l.description.toLowerCase().includes(q) ||
        l.actorIdentity.toLowerCase().includes(q) ||
        l.action.toLowerCase().includes(q)
      );
    });
    return paginate(filtered, filters?.page, filters?.pageSize);
  }

  async appendSecurityLog(log: Omit<SecurityLogRecord, 'id' | 'createdAt'>): Promise<SecurityLogRecord> {
    const record: SecurityLogRecord = {
      ...log,
      details: redactSecrets(log.details),
      id: crypto.randomUUID(),
      createdAt: new Date().toISOString(),
    };
    this.data.securityLogs.unshift(record);
    this.persist();
    return record;
  }

  async listSecurityLogs(filters?: {
    search?: string;
    severity?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: SecurityLogRecord[]; total: number }> {
    const q = filters?.search?.trim().toLowerCase() ?? '';
    const sev = filters?.severity?.trim() ?? '';
    const fromMs = filters?.from ? new Date(filters.from).getTime() : 0;
    const toMs = filters?.to ? new Date(filters.to).getTime() + 86400_000 : Infinity;

    const filtered = this.data.securityLogs.filter((l) => {
      if (sev && sev !== 'all' && l.severity !== sev) return false;
      const t = new Date(l.createdAt).getTime();
      if (t < fromMs || t > toMs) return false;
      if (!q) return true;
      return (
        l.description.toLowerCase().includes(q) ||
        l.eventType.toLowerCase().includes(q) ||
        l.actorIdentity.toLowerCase().includes(q) ||
        l.ipAddress.toLowerCase().includes(q)
      );
    });
    return paginate(filtered, filters?.page, filters?.pageSize);
  }

  async incrementRateLimit(key: string, windowSeconds: number): Promise<{ count: number; resetAt: string }> {
    const nowMs = Date.now();
    const cur = this.data.rateLimits[key];
    if (!cur || new Date(cur.resetAt).getTime() <= nowMs) {
      const next = { count: 1, resetAt: new Date(nowMs + windowSeconds * 1000).toISOString() };
      this.data.rateLimits[key] = next;
      this.persist();
      return next;
    }
    const next = { count: cur.count + 1, resetAt: cur.resetAt };
    this.data.rateLimits[key] = next;
    this.persist();
    return next;
  }

  async getRateLimit(key: string): Promise<{ count: number; resetAt: string } | null> {
    const bucket = this.data.rateLimits[key];
    if (!bucket || new Date(bucket.resetAt).getTime() <= Date.now()) return null;
    return { ...bucket };
  }

  async deleteRateLimit(key: string): Promise<void> {
    if (this.data.rateLimits[key]) {
      delete this.data.rateLimits[key];
      this.persist();
    }
  }

  async listReviews(): Promise<ReviewRecord[]> {
    const accountsByName = new Map<string, string>();
    for (const acc of this.data.customerAccounts ?? []) {
      if (acc.avatarUrl && acc.fullName) {
        accountsByName.set(acc.fullName.trim().toLowerCase(), acc.avatarUrl);
      }
    }
    return [...(this.data.reviews ?? [])].map((r) => ({
      ...r,
      role: r.role === 'Google Signed-In Client' ? 'Verified Customer' : r.role,
      avatarUrl: r.avatarUrl || accountsByName.get(r.author.trim().toLowerCase()),
    }));
  }

  async createReview(input: {
    author: string;
    initials: string;
    role: string;
    quote: string;
    rating: number;
    avatarUrl?: string;
  }): Promise<ReviewRecord> {
    const matchedAvatar =
      input.avatarUrl ||
      this.data.customerAccounts?.find(
        (a) => a.fullName.trim().toLowerCase() === input.author.trim().toLowerCase(),
      )?.avatarUrl;
    const record: ReviewRecord = {
      id: crypto.randomUUID(),
      author: input.author,
      initials: input.initials,
      role: input.role === 'Google Signed-In Client' ? 'Verified Customer' : input.role,
      quote: input.quote,
      rating: input.rating,
      avatarUrl: matchedAvatar,
      createdAt: new Date().toISOString(),
    };
    this.data.reviews = [record, ...(this.data.reviews ?? [])];
    this.persist();
    return record;
  }

  async listServiceReviews(serviceId?: string): Promise<ServiceReviewRecord[]> {
    return [...(this.data.serviceReviews ?? [])]
      .filter((review) => !serviceId || review.serviceId === serviceId)
      .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt));
  }

  async getServiceReviewLikeSummaries(voterHash: string | null): Promise<ServiceReviewLikeSummary[]> {
    const counts = new Map<string, number>();
    const liked = new Set<string>();
    for (const entry of this.data.serviceReviewLikes ?? []) {
      counts.set(entry.reviewId, (counts.get(entry.reviewId) ?? 0) + 1);
      if (voterHash && entry.voterHash === voterHash) liked.add(entry.reviewId);
    }
    return (this.data.serviceReviews ?? []).map((review) => ({
      reviewId: review.id,
      likeCount: counts.get(review.id) ?? 0,
      likedByViewer: liked.has(review.id),
    }));
  }

  async setServiceReviewLike(reviewId: string, voterHash: string, liked: boolean): Promise<ServiceReviewLikeSummary | null> {
    if (!(this.data.serviceReviews ?? []).some((review) => review.id === reviewId)) return null;
    const likes = this.data.serviceReviewLikes ?? (this.data.serviceReviewLikes = []);
    const existingIndex = likes.findIndex((entry) => entry.reviewId === reviewId && entry.voterHash === voterHash);
    if (liked && existingIndex < 0) likes.push({ reviewId, voterHash, createdAt: new Date().toISOString() });
    if (!liked && existingIndex >= 0) likes.splice(existingIndex, 1);
    this.persist();
    return {
      reviewId,
      likeCount: likes.filter((entry) => entry.reviewId === reviewId).length,
      likedByViewer: liked,
    };
  }

  async listCustomerServiceReviews(customerAccountId: string): Promise<ServiceReviewRecord[]> {
    return [...(this.data.serviceReviews ?? [])]
      .filter((review) => review.customerAccountId === customerAccountId)
      .sort((first, second) => Date.parse(second.createdAt) - Date.parse(first.createdAt));
  }

  async getServiceReviewByInquiry(inquiryId: string): Promise<ServiceReviewRecord | null> {
    return (this.data.serviceReviews ?? []).find((review) => review.inquiryId === inquiryId) ?? null;
  }

  async createServiceReview(input: Omit<ServiceReviewRecord, 'id' | 'createdAt'>): Promise<ServiceReviewRecord> {
    if ((this.data.serviceReviews ?? []).some((review) => review.inquiryId === input.inquiryId)) {
      throw new Error('A review has already been submitted for this order.');
    }
    const review: ServiceReviewRecord = { id: crypto.randomUUID(), ...structuredClone(input), createdAt: new Date().toISOString() };
    this.data.serviceReviews = [review, ...(this.data.serviceReviews ?? [])];
    this.persist();
    return review;
  }

  async updateServiceReview(
    reviewId: string,
    customerAccountId: string,
    input: Pick<ServiceReviewRecord, 'rating' | 'reviewText' | 'photoUrls'>,
  ): Promise<ServiceReviewRecord | null> {
    const review = (this.data.serviceReviews ?? []).find((item) => item.id === reviewId && item.customerAccountId === customerAccountId);
    if (!review) return null;
    const updated: ServiceReviewRecord = { ...review, ...structuredClone(input) };
    this.data.serviceReviews = (this.data.serviceReviews ?? []).map((item) => item.id === reviewId ? updated : item);
    this.persist();
    return updated;
  }

  async listBlogPhotos(publishedOnly = false): Promise<BlogPhotoRecord[]> {
    return [...(this.data.blogPhotos ?? [])]
      .filter((photo) => !publishedOnly || photo.published)
      .sort((first, second) => new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime());
  }

  async createBlogPhoto(input: { imageUrl: string; caption: string; altText: string; published: boolean }): Promise<BlogPhotoRecord> {
    const now = new Date().toISOString();
    const photo: BlogPhotoRecord = { id: crypto.randomUUID(), ...input, createdAt: now, updatedAt: now };
    this.data.blogPhotos = [photo, ...(this.data.blogPhotos ?? [])];
    this.persist();
    return photo;
  }

  async setBlogPhotoPublished(id: string, published: boolean): Promise<BlogPhotoRecord | null> {
    const photo = this.data.blogPhotos.find((item) => item.id === id);
    if (!photo) return null;
    photo.published = published;
    photo.updatedAt = new Date().toISOString();
    this.persist();
    return { ...photo };
  }

  async deleteBlogPhoto(id: string): Promise<BlogPhotoRecord | null> {
    const index = this.data.blogPhotos.findIndex((photo) => photo.id === id);
    if (index < 0) return null;
    const [photo] = this.data.blogPhotos.splice(index, 1);
    this.persist();
    return photo ?? null;
  }

  async listBlogPostOverrides(): Promise<BlogPostOverrideRecord[]> {
    return structuredClone(this.data.blogPostOverrides ?? []);
  }

  async saveBlogPostOverride(post: BlogPostOverrideRecord): Promise<BlogPostOverrideRecord> {
    const items = this.data.blogPostOverrides ?? [];
    const index = items.findIndex((item) => item.postId === post.postId);
    if (index >= 0) items[index] = structuredClone(post);
    else items.push(structuredClone(post));
    this.data.blogPostOverrides = items;
    this.persist();
    return structuredClone(post);
  }
}

function mapAdminRow(row: Record<string, unknown>): AdminRecord {
  return {
    id: String(row.id),
    email: String(row.email ?? ''),
    displayName: String(row.display_name ?? ''),
    role: (row.role as AdminRecord['role']) ?? 'admin',
    passwordHash: String(row.password_hash ?? ''),
    pinHash: String(row.pin_hash ?? ''),
    totpSecretEncrypted: (row.totp_secret_encrypted as string | null) ?? null,
    mfaEnabled: Boolean(row.mfa_enabled),
    recoveryCodeHashes: Array.isArray(row.recovery_code_hashes)
      ? (row.recovery_code_hashes as string[])
      : [],
    lastTotpStep: typeof row.last_totp_step === 'number' ? row.last_totp_step : null,
    failedLoginAttempts: Number(row.failed_login_attempts ?? 0),
    lockedUntil: (row.locked_until as string | null) ?? null,
    pinFailedAttempts: Number(row.pin_failed_attempts ?? 0),
    pinLockedUntil: (row.pin_locked_until as string | null) ?? null,
    lastLoginAt: (row.last_login_at as string | null) ?? null,
    createdAt: String(row.created_at ?? new Date().toISOString()),
  };
}

function mapBlogPhotoRow(row: Record<string, unknown>): BlogPhotoRecord {
  return {
    id: String(row.id),
    imageUrl: String(row.image_url ?? ''),
    caption: String(row.caption ?? ''),
    altText: String(row.alt_text ?? ''),
    published: Boolean(row.published),
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapBlogPostOverrideRow(row: Record<string, unknown>): BlogPostOverrideRecord {
  return {
    postId: String(row.post_id),
    title: (row.title as string | null) ?? null,
    category: (row.category as string | null) ?? null,
    readTime: (row.read_time as string | null) ?? null,
    summary: (row.summary as string | null) ?? null,
    imageUrl: (row.image_url as string | null) ?? null,
    photoAlt: (row.photo_alt as string | null) ?? null,
    photoCaption: (row.photo_caption as string | null) ?? null,
    imageHidden: Boolean(row.image_hidden),
    isCustom: Boolean(row.is_custom),
    serviceId: (row.service_id as string | null) ?? null,
    points: Array.isArray(row.points) ? row.points.filter((point): point is string => typeof point === 'string') : [],
    deleted: Boolean(row.deleted),
    updatedAt: String(row.updated_at ?? new Date().toISOString()),
  };
}

function mapServiceReviewRow(row: Record<string, unknown>): ServiceReviewRecord {
  return {
    id: String(row.id),
    inquiryId: String(row.inquiry_id),
    customerAccountId: typeof row.customer_account_id === 'string' ? row.customer_account_id : null,
    serviceId: String(row.service_id),
    authorName: String(row.author_name ?? 'Verified customer'),
    ...(typeof row.author_avatar_url === 'string' && row.author_avatar_url ? { authorAvatarUrl: row.author_avatar_url } : {}),
    rating: Number(row.rating ?? 0),
    reviewText: String(row.review_text ?? ''),
    photoUrls: Array.isArray(row.photo_urls) ? row.photo_urls.filter((url): url is string => typeof url === 'string') : [],
    createdAt: String(row.created_at),
  };
}

function mapSessionRow(row: Record<string, unknown>): AdminSessionRecord {
  return {
    id: String(row.id),
    adminId: String(row.admin_id),
    tokenHash: String(row.token_hash),
    csrfTokenHash: String(row.csrf_token_hash),
    authStage: row.auth_stage as AdminSessionRecord['authStage'],
    ipAddress: String(row.ip_address ?? 'unknown'),
    userAgent: String(row.user_agent ?? ''),
    lastActiveAt: String(row.last_active_at),
    expiresAt: String(row.expires_at),
    reauthVerifiedAt: (row.reauth_verified_at as string | null) ?? null,
    revokedAt: (row.revoked_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function mapCustomerSessionRow(row: Record<string, unknown>): CustomerSessionRecord {
  return {
    id: String(row.id),
    customerAccountId: String(row.customer_account_id),
    tokenHash: String(row.token_hash),
    lastActiveAt: String(row.last_active_at),
    expiresAt: String(row.expires_at),
    revokedAt: (row.revoked_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

function mapCustomerAccountRow(row: Record<string, unknown>): CustomerAccountRecord {
  return {
    id: String(row.id),
    customerId: (row.customer_id as string | null) ?? null,
    googleSub: (row.google_sub as string | null) ?? null,
    emailVerified: Boolean(row.email_verified) || Boolean(row.google_sub),
    email: String(row.email ?? ''),
    fullName: String(row.full_name ?? ''),
    middleName: (row.middle_name as string | null) ?? undefined,
    phoneNumber: (row.phone_number as string | null) ?? undefined,
    preferredLanguage: (row.preferred_language as 'en' | 'tl' | null) ?? null,
    onboardingCompletedAt: (row.onboarding_completed_at as string | null) ?? null,
    passwordHash: (row.password_hash as string | null) ?? undefined,
    termsAcceptedAt: (row.terms_accepted_at as string | null) ?? undefined,
    avatarUrl: (row.avatar_url as string | null) ?? undefined,
    lastLoginAt: String(row.last_login_at ?? row.created_at),
    createdAt: String(row.created_at),
    accountStatus: row.account_status === 'banned' ? 'banned' : 'active',
    statusReason: (row.status_reason as string | null) ?? null,
    statusUpdatedAt: (row.status_updated_at as string | null) ?? null,
  };
}

function mapCustomerAddressRow(row: Record<string, unknown>): CustomerAddressRecord {
  return {
    id: String(row.id),
    customerAccountId: String(row.customer_account_id),
    label: String(row.label),
    address: String(row.address),
    latitude: Number(row.latitude),
    longitude: Number(row.longitude),
    phoneNumber: String(row.phone_number),
    createdAt: String(row.created_at),
  };
}

function mapInquiryRow(row: Record<string, unknown>, responses: InquiryResponseRecord[]): InquiryRecord {
  return {
    id: String(row.id),
    referenceCode: String(row.reference_code),
    ...(typeof row.submission_key === 'string' ? { submissionKey: row.submission_key } : {}),
    customerId: (row.customer_id as string | null) ?? null,
    customerNameSnapshot: String(row.customer_name_snapshot),
    customerContactSnapshot: String(row.customer_contact_snapshot),
    customerEmail: (typeof row.customer_email === 'string' && row.customer_email.trim()
      ? row.customer_email.trim().toLowerCase()
      : extractEmailFromText(String(row.customer_contact_snapshot))) || undefined,
    isCustomerArchived: Boolean(row.is_customer_archived),
    serviceId: String(row.service_id),
    orderItem: row.order_item ? String(row.order_item) : resolveServiceDisplayName(String(row.service_id)),
    message: String(row.message),
    orderFieldAnswers: row.order_field_answers && typeof row.order_field_answers === 'object' && !Array.isArray(row.order_field_answers)
      ? row.order_field_answers as Record<string, ServiceOrderFieldAnswerRecord[]>
      : {},
    quantity: typeof row.quantity === 'number' ? row.quantity : Number(row.quantity ?? 1),
    totalPrice: typeof row.total_price === 'number' ? row.total_price : Number(row.total_price ?? 0),
    reservationFee:
      row.reservation_fee !== null && row.reservation_fee !== undefined
        ? Number(row.reservation_fee)
        : null,
    adminSeenAt: (row.admin_seen_at as string | null) ?? null,
    acceptedAt: (row.accepted_at as string | null) ?? null,
    archivedToHistory: Boolean(row.archived_to_history),
    isArchived: Boolean(row.is_archived),
    isBlocked: Boolean(row.is_blocked),
    status: row.status as InquiryStatus,
    submittedAt: String(row.submitted_at),
    completedAt: (row.completed_at as string | null) ?? null,
    updatedAt: String(row.updated_at),
    responses,
  };
}

function mapWalkInOrderRow(row: Record<string, unknown>): WalkInOrderRecord {
  return {
    id: String(row.id),
    referenceCode: String(row.reference_code),
    customerName: String(row.customer_name),
    contactNumber: String(row.contact_number),
    productService: String(row.product_service),
    quantity: typeof row.quantity === 'number' ? row.quantity : Number(row.quantity ?? 1),
    totalAmount: typeof row.total_amount === 'number' ? row.total_amount : Number(row.total_amount ?? 0),
    paymentStatus: row.payment_status as WalkInOrderRecord['paymentStatus'],
    orderDate: String(row.order_date),
    completionStatus: row.completion_status as WalkInOrderRecord['completionStatus'],
    statusUpdatedAt: String(row.status_updated_at ?? row.updated_at),
    completedAt: (row.completed_at as string | null) ?? null,
    idempotencyKey: String(row.idempotency_key),
    createdByAdminId: typeof row.created_by_admin_id === 'string' ? row.created_by_admin_id : null,
    sourceHistoricalLogId: typeof row.source_historical_log_id === 'string' ? row.source_historical_log_id : null,
    createdAt: String(row.created_at),
    updatedAt: String(row.updated_at),
  };
}

function mapHistoricalWalkInRow(row: Record<string, unknown>): WalkInOrderRecord {
  const id = String(row.walk_in_id);
  const orderDate = String(row.order_date);
  const status = String(row.order_status) as WalkInOrderRecord['completionStatus'];
  return {
    id,
    referenceCode: String(row.reference_code),
    customerName: String(row.customer_name),
    contactNumber: String(row.contact_number ?? ''),
    productService: String(row.order_item),
    quantity: typeof row.quantity === 'number' ? row.quantity : Number(row.quantity ?? 1),
    totalAmount: typeof row.total_amount === 'number' ? row.total_amount : Number(row.total_amount ?? 0),
    paymentStatus: (row.payment_status as WalkInOrderRecord['paymentStatus']) ?? null,
    orderDate,
    completionStatus: status,
    statusUpdatedAt: String(row.status_updated_at ?? `${orderDate}T00:00:00+08:00`),
    completedAt: (row.completed_at as string | null) ?? null,
    idempotencyKey: id,
    createdByAdminId: null,
    sourceHistoricalLogId: String(row.source_log_id),
    createdAt: String(row.created_at ?? `${orderDate}T00:00:00+08:00`),
    updatedAt: String(row.updated_at ?? row.created_at ?? `${orderDate}T00:00:00+08:00`),
  };
}

function walkInOrderIdFromTransactionId(id: string): string {
  if (id.startsWith('walk-in:historical:')) {
    const segments = id.slice('walk-in:historical:'.length).split(':');
    return segments[segments.length - 1] ?? '';
  }
  return id.slice('walk-in:'.length);
}

function mapOrderTransactionRow(
  row: Record<string, unknown>,
  convertedHistory?: { sourceLogId: string; walkInId: string; contactNumber: string },
): OrderTransactionRecord {
  const source = convertedHistory ? 'walk-in' : String(row.source) as OrderTransactionRecord['source'];
  const status = String(row.order_status) as OrderTransactionStatus;
  return {
    id: convertedHistory ? `walk-in:historical:${convertedHistory.sourceLogId}:${convertedHistory.walkInId}` : String(row.id),
    source,
    ...(convertedHistory ? { sourceHistoricalLogId: convertedHistory.sourceLogId } : {}),
    customerId: typeof row.customer_id === 'string' ? row.customer_id : null,
    customerKey: typeof row.customer_key === 'string' ? row.customer_key : undefined,
    customerName: String(row.customer_name ?? ''),
    contactInfo: convertedHistory?.contactNumber ?? String(row.contact_info ?? ''),
    ...(typeof row.customer_email === 'string' && row.customer_email ? { customerEmail: row.customer_email } : {}),
    ...(typeof row.service_id === 'string' && row.service_id ? { serviceId: row.service_id } : {}),
    referenceCode: String(row.reference_code ?? ''),
    orderItem: String(row.order_item ?? ''),
    quantity: typeof row.quantity === 'number' ? row.quantity : Number(row.quantity ?? 1),
    totalAmount: row.total_amount === null || row.total_amount === undefined ? null : Number(row.total_amount),
    paymentStatus: (row.payment_status as OrderTransactionRecord['paymentStatus']) ?? null,
    paidAmount: row.paid_amount === null || row.paid_amount === undefined ? null : Number(row.paid_amount),
    status,
    orderDate: String(row.order_date),
    statusUpdatedAt: String(row.status_updated_at ?? row.created_at),
    completedAt: (row.completed_at as string | null) ?? null,
    createdAt: String(row.created_at),
  };
}

export class SupabaseStore implements BackendStore {
  private readonly db: SupabaseClient;
  private serviceImageBucketReady?: Promise<void>;

  constructor(url: string, serviceRoleKey: string) {
    this.db = createClient(url, serviceRoleKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
  }

  async getServices(): Promise<ServiceRecord[]> {
    const [servicesResult, overrideRecords] = await Promise.all([
      this.db
        .from('services')
        .select('id, service_name, description, is_active')
        .eq('is_active', true),
      this.getServiceOverrides(),
    ]);
    const { data, error } = servicesResult;
    const overrides = Object.fromEntries(overrideRecords.map((item) => [item.id, item]));
    if (error) throw new Error(error.message || 'Unable to load the service catalog.');
    if (!data || data.length === 0) {
      return ACTIVE_SERVICES
        .map((service) => {
          const override = overrides[service.id];
          return normalizeServiceRecord({
            ...service,
            ...override,
            orderFormConfigured: Boolean(override && Object.prototype.hasOwnProperty.call(override, 'orderFields')),
          });
        })
        .filter((service) => service.isActive);
    }
    const defaultById = new Map(ACTIVE_SERVICES.map((service) => [service.id, service]));
    return data.map((r) => {
      const id = String(r.id);
      return {
        ...defaultById.get(id),
        id,
        serviceName: String(r.service_name),
        description: String(r.description),
        isActive: Boolean(r.is_active),
        ...overrides[id],
      };
    }).map((service) => normalizeServiceRecord({
      ...service,
      orderFormConfigured: Boolean(overrides[service.id] && Object.prototype.hasOwnProperty.call(overrides[service.id], 'orderFields')),
    })).filter((service) => service.isActive && CUSTOMER_SERVICE_IDS.has(service.id));
  }

  async getServiceOverrides(): Promise<ServiceRecord[]> {
    const { data, error } = await this.db
      .from('service_config_overrides')
      .select('config')
      .order('service_id', { ascending: true });
    if (error) throw new Error(error.message || 'Unable to load saved service settings.');
    if (!data) return [];
    return data.map((row) => {
      const config = row.config as ServiceRecord;
      return normalizeServiceRecord({
        ...config,
        orderFormConfigured: Object.prototype.hasOwnProperty.call(config, 'orderFields'),
      });
    });
  }

  private ensureServiceImageBucket(): Promise<void> {
    if (this.serviceImageBucketReady) return this.serviceImageBucketReady;
    this.serviceImageBucketReady = (async () => {
      const storage = this.db.storage;
      const { data, error } = await storage.getBucket(SERVICE_IMAGE_BUCKET);
      if (!error && data) {
        if (data.public) return;
        const { error: updateError } = await storage.updateBucket(SERVICE_IMAGE_BUCKET, {
          public: true,
          allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
        });
        if (updateError) throw new Error('Service image storage could not be prepared. Please try again later.');
        return;
      }
      const { error: createError } = await storage.createBucket(SERVICE_IMAGE_BUCKET, {
        public: true,
        allowedMimeTypes: ['image/jpeg', 'image/png', 'image/webp'],
      });
      if (createError && !/already exists/i.test(createError.message)) {
        throw new Error('Service image storage could not be prepared. Please try again later.');
      }
    })().catch((error: unknown) => {
      this.serviceImageBucketReady = undefined;
      throw error;
    });
    return this.serviceImageBucketReady;
  }

  async savePublicImage(folder: string, imageDataUrl: string): Promise<string> {
    const image = decodeServiceImageDataUrl(imageDataUrl);
    if (!image) throw new Error('The image could not be uploaded. Choose a valid JPG, PNG, or WebP image and try again.');
    await this.ensureServiceImageBucket();
    const objectPath = `${folder}/${crypto.randomUUID()}.${image.extension}`;
    const { error } = await this.db.storage.from(SERVICE_IMAGE_BUCKET).upload(objectPath, image.bytes, {
      cacheControl: '31536000',
      contentType: image.mimeType,
      upsert: false,
    });
    if (error) throw new Error('The image could not be uploaded. Check your connection and try again.');
    return this.db.storage.from(SERVICE_IMAGE_BUCKET).getPublicUrl(objectPath).data.publicUrl;
  }

  async deletePublicImage(imageUrl: string): Promise<void> {
    if (imageUrl.startsWith('data:image/')) return;
    let objectPath = '';
    try {
      const parsed = new URL(imageUrl);
      const marker = `/storage/v1/object/public/${SERVICE_IMAGE_BUCKET}/`;
      const markerIndex = parsed.pathname.indexOf(marker);
      if (markerIndex < 0) return;
      objectPath = decodeURIComponent(parsed.pathname.slice(markerIndex + marker.length));
    } catch {
      return;
    }
    const { error } = await this.db.storage.from(SERVICE_IMAGE_BUCKET).remove([objectPath]);
    if (error) throw new Error('The image could not be removed from storage.');
  }

  async saveServiceOverride(service: ServiceRecord): Promise<void> {
    const { error } = await this.db.from('service_config_overrides').upsert(
      {
        service_id: service.id,
        config: service,
        updated_at: new Date().toISOString(),
      },
      { onConflict: 'service_id' },
    );
    if (error) throw new Error('Unable to save service settings.');
  }

  async getShopHours(): Promise<ShopHoursRecord> {
    const { data, error } = await this.db.from('shop_hours').select('schedule, updated_at').eq('id', 1).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to load shop hours.');
    const fallback = (['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const).map((day) => ({
      day, isOpen: true, openingTime: '07:00', closingTime: '20:00',
    }));
    const schedule = Array.isArray(data?.schedule) ? data.schedule as ShopHourDayRecord[] : fallback;
    return { timezone: 'Asia/Manila', schedule, updatedAt: String(data?.updated_at ?? new Date(0).toISOString()) };
  }

  async saveShopHours(schedule: ShopHourDayRecord[], updatedByAdminId: string): Promise<ShopHoursRecord> {
    const { data, error } = await this.db.from('shop_hours').upsert({
      id: 1,
      timezone: 'Asia/Manila',
      schedule,
      updated_by_admin_id: updatedByAdminId,
      updated_at: new Date().toISOString(),
    }, { onConflict: 'id' }).select('schedule, updated_at').single();
    if (error || !data) throw new Error(error?.message || 'Unable to save shop hours.');
    return { timezone: 'Asia/Manila', schedule: data.schedule as ShopHourDayRecord[], updatedAt: String(data.updated_at) };
  }

  private async serviceOverridesById(): Promise<Readonly<Record<string, ServiceRecord>>> {
    return Object.fromEntries((await this.getServiceOverrides()).map((service) => [service.id, service]));
  }

  async listAdmins(): Promise<AdminRecord[]> {
    const { data, error } = await this.db.from('admin_profiles').select('*');
    if (error || !data) return [];
    return data.map(mapAdminRow);
  }

  async listCustomerAccounts(search = ''): Promise<CustomerAccountRecord[]> {
    const { data, error } = await this.db
      .from('customer_accounts')
      .select('id,customer_id,google_sub,email_verified,email,full_name,middle_name,phone_number,preferred_language,onboarding_completed_at,terms_accepted_at,avatar_url,last_login_at,created_at,account_status,status_reason,status_updated_at')
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message || 'Unable to load registered customer accounts.');
    const query = search.trim().toLowerCase();
    return (data ?? [])
      .map((row): CustomerAccountRecord => ({
        id: String(row.id),
        customerId: (row.customer_id as string | null) ?? null,
        googleSub: (row.google_sub as string | null) ?? null,
        emailVerified: Boolean(row.email_verified) || Boolean(row.google_sub),
        email: String(row.email ?? ''),
        fullName: String(row.full_name ?? ''),
        middleName: (row.middle_name as string | null) ?? undefined,
        phoneNumber: (row.phone_number as string | null) ?? undefined,
        preferredLanguage: (row.preferred_language as 'en' | 'tl' | null) ?? null,
        onboardingCompletedAt: (row.onboarding_completed_at as string | null) ?? null,
        termsAcceptedAt: (row.terms_accepted_at as string | null) ?? undefined,
        avatarUrl: (row.avatar_url as string | null) ?? undefined,
        lastLoginAt: String(row.last_login_at ?? row.created_at),
        createdAt: String(row.created_at),
        accountStatus: row.account_status === 'banned' ? 'banned' : 'active',
        statusReason: (row.status_reason as string | null) ?? null,
        statusUpdatedAt: (row.status_updated_at as string | null) ?? null,
      }))
      .filter((account) => !query || [account.fullName, account.email, account.phoneNumber ?? ''].some((value) => value.toLowerCase().includes(query)));
  }

  async countNewCustomerAccounts(since: string | null): Promise<number> {
    let query = this.db.from('customer_accounts').select('id', { count: 'exact', head: true });
    if (since) query = query.gt('created_at', since);
    const { count, error } = await query;
    if (error) throw new Error(error.message || 'Unable to load new account count.');
    return count ?? 0;
  }

  async getUserManagementSeenAt(adminId: string): Promise<string | null> {
    const { data, error } = await this.db.from('admin_profiles').select('user_management_seen_at').eq('id', adminId).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to read user management notification state.');
    return (data?.user_management_seen_at as string | null) ?? null;
  }

  async markUserManagementSeen(adminId: string, seenAt: string): Promise<void> {
    const { error } = await this.db.from('admin_profiles').update({ user_management_seen_at: seenAt }).eq('id', adminId);
    if (error) throw new Error(error.message || 'Unable to save user management notification state.');
  }

  async setCustomerAccountStatus(id: string, status: CustomerAccountStatus, reason: string | null): Promise<CustomerAccountRecord | null> {
    const { data, error } = await this.db.from('customer_accounts').update({
      account_status: status,
      status_reason: status === 'banned' ? reason : null,
      status_updated_at: new Date().toISOString(),
    }).eq('id', id).select('*').maybeSingle();
    if (error) throw new Error(error.message || 'Unable to update customer account status.');
    if (!data) return null;
    if (status === 'banned') await this.revokeCustomerSessionsForAccount(id);
    return mapCustomerAccountRow(data);
  }

  async removeCustomerAccount(id: string): Promise<CustomerAccountRecord | null> {
    const existing = await this.findCustomerAccountById(id);
    if (!existing) return null;
    const { data: sessions, error: sessionError } = await this.db.from('customer_sessions').select('token_hash').eq('customer_account_id', id);
    if (sessionError) throw new Error(sessionError.message || 'Unable to verify active customer sessions before account removal.');
    const emailHash = crypto.createHash('sha256').update(existing.email.trim().toLowerCase()).digest('hex');
    const googleSubHash = existing.googleSub ? crypto.createHash('sha256').update(existing.googleSub).digest('hex') : null;
    const lookupHashes = [
      `email:${emailHash}`,
      ...(googleSubHash ? [`google:${googleSubHash}`] : []),
      ...(sessions ?? []).map((session) => `session:${String(session.token_hash)}`),
    ];
    const { data, error } = await this.db.rpc('admin_remove_customer_account', {
      p_account_id: id,
      p_lookup_hashes: lookupHashes,
    });
    if (error) throw new Error(error.message || 'Unable to safely remove this customer account.');
    return data ? existing : null;
  }

  async findRemovedCustomerRestriction(input: { email?: string; googleSub?: string; sessionTokenHash?: string }): Promise<CustomerAccountRestriction | null> {
    const lookupHashes = [
      ...(input.email ? [`email:${crypto.createHash('sha256').update(input.email.trim().toLowerCase()).digest('hex')}`] : []),
      ...(input.googleSub ? [`google:${crypto.createHash('sha256').update(input.googleSub).digest('hex')}`] : []),
      ...(input.sessionTokenHash ? [`session:${input.sessionTokenHash}`] : []),
    ];
    if (!lookupHashes.length) return null;
    const { data, error } = await this.db.from('customer_account_restrictions').select('reason').in('lookup_hash', lookupHashes).limit(1).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to check account access status.');
    return data ? { status: 'removed', reason: 'removed' } : null;
  }

  async linkCustomerAccountToCustomer(email: string, customerId: string): Promise<void> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    if (!normalized) return;
    const { error } = await this.db.from('customer_accounts')
      .update({ customer_id: customerId })
      .eq('email', normalized);
    if (error) throw new Error(error.message || 'Unable to link the completed order to the customer account.');
  }

  async findAdminByEmail(email: string): Promise<AdminRecord | null> {
    const { data, error } = await this.db
      .from('admin_profiles')
      .select('*')
      .eq('email', email.trim().toLowerCase())
      .maybeSingle();
    if (error || !data) return null;
    return mapAdminRow(data);
  }

  async findAdminById(id: string): Promise<AdminRecord | null> {
    const { data, error } = await this.db
      .from('admin_profiles')
      .select('*')
      .eq('id', id)
      .maybeSingle();
    if (error || !data) return null;
    return mapAdminRow(data);
  }

  async upsertProvisionedAdmin(
    admin: Omit<AdminRecord, 'id' | 'createdAt'> & { id?: string },
  ): Promise<AdminRecord> {
    const payload = {
      email: admin.email.trim().toLowerCase(),
      display_name: admin.displayName.trim(),
      role: admin.role,
      password_hash: admin.passwordHash,
      pin_hash: admin.pinHash,
      totp_secret_encrypted: admin.totpSecretEncrypted,
      mfa_enabled: admin.mfaEnabled,
      recovery_code_hashes: admin.recoveryCodeHashes,
    };
    const { data, error } = await this.db
      .from('admin_profiles')
      .upsert(payload, { onConflict: 'email' })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to provision admin.');
    return mapAdminRow(data);
  }

  async updateAdminSecurity(id: string, patch: Partial<AdminRecord>): Promise<void> {
    const dbPatch: Record<string, unknown> = {};
    if (patch.passwordHash !== undefined) dbPatch.password_hash = patch.passwordHash;
    if (patch.pinHash !== undefined) dbPatch.pin_hash = patch.pinHash;
    if (patch.totpSecretEncrypted !== undefined) dbPatch.totp_secret_encrypted = patch.totpSecretEncrypted;
    if (patch.mfaEnabled !== undefined) dbPatch.mfa_enabled = patch.mfaEnabled;
    if (patch.recoveryCodeHashes !== undefined) dbPatch.recovery_code_hashes = patch.recoveryCodeHashes;
    if (patch.lastTotpStep !== undefined) dbPatch.last_totp_step = patch.lastTotpStep;
    if (patch.failedLoginAttempts !== undefined) dbPatch.failed_login_attempts = patch.failedLoginAttempts;
    if (patch.lockedUntil !== undefined) dbPatch.locked_until = patch.lockedUntil;
    if (patch.pinFailedAttempts !== undefined) dbPatch.pin_failed_attempts = patch.pinFailedAttempts;
    if (patch.pinLockedUntil !== undefined) dbPatch.pin_locked_until = patch.pinLockedUntil;
    if (patch.lastLoginAt !== undefined) dbPatch.last_login_at = patch.lastLoginAt;
    await this.db.from('admin_profiles').update(dbPatch).eq('id', id);
  }

  async createSession(session: Omit<AdminSessionRecord, 'id' | 'createdAt'>): Promise<AdminSessionRecord> {
    const { data, error } = await this.db
      .from('admin_sessions')
      .insert({
        admin_id: session.adminId,
        token_hash: session.tokenHash,
        csrf_token_hash: session.csrfTokenHash,
        auth_stage: session.authStage,
        ip_address: session.ipAddress,
        user_agent: session.userAgent,
        last_active_at: session.lastActiveAt,
        expires_at: session.expiresAt,
        reauth_verified_at: session.reauthVerifiedAt,
        revoked_at: session.revokedAt,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to create session.');
    return mapSessionRow(data);
  }

  async findSessionByTokenHash(tokenHash: string): Promise<AdminSessionRecord | null> {
    const { data, error } = await this.db
      .from('admin_sessions')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error || !data) return null;
    return mapSessionRow(data);
  }

  async updateSession(id: string, patch: Partial<AdminSessionRecord>): Promise<AdminSessionRecord | null> {
    const dbPatch: Record<string, unknown> = {};
    if (patch.tokenHash !== undefined) dbPatch.token_hash = patch.tokenHash;
    if (patch.csrfTokenHash !== undefined) dbPatch.csrf_token_hash = patch.csrfTokenHash;
    if (patch.authStage !== undefined) dbPatch.auth_stage = patch.authStage;
    if (patch.lastActiveAt !== undefined) dbPatch.last_active_at = patch.lastActiveAt;
    if (patch.reauthVerifiedAt !== undefined) dbPatch.reauth_verified_at = patch.reauthVerifiedAt;
    if (patch.revokedAt !== undefined) dbPatch.revoked_at = patch.revokedAt;
    const { data, error } = await this.db
      .from('admin_sessions')
      .update(dbPatch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error || !data) return null;
    return mapSessionRow(data);
  }

  async listAdminSessions(adminId?: string): Promise<AdminSessionRecord[]> {
    let q = this.db.from('admin_sessions').select('*').order('created_at', { ascending: false }).limit(100);
    if (adminId) q = q.eq('admin_id', adminId);
    const { data } = await q;
    return (data ?? []).map(mapSessionRow);
  }

  async hasOnlineAdminSession(input: { now: string; activeAfter: string }): Promise<boolean> {
    const { data, error } = await this.db
      .from('admin_sessions')
      .select('id')
      .in('auth_stage', ['pin_ok', 'mfa_verified'])
      .is('revoked_at', null)
      .gt('expires_at', input.now)
      .gte('last_active_at', input.activeAfter)
      .limit(1);
    if (error) throw new Error(error.message || 'Unable to check administrator availability.');
    return Boolean(data?.length);
  }

  async revokeSession(id: string): Promise<void> {
    await this.db.from('admin_sessions').update({ revoked_at: new Date().toISOString() }).eq('id', id);
  }

  async revokeAllOtherSessions(adminId: string, exceptSessionId: string): Promise<number> {
    const { data } = await this.db
      .from('admin_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('admin_id', adminId)
      .neq('id', exceptSessionId)
      .is('revoked_at', null)
      .select('id');
    return data?.length ?? 0;
  }

  async findCustomerAccountById(id: string): Promise<CustomerAccountRecord | null> {
    const { data, error } = await this.db.from('customer_accounts').select('*').eq('id', id).maybeSingle();
    if (error || !data) return null;
    return mapCustomerAccountRow(data);
  }

  async findCustomerAccountByEmail(email: string): Promise<CustomerAccountRecord | null> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    const { data, error } = await this.db.from('customer_accounts').select('*').eq('email', normalized).maybeSingle();
    if (error || !data) return null;
    return mapCustomerAccountRow(data);
  }

  async findCustomerAccountByGoogleSub(googleSub: string): Promise<CustomerAccountRecord | null> {
    const { data, error } = await this.db.from('customer_accounts').select('*').eq('google_sub', googleSub).maybeSingle();
    if (error || !data) return null;
    return mapCustomerAccountRow(data);
  }

  async updateCustomerEmailVerified(email: string): Promise<void> {
    const normalized = stripLegacyDotEmail(email.trim().toLowerCase());
    const { error } = await this.db.from('customer_accounts')
      .update({ email_verified: true })
      .eq('email', normalized);
    if (error) throw new Error('Unable to update customer email verification status.');
  }

  async updateCustomerOnboarding(input: {
    email: string;
    preferredLanguage?: 'en' | 'tl';
    phoneNumber?: string;
    onboardingCompletedAt?: string;
  }): Promise<void> {
    const patch: Record<string, unknown> = {};
    if (input.preferredLanguage !== undefined) patch.preferred_language = input.preferredLanguage;
    if (input.phoneNumber !== undefined) patch.phone_number = input.phoneNumber;
    if (input.onboardingCompletedAt !== undefined) patch.onboarding_completed_at = input.onboardingCompletedAt;
    const { data, error } = await this.db
      .from('customer_accounts')
      .update(patch)
      .eq('email', stripLegacyDotEmail(input.email.trim().toLowerCase()))
      .select('id')
      .maybeSingle();
    if (error || !data) throw new Error(error?.message || 'Unable to save customer onboarding details.');
  }

  async updateCustomerProfileById(
    customerAccountId: string,
    patch: { fullName?: string; email?: string; phoneNumber?: string | null; avatarUrl?: string | null },
  ): Promise<CustomerAccountRecord | null> {
    const current = await this.findCustomerAccountById(customerAccountId);
    if (!current) return null;
    const oldEmail = current.email.trim().toLowerCase();
    const email = patch.email === undefined ? oldEmail : stripLegacyDotEmail(patch.email.trim().toLowerCase());
    if (email !== oldEmail) {
      const duplicate = await this.findCustomerAccountByEmail(email);
      if (duplicate && duplicate.id !== current.id) throw new Error('An account with this email already exists.');
    }
    const fullName = patch.fullName ?? current.fullName;
    const phoneNumber = patch.phoneNumber === undefined ? current.phoneNumber : patch.phoneNumber?.trim() || undefined;
    const avatarUrl = patch.avatarUrl === undefined ? current.avatarUrl : patch.avatarUrl ?? undefined;
    const updatePhone = patch.phoneNumber !== undefined;
    const now = new Date().toISOString();

    const inquiryRows = new Map<string, Record<string, unknown>>();
    const reads = await Promise.all([
      current.customerId
        ? this.db.from('inquiries').select('id,customer_id,customer_contact_snapshot,customer_email').eq('customer_id', current.customerId)
        : Promise.resolve({ data: [], error: null }),
      oldEmail
        ? this.db.from('inquiries').select('id,customer_id,customer_contact_snapshot,customer_email').eq('customer_email', oldEmail)
        : Promise.resolve({ data: [], error: null }),
    ]);
    for (const result of reads) {
      if (result.error) {
        // Older deployments may not have the indexed email column yet.
        if (isMissingCustomerEmailColumn(result.error)) {
          const fallback = await this.db.from('inquiries')
            .select('id,customer_id,customer_contact_snapshot')
            .ilike('customer_contact_snapshot', `%${oldEmail}%`);
          if (fallback.error) throw new Error(fallback.error.message || 'Unable to sync customer requests.');
          for (const row of fallback.data ?? []) inquiryRows.set(String(row.id), row as Record<string, unknown>);
          continue;
        }
        throw new Error(result.error.message || 'Unable to sync customer requests.');
      }
      for (const row of result.data ?? []) inquiryRows.set(String(row.id), row as Record<string, unknown>);
    }

    const contactFor = (raw: Record<string, unknown>) => currentContactSnapshot(
      String(raw.customer_contact_snapshot ?? ''),
      { oldEmail, email, phoneNumber, updatePhone },
    );
    const inquiryWrites = [...inquiryRows.entries()].map(async ([id, row]) => {
      const update: Record<string, unknown> = {
        customer_name_snapshot: fullName,
        customer_contact_snapshot: contactFor(row),
      };
      if (typeof row.customer_email === 'string' || email !== oldEmail) update.customer_email = email;
      const { error } = await this.db.from('inquiries').update(update).eq('id', id);
      if (error) throw new Error(error.message || 'Unable to sync customer request details.');
    });

    const customerRows = new Map<string, Record<string, unknown>>();
    const linkedCustomerIds = new Set<string>(current.customerId ? [current.customerId] : []);
    for (const row of inquiryRows.values()) {
      if (typeof row.customer_id === 'string') linkedCustomerIds.add(row.customer_id);
    }
    if (linkedCustomerIds.size > 0) {
      const { data, error } = await this.db.from('customers').select('id,contact_info').in('id', [...linkedCustomerIds]);
      if (error) throw new Error(error.message || 'Unable to sync customer records.');
      for (const row of data ?? []) customerRows.set(String(row.id), row as Record<string, unknown>);
    }
    if (oldEmail) {
      const { data, error } = await this.db.from('customers').select('id,contact_info').ilike('contact_info', `%${oldEmail}%`);
      if (error) throw new Error(error.message || 'Unable to sync customer records.');
      for (const row of data ?? []) customerRows.set(String(row.id), row as Record<string, unknown>);
    }
    const customerWrites = [...customerRows.entries()].map(async ([id, row]) => {
      const { error } = await this.db.from('customers').update({
        full_name: fullName,
        contact_info: currentContactSnapshot(String(row.contact_info ?? ''), { oldEmail, email, phoneNumber, updatePhone }),
        updated_at: now,
      }).eq('id', id);
      if (error) throw new Error(error.message || 'Unable to sync customer records.');
    });
    const [reviewUpdate] = await Promise.all([
      this.db.from('service_reviews').update({ author_name: fullName }).eq('customer_account_id', current.id),
      ...inquiryWrites,
      ...customerWrites,
    ]);
    if (reviewUpdate?.error) throw new Error(reviewUpdate.error.message || 'Unable to sync customer reviews.');

    const accountPatch: Record<string, unknown> = { full_name: fullName, email };
    if (patch.email !== undefined) accountPatch.email_verified = true;
    if (patch.phoneNumber !== undefined) accountPatch.phone_number = phoneNumber ?? null;
    if (patch.avatarUrl !== undefined) accountPatch.avatar_url = avatarUrl ?? null;
    const { data, error } = await this.db.from('customer_accounts')
      .update(accountPatch)
      .eq('id', current.id)
      .select('id')
      .maybeSingle();
    if (error || !data) throw new Error(error?.message || 'Unable to save customer profile.');
    return this.findCustomerAccountById(current.id);
  }

  async createPasswordCustomer(input: {
    email: string;
    firstName: string;
    middleName?: string;
    lastName: string;
    phoneNumber?: string;
    passwordHash: string;
  }): Promise<CustomerAccountRecord> {
    const email = stripLegacyDotEmail(input.email.trim().toLowerCase());
    const middleName = input.middleName?.trim() || null;
    const fullName = [input.firstName.trim(), middleName, input.lastName.trim()].filter(Boolean).join(' ');
    const now = new Date().toISOString();
    const { data, error } = await this.db.from('customer_accounts').insert({
      // Signup email is not verified; do not link this account to an existing CRM record.
      customer_id: null,
      google_sub: null,
      email_verified: false,
      email,
      full_name: fullName,
      middle_name: middleName,
      phone_number: input.phoneNumber ?? null,
      password_hash: input.passwordHash,
      terms_accepted_at: now,
      last_login_at: now,
    }).select('*').single();
    if (error || !data) {
      if (error?.code === '23505') throw new Error('An account with this email already exists. Log in instead.');
      throw new Error(error?.message || 'Unable to create customer account.');
    }
    return {
      id: String(data.id),
      customerId: (data.customer_id as string | null) ?? null,
      googleSub: (data.google_sub as string | null) ?? null,
      emailVerified: Boolean(data.email_verified),
      email: String(data.email),
      fullName: String(data.full_name),
      middleName: (data.middle_name as string | undefined) ?? undefined,
      phoneNumber: (data.phone_number as string | undefined) ?? undefined,
      preferredLanguage: (data.preferred_language as 'en' | 'tl' | null) ?? null,
      onboardingCompletedAt: (data.onboarding_completed_at as string | null) ?? null,
      passwordHash: (data.password_hash as string | undefined) ?? undefined,
      termsAcceptedAt: (data.terms_accepted_at as string | undefined) ?? undefined,
      avatarUrl: (data.avatar_url as string | undefined) ?? undefined,
      lastLoginAt: String(data.last_login_at ?? data.created_at),
      createdAt: String(data.created_at),
    };
  }

  async updateCustomerPassword(email: string, passwordHash: string): Promise<boolean> {
    const { data, error } = await this.db.from('customer_accounts')
      .update({ password_hash: passwordHash, last_login_at: new Date().toISOString() })
      .eq('email', stripLegacyDotEmail(email.trim().toLowerCase()))
      .select('id');
    if (error) throw new Error('Unable to update customer password.');
    return Boolean(data?.length);
  }

  async listCustomerAddresses(customerAccountId: string): Promise<CustomerAddressRecord[]> {
    const { data, error } = await this.db
      .from('customer_addresses')
      .select('*')
      .eq('customer_account_id', customerAccountId)
      .order('created_at', { ascending: true });
    if (error) throw new Error(error.message || 'Unable to load saved addresses.');
    return (data ?? []).map(mapCustomerAddressRow);
  }

  async createCustomerAddress(customerAccountId: string, input: CustomerAddressInput): Promise<CustomerAddressRecord> {
    const { data, error } = await this.db
      .from('customer_addresses')
      .insert({
        customer_account_id: customerAccountId,
        label: input.label,
        address: input.address,
        latitude: input.latitude,
        longitude: input.longitude,
        phone_number: input.phoneNumber,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to save this address.');
    return mapCustomerAddressRow(data);
  }

  async deleteCustomerAddress(customerAccountId: string, addressId: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('customer_addresses')
      .delete()
      .eq('customer_account_id', customerAccountId)
      .eq('id', addressId)
      .select('id');
    if (error) throw new Error(error.message || 'Unable to remove this address.');
    return Boolean(data?.length);
  }

  async importCustomerAddresses(
    customerAccountId: string,
    addresses: CustomerAddressInput[],
  ): Promise<CustomerAddressImportResult> {
    const { data, error } = await this.db.rpc('import_customer_addresses', {
      p_customer_account_id: customerAccountId,
      p_addresses: addresses,
    });
    if (error) throw new Error(error.message || 'Unable to migrate saved addresses.');
    const result = data as { addresses?: Record<string, unknown>[]; imported?: boolean } | null;
    return {
      addresses: (result?.addresses ?? []).map(mapCustomerAddressRow),
      imported: Boolean(result?.imported),
    };
  }

  async createCustomerSession(
    session: Omit<CustomerSessionRecord, 'id' | 'createdAt'>,
  ): Promise<CustomerSessionRecord> {
    const { data, error } = await this.db
      .from('customer_sessions')
      .insert({
        customer_account_id: session.customerAccountId,
        token_hash: session.tokenHash,
        last_active_at: session.lastActiveAt,
        expires_at: session.expiresAt,
        revoked_at: session.revokedAt,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to create customer session.');
    return mapCustomerSessionRow(data);
  }

  async revokeCustomerSessionsForAccount(customerAccountId: string): Promise<void> {
    const { error } = await this.db.from('customer_sessions')
      .update({ revoked_at: new Date().toISOString() })
      .eq('customer_account_id', customerAccountId)
      .is('revoked_at', null);
    if (error) throw new Error('Unable to revoke customer sessions.');
  }

  async findCustomerSessionByTokenHash(tokenHash: string): Promise<CustomerSessionRecord | null> {
    const { data, error } = await this.db
      .from('customer_sessions')
      .select('*')
      .eq('token_hash', tokenHash)
      .maybeSingle();
    if (error || !data) return null;
    return mapCustomerSessionRow(data);
  }

  async updateCustomerSession(
    id: string,
    patch: Partial<CustomerSessionRecord>,
  ): Promise<CustomerSessionRecord | null> {
    const dbPatch: Record<string, unknown> = {};
    if (patch.tokenHash !== undefined) dbPatch.token_hash = patch.tokenHash;
    if (patch.lastActiveAt !== undefined) dbPatch.last_active_at = patch.lastActiveAt;
    if (patch.expiresAt !== undefined) dbPatch.expires_at = patch.expiresAt;
    if (patch.revokedAt !== undefined) dbPatch.revoked_at = patch.revokedAt;
    const { data, error } = await this.db.from('customer_sessions').update(dbPatch).eq('id', id).select('*').maybeSingle();
    if (error || !data) return null;
    return mapCustomerSessionRow(data);
  }

  async revokeCustomerSession(id: string): Promise<void> {
    await this.db.from('customer_sessions').update({ revoked_at: new Date().toISOString() }).eq('id', id);
  }

  async upsertGoogleCustomer(input: {
    googleSub: string;
    email: string;
    fullName: string;
    avatarUrl?: string;
  }): Promise<CustomerAccountRecord> {
    const emailNorm = input.email.trim().toLowerCase();
    const { data: existingCust } = await this.db
      .from('customers')
      .select('id')
      .eq('contact_info', emailNorm)
      .maybeSingle();
    const customerId = existingCust?.id ? String(existingCust.id) : null;

    const { data: byGoogleSub, error: googleLookupError } = await this.db
      .from('customer_accounts')
      .select('*')
      .eq('google_sub', input.googleSub)
      .maybeSingle();
    if (googleLookupError) throw new Error('Unable to look up customer account.');
    const { data: byEmail, error: emailLookupError } = byGoogleSub ? { data: null, error: null } : await this.db
      .from('customer_accounts')
      .select('*')
      .eq('email', emailNorm)
      .maybeSingle();
    const existingAccount = byGoogleSub ?? byEmail;
    const lookupError = emailLookupError;
    if (lookupError) throw new Error('Unable to look up customer account.');

    if (existingAccount) {
      const { data, error } = await this.db
        .from('customer_accounts')
        .update({
          full_name: String(existingAccount.full_name),
          avatar_url: existingAccount.avatar_url ?? null,
          google_sub: input.googleSub,
          customer_id: existingAccount.customer_id ?? customerId,
          email_verified: true,
          last_login_at: new Date().toISOString(),
        })
        .eq('id', existingAccount.id)
        .select('*')
        .single();
      if (error || !data) throw new Error(error?.message || 'Unable to update customer account.');
      return {
        id: String(data.id),
        customerId: (data.customer_id as string | null) ?? null,
        googleSub: String(data.google_sub),
        emailVerified: true,
        email: String(data.email),
        fullName: String(data.full_name),
        phoneNumber: (data.phone_number as string | null) ?? undefined,
        preferredLanguage: (data.preferred_language as 'en' | 'tl' | null) ?? null,
        onboardingCompletedAt: (data.onboarding_completed_at as string | null) ?? null,
        avatarUrl: (data.avatar_url as string | undefined) ?? undefined,
        lastLoginAt: String(data.last_login_at),
        createdAt: String(data.created_at),
      };
    }

    const { data, error } = await this.db
      .from('customer_accounts')
      .upsert(
        {
          google_sub: input.googleSub,
          email: emailNorm,
          full_name: customerDisplayName(input.fullName, emailNorm),
          avatar_url: input.avatarUrl ?? null,
          customer_id: customerId,
          email_verified: true,
          last_login_at: new Date().toISOString(),
        },
        { onConflict: 'google_sub' },
      )
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to upsert Google customer.');
    return {
      id: String(data.id),
      customerId: (data.customer_id as string | null) ?? null,
      googleSub: String(data.google_sub),
      emailVerified: true,
      email: String(data.email),
      fullName: String(data.full_name),
      phoneNumber: (data.phone_number as string | null) ?? undefined,
      preferredLanguage: (data.preferred_language as 'en' | 'tl' | null) ?? null,
      onboardingCompletedAt: (data.onboarding_completed_at as string | null) ?? null,
      avatarUrl: (data.avatar_url as string | undefined) ?? undefined,
      lastLoginAt: String(data.last_login_at),
      createdAt: String(data.created_at),
    };
  }

  async saveCustomerEmailOtp(input: CustomerEmailOtpRecord): Promise<void> {
    const { error } = await this.db
      .from('customer_email_otps')
      .upsert(
        {
          email: input.email.toLowerCase(),
          code_hash: input.codeHash,
          expires_at: input.expiresAt,
          purpose: input.purpose ?? 'password_reset',
          payload: input.payload ?? null,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'email' },
      );
    if (error) throw new Error('Unable to save the email verification code.');
  }

  async getCustomerEmailOtp(email: string): Promise<CustomerEmailOtpRecord | null> {
    const { data, error } = await this.db
      .from('customer_email_otps')
      .select('email, code_hash, expires_at, purpose, payload')
      .eq('email', email.trim().toLowerCase())
      .maybeSingle();
    if (error) throw new Error('Unable to read the email verification code.');
    if (!data) return null;
    return {
      email: String(data.email),
      codeHash: String(data.code_hash),
      expiresAt: String(data.expires_at),
      purpose: data.purpose === 'signup' || data.purpose === 'email_change' ? data.purpose : 'password_reset',
      payload: data.payload && typeof data.payload === 'object' && !Array.isArray(data.payload)
        ? data.payload as Record<string, string>
        : undefined,
    };
  }

  async consumeCustomerEmailOtp(email: string, codeHash: string): Promise<boolean> {
    const { data, error } = await this.db
      .from('customer_email_otps')
      .delete()
      .eq('email', email.trim().toLowerCase())
      .eq('code_hash', codeHash)
      .select('email')
      .maybeSingle();
    if (error) throw new Error('Unable to consume the email verification code.');
    return Boolean(data);
  }

  async updateCustomerAvatar(input: {
    email?: string;
    fullName?: string;
    avatarUrl: string | null;
  }): Promise<void> {
    const emailNorm = input.email?.trim().toLowerCase();
    const nameNorm = input.fullName?.trim();
    if (emailNorm) {
      await this.db
        .from('customer_accounts')
        .update({ avatar_url: input.avatarUrl })
        .eq('email', emailNorm);
    } else if (nameNorm) {
      await this.db
        .from('customer_accounts')
        .update({ avatar_url: input.avatarUrl })
        .eq('full_name', nameNorm);
    }
  }

  async createInquiry(input: {
    customerName: string;
    contactInfo: string;
    email?: string;
    serviceId: string;
    message: string;
    referenceCode?: string;
    submissionKey?: string;
    avatarUrl?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    wantsReservation?: boolean;
    imageDataUrl?: string;
    attachmentFileName?: string;
    orderFieldAnswers?: ServiceOrderFieldAnswerRecord[];
  }): Promise<InquiryRecord> {
    const emailNorm = input.email ? stripLegacyDotEmail(input.email.trim().toLowerCase()) : '';
    const isGeneralInquiry = input.serviceId === 'General Inquiry';
    const rawContactTrimmed = input.contactInfo.trim();
    const contactSnapshot = mergePhoneIntoContact(
      emailNorm && !rawContactTrimmed.toLowerCase().includes(emailNorm)
        ? `${rawContactTrimmed} · ${emailNorm}`
        : rawContactTrimmed || emailNorm,
      input.message,
    );
    const serviceOverrides = await this.serviceOverridesById();
    const pricing = computeInquiryPricing(input, serviceOverrides);
    const now = new Date().toISOString();

    const findSavedSubmission = async (): Promise<InquiryRecord | null> => {
      if (!input.submissionKey) return null;
      const { data: saved, error: savedError } = await this.db
        .from('inquiries')
        .select('*')
        .eq('submission_key', input.submissionKey)
        .maybeSingle();
      if (savedError) throw new Error(savedError.message || 'Unable to check whether this request was already saved.');
      if (!saved) return null;

      let record = await this.getInquiryById(String(saved.id));
      if (!record) record = mapInquiryRow(saved, []);
      const attachmentExists = !input.imageDataUrl || record.responses.some((response) =>
        response.imageDataUrl === input.imageDataUrl
        && response.attachmentFileName === input.attachmentFileName,
      );
      if (!attachmentExists) {
        const attachmentResponse = {
          inquiry_id: saved.id,
          admin_id: null,
          sender_role: 'customer',
          response_text: isGeneralInquiry ? input.message.trim() : 'Sent attachment',
          image_data_url: input.imageDataUrl,
          attachment_file_name: input.attachmentFileName ?? null,
        };
        let { error: attachmentError } = await this.db.from('responses').insert(attachmentResponse);
        if (isMissingAttachmentFileNameColumn(attachmentError)) {
          const { attachment_file_name: _legacyColumn, ...compatibleResponse } = attachmentResponse;
          ({ error: attachmentError } = await this.db.from('responses').insert(compatibleResponse));
        }
        if (attachmentError) throw new Error(attachmentError.message || 'Unable to save the request attachment.');
        record = (await this.getInquiryById(String(saved.id))) ?? record;
      }
      return record;
    };

    const alreadySaved = await findSavedSubmission();
    if (alreadySaved) {
      if (input.avatarUrl) alreadySaved.customerAvatarUrl = input.avatarUrl;
      return alreadySaved;
    }

    // General Inquiry is the internal chat category, not a customer-facing
    // print service. Ensure its FK target exists in older Supabase projects so
    // the first customer chat message can be saved without a manual DB repair.
    if (isGeneralInquiry) {
      const { error: chatCategoryError } = await this.db.from('services').upsert(
        {
          id: 'General Inquiry',
          service_name: 'Customer chat',
          description: 'Internal category for customer-to-admin chat threads.',
          is_active: false,
        },
        { onConflict: 'id' },
      );
      if (chatCategoryError) throw new Error(chatCategoryError.message || 'Unable to prepare customer chat.');
    }

    const { data: allClients, error: clientsReadError } = await this.db
      .from('customers')
      .select('id, full_name, contact_info');
    if (clientsReadError) throw new Error(clientsReadError.message || 'Unable to look up the customer record.');
    const incomingIdentity = { name: input.customerName.trim(), email: emailNorm, contact: contactSnapshot };
    const matchedClient = (allClients ?? []).find((c) =>
      sameCustomerIdentity(
        { name: String(c.full_name ?? ''), contact: String(c.contact_info ?? '') },
        incomingIdentity,
      ),
    );

    const customerId = !isGeneralInquiry && matchedClient?.id ? String(matchedClient.id) : null;

    const existingInq = input.submissionKey
      ? null
      : await this.findCustomerInquiry({ ...incomingIdentity, serviceId: input.serviceId });
    if (existingInq) {
      const attachmentResponse = {
        inquiry_id: existingInq.id,
        admin_id: null,
        sender_role: 'customer',
        response_text: input.message.trim(),
        image_data_url: input.imageDataUrl ?? null,
        attachment_file_name: input.attachmentFileName ?? null,
      };
      let { error: responseError } = await this.db.from('responses').insert(attachmentResponse);
      if (isMissingAttachmentFileNameColumn(responseError)) {
        const { attachment_file_name: _legacyColumn, ...compatibleResponse } = attachmentResponse;
        ({ error: responseError } = await this.db.from('responses').insert(compatibleResponse));
      }
      if (responseError) throw new Error(responseError.message || 'Unable to save the request attachment.');
      if (isGeneralInquiry) {
        const inquiryUpdate = {
          customer_id: existingInq.customerId ?? customerId,
          customer_email: emailNorm || existingInq.customerEmail || null,
          archived_to_history: false,
          status: 'Pending',
          updated_at: now,
        };
        let { error: inquiryUpdateError } = await this.db
          .from('inquiries')
          .update(inquiryUpdate)
          .eq('id', existingInq.id);
        if (isMissingCustomerEmailColumn(inquiryUpdateError)) {
          const { customer_email: _legacyEmailColumn, ...compatibleUpdate } = inquiryUpdate;
          ({ error: inquiryUpdateError } = await this.db
            .from('inquiries')
            .update(compatibleUpdate)
            .eq('id', existingInq.id));
        }
        if (inquiryUpdateError) throw new Error(inquiryUpdateError.message || 'Unable to update the customer request.');
        const updated = (await this.getInquiryById(existingInq.id)) ?? existingInq;
        if (input.avatarUrl) updated.customerAvatarUrl = input.avatarUrl;
        return updated;
      }
      const mergedItem = mergeServiceItems(
        existingInq.orderItem || resolveServiceDisplayName(existingInq.serviceId, serviceOverrides),
        pricing.orderItem,
        serviceOverrides,
      );
      const inquiryUpdate = {
        customer_id: existingInq.customerId ?? customerId,
        customer_email: emailNorm || existingInq.customerEmail || null,
        service_id: input.serviceId,
        order_field_answers: {
          ...(existingInq.orderFieldAnswers ?? {}),
          [input.serviceId]: input.orderFieldAnswers ?? [],
        },
        order_item: mergedItem,
        quantity: (existingInq.quantity ?? 0) + pricing.quantity,
        total_price: (existingInq.totalPrice ?? 0) + pricing.totalPrice,
        ...(pricing.reservationFee !== null ? { reservation_fee: pricing.reservationFee } : {}),
        archived_to_history: false,
        status: 'Pending',
        updated_at: now,
      };
      let { error: inquiryUpdateError } = await this.db
        .from('inquiries')
        .update(inquiryUpdate)
        .eq('id', existingInq.id);
      if (isMissingOrderFieldAnswersColumn(inquiryUpdateError) || isMissingCustomerEmailColumn(inquiryUpdateError)) {
        const { order_field_answers: _legacyAnswersColumn, customer_email: _legacyEmailColumn, ...compatibleUpdate } = inquiryUpdate;
        if (isMissingOrderFieldAnswersColumn(inquiryUpdateError)) {
          console.warn('[backend] Saving request without structured order answers; apply migration 0008_service_order_form_answers.sql.');
        }
        ({ error: inquiryUpdateError } = await this.db
          .from('inquiries')
          .update(compatibleUpdate)
          .eq('id', existingInq.id));
      }
      if (inquiryUpdateError) throw new Error(inquiryUpdateError.message || 'Unable to update the customer request.');
      const updated = (await this.getInquiryById(existingInq.id)) ?? existingInq;
      if (input.avatarUrl) updated.customerAvatarUrl = input.avatarUrl;
      return updated;
    }

    const { count } = await this.db.from('inquiries').select('id', { count: 'exact', head: true });
    const ref =
      input.referenceCode ??
      `RJH-${new Date().getFullYear()}-${String((count ?? 0) + 1).padStart(3, '0')}`;

    const inquiryInsert = {
      reference_code: ref,
      submission_key: input.submissionKey ?? null,
      customer_id: customerId,
      customer_email: emailNorm || null,
      customer_name_snapshot: input.customerName.trim(),
      customer_contact_snapshot: contactSnapshot,
      service_id: input.serviceId,
      message: input.message.trim(),
      order_field_answers: { [input.serviceId]: input.orderFieldAnswers ?? [] },
      quantity: pricing.quantity,
      total_price: pricing.totalPrice,
      reservation_fee: pricing.reservationFee,
      status: 'Pending' as const,
    };
    let { data, error } = await this.db
      .from('inquiries')
      .insert(inquiryInsert)
      .select('*')
      .single();
    if (isMissingOrderFieldAnswersColumn(error) || isMissingCustomerEmailColumn(error)) {
      const { order_field_answers: _legacyAnswersColumn, customer_email: _legacyEmailColumn, ...compatibleInsert } = inquiryInsert;
      if (isMissingOrderFieldAnswersColumn(error)) {
        console.warn('[backend] Saving request without structured order answers; apply migration 0008_service_order_form_answers.sql.');
      }
      ({ data, error } = await this.db
        .from('inquiries')
        .insert(compatibleInsert)
        .select('*')
        .single());
    }
    if (error?.code === '23505' && input.submissionKey) {
      const duplicate = await findSavedSubmission();
      if (duplicate) return duplicate;
    }
    if (error || !data) throw new Error(error?.message || 'Unable to create inquiry.');

    if (input.imageDataUrl) {
      const attachmentResponse = {
        inquiry_id: data.id,
        admin_id: null,
        sender_role: 'customer',
        response_text: isGeneralInquiry ? input.message.trim() : 'Sent attachment',
        image_data_url: input.imageDataUrl,
        attachment_file_name: input.attachmentFileName ?? null,
      };
      let { error: attachmentError } = await this.db.from('responses').insert(attachmentResponse);
      if (isMissingAttachmentFileNameColumn(attachmentError)) {
        const { attachment_file_name: _legacyColumn, ...compatibleResponse } = attachmentResponse;
        ({ error: attachmentError } = await this.db.from('responses').insert(compatibleResponse));
      }
      if (attachmentError) {
        const { error: rollbackError } = await this.db.from('inquiries').delete().eq('id', data.id);
        if (rollbackError) {
          logBackgroundDiagnostic('Order attachment rollback failed', rollbackError);
        }
        throw new Error(attachmentError.message || 'Unable to save the request attachment.');
      }
    }

    const record = (await this.getInquiryById(String(data.id))) ?? mapInquiryRow(data, []);
    if (input.avatarUrl) record.customerAvatarUrl = input.avatarUrl;
    return record;
  }

  async listInquiries(filters?: { search?: string; status?: 'All' | InquiryStatus }): Promise<InquiryRecord[]> {
    let q = this.db.from('inquiries').select('*').order('updated_at', { ascending: false });
    if (filters?.status && filters.status !== 'All') {
      q = q.eq('status', filters.status);
    }
    const { data: inqs, error: inquiryError } = await q;
    if (inquiryError) throw new Error(inquiryError.message || 'Unable to load customer requests.');
    if (!inqs || inqs.length === 0) return [];
    const [{ data: resps, error: responseError }, { data: accounts, error: accountError }] = await Promise.all([
      this.db
        .from('responses')
        .select('*')
        .in('inquiry_id', inqs.map((i) => i.id))
        .order('responded_at', { ascending: true }),
      this.db.from('customer_accounts').select('customer_id, email, full_name, avatar_url, phone_number'),
    ]);
    if (responseError) throw new Error(responseError.message || 'Unable to load request conversations.');
    if (accountError) throw new Error(accountError.message || 'Unable to load customer account details.');

    const avatarByCustomerId = new Map<string, string>();
    const avatarByEmail = new Map<string, string>();
    const accountByCustomerId = new Map<string, Record<string, unknown>>();
    const accountByEmail = new Map<string, Record<string, unknown>>();
    for (const acc of accounts ?? []) {
      const account = acc as Record<string, unknown>;
      if (acc.customer_id) accountByCustomerId.set(String(acc.customer_id), account);
      if (acc.email) accountByEmail.set(String(acc.email).trim().toLowerCase(), account);
      const av = typeof acc.avatar_url === 'string' && acc.avatar_url ? acc.avatar_url : '';
      if (!av) continue;
      if (acc.customer_id) avatarByCustomerId.set(String(acc.customer_id), av);
      if (acc.email) avatarByEmail.set(String(acc.email).toLowerCase(), av);
    }

    const byInq = new Map<string, InquiryResponseRecord[]>();
    for (const r of resps ?? []) {
      const key = String(r.inquiry_id);
      const list = byInq.get(key) ?? [];
      list.push({
        id: String(r.id),
        inquiryId: key,
        adminId: (r.admin_id as string | null) ?? null,
        adminDisplayName: r.sender_role === 'customer' ? 'Customer' : 'RJ Print HUB Admin',
        senderRole: (r.sender_role as 'admin' | 'customer') ?? 'admin',
        responseText: String(r.response_text),
        imageDataUrl: (r.image_data_url as string | undefined) ?? undefined,
        attachmentFileName: typeof r.attachment_file_name === 'string' ? r.attachment_file_name : undefined,
        respondedAt: String(r.responded_at),
      });
      byInq.set(key, list);
    }

    const search = filters?.search?.trim().toLowerCase() ?? '';
    return inqs
      .map((i) => {
        const mapped = mapInquiryRow(i, byInq.get(String(i.id)) ?? []);
        const linkedAccount = (mapped.customerId ? accountByCustomerId.get(mapped.customerId) : undefined)
          ?? (mapped.customerEmail ? accountByEmail.get(mapped.customerEmail.trim().toLowerCase()) : undefined);
        if (linkedAccount) {
          if (typeof linkedAccount.email === 'string') mapped.customerEmail = linkedAccount.email;
          if (typeof linkedAccount.phone_number === 'string' && linkedAccount.phone_number.trim()) {
            mapped.customerPhoneNumber = linkedAccount.phone_number.trim();
          }
          if (typeof linkedAccount.full_name === 'string' && linkedAccount.full_name.trim()) {
            mapped.customerNameSnapshot = linkedAccount.full_name.trim();
          }
          if (typeof linkedAccount.avatar_url === 'string' && linkedAccount.avatar_url) {
            mapped.customerAvatarUrl = linkedAccount.avatar_url;
          }
        }
        const contactLower = mapped.customerContactSnapshot.toLowerCase();
        let avatar = mapped.customerId ? avatarByCustomerId.get(mapped.customerId) : undefined;
        if (!avatar) {
          for (const [em, url] of avatarByEmail) {
            if (contactLower.includes(em)) {
              avatar = url;
              break;
            }
          }
        }
        if (avatar) mapped.customerAvatarUrl = avatar;
        return mapped;
      })
      .filter((i) =>
        !search
          ? true
          : i.customerNameSnapshot.toLowerCase().includes(search) ||
            i.referenceCode.toLowerCase().includes(search) ||
            i.message.toLowerCase().includes(search),
      );
  }

  async listInquirySummaries(filters?: { search?: string; status?: 'All' | InquiryStatus; serviceId?: string; includeResponses?: boolean }): Promise<InquiryRecord[]> {
    const summaryColumns = 'id,reference_code,customer_id,customer_name_snapshot,customer_contact_snapshot,is_customer_archived,service_id,order_item,message,quantity,total_price,reservation_fee,admin_seen_at,accepted_at,archived_to_history,is_archived,is_blocked,status,submitted_at,completed_at,updated_at';
    let query = this.db.from('inquiries').select(summaryColumns).order('updated_at', { ascending: false });
    if (filters?.status && filters.status !== 'All') query = query.eq('status', filters.status);
    if (filters?.serviceId) query = query.eq('service_id', filters.serviceId);
    let { data: inquiries, error } = await query;
    if (error && (error.code === '42703' || error.code === 'PGRST204')) {
      query = this.db.from('inquiries').select('*').order('updated_at', { ascending: false });
      if (filters?.status && filters.status !== 'All') query = query.eq('status', filters.status);
      if (filters?.serviceId) query = query.eq('service_id', filters.serviceId);
      ({ data: inquiries, error } = await query);
    }
    if (error) throw new Error(error.message || 'Unable to load customer request summaries.');
    if (!inquiries?.length) return [];

    const { data: accountRows, error: accountError } = await this.db
      .from('customer_accounts')
      .select('customer_id,email,full_name,avatar_url,phone_number');
    if (accountError) throw new Error(accountError.message || 'Unable to load customer profile details.');
    const accountByCustomerId = new Map<string, Record<string, unknown>>();
    const accountByEmail = new Map<string, Record<string, unknown>>();
    for (const account of accountRows ?? []) {
      const mapped = account as Record<string, unknown>;
      if (typeof account.customer_id === 'string') accountByCustomerId.set(account.customer_id, mapped);
      if (typeof account.email === 'string') accountByEmail.set(account.email.trim().toLowerCase(), mapped);
    }

    const latestResponseByInquiry = new Map<string, InquiryResponseRecord>();
    const adminResponseInquiries = new Set<string>();
    if (filters?.includeResponses !== false) {
      const inquiryIds = inquiries.map((inquiry) => String(inquiry.id));
      const { data: responseRows, error: responseError } = await this.db
        .from('responses')
        .select('id,inquiry_id,admin_id,sender_role,response_text,responded_at')
        .in('inquiry_id', inquiryIds)
        .order('responded_at', { ascending: true });
      if (responseError) throw new Error(responseError.message || 'Unable to load request summaries.');

      for (const row of responseRows ?? []) {
        const inquiryId = String(row.inquiry_id);
        const senderRole = (row.sender_role as 'admin' | 'customer') ?? 'admin';
        if (senderRole === 'admin') adminResponseInquiries.add(inquiryId);
        latestResponseByInquiry.set(inquiryId, {
          id: String(row.id),
          inquiryId,
          adminId: (row.admin_id as string | null) ?? null,
          adminDisplayName: senderRole === 'customer' ? 'Customer' : 'RJ Print HUB Admin',
          senderRole,
          responseText: String(row.response_text).slice(0, 280),
          respondedAt: String(row.responded_at),
        });
      }
    }

    const search = filters?.search?.trim().toLowerCase() ?? '';
    return inquiries
      .map((row) => {
        const id = String(row.id);
        const inquiry = mapInquiryRow(row, latestResponseByInquiry.has(id) ? [latestResponseByInquiry.get(id)!] : []);
        const linkedAccount = (inquiry.customerId ? accountByCustomerId.get(inquiry.customerId) : undefined)
          ?? (inquiry.customerEmail ? accountByEmail.get(inquiry.customerEmail.trim().toLowerCase()) : undefined);
        if (linkedAccount) {
          if (typeof linkedAccount.email === 'string') inquiry.customerEmail = linkedAccount.email;
          if (typeof linkedAccount.phone_number === 'string' && linkedAccount.phone_number.trim()) {
            inquiry.customerPhoneNumber = linkedAccount.phone_number.trim();
          }
          if (typeof linkedAccount.full_name === 'string' && linkedAccount.full_name.trim()) {
            inquiry.customerNameSnapshot = linkedAccount.full_name.trim();
          }
          if (typeof linkedAccount.avatar_url === 'string' && linkedAccount.avatar_url) {
            inquiry.customerAvatarUrl = linkedAccount.avatar_url;
          }
        }
        inquiry.orderFieldAnswers = {};
        inquiry.hasAdminResponse = adminResponseInquiries.has(id);
        return inquiry;
      })
      .filter((inquiry) =>
        !search || [inquiry.customerNameSnapshot, inquiry.referenceCode, inquiry.message, inquiry.serviceId]
          .some((value) => value.toLowerCase().includes(search)),
      );
  }

  async listCustomerInquiries(input: { email: string; customerId?: string | null; includeAttachments?: boolean }): Promise<InquiryRecord[]> {
    const email = input.email.trim().toLowerCase();
    const includeAttachments = input.includeAttachments !== false;
    const escapedEmail = email.replace(/[\\%_]/g, (character) => `\\${character}`);
    const reads = await Promise.all([
      input.customerId
        ? this.db.from('inquiries').select('*').eq('customer_id', input.customerId).order('updated_at', { ascending: false })
        : Promise.resolve({ data: null, error: null }),
      email
        ? (async () => {
          const exactEmailRead = await this.db
            .from('inquiries')
            .select('*')
            .eq('customer_email', email)
            .order('updated_at', { ascending: false });
          if (!isMissingCustomerEmailColumn(exactEmailRead.error)) return exactEmailRead;
          // Retain history on deployments before migration 0026 has been applied.
          return this.db
            .from('inquiries')
            .select('*')
            .ilike('customer_contact_snapshot', `%${escapedEmail}%`)
            .order('updated_at', { ascending: false });
        })()
        : Promise.resolve({ data: null, error: null }),
    ]);
    const readError = reads.find((result) => result.error)?.error;
    if (readError) throw new Error(readError.message || 'Unable to load customer requests.');
    const inquiryRows = [...new Map(reads.flatMap((result) => result.data ?? []).map((row) => [String(row.id), row])).values()]
      .sort((first, second) => String(second.updated_at).localeCompare(String(first.updated_at)));
    if (!inquiryRows.length) return [];

    const inquiryIds = inquiryRows.map((row) => String(row.id));
    const responseColumns = includeAttachments
      ? 'id,inquiry_id,admin_id,sender_role,response_text,image_data_url,attachment_file_name,responded_at'
      : 'id,inquiry_id,admin_id,sender_role,response_text,attachment_file_name,responded_at';
    const responseResult = await this.db
      .from('responses')
      .select(responseColumns)
      .in('inquiry_id', inquiryIds)
      .order('responded_at', { ascending: true });
    let responseRows: Array<Record<string, unknown>>;
    if (isMissingAttachmentFileNameColumn(responseResult.error)) {
      const fallbackColumns = includeAttachments
        ? 'id,inquiry_id,admin_id,sender_role,response_text,image_data_url,responded_at'
        : 'id,inquiry_id,admin_id,sender_role,response_text,responded_at';
      const fallbackResult = await this.db
        .from('responses')
        .select(fallbackColumns)
        .in('inquiry_id', inquiryIds)
        .order('responded_at', { ascending: true });
      if (fallbackResult.error) throw new Error(fallbackResult.error.message || 'Unable to load customer request updates.');
      responseRows = (fallbackResult.data ?? []) as unknown as Array<Record<string, unknown>>;
    } else if (responseResult.error) {
      throw new Error(responseResult.error.message || 'Unable to load customer request updates.');
    } else {
      responseRows = (responseResult.data ?? []) as unknown as Array<Record<string, unknown>>;
    }

    const responsesByInquiry = new Map<string, InquiryResponseRecord[]>();
    for (const row of responseRows) {
      const inquiryId = String(row.inquiry_id);
      const responses = responsesByInquiry.get(inquiryId) ?? [];
      responses.push({
        id: String(row.id),
        inquiryId,
        adminId: (row.admin_id as string | null) ?? null,
        adminDisplayName: row.sender_role === 'customer' ? 'Customer' : 'RJ Print HUB Admin',
        senderRole: (row.sender_role as 'admin' | 'customer') ?? 'admin',
        responseText: String(row.response_text),
        ...(includeAttachments && typeof row.image_data_url === 'string' ? { imageDataUrl: row.image_data_url } : {}),
        ...(typeof row.attachment_file_name === 'string' ? { attachmentFileName: row.attachment_file_name } : {}),
        respondedAt: String(row.responded_at),
      });
      responsesByInquiry.set(inquiryId, responses);
    }

    return inquiryRows.map((row) => mapInquiryRow(row, responsesByInquiry.get(String(row.id)) ?? []));
  }

  async getInquiryById(id: string, options: { includeAttachments?: boolean } = {}): Promise<InquiryRecord | null> {
    const { data: row, error } = await this.db.from('inquiries').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to load the request.');
    if (!row) return null;

    let responseRows: Array<Record<string, unknown>> = [];
    if (options.includeAttachments === false) {
      const responseResult = await this.db
        .from('responses')
        .select('id,inquiry_id,admin_id,sender_role,response_text,attachment_file_name,responded_at')
        .eq('inquiry_id', id)
        .order('responded_at', { ascending: true });
      if (isMissingAttachmentFileNameColumn(responseResult.error)) {
        const fallbackResult = await this.db
          .from('responses')
          .select('id,inquiry_id,admin_id,sender_role,response_text,responded_at')
          .eq('inquiry_id', id)
          .order('responded_at', { ascending: true });
        if (fallbackResult.error) throw new Error(fallbackResult.error.message || 'Unable to load request responses.');
        responseRows = (fallbackResult.data ?? []) as unknown as Array<Record<string, unknown>>;
      } else {
        if (responseResult.error) throw new Error(responseResult.error.message || 'Unable to load request responses.');
        responseRows = (responseResult.data ?? []) as unknown as Array<Record<string, unknown>>;
      }
    } else {
      const responseResult = await this.db
        .from('responses')
        .select('*')
        .eq('inquiry_id', id)
        .order('responded_at', { ascending: true });
      if (responseResult.error) throw new Error(responseResult.error.message || 'Unable to load request responses.');
      responseRows = (responseResult.data ?? []) as unknown as Array<Record<string, unknown>>;
    }

    const inquiry = mapInquiryRow(row, (responseRows ?? []).map((response) => ({
      id: String(response.id),
      inquiryId: String(response.inquiry_id),
      adminId: (response.admin_id as string | null) ?? null,
      adminDisplayName: response.sender_role === 'customer' ? 'Customer' : 'RJ Print HUB Admin',
      senderRole: (response.sender_role as 'admin' | 'customer') ?? 'admin',
      responseText: String(response.response_text),
      ...(typeof response.image_data_url === 'string' ? { imageDataUrl: response.image_data_url } : {}),
      ...(typeof response.attachment_file_name === 'string' ? { attachmentFileName: response.attachment_file_name } : {}),
      respondedAt: String(response.responded_at),
    })));

    let account: { avatar_url?: string | null; phone_number?: string | null } | null = null;
    if (inquiry.customerId) {
      const result = await this.db.from('customer_accounts').select('avatar_url,phone_number').eq('customer_id', inquiry.customerId).maybeSingle();
      account = result.data;
    }
    if ((!account?.phone_number || !account.avatar_url) && inquiry.customerEmail) {
      const result = await this.db.from('customer_accounts').select('avatar_url,phone_number').eq('email', inquiry.customerEmail).maybeSingle();
      account ??= result.data;
      if (result.data?.phone_number) account = result.data;
    }
    if (typeof account?.avatar_url === 'string' && account.avatar_url) inquiry.customerAvatarUrl = account.avatar_url;
    if (typeof account?.phone_number === 'string' && account.phone_number.trim()) inquiry.customerPhoneNumber = account.phone_number.trim();
    return inquiry;
  }

  async getInquiryByRef(ref: string): Promise<InquiryRecord | null> {
    const { data, error } = await this.db.from('inquiries').select('id').eq('reference_code', ref).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to load the request.');
    if (!data) return null;
    return this.getInquiryById(String(data.id));
  }

  async findCustomerInquiry(input: { email?: string; name?: string; contact?: string; serviceId?: string }): Promise<InquiryRecord | null> {
    const isGeneralInquiry = input.serviceId === 'General Inquiry';
    const email = stripLegacyDotEmail(input.email?.trim().toLowerCase() ?? extractEmailFromText(input.contact ?? ''));
    const phone = extractPhoneDigits(input.contact ?? '');
    const serviceQuery = () => {
      let scopedQuery = this.db.from('inquiries').select('*');
      if (input.serviceId) scopedQuery = scopedQuery.eq('service_id', input.serviceId);
      return scopedQuery.order('updated_at', { ascending: false });
    };

    const readEmailMatches = async () => {
      if (!email) return { data: null, error: null };
      const exactQuery = serviceQuery().eq('customer_email', email);
      const exact = await exactQuery;
      if (!isMissingCustomerEmailColumn(exact.error)) return exact;
      const escapedEmail = email.replace(/[\\%_]/g, (character) => `\\${character}`);
      return serviceQuery().ilike('customer_contact_snapshot', `%${escapedEmail}%`);
    };

    const readPhoneMatches = async () => {
      if (!phone) return { data: null, error: null };
      return serviceQuery().ilike('customer_contact_snapshot', `%${phone}%`);
    };

    const candidates = await Promise.all([readEmailMatches(), readPhoneMatches()]);
    const readError = candidates.find((result) => result.error)?.error;
    if (readError) throw new Error(readError.message || 'Unable to look up the customer request.');
    const rows = [...new Map(candidates.flatMap((result) => result.data ?? []).map((row) => [String(row.id), row])).values()];
    const matching = rows
      .map((row) => mapInquiryRow(row, []))
      .find((inquiry) =>
        inquiry.status !== 'Completed' &&
        inquiry.status !== 'Cancelled' &&
        !inquiry.archivedToHistory &&
        !inquiry.isArchived &&
        !inquiry.isBlocked &&
        (isGeneralInquiry || !inquiry.acceptedAt) &&
        sameCustomerIdentity(
          {
            name: inquiry.customerNameSnapshot,
            email: inquiry.customerEmail,
            contact: inquiry.customerContactSnapshot,
          },
          input,
        ),
      );
    return matching ? this.getInquiryById(matching.id) : null;
  }

  async getTotalInquirySubmissions(): Promise<number> {
    const [{ count: inqCount, error: inquiryError }, { count: respCount, error: responseError }] = await Promise.all([
      this.db.from('inquiries').select('id', { count: 'exact', head: true }),
      this.db
        .from('responses')
        .select('id', { count: 'exact', head: true })
        .eq('sender_role', 'customer'),
    ]);
    if (inquiryError) throw new Error(inquiryError.message || 'Unable to count customer requests.');
    if (responseError) throw new Error(responseError.message || 'Unable to count customer messages.');
    return (inqCount ?? 0) + (respCount ?? 0);
  }

  async getCompletedInquiryCount(): Promise<number> {
    const { count, error } = await this.db
      .from('inquiries')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'Completed');
    if (error) throw new Error(error.message || 'Unable to count completed requests.');
    return count ?? 0;
  }

  async updateInquiryStatus(id: string, status: InquiryStatus): Promise<InquiryRecord | null> {
    const now = new Date().toISOString();
    const current = await this.getInquiryById(id, { includeAttachments: false });
    if (!current) return null;
    const completedAt = current.completedAt ?? (status === 'Completed' ? now : null);
    const isGeneralInquiry = current.serviceId === 'General Inquiry';
    let linkedCustomer = !isGeneralInquiry && current.customerId ? await this.getClientById(current.customerId) : null;
    if (!linkedCustomer && !isGeneralInquiry && current.customerEmail) {
      const normalizedEmail = stripLegacyDotEmail(current.customerEmail.trim().toLowerCase());
      const account = (await this.listCustomerAccounts(normalizedEmail)).find((candidate) =>
        stripLegacyDotEmail(candidate.email.trim().toLowerCase()) === normalizedEmail,
      );
      if (account?.customerId) linkedCustomer = await this.getClientById(account.customerId);
    }
    if (!isGeneralInquiry) linkedCustomer ??= (await this.listClients()).find((candidate) =>
          sameCustomerIdentity(
            { name: candidate.fullName, contact: candidate.contactInfo },
            {
              name: current.customerNameSnapshot,
              email: current.customerEmail,
              contact: current.customerContactSnapshot,
            },
          ),
        ) ?? null;
    if (!linkedCustomer && status === 'Completed' && !isGeneralInquiry) {
      const serviceOverrides = await this.serviceOverridesById();
      const pricing = computeInquiryPricing({
        serviceId: current.serviceId,
        message: current.message,
        quantity: current.quantity,
        totalPrice: current.totalPrice,
        reservationFee: current.reservationFee,
        orderFieldAnswers: Object.values(current.orderFieldAnswers ?? {}).flat(),
      }, serviceOverrides);
      linkedCustomer = await this.createClient({
        fullName: current.customerNameSnapshot,
        contactInfo: current.customerContactSnapshot,
        notes: '',
        orderItem: current.orderItem ?? pricing.orderItem,
        quantity: current.quantity ?? pricing.quantity,
        totalPrice: current.totalPrice ?? pricing.totalPrice,
        reservationFee: current.reservationFee ?? pricing.reservationFee,
        orderDate: current.submittedAt.slice(0, 10),
        orderStatus: 'Done',
      });
    }
    const { error } = await this.db
      .from('inquiries')
      .update({
        status,
        completed_at: completedAt,
        updated_at: now,
        customer_id: isGeneralInquiry ? current.customerId : linkedCustomer?.id ?? current.customerId ?? null,
      })
      .eq('id', id);
    if (error) throw new Error(error.message || 'Unable to save the request status.');
    if (linkedCustomer && !isGeneralInquiry) {
      let orderStatus: ClientOrderStatus;
      if (status === 'Completed') {
        const serviceOverrides = await this.serviceOverridesById();
        const pricing = computeInquiryPricing({
          serviceId: current.serviceId,
          message: current.message,
          quantity: current.quantity,
          totalPrice: current.totalPrice,
          reservationFee: current.reservationFee,
          orderFieldAnswers: Object.values(current.orderFieldAnswers ?? {}).flat(),
        }, serviceOverrides);
        const updatedCustomer = await this.updateClient(linkedCustomer.id, {
          fullName: current.customerNameSnapshot,
          contactInfo: current.customerContactSnapshot,
          notes: linkedCustomer.notes,
          orderItem: current.orderItem ?? pricing.orderItem,
          quantity: current.quantity ?? pricing.quantity,
          totalPrice: current.totalPrice ?? pricing.totalPrice,
          reservationFee: current.reservationFee ?? pricing.reservationFee,
          orderDate: current.submittedAt.slice(0, 10),
        });
        if (!updatedCustomer) throw new Error('Unable to add this completed order to Customer Records.');
        if (current.customerEmail) await this.linkCustomerAccountToCustomer(current.customerEmail, linkedCustomer.id);
      }
      const linkedOrders = (await this.listInquirySummaries()).filter((inquiry) => inquiry.customerId === linkedCustomer!.id);
      const hasOpenOrder = linkedOrders.some((inquiry) => inquiry.status === 'Pending' || inquiry.status === 'Answered');
      const hasCompletedOrder = linkedOrders.some((inquiry) => inquiry.status === 'Completed' || Boolean(inquiry.completedAt));
      orderStatus = hasOpenOrder
        ? 'Pending'
        : hasCompletedOrder ? 'Done' : status === 'Cancelled' ? 'Cancelled' : 'Pending';
      if (linkedCustomer.orderStatus !== orderStatus) {
        const updatedCustomer = await this.updateClient(linkedCustomer.id, {
          fullName: linkedCustomer.fullName,
          contactInfo: linkedCustomer.contactInfo,
          notes: linkedCustomer.notes,
          orderStatus,
        });
        if (!updatedCustomer) throw new Error('Unable to update the customer order summary.');
      }
    }
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async markInquirySeen(id: string): Promise<InquiryRecord | null> {
    const { error } = await this.db
      .from('inquiries')
      .update({ admin_seen_at: new Date().toISOString() })
      .eq('id', id);
    if (error) return null;
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async acceptInquiry(
    id: string,
  ): Promise<{ inquiry: InquiryRecord; client: CustomerRecord | null } | null> {
    const current = await this.getInquiryById(id, { includeAttachments: false });
    if (!current) return null;
    const now = new Date().toISOString();
    const isGeneralInquiry = current.serviceId === 'General Inquiry';
    let client = !isGeneralInquiry && current.customerId ? await this.getClientById(current.customerId) : null;
    if (!client && !isGeneralInquiry) {
      client = (await this.listClients()).find((candidate) =>
        sameCustomerIdentity(
          { name: candidate.fullName, contact: candidate.contactInfo },
          {
            name: current.customerNameSnapshot,
            email: current.customerEmail,
            contact: current.customerContactSnapshot,
          },
        ),
      ) ?? null;
    }

    const { error: inquiryUpdateError } = await this.db
      .from('inquiries')
      .update({
        customer_id: isGeneralInquiry ? current.customerId : client?.id ?? current.customerId ?? null,
        status: current.status === 'Pending' ? 'Answered' : current.status,
        admin_seen_at: current.adminSeenAt ?? now,
        accepted_at: current.acceptedAt ?? now,
        archived_to_history: false,
        updated_at: now,
      })
      .eq('id', id);
    if (inquiryUpdateError) throw new Error(inquiryUpdateError.message || 'Unable to save the accepted request.');

    const updated = await this.getInquiryById(id, { includeAttachments: false });
    return updated ? { inquiry: updated, client } : null;
  }

  async archiveInquiryToHistory(id: string): Promise<InquiryRecord | null> {
    const now = new Date().toISOString();
    const { error } = await this.db
      .from('inquiries')
      .update({ admin_seen_at: now, archived_to_history: true, updated_at: now })
      .eq('id', id);
    if (error) return null;
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async setInquiryArchive(id: string, archived: boolean): Promise<InquiryRecord | null> {
    const now = new Date().toISOString();
    let res = await this.db
      .from('inquiries')
      .update({ admin_seen_at: now, is_archived: archived, updated_at: now })
      .eq('id', id);
    if (res.error) {
      res = await this.db
        .from('inquiries')
        .update({ admin_seen_at: now, archived_to_history: archived, updated_at: now })
        .eq('id', id);
    }
    if (res.error) return null;
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async setInquiryBlock(id: string, blocked: boolean): Promise<InquiryRecord | null> {
    const now = new Date().toISOString();
    let res = await this.db
      .from('inquiries')
      .update({ admin_seen_at: now, is_blocked: blocked, updated_at: now })
      .eq('id', id);
    if (res.error) {
      res = await this.db
        .from('inquiries')
        .update({ admin_seen_at: now, archived_to_history: blocked, updated_at: now })
        .eq('id', id);
    }
    if (res.error) return null;
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async deleteInquiry(id: string): Promise<boolean> {
    await this.db.from('responses').delete().eq('inquiry_id', id);
    const { error } = await this.db.from('inquiries').delete().eq('id', id);
    return !error;
  }

  async isCustomerBlocked(input: { email?: string; name?: string; contact?: string }): Promise<boolean> {
    const all = await this.listInquiries();
    return all.some(
      (i) =>
        Boolean(i.isBlocked) &&
        sameCustomerIdentity(
          {
            name: i.customerNameSnapshot,
            email: i.customerEmail,
            contact: i.customerContactSnapshot,
          },
          input,
        ),
    );
  }

  async setInquiryReservation(id: string, reservationFee: number | null): Promise<InquiryRecord | null> {
    const current = await this.getInquiryById(id, { includeAttachments: false });
    if (!current) return null;
    const now = new Date().toISOString();
    await this.db
      .from('inquiries')
      .update({ reservation_fee: reservationFee, updated_at: now })
      .eq('id', id);
    if (current.customerId) {
      await this.db
        .from('customers')
        .update({ reservation_fee: reservationFee, updated_at: now })
        .eq('id', current.customerId);
    }
    return this.getInquiryById(id, { includeAttachments: false });
  }

  async addInquiryResponse(input: {
    inquiryId: string;
    responseId?: string;
    currentInquiry?: InquiryRecord;
    adminId: string | null;
    adminDisplayName: string;
    senderRole: 'admin' | 'customer';
    responseText: string;
    imageDataUrl?: string;
    attachmentFileName?: string;
    nextStatus?: InquiryStatus;
  }): Promise<{ inquiry: InquiryRecord; response: InquiryResponseRecord } | null> {
    const current = input.currentInquiry ?? await this.getInquiryById(input.inquiryId);
    if (!current) return null;
    const responseInsert = {
      ...(input.responseId ? { id: input.responseId } : {}),
      inquiry_id: input.inquiryId,
      admin_id: input.adminId,
      sender_role: input.senderRole,
      response_text: input.responseText.trim() || 'Sent attachment',
      image_data_url: input.imageDataUrl ?? null,
      attachment_file_name: input.attachmentFileName ?? null,
    };
    let insertResult = await this.db.from('responses').insert(responseInsert).select('*').single();
    if (isMissingAttachmentFileNameColumn(insertResult.error)) {
      const { attachment_file_name: _legacyColumn, ...compatibleResponse } = responseInsert;
      insertResult = await this.db.from('responses').insert(compatibleResponse).select('*').single();
    }
    let inserted = insertResult.data;
    let insertError = insertResult.error;
    let duplicateResponse = false;
    if (insertError && input.responseId && insertError.code === '23505') {
      const existingResult = await this.db
        .from('responses')
        .select('*')
        .eq('id', input.responseId)
        .maybeSingle();
      if (
        existingResult.error ||
        !existingResult.data ||
        String(existingResult.data.inquiry_id) !== input.inquiryId ||
        String(existingResult.data.sender_role) !== input.senderRole
      ) {
        throw new Error('Unable to save the reply.');
      }
      inserted = existingResult.data;
      insertError = null;
      duplicateResponse = true;
    }
    if (insertError || !inserted) throw new Error(insertError?.message || 'Unable to save the reply.');

    const now = new Date().toISOString();
    const nextContactSnapshot = input.senderRole === 'customer' && !duplicateResponse
      ? mergePhoneIntoContact(current.customerContactSnapshot, input.responseText)
      : current.customerContactSnapshot;
    const nextStatus: InquiryStatus = current.status === 'Completed'
      ? 'Completed'
      : input.nextStatus ??
        (input.senderRole === 'customer'
          ? current.status
          : current.status === 'Pending' ? 'Answered' : current.status);

    if (!duplicateResponse) {
      const { error: inquiryUpdateError } = await this.db
        .from('inquiries')
        .update({
          status: nextStatus,
          ...(input.senderRole === 'customer' && nextContactSnapshot !== current.customerContactSnapshot
            ? { customer_contact_snapshot: nextContactSnapshot }
            : {}),
          ...(input.senderRole === 'admin'
            ? { admin_seen_at: now, accepted_at: current.acceptedAt ?? now }
            : current.serviceId === 'General Inquiry' ? { archived_to_history: false } : {}),
          updated_at: now,
        })
        .eq('id', input.inquiryId);
      if (inquiryUpdateError) throw new Error(inquiryUpdateError.message || 'Unable to update the request conversation.');
    }
    if (
      input.senderRole === 'customer' &&
      current.customerId &&
      nextContactSnapshot !== current.customerContactSnapshot &&
      extractPhoneDigits(nextContactSnapshot)
    ) {
      const { error: customerUpdateError } = await this.db
        .from('customers')
        .update({ contact_info: nextContactSnapshot, updated_at: now })
        .eq('id', current.customerId);
      if (customerUpdateError) throw new Error(customerUpdateError.message || 'Unable to update the customer contact details.');
    }
    const response: InquiryResponseRecord = {
      id: String(inserted.id),
      inquiryId: input.inquiryId,
      adminId: input.adminId,
      adminDisplayName: input.adminDisplayName,
      senderRole: input.senderRole,
      responseText: String(inserted.response_text),
      imageDataUrl: (inserted.image_data_url as string | undefined) ?? undefined,
      attachmentFileName: typeof inserted.attachment_file_name === 'string' ? inserted.attachment_file_name : undefined,
      respondedAt: String(inserted.responded_at),
    };
    const updated: InquiryRecord = {
      ...current,
      customerContactSnapshot: nextContactSnapshot,
      orderItem: current.orderItem,
      status: nextStatus,
      quantity: current.quantity,
      totalPrice: current.totalPrice,
      adminSeenAt: input.senderRole === 'admin' && !duplicateResponse ? now : current.adminSeenAt,
      acceptedAt: input.senderRole === 'admin' && !duplicateResponse ? current.acceptedAt ?? now : current.acceptedAt,
      completedAt: nextStatus === 'Completed'
        ? current.status === 'Completed' ? current.completedAt ?? now : now
        : current.completedAt,
      archivedToHistory: input.senderRole === 'customer' && current.serviceId === 'General Inquiry' ? false : current.archivedToHistory,
      isArchived: input.senderRole === 'customer' && current.serviceId === 'General Inquiry' ? false : current.isArchived,
      updatedAt: duplicateResponse ? current.updatedAt : now,
      responses: current.responses.some((item) => item.id === response.id)
        ? current.responses
        : [...current.responses, response],
    };
    return {
      inquiry: updated,
      response,
    };
  }

  async listClients(search = ''): Promise<CustomerRecord[]> {
    const { data, error } = await this.db
      .from('customers')
      .select('*')
      .order('created_at', { ascending: false });
    if (error) throw new Error(error.message || 'Unable to load customer records.');
    const q = search.trim().toLowerCase();
    return (data ?? [])
      .map((c) => ({
        id: String(c.id),
        fullName: String(c.full_name),
        contactInfo: String(c.contact_info),
        notes: String(c.notes ?? ''),
        orderItem: String(c.order_item ?? ''),
        quantity: typeof c.quantity === 'number' ? c.quantity : Number(c.quantity ?? 1),
        totalPrice: typeof c.total_price === 'number' ? c.total_price : Number(c.total_price ?? 0),
        reservationFee:
          c.reservation_fee !== null && c.reservation_fee !== undefined
            ? Number(c.reservation_fee)
            : null,
        orderDate: String(c.order_date ?? String(c.created_at).slice(0, 10)),
        orderStatus:
          (c.order_status as string) === 'In Progress'
            ? 'Pending'
            : ((c.order_status as ClientOrderStatus) || 'Pending'),
        statusUpdatedAt: String(c.status_updated_at ?? c.updated_at),
        createdAt: String(c.created_at),
        updatedAt: String(c.updated_at),
      }))
      .filter((c) => !q || c.fullName.toLowerCase().includes(q) || c.contactInfo.toLowerCase().includes(q));
  }

  async listOrderTransactions(): Promise<OrderTransactionRecord[]> {
    const pageSize = 1000;
    const rows: Record<string, unknown>[] = [];
    for (let offset = 0; ; offset += pageSize) {
      const { data, error } = await this.db
        .from('admin_order_transactions')
        .select('id,source,customer_id,customer_key,customer_name,contact_info,customer_email,service_id,reference_code,order_item,quantity,total_amount,payment_status,paid_amount,order_status,order_date,status_updated_at,completed_at,created_at')
        .order('order_date', { ascending: false })
        .order('created_at', { ascending: false })
        .order('id', { ascending: false })
        .range(offset, offset + pageSize - 1);
      if (error) throw new Error(error.message || 'Unable to load synchronized order history.');
      const page = data ?? [];
      rows.push(...page as Record<string, unknown>[]);
      if (page.length < pageSize) break;
    }
    const { data: convertedHistory, error: convertedHistoryError } = await this.db
      .from('historical_order_records')
      .select('source_log_id,walk_in_id,contact_number')
      .eq('record_source', 'walk-in');
    if (convertedHistoryError) throw new Error(convertedHistoryError.message || 'Unable to load converted walk-in records.');
    const convertedIds = new Map((convertedHistory ?? []).map((row) => [String(row.source_log_id), {
      walkInId: String(row.walk_in_id),
      contactNumber: String(row.contact_number ?? ''),
    }]));
    return rows.map((row) => {
      const rawId = String(row.id ?? '');
      if (rawId.startsWith('historical:')) {
        const sourceLogId = rawId.slice('historical:'.length);
        const converted = convertedIds.get(sourceLogId);
        if (converted) return mapOrderTransactionRow(row, { sourceLogId, ...converted });
      }
      return mapOrderTransactionRow(row);
    });
  }

  async deleteOrderTransaction(id: string): Promise<OrderTransactionRecord | null> {
    const order = (await this.listOrderTransactions()).find((candidate) => candidate.id === id);
    if (!order) return null;
    if (order.source === 'online') {
      return await this.deleteInquiry(id.slice('online:'.length)) ? order : null;
    }
    if (order.source === 'walk-in') {
      return await this.deleteWalkInOrder(walkInOrderIdFromTransactionId(id)) ? order : null;
    }
    if (order.source === 'historical') {
      const sourceLogId = id.slice('historical:'.length);
      const { data, error } = await this.db.from('historical_order_records').delete().eq('source_log_id', sourceLogId).select('source_log_id').maybeSingle();
      if (error) throw new Error(error.message || 'Unable to delete historical order record.');
      return data ? order : null;
    }
    const customerId = id.slice('legacy:'.length);
    const { data, error } = await this.db.from('customers').delete().eq('id', customerId).select('id').maybeSingle();
    if (error) throw new Error(error.message || 'Unable to delete the legacy customer order.');
    return data ? order : null;
  }

  async deleteOrderTransactions(ids: string[]): Promise<OrderTransactionRecord[]> {
    const requested = new Set(ids);
    const records = (await this.listOrderTransactions()).filter((order) => requested.has(order.id));
    const deleted: OrderTransactionRecord[] = [];
    for (const order of records) {
      if (order.source === 'online') {
        if (await this.deleteInquiry(order.id.slice('online:'.length))) deleted.push(order);
      } else if (order.source === 'walk-in') {
        if (await this.deleteWalkInOrder(walkInOrderIdFromTransactionId(order.id))) deleted.push(order);
      } else if (order.source === 'historical') {
        const { data, error } = await this.db.from('historical_order_records').delete().eq('source_log_id', order.id.slice('historical:'.length)).select('source_log_id').maybeSingle();
        if (error) throw new Error(error.message || 'Unable to delete historical order record.');
        if (data) deleted.push(order);
      } else {
        const { data, error } = await this.db.from('customers').delete().eq('id', order.id.slice('legacy:'.length)).select('id').maybeSingle();
        if (error) throw new Error(error.message || 'Unable to delete the legacy customer order.');
        if (data) deleted.push(order);
      }
    }
    return deleted;
  }

  async listWalkInOrders(input: { search?: string; page?: number; pageSize?: number } = {}) {
    const page = Math.max(1, input.page ?? 1);
    const pageSize = Math.min(100, Math.max(1, input.pageSize ?? 15));
    const start = (page - 1) * pageSize;
    let query = this.db.from('admin_walk_in_orders').select('*', { count: 'exact' });
    const search = input.search?.trim().replace(/[^\p{L}\p{N}@.+#\s-]/gu, ' ').replace(/\s+/g, ' ') ?? '';
    if (search) {
      query = query.or(`customer_name.ilike.%${search}%,contact_number.ilike.%${search}%,product_service.ilike.%${search}%,reference_code.ilike.%${search}%`);
    }
    const { data, error, count } = await query
      .order('order_date', { ascending: false })
      .order('created_at', { ascending: false })
      .range(start, start + pageSize - 1);
    if (error) throw new Error(error.message || 'Unable to load walk-in transactions.');
    return { orders: (data ?? []).map((row) => mapWalkInOrderRow(row)), total: count ?? 0 };
  }

  async getWalkInOrderById(id: string): Promise<WalkInOrderRecord | null> {
    const { data, error } = await this.db.from('admin_walk_in_orders').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to load the walk-in transaction.');
    return data ? mapWalkInOrderRow(data) : null;
  }

  async createWalkInOrder(input: Omit<WalkInOrderRecord, 'id' | 'referenceCode' | 'createdAt' | 'updatedAt' | 'statusUpdatedAt' | 'completedAt'>): Promise<WalkInOrderRecord> {
    const { data, error } = await this.db.from('walk_in_orders').upsert({
      customer_name: input.customerName.trim(),
      contact_number: input.contactNumber.trim(),
      product_service: input.productService.trim(),
      quantity: input.quantity,
      total_amount: input.totalAmount,
      payment_status: input.paymentStatus,
      order_date: input.orderDate,
      completion_status: input.completionStatus,
      completed_at: input.completionStatus === 'Completed' ? new Date().toISOString() : null,
      idempotency_key: input.idempotencyKey,
      created_by_admin_id: input.createdByAdminId,
    }, { onConflict: 'idempotency_key', ignoreDuplicates: true }).select('*').maybeSingle();
    if (error) throw new Error(error.message || 'Unable to save the walk-in transaction.');
    if (data) return mapWalkInOrderRow(data);
    const existing = await this.db.from('walk_in_orders').select('*').eq('idempotency_key', input.idempotencyKey).maybeSingle();
    if (existing.error || !existing.data) throw new Error(existing.error?.message || 'Unable to confirm the saved walk-in transaction.');
    return mapWalkInOrderRow(existing.data);
  }

  async updateWalkInOrder(
    id: string,
    input: Partial<Pick<WalkInOrderRecord, 'customerName' | 'contactNumber' | 'productService' | 'quantity' | 'totalAmount' | 'paymentStatus' | 'orderDate' | 'completionStatus'>>,
  ): Promise<WalkInOrderRecord | null> {
    const existing = await this.getWalkInOrderById(id);
    if (!existing) return null;
    const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (input.customerName !== undefined) patch.customer_name = input.customerName.trim();
    if (input.contactNumber !== undefined) patch.contact_number = input.contactNumber.trim();
    if (input.productService !== undefined) patch.product_service = input.productService.trim();
    if (input.quantity !== undefined) patch.quantity = input.quantity;
    if (input.totalAmount !== undefined) patch.total_amount = input.totalAmount;
    if (input.paymentStatus !== undefined) patch.payment_status = input.paymentStatus;
    if (input.orderDate !== undefined) patch.order_date = input.orderDate;
    if (input.completionStatus !== undefined) patch.completion_status = input.completionStatus;
    if (existing.sourceHistoricalLogId) {
      const historicalPatch: Record<string, unknown> = { updated_at: patch.updated_at };
      if (patch.customer_name !== undefined) historicalPatch.customer_name = patch.customer_name;
      if (patch.contact_number !== undefined) historicalPatch.contact_number = patch.contact_number;
      if (patch.product_service !== undefined) historicalPatch.order_item = patch.product_service;
      if (patch.quantity !== undefined) historicalPatch.quantity = patch.quantity;
      if (patch.total_amount !== undefined) historicalPatch.total_amount = patch.total_amount;
      if (patch.payment_status !== undefined) historicalPatch.payment_status = patch.payment_status;
      if (patch.order_date !== undefined) historicalPatch.order_date = patch.order_date;
      if (patch.completion_status !== undefined) historicalPatch.order_status = patch.completion_status;
      const { data, error } = await this.db.from('historical_order_records')
        .update(historicalPatch)
        .eq('source_log_id', existing.sourceHistoricalLogId)
        .eq('record_source', 'walk-in')
        .select('*')
        .maybeSingle();
      if (error) throw new Error(error.message || 'Unable to update the walk-in transaction.');
      return data ? mapHistoricalWalkInRow(data) : null;
    }
    const { data, error } = await this.db.from('walk_in_orders').update(patch).eq('id', id).select('*').maybeSingle();
    if (error) throw new Error(error.message || 'Unable to update the walk-in transaction.');
    return data ? mapWalkInOrderRow(data) : null;
  }

  async deleteWalkInOrder(id: string): Promise<boolean> {
    const { data, error } = await this.db.from('walk_in_orders').delete().eq('id', id).select('id').maybeSingle();
    if (error) throw new Error(error.message || 'Unable to delete the walk-in transaction.');
    if (data) return true;
    const historical = await this.db.from('historical_order_records').delete()
      .eq('walk_in_id', id)
      .eq('record_source', 'walk-in')
      .select('source_log_id')
      .maybeSingle();
    if (historical.error) throw new Error(historical.error.message || 'Unable to delete the walk-in transaction.');
    return Boolean(historical.data);
  }

  async getClientById(id: string): Promise<CustomerRecord | null> {
    const { data, error } = await this.db.from('customers').select('*').eq('id', id).maybeSingle();
    if (error) throw new Error(error.message || 'Unable to load the customer record.');
    if (!data) return null;
    return {
      id: String(data.id),
      fullName: String(data.full_name),
      contactInfo: String(data.contact_info),
      notes: String(data.notes ?? ''),
      orderItem: String(data.order_item ?? ''),
      quantity: typeof data.quantity === 'number' ? data.quantity : Number(data.quantity ?? 1),
      totalPrice: typeof data.total_price === 'number' ? data.total_price : Number(data.total_price ?? 0),
      reservationFee:
        data.reservation_fee !== null && data.reservation_fee !== undefined
          ? Number(data.reservation_fee)
          : null,
      orderDate: String(data.order_date ?? String(data.created_at).slice(0, 10)),
      orderStatus:
        (data.order_status as string) === 'In Progress'
          ? 'Pending'
          : ((data.order_status as ClientOrderStatus) || 'Pending'),
      statusUpdatedAt: String(data.status_updated_at ?? data.updated_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async getClientInquiries(clientId: string): Promise<InquiryRecord[]> {
    const { data: rows, error } = await this.db
      .from('inquiries')
      .select('*')
      .eq('customer_id', clientId)
      .neq('service_id', 'General Inquiry')
      .order('submitted_at', { ascending: false });
    if (error) throw new Error(error.message || 'Unable to load completed customer requests.');
    if (!rows?.length) return [];

    const { data: responses, error: responseError } = await this.db
      .from('responses')
      .select('*')
      .in('inquiry_id', rows.map((row) => String(row.id)))
      .order('responded_at', { ascending: true });
    if (responseError) throw new Error(responseError.message || 'Unable to load customer request history.');
    const responsesByInquiry = new Map<string, InquiryResponseRecord[]>();
    for (const row of responses ?? []) {
      const inquiryId = String(row.inquiry_id);
      const items = responsesByInquiry.get(inquiryId) ?? [];
      items.push({
        id: String(row.id),
        inquiryId,
        adminId: (row.admin_id as string | null) ?? null,
        adminDisplayName: row.sender_role === 'customer' ? 'Customer' : 'RJ Print HUB Admin',
        senderRole: (row.sender_role as 'admin' | 'customer') ?? 'admin',
        responseText: String(row.response_text),
        ...(typeof row.image_data_url === 'string' ? { imageDataUrl: row.image_data_url } : {}),
        ...(typeof row.attachment_file_name === 'string' ? { attachmentFileName: row.attachment_file_name } : {}),
        respondedAt: String(row.responded_at),
      });
      responsesByInquiry.set(inquiryId, items);
    }
    return rows.map((row) => {
      const inquiry = mapInquiryRow(row, responsesByInquiry.get(String(row.id)) ?? []);
      inquiry.completedAt ??= inquiry.status === 'Completed' ? inquiry.updatedAt : null;
      return inquiry;
    });
  }

  async createClient(input: {
    fullName: string;
    contactInfo: string;
    notes: string;
    orderItem?: string;
    quantity?: number;
    totalPrice?: number;
    reservationFee?: number | null;
    orderDate?: string;
    orderStatus?: ClientOrderStatus;
  }): Promise<CustomerRecord> {
    const now = new Date().toISOString();
    const { data, error } = await this.db
      .from('customers')
      .insert({
        full_name: input.fullName.trim(),
        contact_info: input.contactInfo.trim(),
        notes: input.notes.trim(),
        order_item: input.orderItem?.trim() ?? '',
        quantity: input.quantity ?? 1,
        total_price: input.totalPrice ?? 0,
        reservation_fee: input.reservationFee ?? null,
        order_date: input.orderDate?.trim() || now.slice(0, 10),
        order_status: input.orderStatus ?? 'Pending',
        status_updated_at: now,
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to create customer record.');
    return {
      id: String(data.id),
      fullName: String(data.full_name),
      contactInfo: String(data.contact_info),
      notes: String(data.notes ?? ''),
      orderItem: String(data.order_item ?? ''),
      quantity: typeof data.quantity === 'number' ? data.quantity : Number(data.quantity ?? 1),
      totalPrice: typeof data.total_price === 'number' ? data.total_price : Number(data.total_price ?? 0),
      reservationFee:
        data.reservation_fee !== null && data.reservation_fee !== undefined
          ? Number(data.reservation_fee)
          : null,
      orderDate: String(data.order_date ?? String(data.created_at).slice(0, 10)),
      orderStatus: (data.order_status as ClientOrderStatus) || 'Pending',
      statusUpdatedAt: String(data.status_updated_at ?? data.updated_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
  }

  async updateClient(
    id: string,
    input: {
      fullName: string;
      contactInfo: string;
      notes: string;
      orderItem?: string;
      quantity?: number;
      totalPrice?: number;
      reservationFee?: number | null;
      orderDate?: string;
      orderStatus?: ClientOrderStatus;
    },
  ): Promise<CustomerRecord | null> {
    const existing = await this.getClientById(id);
    if (!existing) return null;
    const now = new Date().toISOString();
    const patch: Record<string, unknown> = {
      full_name: input.fullName.trim(),
      contact_info: input.contactInfo.trim(),
      notes: input.notes.trim(),
      updated_at: now,
    };
    if (input.orderItem !== undefined) patch.order_item = input.orderItem.trim();
    if (input.quantity !== undefined) patch.quantity = input.quantity;
    if (input.totalPrice !== undefined) patch.total_price = input.totalPrice;
    if (input.reservationFee !== undefined) patch.reservation_fee = input.reservationFee;
    if (input.orderDate !== undefined) patch.order_date = input.orderDate.trim();
    if (input.orderStatus !== undefined) {
      patch.order_status = input.orderStatus;
      if (input.orderStatus !== existing.orderStatus) patch.status_updated_at = now;
    }

    const { data, error } = await this.db
      .from('customers')
      .update(patch)
      .eq('id', id)
      .select('*')
      .maybeSingle();
    if (error) throw new Error(error.message || 'Unable to update the customer record.');
    if (!data) return null;
    const updated: CustomerRecord = {
      id: String(data.id),
      fullName: String(data.full_name),
      contactInfo: String(data.contact_info),
      notes: String(data.notes ?? ''),
      orderItem: String(data.order_item ?? ''),
      quantity: typeof data.quantity === 'number' ? data.quantity : Number(data.quantity ?? 1),
      totalPrice: typeof data.total_price === 'number' ? data.total_price : Number(data.total_price ?? 0),
      reservationFee:
        data.reservation_fee !== null && data.reservation_fee !== undefined
          ? Number(data.reservation_fee)
          : null,
      orderDate: String(data.order_date ?? String(data.created_at).slice(0, 10)),
      orderStatus: (data.order_status as ClientOrderStatus) || 'Pending',
      statusUpdatedAt: String(data.status_updated_at ?? data.updated_at),
      createdAt: String(data.created_at),
      updatedAt: String(data.updated_at),
    };
    return updated;
  }

  async deleteClient(id: string): Promise<{ deletedClientId: string; archivedInquiryCount: number } | null> {
    const existing = await this.getClientById(id);
    if (!existing) return null;
    if (existing.orderStatus === 'Done') return null;
    const history = await this.getClientInquiries(id);
    if (history.some((inquiry) => inquiry.status === 'Completed')) return null;
    const { data: linked, error: unlinkError } = await this.db
      .from('inquiries')
      .update({
        customer_id: null,
      })
      .eq('customer_id', id)
      .select('id');
    if (unlinkError) throw new Error(unlinkError.message || 'Unable to unlink the customer request history.');
    const { error: deleteError } = await this.db.from('customers').delete().eq('id', id);
    if (deleteError) throw new Error(deleteError.message || 'Unable to delete the customer record.');
    return { deletedClientId: id, archivedInquiryCount: linked?.length ?? 0 };
  }

  async deleteAllMessageHistory(): Promise<{ deletedCount: number }> {
    const all = await this.listInquiries();
    const historyIds = all
      .filter(
        (i) =>
          i.serviceId === 'General Inquiry' &&
          (Boolean(i.archivedToHistory) ||
            Boolean(i.acceptedAt) ||
            i.responses.some((r) => r.senderRole === 'admin')),
      )
      .map((i) => i.id);
    if (historyIds.length === 0) return { deletedCount: 0 };
    const { error: responseDeleteError } = await this.db.from('responses').delete().in('inquiry_id', historyIds);
    if (responseDeleteError) throw new Error(responseDeleteError.message || 'Unable to remove message responses.');
    const { error: inquiryDeleteError } = await this.db.from('inquiries').delete().in('id', historyIds);
    if (inquiryDeleteError) throw new Error(inquiryDeleteError.message || 'Unable to remove message history.');
    return { deletedCount: historyIds.length };
  }

  async appendActivityLog(log: Omit<ActivityLogRecord, 'id' | 'createdAt'>): Promise<ActivityLogRecord> {
    const { data, error } = await this.db
      .from('activity_logs')
      .insert({
        actor_type: log.actorType,
        actor_id: log.actorId,
        actor_identity: log.actorIdentity,
        category: log.category,
        action: log.action,
        description: log.description,
        target_type: log.targetType,
        target_id: log.targetId,
        metadata: redactSecrets(log.metadata),
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to log activity.');
    return {
      id: String(data.id),
      actorType: data.actor_type,
      actorId: (data.actor_id as string | null) ?? null,
      actorIdentity: String(data.actor_identity),
      category: String(data.category),
      action: String(data.action),
      description: String(data.description),
      targetType: (data.target_type as string | null) ?? null,
      targetId: (data.target_id as string | null) ?? null,
      metadata: (data.metadata as Record<string, unknown>) ?? {},
      createdAt: String(data.created_at),
    };
  }

  async listActivityLogs(filters?: {
    search?: string;
    category?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: ActivityLogRecord[]; total: number }> {
    const { data, error } = await this.db
      .from('activity_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message || 'Unable to load activity logs.');
    const items = (data ?? []).map((r) => ({
      id: String(r.id),
      actorType: r.actor_type as ActivityLogRecord['actorType'],
      actorId: (r.actor_id as string | null) ?? null,
      actorIdentity: String(r.actor_identity ?? ''),
      category: String(r.category ?? 'operations'),
      action: String(r.action),
      description: String(r.description),
      targetType: (r.target_type as string | null) ?? null,
      targetId: (r.target_id as string | null) ?? null,
      metadata: (r.metadata as Record<string, unknown>) ?? {},
      createdAt: String(r.created_at),
    }));
    const q = filters?.search?.trim().toLowerCase() ?? '';
    const cat = filters?.category?.trim() ?? '';
    const fromMs = filters?.from ? new Date(filters.from).getTime() : 0;
    const toMs = filters?.to ? new Date(filters.to).getTime() + 86400_000 : Infinity;
    const filtered = items.filter((l) => {
      if (cat && cat !== 'all' && l.category !== cat) return false;
      const t = new Date(l.createdAt).getTime();
      if (t < fromMs || t > toMs) return false;
      if (!q) return true;
      return l.description.toLowerCase().includes(q) || l.actorIdentity.toLowerCase().includes(q);
    });
    return paginate(filtered, filters?.page, filters?.pageSize);
  }

  async appendSecurityLog(log: Omit<SecurityLogRecord, 'id' | 'createdAt'>): Promise<SecurityLogRecord> {
    const { data, error } = await this.db
      .from('security_logs')
      .insert({
        event_type: log.eventType,
        severity: log.severity,
        actor_identity: log.actorIdentity,
        ip_address: log.ipAddress,
        description: log.description,
        target_id: log.targetId,
        details: redactSecrets(log.details),
      })
      .select('*')
      .single();
    if (error || !data) throw new Error(error?.message || 'Unable to log security event.');
    return {
      id: String(data.id),
      eventType: String(data.event_type),
      severity: data.severity as SecurityLogRecord['severity'],
      actorIdentity: String(data.actor_identity),
      ipAddress: String(data.ip_address),
      description: String(data.description),
      targetId: (data.target_id as string | null) ?? null,
      details: (data.details as Record<string, unknown>) ?? {},
      createdAt: String(data.created_at),
    };
  }

  async listSecurityLogs(filters?: {
    search?: string;
    severity?: string;
    from?: string;
    to?: string;
    page?: number;
    pageSize?: number;
  }): Promise<{ items: SecurityLogRecord[]; total: number }> {
    const { data, error } = await this.db
      .from('security_logs')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message || 'Unable to load security logs.');
    const items = (data ?? []).map((r) => ({
      id: String(r.id),
      eventType: String(r.event_type),
      severity: r.severity as SecurityLogRecord['severity'],
      actorIdentity: String(r.actor_identity ?? ''),
      ipAddress: String(r.ip_address ?? 'unknown'),
      description: String(r.description),
      targetId: (r.target_id as string | null) ?? null,
      details: (r.details as Record<string, unknown>) ?? {},
      createdAt: String(r.created_at),
    }));
    const q = filters?.search?.trim().toLowerCase() ?? '';
    const sev = filters?.severity?.trim() ?? '';
    const fromMs = filters?.from ? new Date(filters.from).getTime() : 0;
    const toMs = filters?.to ? new Date(filters.to).getTime() + 86400_000 : Infinity;
    const filtered = items.filter((l) => {
      if (sev && sev !== 'all' && l.severity !== sev) return false;
      const t = new Date(l.createdAt).getTime();
      if (t < fromMs || t > toMs) return false;
      if (!q) return true;
      return l.description.toLowerCase().includes(q) || l.actorIdentity.toLowerCase().includes(q);
    });
    return paginate(filtered, filters?.page, filters?.pageSize);
  }

  async incrementRateLimit(key: string, windowSeconds: number): Promise<{ count: number; resetAt: string }> {
    const { data, error } = await this.db.rpc('increment_rate_limit', {
      p_key: key,
      p_window_seconds: windowSeconds,
    });
    const row = Array.isArray(data) ? data[0] : data;
    if (error || !row) {
      // Fail closed: an unavailable persistent limiter must never grant an
      // authentication attempt by pretending it is the first one.
      return { count: Number.MAX_SAFE_INTEGER, resetAt: new Date(Date.now() + windowSeconds * 1000).toISOString() };
    }
    const count = Number(row.current_count);
    const resetAt = String(row.bucket_reset);
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(new Date(resetAt).getTime())) {
      return { count: Number.MAX_SAFE_INTEGER, resetAt: new Date(Date.now() + windowSeconds * 1000).toISOString() };
    }
    return { count, resetAt };
  }

  async getRateLimit(key: string): Promise<{ count: number; resetAt: string } | null> {
    const { data, error } = await this.db
      .from('rate_limit_buckets')
      .select('count, reset_at')
      .eq('bucket_key', key)
      .maybeSingle();
    if (error) throw new Error('Persistent rate limit storage is unavailable.');
    if (!data) return null;
    const count = Number(data.count);
    const resetAt = String(data.reset_at ?? '');
    if (!Number.isSafeInteger(count) || count < 1 || !Number.isFinite(new Date(resetAt).getTime())) {
      throw new Error('Persistent rate limit storage returned an invalid bucket.');
    }
    if (new Date(resetAt).getTime() <= Date.now()) return null;
    return { count, resetAt };
  }

  async deleteRateLimit(key: string): Promise<void> {
    const { error } = await this.db.from('rate_limit_buckets').delete().eq('bucket_key', key);
    if (error) throw new Error('Persistent rate limit storage is unavailable.');
  }

  async listReviews(): Promise<ReviewRecord[]> {
    const { data, error } = await this.db
      .from('reviews')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100);
    if (error || !data) return [];
    return data.map((r) => {
      const role = String(r.role_label ?? 'Verified Customer');
      return {
        id: String(r.id),
        author: String(r.author_name ?? ''),
        initials: String(r.initials ?? 'RJ'),
        role: role === 'Google Signed-In Client' ? 'Verified Customer' : role,
        quote: String(r.quote ?? ''),
        rating: Number(r.rating ?? 5),
        avatarUrl: typeof r.avatar_url === 'string' && r.avatar_url ? r.avatar_url : undefined,
        createdAt: String(r.created_at),
      };
    });
  }

  async createReview(input: {
    author: string;
    initials: string;
    role: string;
    quote: string;
    rating: number;
    avatarUrl?: string;
  }): Promise<ReviewRecord> {
    const normalizedRole =
      input.role === 'Google Signed-In Client' ? 'Verified Customer' : input.role;
    const baseRow: Record<string, unknown> = {
      author_name: input.author,
      initials: input.initials,
      role_label: normalizedRole,
      quote: input.quote,
      rating: input.rating,
    };
    const insertRow: Record<string, unknown> = input.avatarUrl
      ? { ...baseRow, avatar_url: input.avatarUrl }
      : baseRow;
    let res = await this.db.from('reviews').insert(insertRow).select('*').single();
    if (res.error && input.avatarUrl) {
      res = await this.db.from('reviews').insert(baseRow).select('*').single();
    }
    const { data, error } = res;
    if (error || !data) throw new Error(error?.message || 'Unable to save review.');
    return {
      id: String(data.id),
      author: String(data.author_name ?? input.author),
      initials: String(data.initials ?? input.initials),
      role: normalizedRole,
      quote: String(data.quote ?? input.quote),
      rating: Number(data.rating ?? input.rating),
      avatarUrl:
        typeof data.avatar_url === 'string' && data.avatar_url
          ? data.avatar_url
          : input.avatarUrl,
      createdAt: String(data.created_at),
    };
  }

  async listServiceReviews(serviceId?: string): Promise<ServiceReviewRecord[]> {
    const baseQuery = this.db.from('service_reviews').select('*');
    const { data, error } = serviceId
      ? await baseQuery.eq('service_id', serviceId).order('created_at', { ascending: false })
      : await baseQuery.order('created_at', { ascending: false });
    if (error) throw new Error('Unable to load service reviews.');
    return this.attachServiceReviewAuthors((data ?? []).map((row) => mapServiceReviewRow(row)));
  }

  async getServiceReviewLikeSummaries(voterHash: string | null): Promise<ServiceReviewLikeSummary[]> {
    const { data, error } = await this.db.rpc('get_service_review_like_summaries', {
      p_voter_hash: voterHash,
    });
    if (error) throw new Error(error.message || 'Unable to load review likes.');
    return (data ?? []).map((row: Record<string, unknown>) => ({
      reviewId: String(row.review_id),
      likeCount: Number(row.like_count ?? 0),
      likedByViewer: row.liked_by_viewer === true,
    }));
  }

  async setServiceReviewLike(reviewId: string, voterHash: string, liked: boolean): Promise<ServiceReviewLikeSummary | null> {
    const { data, error } = await this.db.rpc('set_service_review_like', {
      p_review_id: reviewId,
      p_voter_hash: voterHash,
      p_liked: liked,
    });
    if (error) throw new Error(error.message || 'Unable to save your review like.');
    const row = Array.isArray(data) ? data[0] : data;
    if (!row) return null;
    return {
      reviewId,
      likeCount: Number(row.like_count ?? 0),
      likedByViewer: row.liked_by_viewer === true,
    };
  }

  private async attachServiceReviewAuthors(reviews: ServiceReviewRecord[]): Promise<ServiceReviewRecord[]> {
    const accountIds = [...new Set(reviews.map((review) => review.customerAccountId).filter((id): id is string => Boolean(id)))];
    if (!accountIds.length) return reviews;
    const { data, error } = await this.db.from('customer_accounts')
      .select('id,full_name,avatar_url')
      .in('id', accountIds);
    if (error) throw new Error(error.message || 'Unable to load review author profiles.');
    const profiles = new Map((data ?? []).map((row) => [String(row.id), row as Record<string, unknown>]));
    return reviews.map((review) => {
      const profile = review.customerAccountId ? profiles.get(review.customerAccountId) : undefined;
      return profile ? {
        ...review,
        authorName: String(profile.full_name ?? review.authorName),
        authorAvatarUrl: typeof profile.avatar_url === 'string' && profile.avatar_url ? profile.avatar_url : undefined,
      } : review;
    });
  }

  async listCustomerServiceReviews(customerAccountId: string): Promise<ServiceReviewRecord[]> {
    const { data, error } = await this.db.from('service_reviews')
      .select('*')
      .eq('customer_account_id', customerAccountId)
      .order('created_at', { ascending: false });
    if (error) throw new Error('Unable to load your service reviews.');
    return this.attachServiceReviewAuthors((data ?? []).map((row) => mapServiceReviewRow(row)));
  }

  async getServiceReviewByInquiry(inquiryId: string): Promise<ServiceReviewRecord | null> {
    const { data, error } = await this.db.from('service_reviews')
      .select('*')
      .eq('inquiry_id', inquiryId)
      .maybeSingle();
    if (error) throw new Error('Unable to check this order’s review status.');
    return data ? (await this.attachServiceReviewAuthors([mapServiceReviewRow(data)]))[0] ?? null : null;
  }

  async createServiceReview(input: Omit<ServiceReviewRecord, 'id' | 'createdAt'>): Promise<ServiceReviewRecord> {
    const { data, error } = await this.db.from('service_reviews').insert({
      inquiry_id: input.inquiryId,
      customer_account_id: input.customerAccountId,
      service_id: input.serviceId,
      author_name: input.authorName,
      rating: input.rating,
      review_text: input.reviewText,
      photo_urls: input.photoUrls,
    }).select('*').single();
    if (error || !data) {
      if (error?.code === '23505') throw new Error('A review has already been submitted for this order.');
      throw new Error('Unable to save your review. Please try again.');
    }
    return { ...mapServiceReviewRow(data), authorName: input.authorName, authorAvatarUrl: input.authorAvatarUrl };
  }

  async updateServiceReview(
    reviewId: string,
    customerAccountId: string,
    input: Pick<ServiceReviewRecord, 'rating' | 'reviewText' | 'photoUrls'>,
  ): Promise<ServiceReviewRecord | null> {
    const { data, error } = await this.db.from('service_reviews')
      .update({ rating: input.rating, review_text: input.reviewText, photo_urls: input.photoUrls })
      .eq('id', reviewId)
      .eq('customer_account_id', customerAccountId)
      .select('*')
      .maybeSingle();
    if (error) throw new Error('Unable to save your review. Please try again.');
    return data ? (await this.attachServiceReviewAuthors([mapServiceReviewRow(data)]))[0] ?? null : null;
  }

  async listBlogPhotos(publishedOnly = false): Promise<BlogPhotoRecord[]> {
    const baseQuery = this.db.from('blog_photos').select('*');
    const query = publishedOnly ? baseQuery.eq('published', true) : baseQuery;
    const { data, error } = await query.order('created_at', { ascending: false });
    if (error) throw new Error('Unable to load blog photos.');
    return (data ?? []).map((row) => mapBlogPhotoRow(row));
  }

  async createBlogPhoto(input: { imageUrl: string; caption: string; altText: string; published: boolean }): Promise<BlogPhotoRecord> {
    const { data, error } = await this.db.from('blog_photos').insert({
      image_url: input.imageUrl,
      caption: input.caption,
      alt_text: input.altText,
      published: input.published,
    }).select('*').single();
    if (error || !data) throw new Error('Unable to save this blog photo. Please try again.');
    return mapBlogPhotoRow(data);
  }

  async setBlogPhotoPublished(id: string, published: boolean): Promise<BlogPhotoRecord | null> {
    const { data, error } = await this.db.from('blog_photos').update({
      published,
      updated_at: new Date().toISOString(),
    }).eq('id', id).select('*').maybeSingle();
    if (error) throw new Error('Unable to update this blog photo. Please try again.');
    return data ? mapBlogPhotoRow(data) : null;
  }

  async deleteBlogPhoto(id: string): Promise<BlogPhotoRecord | null> {
    const { data, error } = await this.db.from('blog_photos').delete().eq('id', id).select('*').maybeSingle();
    if (error) throw new Error('Unable to remove this blog photo. Please try again.');
    return data ? mapBlogPhotoRow(data) : null;
  }

  async listBlogPostOverrides(): Promise<BlogPostOverrideRecord[]> {
    const { data, error } = await this.db.from('blog_post_overrides').select('*').order('post_id', { ascending: true });
    if (error) throw new Error('Unable to load blog post settings.');
    return (data ?? []).map((row) => mapBlogPostOverrideRow(row));
  }

  async saveBlogPostOverride(post: BlogPostOverrideRecord): Promise<BlogPostOverrideRecord> {
    const { data, error } = await this.db.from('blog_post_overrides').upsert({
      post_id: post.postId,
      title: post.title,
      category: post.category,
      read_time: post.readTime,
      summary: post.summary,
      image_url: post.imageUrl,
      photo_alt: post.photoAlt,
      photo_caption: post.photoCaption,
      image_hidden: post.imageHidden,
      is_custom: post.isCustom,
      service_id: post.serviceId,
      points: post.points,
      deleted: post.deleted,
      updated_at: post.updatedAt,
    }, { onConflict: 'post_id' }).select('*').single();
    if (error || !data) throw new Error('Unable to save blog post changes. Please try again.');
    return mapBlogPostOverrideRow(data);
  }
}

export function createStore(): BackendStore {
  const url = process.env.SUPABASE_URL?.trim();
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY?.trim();
  if (Boolean(url) !== Boolean(key)) {
    throw new Error('Configure both SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY, or leave both unset for local development.');
  }
  if (url && key) {
    return new SupabaseStore(url, key);
  }
  if (process.env.NODE_ENV === 'production') {
    throw new Error('Production backends require SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY; local file storage is disabled.');
  }
  return new LocalFileStore();
}
