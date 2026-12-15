import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import type { BackendStore, BlogPostOverrideRecord, ClientOrderStatus, CustomerRecord, InquiryStatus, OrderTransactionRecord, ServiceOrderFieldRecord, ServiceRecord, ShopHourDayRecord, WalkInCompletionStatus, WalkInPaymentStatus, WalkInRecordCompletionStatus } from '../db/types.js';
import { logServerDiagnostic, logServerWarningDiagnostic, requestIdFor } from '../utils/diagnostics.js';
import {
  getClientIp,
  requireAdminSession,
  type AuthenticatedAdminRequest,
} from '../middleware/auth.js';
import {
  cleanText,
  isSafeText,
  isValidId,
  validateClientPayload,
  validateReplyPayload,
} from '../security/validation.js';

const VALID_STATUSES = new Set<InquiryStatus>(['Pending', 'Answered', 'Completed', 'Cancelled']);
const VALID_ORDER_STATUSES = new Set<ClientOrderStatus>(['Pending', 'Done', 'Cancelled']);
const VALID_WALK_IN_PAYMENT_STATUSES = new Set<WalkInPaymentStatus>(['Paid', 'Unpaid', 'Partially Paid']);
const VALID_WALK_IN_COMPLETION_STATUSES = new Set<WalkInCompletionStatus>(['Pending', 'In Progress', 'Completed']);
const VALID_WALK_IN_EDIT_COMPLETION_STATUSES = new Set<WalkInRecordCompletionStatus>(['Pending', 'In Progress', 'Completed', 'Cancelled']);
const VALID_SERVICE_CATEGORIES = new Set(['print-paper', 'keepsakes-gifts', 'engraving-signage', 'physical-services']);
const VALID_SERVICE_ACCENTS = new Set(['cyan', 'magenta', 'yellow']);
const VALID_ORDER_FIELD_KINDS = new Set(['select', 'text', 'number', 'checkbox', 'date', 'textarea', 'artwork']);
const VALID_ORDER_FIELD_VALIDATIONS = new Set(['whole-number', 'positive-whole-number', 'calendar-year', 'today-or-future']);
const VALID_BLOG_CATEGORIES = new Set(['Design', 'Printing', 'Keepsakes']);
const MAX_SERVICE_IMAGE_BYTES = 450 * 1024;
const SHOP_HOUR_DAY_NAMES = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'] as const;

function parseShopHoursSchedule(raw: unknown): { schedule?: ShopHourDayRecord[]; error?: string } {
  if (!Array.isArray(raw) || raw.length !== SHOP_HOUR_DAY_NAMES.length) {
    return { error: 'Provide shop hours for all seven days.' };
  }
  const schedule: ShopHourDayRecord[] = [];
  for (let index = 0; index < SHOP_HOUR_DAY_NAMES.length; index += 1) {
    const item = raw[index];
    if (!item || typeof item !== 'object' || Array.isArray(item)) return { error: 'One or more shop-hour entries are invalid.' };
    const value = item as Record<string, unknown>;
    const day = SHOP_HOUR_DAY_NAMES[index]!;
    const openingTime = typeof value.openingTime === 'string' ? value.openingTime : '';
    const closingTime = typeof value.closingTime === 'string' ? value.closingTime : '';
    if (value.day !== day || typeof value.isOpen !== 'boolean'
      || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(openingTime)
      || !/^(?:[01]\d|2[0-3]):[0-5]\d$/.test(closingTime)) {
      return { error: 'Use valid 24-hour opening and closing times for each day.' };
    }
    if (value.isOpen && openingTime >= closingTime) {
      return { error: `${day}: closing time must be later than opening time.` };
    }
    schedule.push({ day, isOpen: value.isOpen, openingTime, closingTime });
  }
  return { schedule };
}

function isDateOnly(value: string): boolean {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const date = new Date(Date.UTC(year, month - 1, day));
  return date.getUTCFullYear() === year && date.getUTCMonth() === month - 1 && date.getUTCDate() === day;
}

function currentManilaDate(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
}

function isAllowedServiceImage(imageSrc: string): boolean {
  if (!imageSrc || /^\/services\/[\w./-]+$/.test(imageSrc) || /^https:\/\//i.test(imageSrc)) return true;
  const match = /^data:image\/(?:jpeg|png|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(imageSrc);
  if (!match) return false;
  const encoded = match[1]!;
  const padding = encoded.endsWith('==') ? 2 : encoded.endsWith('=') ? 1 : 0;
  return encoded.length % 4 === 0 && encoded.length * 3 / 4 - padding <= MAX_SERVICE_IMAGE_BYTES;
}

type CalendarTemplateRecord = NonNullable<ServiceRecord['calendarTemplates']>[number];
const LASER_ENGRAVING_ITEM_NAMES = new Set(['Wooden Hair Brush', 'Wooden Pen', 'Wooden Fan']);
const SINTRA_BOARD_SIZE_NAMES = new Set(['A4 Sintra Board Stand', 'A4 Sintra Board Box', 'A3 Sintra Board Box']);
const IMAGE_OPTION_FIELDS: Readonly<Record<string, string>> = {
  'mug-customization': 'mugPackaging',
  'custom-keychains': 'keychainDimensions',
  'laser-engraving': 'engravingItem',
  'sintra-board': 'boardSize',
  'refrigerator-magnets': 'magnetStyle',
};

function parseServiceImageOptions(value: unknown, serviceId: string): NonNullable<ServiceRecord['imageOptions']> | null {
  if (!Array.isArray(value) || value.length < 1 || value.length > 20 || !IMAGE_OPTION_FIELDS[serviceId]) return null;
  const ids = new Set<string>();
  const labels = new Set<string>();
  const options: NonNullable<ServiceRecord['imageOptions']> = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const id = cleanText(item.id);
    const fieldKey = cleanText(item.fieldKey);
    const label = cleanText(item.label);
    const imageSrc = typeof item.imageSrc === 'string' ? item.imageSrc.trim() : '';
    const defaultImageSrc = typeof item.defaultImageSrc === 'string' ? item.defaultImageSrc.trim() : undefined;
    const pricePhp = typeof item.pricePhp === 'number' ? item.pricePhp : Number.NaN;
    if (!/^[a-z0-9][a-z0-9-]{0,79}$/i.test(id) || ids.has(id)
      || fieldKey !== IMAGE_OPTION_FIELDS[serviceId]
      || label.length < 1 || label.length > 80 || !isSafeText(label) || labels.has(label.toLocaleLowerCase())
      || !Number.isFinite(pricePhp) || pricePhp < 0 || pricePhp > 1_000_000
      || !imageSrc || imageSrc.length > 700_000
      || (!isAllowedBundledProductImage(imageSrc) && !isAllowedServiceImage(imageSrc))
      || (defaultImageSrc !== undefined && (!defaultImageSrc || defaultImageSrc.length > 700_000
        || (!isAllowedBundledProductImage(defaultImageSrc) && !isAllowedServiceImage(defaultImageSrc))))) return null;
    ids.add(id);
    labels.add(label.toLocaleLowerCase());
    options.push({ id, fieldKey, label, pricePhp, imageSrc, ...(defaultImageSrc ? { defaultImageSrc } : {}) });
  }
  return options;
}

function isAllowedBundledProductImage(imageSrc: string): boolean {
  return /^\/products\/[A-Za-z0-9_-][A-Za-z0-9._-]*(?:\/[A-Za-z0-9][A-Za-z0-9._-]*)*$/.test(imageSrc);
}

function parseEngravingItemImages(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > LASER_ENGRAVING_ITEM_NAMES.size) return null;
  const images: Record<string, string> = {};
  for (const [name, rawImageSrc] of entries) {
    const imageSrc = typeof rawImageSrc === 'string' ? rawImageSrc.trim() : '';
    if (!LASER_ENGRAVING_ITEM_NAMES.has(name) || !imageSrc || imageSrc.length > 700_000
      || (!isAllowedBundledProductImage(imageSrc) && !isAllowedServiceImage(imageSrc))) return null;
    images[name] = imageSrc;
  }
  return images;
}

function parseSintraBoardSizeImages(value: unknown): Record<string, string> | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > SINTRA_BOARD_SIZE_NAMES.size) return null;
  const images: Record<string, string> = {};
  for (const [name, rawImageSrc] of entries) {
    const imageSrc = typeof rawImageSrc === 'string' ? rawImageSrc.trim() : '';
    if (!SINTRA_BOARD_SIZE_NAMES.has(name) || !imageSrc || imageSrc.length > 700_000
      || (!isAllowedBundledProductImage(imageSrc) && !isAllowedServiceImage(imageSrc))) return null;
    images[name] = imageSrc;
  }
  return images;
}

function parseCalendarTemplates(value: unknown): CalendarTemplateRecord[] | null {
  if (!Array.isArray(value) || value.length > 10) return null;
  const ids = new Set<string>();
  const names = new Set<string>();
  const templates: CalendarTemplateRecord[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const item = raw as Record<string, unknown>;
    const id = cleanText(item.id);
    const name = cleanText(item.name);
    const imageSrc = typeof item.imageSrc === 'string' ? item.imageSrc.trim() : '';
    const defaultImageSrc = typeof item.defaultImageSrc === 'string' ? item.defaultImageSrc.trim() : undefined;
    if (!/^calendar-[a-z0-9-]{4,80}$/i.test(id) || ids.has(id)
      || name.length < 1 || name.length > 80 || !isSafeText(name) || names.has(name.toLowerCase())
      || imageSrc.length > 700_000 || !imageSrc || !isAllowedServiceImage(imageSrc)
      || (defaultImageSrc !== undefined && (!defaultImageSrc || defaultImageSrc.length > 700_000 || !isAllowedServiceImage(defaultImageSrc)))
      || typeof item.isActive !== 'boolean'
      || (item.pricePhp !== undefined && (typeof item.pricePhp !== 'number' || !Number.isFinite(item.pricePhp) || item.pricePhp < 0 || item.pricePhp > 1_000_000))) return null;
    ids.add(id);
    names.add(name.toLowerCase());
    templates.push({ id, name, imageSrc, isActive: item.isActive, ...(item.pricePhp === undefined ? {} : { pricePhp: item.pricePhp as number }), ...(defaultImageSrc ? { defaultImageSrc } : {}) });
  }
  return templates;
}

function extractCustomerEmail(value: string): string {
  return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(value)?.[0]?.toLowerCase() ?? '';
}

function extractCustomerPhone(value: string): string {
  const digits = value.replace(/[^\d+]/g, '');
  const match = /(?:\+?63)?9\d{9}|09\d{9}/.exec(digits)?.[0];
  if (!match) return '';
  return match.replace(/^\+?63/, '0');
}

function parseOrderFields(value: unknown): ServiceOrderFieldRecord[] | null {
  if (!Array.isArray(value) || value.length > 20) return null;
  const seen = new Set<string>();
  let artworkCount = 0;
  const fields: ServiceOrderFieldRecord[] = [];
  for (const raw of value) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const field = raw as Record<string, unknown>;
    const key = cleanText(field.key);
    const label = cleanText(field.label);
    const kind = cleanText(field.kind) as ServiceOrderFieldRecord['kind'];
    const helperText = cleanText(field.helperText);
    const placeholder = cleanText(field.placeholder);
    const defaultValue = cleanText(field.defaultValue);
    const validation = cleanText(field.validation);
    const min = field.min === undefined ? undefined : Number(field.min);
    const max = field.max === undefined ? undefined : Number(field.max);
    const maxLength = field.maxLength === undefined ? undefined : Number(field.maxLength);
    const maxFileSizeMb = field.maxFileSizeMb === undefined ? undefined : Number(field.maxFileSizeMb);
    const artworkAccept = cleanText(field.artworkAccept);
    let condition: ServiceOrderFieldRecord['condition'] | undefined;
    if (field.condition !== undefined) {
      if (!field.condition || typeof field.condition !== 'object' || Array.isArray(field.condition)) return null;
      const rawCondition = field.condition as Record<string, unknown>;
      const fieldKey = cleanText(rawCondition.fieldKey);
      const conditionValue = cleanText(rawCondition.value);
      if (!/^[a-zA-Z][a-zA-Z0-9_-]{1,59}$/.test(fieldKey) || !conditionValue || conditionValue.length > 80 ||
        (rawCondition.requiredWhenMatched !== undefined && typeof rawCondition.requiredWhenMatched !== 'boolean')) return null;
      condition = { fieldKey, value: conditionValue, ...(rawCondition.requiredWhenMatched === true ? { requiredWhenMatched: true } : {}) };
    }
    const options = Array.isArray(field.options)
      ? field.options.map((option) => cleanText(option)).filter(Boolean)
      : undefined;
    if (
      !/^[a-zA-Z][a-zA-Z0-9_-]{1,59}$/.test(key) || seen.has(key) ||
      label.length < 1 || label.length > 80 || !VALID_ORDER_FIELD_KINDS.has(kind) ||
      helperText.length > 240 || placeholder.length > 160 || defaultValue.length > 160 ||
      typeof field.required !== 'boolean' ||
      (field.requiredWithoutArtwork !== undefined && typeof field.requiredWithoutArtwork !== 'boolean') ||
      (field.min !== undefined && (!Number.isFinite(min) || Math.abs(min!) > 1_000_000)) ||
      (field.max !== undefined && (!Number.isFinite(max) || Math.abs(max!) > 1_000_000)) ||
      ((field.min !== undefined || field.max !== undefined) && kind !== 'number') ||
      (min !== undefined && max !== undefined && min > max) ||
      (field.maxLength !== undefined && (!Number.isInteger(maxLength) || maxLength! < 1 || maxLength! > 500)) ||
      (field.maxLength !== undefined && !['text', 'textarea'].includes(kind)) ||
      (validation !== '' && !VALID_ORDER_FIELD_VALIDATIONS.has(validation)) ||
      (['whole-number', 'positive-whole-number'].includes(validation) && kind !== 'number') ||
      (validation === 'calendar-year' && kind !== 'text' && kind !== 'number') ||
      (validation === 'today-or-future' && kind !== 'date') ||
      (field.artworkAccept !== undefined && !['images', 'documents-and-images'].includes(artworkAccept)) ||
      (field.artworkAccept !== undefined && kind !== 'artwork') ||
      (field.maxFileSizeMb !== undefined && (!Number.isInteger(maxFileSizeMb) || maxFileSizeMb! < 1 || maxFileSizeMb! > 5 || kind !== 'artwork')) ||
      (options && (options.length > 20 || options.some((option) => option.length > 80 || !isSafeText(option)))) ||
      (kind === 'select' && (!options || options.length === 0)) ||
      (kind === 'select' && defaultValue && !options?.includes(defaultValue)) ||
      [label, helperText, placeholder, defaultValue].some((text) => !isSafeText(text))
    ) return null;
    seen.add(key);
    if (kind === 'artwork' && ++artworkCount > 1) return null;
    fields.push({
      key,
      label,
      kind,
      ...(options ? { options } : {}),
      ...(placeholder ? { placeholder } : {}),
      required: field.required,
      ...(field.requiredWithoutArtwork === true ? { requiredWithoutArtwork: true } : {}),
      ...(defaultValue ? { defaultValue } : {}),
      ...(helperText ? { helperText } : {}),
      ...(min !== undefined ? { min } : {}),
      ...(max !== undefined ? { max } : {}),
      ...(maxLength !== undefined ? { maxLength } : {}),
      ...(validation ? { validation: validation as ServiceOrderFieldRecord['validation'] } : {}),
      ...(condition ? { condition } : {}),
      ...(artworkAccept ? { artworkAccept: artworkAccept as ServiceOrderFieldRecord['artworkAccept'] } : {}),
      ...(maxFileSizeMb !== undefined ? { maxFileSizeMb } : {}),
    });
  }
  const fieldsByKey = new Map(fields.map((field, index) => [field.key, { field, index }]));
  for (const { field, index } of fields.map((field, index) => ({ field, index }))) {
    if (!field.condition) continue;
    const parent = fieldsByKey.get(field.condition.fieldKey);
    if (!parent || parent.index >= index || !['select', 'checkbox'].includes(parent.field.kind) || parent.field.condition) return null;
    if (parent.field.kind === 'select' && !parent.field.options?.includes(field.condition.value)) return null;
    if (parent.field.kind === 'checkbox' && !['true', 'false'].includes(field.condition.value)) return null;
  }
  if (fields.some((field) => field.requiredWithoutArtwork && (field.kind === 'artwork' || !fields.some((candidate) => candidate.kind === 'artwork')))) return null;
  return fields;
}

function parseServiceOverride(id: string, input: unknown): ServiceRecord | null {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return null;
  const body = input as Record<string, unknown>;
  const serviceName = cleanText(body.serviceName);
  const description = cleanText(body.description);
  const category = cleanText(body.category);
  const categoryLabel = cleanText(body.categoryLabel);
  const accent = cleanText(body.accent);
  const pastelHex = cleanText(body.pastelHex).toUpperCase();
  const pricePhp = cleanText(body.pricePhp);
  const reservationFeePhp = cleanText(body.reservationFeePhp);
  const imageSrc = cleanText(body.imageSrc);
  const sizeNote = cleanText(body.sizeNote);
  const inquiryGuidance = cleanText(body.inquiryGuidance);
  const orderFields = body.orderFields === undefined ? undefined : parseOrderFields(body.orderFields);
  const calendarTemplates = body.calendarTemplates === undefined ? undefined : parseCalendarTemplates(body.calendarTemplates);
  const engravingItemImages = body.engravingItemImages === undefined ? undefined : parseEngravingItemImages(body.engravingItemImages);
  const sintraBoardSizeImages = body.sintraBoardSizeImages === undefined ? undefined : parseSintraBoardSizeImages(body.sintraBoardSizeImages);
  const imageOptions = body.imageOptions === undefined ? undefined : parseServiceImageOptions(body.imageOptions, id);
  const slug = cleanText(body.slug);
  const code = cleanText(body.code);
  const parseAmount = (value: unknown) => {
    if (value === null || value === undefined || value === '') return null;
    const parsed = Number(value);
    return Number.isFinite(parsed) && parsed >= 0 && parsed <= 1_000_000 ? parsed : Number.NaN;
  };
  const basePricePhp = parseAmount(body.basePricePhp);
  const reservationFeeAmount = parseAmount(body.reservationFeeAmount);
  const safeFields = [serviceName, description, categoryLabel, pricePhp, reservationFeePhp, imageSrc, sizeNote, inquiryGuidance, slug, code];
  const imageAllowed = isAllowedServiceImage(imageSrc);
  const inlineImage = imageSrc.startsWith('data:image/');

  if (
    !isValidId(id) ||
    serviceName.length < 2 || serviceName.length > 100 ||
    description.length > 1000 ||
    !VALID_SERVICE_CATEGORIES.has(category) ||
    categoryLabel.length < 2 || categoryLabel.length > 80 ||
    !VALID_SERVICE_ACCENTS.has(accent) ||
    !/^#[0-9A-F]{6}$/.test(pastelHex) ||
    pricePhp.length > 120 || reservationFeePhp.length > 120 || imageSrc.length > 700_000 || (imageSrc.length > 500 && !inlineImage) ||
    sizeNote.length > 160 || inquiryGuidance.length > 500 ||
    !/^[a-z0-9-]{3,80}$/i.test(slug) || !/^[a-z0-9-]{1,12}$/i.test(code) ||
    Number.isNaN(basePricePhp) || Number.isNaN(reservationFeeAmount) ||
    (body.orderFields !== undefined && orderFields === null) ||
    (body.calendarTemplates !== undefined && (id !== 'a4-calendar' || calendarTemplates === null)) ||
    (body.engravingItemImages !== undefined && (id !== 'laser-engraving' || engravingItemImages === null)) ||
    (body.sintraBoardSizeImages !== undefined && (id !== 'sintra-board' || sintraBoardSizeImages === null)) ||
    (body.imageOptions !== undefined && imageOptions === null) ||
    typeof body.isActive !== 'boolean' || !imageAllowed ||
    safeFields.some((value) => !isSafeText(value))
  ) {
    return null;
  }

  return {
    id,
    slug,
    code,
    serviceName,
    category,
    categoryLabel,
    accent,
    pastelHex,
    pricePhp,
    basePricePhp,
    reservationFeePhp,
    reservationFeeAmount,
    imageSrc,
    sizeNote,
    description,
    inquiryGuidance,
    ...(orderFields !== undefined && orderFields !== null ? { orderFields } : {}),
    ...(calendarTemplates !== undefined && calendarTemplates !== null ? { calendarTemplates } : {}),
    ...(engravingItemImages !== undefined && engravingItemImages !== null ? { engravingItemImages } : {}),
    ...(sintraBoardSizeImages !== undefined && sintraBoardSizeImages !== null ? { sintraBoardSizeImages } : {}),
    ...(imageOptions !== undefined && imageOptions !== null ? { imageOptions } : {}),
    orderFormConfigured: orderFields !== undefined && orderFields !== null,
    isActive: body.isActive,
  };
}

function isInquiryUnreadByAdmin(inq: {
  submittedAt: string;
  adminSeenAt?: string | null;
  archivedToHistory?: boolean;
  responses: Array<{ senderRole: 'admin' | 'customer'; respondedAt: string }>;
}): boolean {
  if (inq.archivedToHistory) return false;
  const lastAdminReply = [...inq.responses].reverse().find((r) => r.senderRole === 'admin');
  const lastCustMsg = [...inq.responses].reverse().find((r) => r.senderRole === 'customer');
  const latestCustMs = new Date(lastCustMsg ? lastCustMsg.respondedAt : inq.submittedAt).getTime();
  if (lastAdminReply && new Date(lastAdminReply.respondedAt).getTime() >= latestCustMs) return false;
  if (inq.adminSeenAt && new Date(inq.adminSeenAt).getTime() >= latestCustMs) return false;
  return true;
}

function manilaDateKey(value: string | Date): string {
  if (typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Manila', year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(date);
  const get = (type: Intl.DateTimeFormatPartTypes) => parts.find((part) => part.type === type)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}`;
}

function shiftDateKey(value: string, days: number): string {
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year!, month! - 1, day! + days));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-${String(date.getUTCDate()).padStart(2, '0')}`;
}

function monthDateKey(year: number, month: number): string {
  const date = new Date(Date.UTC(year, month, 1));
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}-01`;
}

function dateKeyLabel(value: string, options: Intl.DateTimeFormatOptions): string {
  const [year, month, day] = value.split('-').map(Number);
  return new Intl.DateTimeFormat('en-US', { ...options, timeZone: 'UTC' })
    .format(new Date(Date.UTC(year!, month! - 1, day!)));
}

function buildChartSeries(orders: OrderTransactionRecord[]) {
  const today = manilaDateKey(new Date());
  const [year, month] = today.split('-').map(Number);
  const resolvedDates = orders
    .filter((order) => order.status === 'Completed' || order.status === 'Cancelled')
    .map((order) => manilaDateKey(order.statusUpdatedAt));
  const completedDates = orders
    .filter((order) => order.status === 'Completed')
    .map((order) => manilaDateKey(order.completedAt ?? order.statusUpdatedAt));
  const incomingDates = orders.map((order) => manilaDateKey(order.orderDate));
  const recordedRevenue = orders
    .filter((order) => typeof order.paidAmount === 'number' && Number.isFinite(order.paidAmount) && order.paidAmount > 0)
    .map((order) => ({ date: manilaDateKey(order.orderDate), amount: order.paidAmount! }));
  const countInRange = (dates: string[], start: string, end: string) =>
    dates.filter((date) => date && date >= start && date < end).length;
  const revenueInRange = (start: string, end: string) => recordedRevenue
    .filter(({ date }) => date && date >= start && date < end)
    .reduce((sum, item) => sum + item.amount, 0);

  const daily: Array<{ label: string; incoming: number; resolved: number; completed: number; revenue: number }> = [];
  for (let offset = 6; offset >= 0; offset -= 1) {
    const start = shiftDateKey(today, -offset);
    const end = shiftDateKey(start, 1);
    daily.push({
      label: dateKeyLabel(start, { month: 'short', day: 'numeric' }),
      incoming: countInRange(incomingDates, start, end),
      resolved: countInRange(resolvedDates, start, end),
      completed: countInRange(completedDates, start, end),
      revenue: revenueInRange(start, end),
    });
  }

  const weekly: Array<{ label: string; incoming: number; resolved: number; completed: number; revenue: number }> = [];
  const todayEnd = shiftDateKey(today, 1);
  for (let offset = 3; offset >= 0; offset -= 1) {
    const end = shiftDateKey(todayEnd, -offset * 7);
    const start = shiftDateKey(end, -7);
    weekly.push({
      label: `Week ${4 - offset}`,
      incoming: countInRange(incomingDates, start, end),
      resolved: countInRange(resolvedDates, start, end),
      completed: countInRange(completedDates, start, end),
      revenue: revenueInRange(start, end),
    });
  }

  const monthly: Array<{ label: string; incoming: number; resolved: number; completed: number; revenue: number }> = [];
  for (let offset = 5; offset >= 0; offset -= 1) {
    const start = monthDateKey(year!, month! - 1 - offset);
    const end = monthDateKey(year!, month! - offset);
    monthly.push({
      label: dateKeyLabel(start, { month: 'short' }),
      incoming: countInRange(incomingDates, start, end),
      resolved: countInRange(resolvedDates, start, end),
      completed: countInRange(completedDates, start, end),
      revenue: revenueInRange(start, end),
    });
  }

  return { daily, weekly, monthly };
}

interface AggregatedCustomerRecord {
  client: Omit<CustomerRecord, 'orderStatus'> & {
    orderStatus: ClientOrderStatus | 'In Progress' | 'Completed' | 'Rejected';
    inquiryCount: number;
    completedOrderCount: number;
    latestCompletedAt?: string;
    serviceId?: string;
    referenceCode: string;
    sourceType: 'online' | 'walk-in' | 'historical';
    sourceTypes: OrderTransactionRecord['source'][];
  };
  orders: OrderTransactionRecord[];
  customerKey: string;
}

function normalizedOrderPhone(value: string): string {
  const phone = extractCustomerPhone(value);
  return phone ? phone.replace(/\D/g, '') : '';
}

function isCompletedTransaction(order: OrderTransactionRecord): boolean {
  return order.status === 'Completed' || String(order.status) === 'Done';
}

function aggregateOrderCustomers(
  orders: OrderTransactionRecord[],
  profiles: CustomerRecord[],
): AggregatedCustomerRecord[] {
  // A normalized transaction may be exposed through more than one joined
  // source during migrations. Keep one copy per stable transaction identity.
  const uniqueOrders = [...new Map(orders.map((order) => [`${order.source}:${order.id}`, order])).values()];
  const indexProfiles = (identity: (client: CustomerRecord) => string) => {
    const identities = new Map<string, string | null>();
    for (const client of profiles) {
      const value = identity(client);
      if (!value) continue;
      identities.set(value, identities.has(value) ? null : client.id);
    }
    return identities;
  };
  const profileByEmail = indexProfiles((client) => extractCustomerEmail(client.contactInfo));
  const profileByPhone = indexProfiles((client) => normalizedOrderPhone(client.contactInfo));
  const profilesById = new Map(profiles.map((client) => [client.id, client]));

  const getCustomerKey = (order: OrderTransactionRecord) => {
    if (order.customerId) return `customer:${order.customerId}`;
    const email = extractCustomerEmail(order.customerEmail ?? '') || extractCustomerEmail(order.contactInfo);
    const phone = normalizedOrderPhone(order.contactInfo);
    const emailProfileId = email ? profileByEmail.get(email) : null;
    if (emailProfileId) return `customer:${emailProfileId}`;
    const phoneProfileId = phone ? profileByPhone.get(phone) : null;
    const phoneProfile = phoneProfileId ? profilesById.get(phoneProfileId) : null;
    const profileEmail = phoneProfile ? extractCustomerEmail(phoneProfile.contactInfo) : '';
    if (phoneProfileId && (!email || !profileEmail || email === profileEmail)) return `customer:${phoneProfileId}`;
    if (email) return `email:${email}`;
    if (order.customerKey) return order.customerKey;
    if (phone) return `phone:${phone}`;
    return `${order.source}:${order.id}`;
  };

  // Keep phone-based linking conservative when an order has no account/email.
  // Names are never used as customer identity keys.
  const orderIdentityKeys = new Map(uniqueOrders.map((order) => [order.id, getCustomerKey(order)]));
  const keysByEmail = new Map<string, Set<string>>();
  const addEmailIdentity = (value: string, key: string) => {
    const email = extractCustomerEmail(value);
    if (!email) return;
    const keys = keysByEmail.get(email) ?? new Set<string>();
    keys.add(key);
    keysByEmail.set(email, keys);
  };
  // Email is a normalized identity across account-linked orders, duplicate
  // customer profile rows, and guest orders. Union those aliases so name
  // spelling/capitalization changes cannot create a second customer row.
  for (const profile of profiles) {
    addEmailIdentity(profile.contactInfo, `customer:${profile.id}`);
  }
  for (const order of uniqueOrders) {
    const identity = orderIdentityKeys.get(order.id)!;
    addEmailIdentity(order.customerEmail ?? '', identity);
    addEmailIdentity(order.contactInfo, identity);
  }
  const keysByPhone = new Map<string, Set<string>>();
  for (const order of uniqueOrders) {
    const phone = normalizedOrderPhone(order.contactInfo);
    if (!phone) continue;
    const keys = keysByPhone.get(phone) ?? new Set<string>();
    keys.add(orderIdentityKeys.get(order.id)!);
    keysByPhone.set(phone, keys);
  }
  const parent = new Map<string, string>();
  const find = (key: string): string => {
    const current = parent.get(key);
    if (!current) {
      parent.set(key, key);
      return key;
    }
    if (current === key) return key;
    const root = find(current);
    parent.set(key, root);
    return root;
  };
  const union = (keys: string[]) => {
    const root = find(keys[0]!);
    for (const key of keys.slice(1)) parent.set(find(key), root);
  };
  for (const keys of keysByEmail.values()) {
    if (keys.size > 1) union([...keys]);
  }
  for (const keys of keysByPhone.values()) {
    if (keys.size < 2) continue;
    const values = [...keys];
    const customerIds = values.filter((key) => key.startsWith('customer:'));
    const emails = values.filter((key) => key.startsWith('email:'));
    if (customerIds.length > 1 || emails.length > 1) continue;
    if (customerIds.length === 1 && emails.length === 1) {
      const profile = profilesById.get(customerIds[0]!.slice('customer:'.length));
      const profileEmail = profile ? extractCustomerEmail(profile.contactInfo) : '';
      if (!profileEmail || profileEmail !== emails[0]!.slice('email:'.length)) continue;
    }
    union(values);
  }
  const canonicalIdentityByRoot = new Map<string, string>();
  for (const key of parent.keys()) {
    const root = find(key);
    const current = canonicalIdentityByRoot.get(root);
    const priority = (value: string) => value.startsWith('customer:') ? 0 : value.startsWith('email:') ? 1 : value.startsWith('phone:') ? 3 : 2;
    if (!current || priority(key) < priority(current) || (priority(key) === priority(current) && key < current)) {
      canonicalIdentityByRoot.set(root, key);
    }
  }
  const resolvedCustomerKey = (order: OrderTransactionRecord): string => {
    const baseKey = orderIdentityKeys.get(order.id)!;
    if (!parent.has(baseKey)) return baseKey;
    return canonicalIdentityByRoot.get(find(baseKey)) ?? baseKey;
  };

  const groups = new Map<string, OrderTransactionRecord[]>();
  for (const order of uniqueOrders) {
    const key = resolvedCustomerKey(order);
    const group = groups.get(key) ?? [];
    group.push({ ...order, customerKey: key });
    groups.set(key, group);
  }

  return [...groups.entries()].map(([customerKey, customerOrders]) => {
    customerOrders.sort((first, second) =>
      new Date(second.orderDate).getTime() - new Date(first.orderDate).getTime() ||
      new Date(second.createdAt).getTime() - new Date(first.createdAt).getTime(),
    );
    const newest = customerOrders[0]!;
    const oldest = customerOrders[customerOrders.length - 1]!;
    const profileId = customerKey.startsWith('customer:') ? customerKey.slice('customer:'.length) : '';
    const profile = profilesById.get(profileId);
    const completedOrders = customerOrders.filter(isCompletedTransaction);
    const sourceTypes = [...new Set(customerOrders.map((order) => order.source))];
    const sourceType = sourceTypes.some((source) => source === 'online' || source === 'legacy')
      ? 'online'
      : sourceTypes.every((source) => source === 'walk-in') ? 'walk-in' : 'historical';
    const clientId = profile?.id ?? `record:${encodeURIComponent(customerKey)}`;
    const latestCompletedAt = completedOrders
      .map((order) => order.completedAt ?? order.statusUpdatedAt)
      .sort((first, second) => new Date(second).getTime() - new Date(first).getTime())[0];
    const newestStatus = String(newest.status);
    const orderStatus: ClientOrderStatus | 'In Progress' | 'Completed' | 'Rejected' = isCompletedTransaction(newest)
      ? 'Done'
      : newestStatus === 'Cancelled' ? 'Cancelled'
        : newestStatus === 'In Progress' ? 'In Progress'
          : newestStatus === 'Rejected' ? 'Rejected' : 'Pending';
    return {
      customerKey,
      orders: customerOrders,
      client: {
        id: clientId,
        fullName: profile?.fullName ?? newest.customerName,
        contactInfo: profile?.contactInfo ?? newest.contactInfo ?? '',
        notes: profile?.notes ?? '',
        orderItem: newest.orderItem,
        ...(newest.serviceId ? { serviceId: newest.serviceId } : {}),
        quantity: newest.quantity,
        totalPrice: newest.totalAmount ?? undefined,
        orderDate: newest.orderDate,
        orderStatus,
        statusUpdatedAt: newest.statusUpdatedAt,
        createdAt: profile?.createdAt ?? oldest.createdAt,
        updatedAt: profile?.updatedAt ?? newest.statusUpdatedAt,
        inquiryCount: customerOrders.filter((order) => order.source === 'online').length,
        completedOrderCount: completedOrders.length,
        ...(latestCompletedAt ? { latestCompletedAt } : {}),
        referenceCode: newest.referenceCode,
        sourceType,
        sourceTypes,
      },
    };
  });
}

function normalizeAggregateCustomerId(id: string): string {
  if (!id.startsWith('record:')) return id;
  const customerKey = id.slice('record:'.length);
  try {
    // The customer key is URI-encoded when returned to the admin UI, then the
    // whole ID is URI-encoded again when used as a route parameter. Proxies can
    // decode either one or both layers, so normalize the key before matching.
    return `record:${encodeURIComponent(decodeURIComponent(customerKey))}`;
  } catch {
    return id;
  }
}

export function createAdminOpsRouter(store: BackendStore): Router {
  const router = Router();
  router.use(requireAdminSession(store, { minStage: 'mfa_verified' }));

  router.get(
    '/shop-hours',
    requireAdminSession(store, { minStage: 'mfa_verified', allowedRoles: ['owner'] }),
    async (_req, res) => {
      const shopHours = await store.getShopHours();
      res.setHeader('Cache-Control', 'no-store');
      res.json(shopHours);
    },
  );

  router.put('/shop-hours', requireAdminSession(store, { minStage: 'mfa_verified', allowedRoles: ['owner'] }), async (req: AuthenticatedAdminRequest, res) => {
    const parsed = parseShopHoursSchedule(req.body?.schedule);
    if (!parsed.schedule) {
      res.status(400).json({ error: parsed.error ?? 'Shop hours are invalid.' });
      return;
    }
    try {
      const shopHours = await store.saveShopHours(parsed.schedule, req.admin!.id);
      try {
        await store.appendActivityLog({
          actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
          category: 'settings', action: 'SHOP_HOURS_UPDATED', description: 'Updated the weekly shop hours.',
          targetType: 'shop_hours', targetId: '1', metadata: { timezone: 'Asia/Manila' },
        });
      } catch (error) {
        logServerWarningDiagnostic('Shop hours saved but activity logging failed', req, res, error);
      }
      res.setHeader('Cache-Control', 'no-store');
      res.json(shopHours);
    } catch (error) {
      logServerDiagnostic('Shop hours could not be saved', req, res, error);
      res.status(500).json({ error: 'Unable to save shop hours. Please retry.', requestId: requestIdFor(res) });
    }
  });

  router.get(
    '/services',
    requireAdminSession(store, { minStage: 'mfa_verified', allowedRoles: ['owner'] }),
    async (_req, res) => {
      const [overrides, services] = await Promise.all([store.getServiceOverrides(), store.getServices()]);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ overrides, services });
    },
  );

  router.get(
    '/blog-photos',
    async (_req, res) => {
      const photos = await store.listBlogPhotos();
      res.json({ photos });
    },
  );

  router.get('/blog-posts', async (_req, res) => {
    const overrides = await store.listBlogPostOverrides();
    res.json({ overrides });
  });

  router.post('/blog-posts', async (req: AuthenticatedAdminRequest, res) => {
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body as Record<string, unknown>
      : {};
    const title = cleanText(body.title);
    const category = cleanText(body.category);
    const readTime = cleanText(body.readTime);
    const summary = cleanText(body.summary);
    const serviceId = cleanText(body.serviceId);
    const photoAlt = cleanText(body.photoAlt);
    const photoCaption = cleanText(body.photoCaption);
    const imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
    const rawPoints = Array.isArray(body.points) ? body.points : [];
    const points = rawPoints.map((point) => cleanText(point));

    if (!title || title.length > 120 || !isSafeText(title)) {
      res.status(400).json({ error: 'Enter a blog post title up to 120 characters.' });
      return;
    }
    if (!VALID_BLOG_CATEGORIES.has(category)) {
      res.status(400).json({ error: 'Choose Design, Printing, or Keepsakes for the post category.' });
      return;
    }
    if (!/^\d{1,2} minutes?$/.test(readTime)) {
      res.status(400).json({ error: 'Reading time must use a format such as “4 minutes”.' });
      return;
    }
    if (summary.length > 500 || !isSafeText(summary)) {
      res.status(400).json({ error: 'Post summary must be 500 characters or less.' });
      return;
    }
    if (photoAlt.length > 300 || photoCaption.length > 200 || !isSafeText(photoAlt) || !isSafeText(photoCaption)) {
      res.status(400).json({ error: 'Image caption must be 200 characters or less and alt text 300 characters or less.' });
      return;
    }
    if (!isValidId(serviceId) || !(await store.getServices()).some((service) => service.id === serviceId)) {
      res.status(400).json({ error: 'Choose a valid service for this blog post.' });
      return;
    }
    if (!Array.isArray(body.points) || points.length < 1 || points.length > 12 || points.some((point) => !point || point.length > 400 || !isSafeText(point))) {
      res.status(400).json({ error: 'Add between 1 and 12 article details, each 400 characters or less.' });
      return;
    }
    if (body.imageDataUrl !== undefined && typeof body.imageDataUrl !== 'string') {
      res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image.' });
      return;
    }
    if (imageDataUrl && (imageDataUrl.length > 700_000 || !imageDataUrl.startsWith('data:image/') || !isAllowedServiceImage(imageDataUrl))) {
      res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image up to 450 KB after optimization.' });
      return;
    }

    const postId = randomUUID();
    let uploadedImageUrl = '';
    try {
      const imageUrl = imageDataUrl ? await store.savePublicImage('blog-posts', imageDataUrl) : null;
      uploadedImageUrl = imageUrl ?? '';
      const post: BlogPostOverrideRecord = {
        postId,
        title,
        category,
        readTime,
        summary,
        imageUrl,
        photoAlt: photoAlt || null,
        photoCaption: photoCaption || null,
        imageHidden: false,
        isCustom: true,
        serviceId,
        points,
        deleted: false,
        updatedAt: new Date().toISOString(),
      };
      const saved = await store.saveBlogPostOverride(post);
      try {
        await store.appendActivityLog({
          actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
          category: 'blog', action: 'BLOG_POST_CREATED', description: 'Created a Blog post.',
          targetType: 'blog_post', targetId: saved.postId, metadata: {},
        });
      } catch (error) {
        logServerWarningDiagnostic('Blog post created but activity logging failed', req, res, error);
      }
      res.status(201).json({ override: saved });
    } catch (error) {
      if (uploadedImageUrl) {
        try { await store.deletePublicImage(uploadedImageUrl); } catch { /* Keep the original create error. */ }
      }
      logServerDiagnostic('Blog post creation failed', req, res, error);
      res.status(500).json({ error: 'Unable to create this blog post. Please try again.', requestId: requestIdFor(res) });
    }
  });

  router.patch('/blog-posts/:id', async (req: AuthenticatedAdminRequest, res) => {
    const rawId = req.params.id;
    const postId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
    const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
      ? req.body as Record<string, unknown>
      : {};
    if (!isValidId(postId)) {
      res.status(400).json({ error: 'Blog post ID is invalid.' });
      return;
    }

    const textFields = [
      ['title', 120, false],
      ['category', 24, false],
      ['readTime', 40, false],
      ['summary', 500, true],
      ['photoAlt', 300, true],
      ['photoCaption', 200, true],
    ] as const;
    for (const [key, maxLength, allowEmpty] of textFields) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      const value = cleanText(body[key]);
      if ((!allowEmpty && value.length < 1) || value.length > maxLength || !isSafeText(value)) {
        res.status(400).json({ error: `Enter valid ${key === 'photoAlt' ? 'image alt text' : key} (up to ${maxLength} characters).` });
        return;
      }
    }
    if (Object.prototype.hasOwnProperty.call(body, 'category')
      && !new Set(['Design', 'Printing', 'Keepsakes']).has(cleanText(body.category))) {
      res.status(400).json({ error: 'Choose Design, Printing, or Keepsakes for the post category.' });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'readTime') && !/^\d{1,2} minutes?$/.test(cleanText(body.readTime))) {
      res.status(400).json({ error: 'Reading time must use a format such as “4 minutes”.' });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'deleted') && typeof body.deleted !== 'boolean') {
      res.status(400).json({ error: 'Choose whether the blog post is visible.' });
      return;
    }
    if (Object.prototype.hasOwnProperty.call(body, 'imageHidden') && typeof body.imageHidden !== 'boolean') {
      res.status(400).json({ error: 'Choose whether the post image is visible.' });
      return;
    }

    const imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
    const resetImage = body.resetImage === true;
    if (body.imageDataUrl !== undefined && typeof body.imageDataUrl !== 'string') {
      res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image.' });
      return;
    }
    if (body.resetImage !== undefined && typeof body.resetImage !== 'boolean') {
      res.status(400).json({ error: 'Choose a valid image action.' });
      return;
    }
    if (imageDataUrl && (resetImage || imageDataUrl.length > 700_000 || !imageDataUrl.startsWith('data:image/') || !isAllowedServiceImage(imageDataUrl))) {
      res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image up to 450 KB after optimization.' });
      return;
    }

    const overrides = await store.listBlogPostOverrides();
    const previous = overrides.find((item) => item.postId === postId);
    const next: BlogPostOverrideRecord = {
      postId,
      title: previous?.title ?? null,
      category: previous?.category ?? null,
      readTime: previous?.readTime ?? null,
      summary: previous?.summary ?? null,
      imageUrl: previous?.imageUrl ?? null,
      photoAlt: previous?.photoAlt ?? null,
      photoCaption: previous?.photoCaption ?? null,
      imageHidden: previous?.imageHidden ?? false,
      isCustom: previous?.isCustom ?? false,
      serviceId: previous?.serviceId ?? null,
      points: previous?.points ?? [],
      deleted: previous?.deleted ?? false,
      updatedAt: new Date().toISOString(),
    };
    for (const [key] of textFields) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) continue;
      const value = cleanText(body[key]);
      (next as unknown as Record<string, unknown>)[key] = value || null;
    }
    if (typeof body.deleted === 'boolean') next.deleted = body.deleted;
    if (typeof body.imageHidden === 'boolean') next.imageHidden = body.imageHidden;

    if (Object.prototype.hasOwnProperty.call(body, 'serviceId') || Object.prototype.hasOwnProperty.call(body, 'points')) {
      if (!next.isCustom) {
        res.status(400).json({ error: 'Service and article details can only be changed on custom blog posts.' });
        return;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'serviceId')) {
        const serviceId = cleanText(body.serviceId);
        if (!isValidId(serviceId) || !(await store.getServices()).some((service) => service.id === serviceId)) {
          res.status(400).json({ error: 'Choose a valid service for this blog post.' });
          return;
        }
        next.serviceId = serviceId;
      }
      if (Object.prototype.hasOwnProperty.call(body, 'points')) {
        const rawPoints = Array.isArray(body.points) ? body.points : [];
        const points = rawPoints.map((point) => cleanText(point));
        if (points.length < 1 || points.length > 12 || points.some((point) => !point || point.length > 400 || !isSafeText(point))) {
          res.status(400).json({ error: 'Add between 1 and 12 article details, each 400 characters or less.' });
          return;
        }
        next.points = points;
      }
    }

    let uploadedImageUrl = '';
    try {
      if (imageDataUrl) {
        uploadedImageUrl = await store.savePublicImage('blog-posts', imageDataUrl);
        next.imageUrl = uploadedImageUrl;
        next.imageHidden = false;
      } else if (resetImage) {
        next.imageUrl = null;
        if (!Object.prototype.hasOwnProperty.call(body, 'imageHidden')) next.imageHidden = false;
      }
      const saved = await store.saveBlogPostOverride(next);
      if (previous?.imageUrl && previous.imageUrl !== saved.imageUrl) {
        try { await store.deletePublicImage(previous.imageUrl); } catch (error) {
          logServerWarningDiagnostic('Blog post updated but old image cleanup failed', req, res, error);
        }
      }
      try {
        await store.appendActivityLog({
          actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
          category: 'blog', action: saved.deleted ? 'BLOG_POST_REMOVED' : 'BLOG_POST_UPDATED',
          description: saved.deleted ? 'Removed a Blog post.' : 'Updated a Blog post.',
          targetType: 'blog_post', targetId: saved.postId, metadata: {},
        });
      } catch (error) {
        logServerWarningDiagnostic('Blog post saved but activity logging failed', req, res, error);
      }
      res.json({ override: saved });
    } catch (error) {
      if (uploadedImageUrl) {
        try { await store.deletePublicImage(uploadedImageUrl); } catch { /* Retain the original save error. */ }
      }
      logServerDiagnostic('Blog post update failed', req, res, error);
      res.status(500).json({ error: 'Unable to save blog post changes. Please try again.', requestId: requestIdFor(res) });
    }
  });

  router.post(
    '/blog-photos',
    async (req: AuthenticatedAdminRequest, res) => {
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body as Record<string, unknown>
        : {};
      const imageDataUrl = typeof body.imageDataUrl === 'string' ? body.imageDataUrl.trim() : '';
      const caption = cleanText(body.caption);
      const altText = cleanText(body.altText);
      if (!imageDataUrl.startsWith('data:image/') || imageDataUrl.length > 700_000 || !isAllowedServiceImage(imageDataUrl)) {
        res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP image up to 450 KB after optimization.' });
        return;
      }
      if (caption.length > 200 || altText.length > 300 || !isSafeText(caption) || !isSafeText(altText)) {
        res.status(400).json({ error: 'Caption must be 200 characters or less and alt text 300 characters or less.' });
        return;
      }

      let imageUrl: string;
      try {
        imageUrl = await store.savePublicImage('blog', imageDataUrl);
      } catch (error) {
        logServerDiagnostic('Blog photo upload failed', req, res, error);
        res.status(502).json({ error: 'The image could not be uploaded. Check your connection and try again.', requestId: requestIdFor(res) });
        return;
      }
      try {
        const photo = await store.createBlogPhoto({ imageUrl, caption, altText, published: true });
        try {
          await store.appendActivityLog({
            actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
            category: 'blog', action: 'BLOG_PHOTO_PUBLISHED', description: 'Published a photo on the Blog page.',
            targetType: 'blog_photo', targetId: photo.id, metadata: { caption },
          });
        } catch (error) {
          logServerWarningDiagnostic('Blog photo published but activity logging failed', req, res, error);
        }
        res.status(201).json({ photo });
      } catch (error) {
        try { await store.deletePublicImage(imageUrl); } catch { /* Keep the original save error actionable. */ }
        logServerDiagnostic('Blog photo publish failed', req, res, error);
        res.status(500).json({ error: 'Unable to publish this photo. Please try again.', requestId: requestIdFor(res) });
      }
    },
  );

  router.patch(
    '/blog-photos/:id',
    async (req: AuthenticatedAdminRequest, res) => {
      const rawId = req.params.id;
      const id = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
      const body = req.body && typeof req.body === 'object' && !Array.isArray(req.body)
        ? req.body as Record<string, unknown>
        : {};
      if (!isValidId(id) || typeof body.published !== 'boolean') {
        res.status(400).json({ error: 'Choose a valid photo and publication status.' });
        return;
      }
      const photo = await store.setBlogPhotoPublished(id, body.published);
      if (!photo) {
        res.status(404).json({ error: 'This blog photo could not be found.' });
        return;
      }
      try {
        await store.appendActivityLog({
          actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
          category: 'blog', action: photo.published ? 'BLOG_PHOTO_PUBLISHED' : 'BLOG_PHOTO_UNPUBLISHED',
          description: `${photo.published ? 'Published' : 'Unpublished'} a Blog page photo.`,
          targetType: 'blog_photo', targetId: photo.id, metadata: {},
        });
      } catch (error) {
        logServerWarningDiagnostic('Blog photo updated but activity logging failed', req, res, error);
      }
      res.json({ photo });
    },
  );

  router.delete(
    '/blog-photos/:id',
    async (req: AuthenticatedAdminRequest, res) => {
      const rawId = req.params.id;
      const id = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
      if (!isValidId(id)) {
        res.status(400).json({ error: 'Photo ID is invalid.' });
        return;
      }
      const photo = await store.deleteBlogPhoto(id);
      if (!photo) {
        res.status(404).json({ error: 'This blog photo could not be found.' });
        return;
      }
      try {
        await store.deletePublicImage(photo.imageUrl);
      } catch (error) {
        logServerWarningDiagnostic('Blog photo removed but image cleanup failed', req, res, error);
      }
      try {
        await store.appendActivityLog({
          actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
          category: 'blog', action: 'BLOG_PHOTO_REMOVED', description: 'Removed a photo from the Blog page.',
          targetType: 'blog_photo', targetId: photo.id, metadata: {},
        });
      } catch (error) {
        logServerWarningDiagnostic('Blog photo removed but activity logging failed', req, res, error);
      }
      res.json({ ok: true });
    },
  );

  router.patch(
    '/services/:id',
    requireAdminSession(store, { minStage: 'mfa_verified', allowedRoles: ['owner'] }),
    async (req: AuthenticatedAdminRequest, res) => {
      const rawId = req.params.id;
      const serviceId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
      const requestBody = req.body as Record<string, unknown> | undefined;
      const service = parseServiceOverride(serviceId, requestBody);
      if (!service) {
        if (requestBody?.imageOptions !== undefined && parseServiceImageOptions(requestBody.imageOptions, serviceId) === null) {
          res.status(400).json({ error: 'Image options were not saved. Each option needs a unique label, a JPG, PNG, or WebP image, and a price from ₱0 to ₱1,000,000.' });
          return;
        }
        if (requestBody?.calendarTemplates !== undefined && parseCalendarTemplates(requestBody.calendarTemplates) === null) {
          res.status(400).json({ error: 'Calendar templates were not saved. Use unique names, valid images, and prices from ₱0 to ₱1,000,000.' });
          return;
        }
        res.status(400).json({ error: 'Service settings are invalid. Check the fields and try again.' });
        return;
      }

      const previousService = (await store.getServiceOverrides()).find((item) => item.id === service.id);
      const newlyUploadedImages: string[] = [];
      let serviceToSave = service;
      try {
        if (service.imageSrc?.startsWith('data:image/')) {
          const imageUrl = await store.savePublicImage(service.id, service.imageSrc);
          serviceToSave = { ...serviceToSave, imageSrc: imageUrl };
          newlyUploadedImages.push(imageUrl);
        }
        if (service.calendarTemplates) {
          const templates: CalendarTemplateRecord[] = [];
          for (const template of service.calendarTemplates) {
            const imageSrc = template.imageSrc.startsWith('data:image/')
              ? await store.savePublicImage(`${service.id}-templates`, template.imageSrc)
              : template.imageSrc;
            if (imageSrc !== template.imageSrc) newlyUploadedImages.push(imageSrc);
            const defaultImageSrc = template.defaultImageSrc === template.imageSrc
              ? imageSrc
              : template.defaultImageSrc?.startsWith('data:image/')
                ? await store.savePublicImage(`${service.id}-template-defaults`, template.defaultImageSrc).then((savedImage) => {
                    if (savedImage !== template.defaultImageSrc) newlyUploadedImages.push(savedImage);
                    return savedImage;
                  })
                : template.defaultImageSrc;
            templates.push({ ...template, imageSrc, ...(defaultImageSrc ? { defaultImageSrc } : {}) });
          }
          serviceToSave = { ...serviceToSave, calendarTemplates: templates };
        }
        if (service.imageOptions) {
          const imageOptions: NonNullable<ServiceRecord['imageOptions']> = [];
          for (const option of service.imageOptions) {
            const imageSrc = option.imageSrc.startsWith('data:image/')
              ? await store.savePublicImage(`${service.id}-options`, option.imageSrc)
              : option.imageSrc;
            if (imageSrc !== option.imageSrc) newlyUploadedImages.push(imageSrc);
            const defaultImageSrc = option.defaultImageSrc === option.imageSrc
              ? imageSrc
              : option.defaultImageSrc?.startsWith('data:image/')
                ? await store.savePublicImage(`${service.id}-option-defaults`, option.defaultImageSrc).then((savedImage) => {
                    if (savedImage !== option.defaultImageSrc) newlyUploadedImages.push(savedImage);
                    return savedImage;
                  })
                : option.defaultImageSrc;
            imageOptions.push({ ...option, imageSrc, ...(defaultImageSrc ? { defaultImageSrc } : {}) });
          }
          serviceToSave = { ...serviceToSave, imageOptions };
        }
        if (service.engravingItemImages) {
          const images: Record<string, string> = {};
          for (const [itemName, imageSrc] of Object.entries(service.engravingItemImages)) {
            const imageUrl = imageSrc.startsWith('data:image/')
              ? await store.savePublicImage('laser-engraving-items', imageSrc)
              : imageSrc;
            if (imageUrl !== imageSrc) newlyUploadedImages.push(imageUrl);
            images[itemName] = imageUrl;
          }
          serviceToSave = { ...serviceToSave, engravingItemImages: images };
        }
        if (service.sintraBoardSizeImages) {
          const images: Record<string, string> = {};
          for (const [boardSize, imageSrc] of Object.entries(service.sintraBoardSizeImages)) {
            const imageUrl = imageSrc.startsWith('data:image/')
              ? await store.savePublicImage('sintra-board-sizes', imageSrc)
              : imageSrc;
            if (imageUrl !== imageSrc) newlyUploadedImages.push(imageUrl);
            images[boardSize] = imageUrl;
          }
          serviceToSave = { ...serviceToSave, sintraBoardSizeImages: images };
        }
      } catch (error) {
        await Promise.allSettled(newlyUploadedImages.map((imageUrl) => store.deletePublicImage(imageUrl)));
        logServerDiagnostic('Service image upload failed', req, res, error);
        res.status(502).json({
          error: 'The image could not be uploaded. Check your connection and try again.',
          requestId: requestIdFor(res),
        });
        return;
      }

      try {
        await store.saveServiceOverride(serviceToSave);
      } catch (error) {
        await Promise.allSettled(newlyUploadedImages.map((imageUrl) => store.deletePublicImage(imageUrl)));
        throw error;
      }

      const retainedTemplateImages = new Set((serviceToSave.calendarTemplates ?? []).flatMap((template) => [template.imageSrc, ...(template.defaultImageSrc ? [template.defaultImageSrc] : [])]));
      for (const oldTemplate of previousService?.calendarTemplates ?? []) {
        for (const oldImage of [oldTemplate.imageSrc, ...(oldTemplate.defaultImageSrc ? [oldTemplate.defaultImageSrc] : [])]) {
          if (!retainedTemplateImages.has(oldImage)) {
            try {
              await store.deletePublicImage(oldImage);
            } catch (error) {
              logServerWarningDiagnostic('Calendar template saved but old image cleanup failed', req, res, error);
            }
          }
        }
      }
      const retainedOptionImages = new Set((serviceToSave.imageOptions ?? []).flatMap((option) => [option.imageSrc, ...(option.defaultImageSrc ? [option.defaultImageSrc] : [])]));
      for (const oldOption of previousService?.imageOptions ?? []) {
        for (const oldImage of [oldOption.imageSrc, ...(oldOption.defaultImageSrc ? [oldOption.defaultImageSrc] : [])]) {
          if (!retainedOptionImages.has(oldImage)) {
            try {
              await store.deletePublicImage(oldImage);
            } catch (error) {
              logServerWarningDiagnostic('Service option saved but old image cleanup failed', req, res, error);
            }
          }
        }
      }
      const retainedEngravingImages = new Set(Object.values(serviceToSave.engravingItemImages ?? {}));
      for (const oldImage of Object.values(previousService?.engravingItemImages ?? {})) {
        if (!retainedEngravingImages.has(oldImage)) {
          try {
            await store.deletePublicImage(oldImage);
          } catch (error) {
            logServerWarningDiagnostic('Engraving image replaced but old image cleanup failed', req, res, error);
          }
        }
      }
      const retainedSintraImages = new Set(Object.values(serviceToSave.sintraBoardSizeImages ?? {}));
      for (const oldImage of Object.values(previousService?.sintraBoardSizeImages ?? {})) {
        if (!retainedSintraImages.has(oldImage)) {
          try {
            await store.deletePublicImage(oldImage);
          } catch (error) {
            logServerWarningDiagnostic('Sintra image replaced but old image cleanup failed', req, res, error);
          }
        }
      }
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'services',
        action: 'SERVICE_SETTINGS_UPDATED',
        description: `Updated service settings for ${serviceToSave.serviceName}.`,
        targetType: 'service',
        targetId: serviceToSave.id,
        metadata: { isActive: serviceToSave.isActive, pricePhp: serviceToSave.pricePhp },
      });
      res.json({ service: serviceToSave });
    },
  );

  router.delete(
    '/services/:id',
    requireAdminSession(store, { minStage: 'mfa_verified', allowedRoles: ['owner'] }),
    async (req: AuthenticatedAdminRequest, res) => {
      const rawId = req.params.id;
      const serviceId = Array.isArray(rawId) ? (rawId[0] ?? '') : (rawId ?? '');
      if (!isValidId(serviceId)) {
        res.status(400).json({ error: 'Service ID is invalid.' });
        return;
      }

      const overrides = await store.getServiceOverrides();
      const service = overrides.find((item) => item.id === serviceId)
        ?? (await store.getServices()).find((item) => item.id === serviceId);
      if (!service) {
        res.status(404).json({ error: 'Service was not found.' });
        return;
      }

      const deletedService: ServiceRecord = { ...service, isActive: false, isDeleted: true };
      await store.saveServiceOverride(deletedService);
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'services',
        action: 'SERVICE_DELETED',
        description: `Removed ${service.serviceName} from the customer service catalog.`,
        targetType: 'service',
        targetId: service.id,
        metadata: { isActive: false, isDeleted: true },
      });
      res.json({ service: deletedService });
    },
  );

  // Dashboard Summary + Real-Data Charts
  router.get('/dashboard', async (_req, res) => {
    const [orders, profiles, generalInquiries, services] = await Promise.all([
      store.listOrderTransactions(),
      store.listClients(),
      store.listInquirySummaries({ serviceId: 'General Inquiry' }),
      store.getServices(),
    ]);
    const pending = orders.filter((order) => order.status === 'Pending').length;
    const answered = orders.filter((order) => order.status === 'In Progress').length;
    const completed = orders.filter((order) => order.status === 'Completed').length;
    const cancelled = orders.filter((order) => order.status === 'Cancelled').length;
    const totalRevenuePhp = orders.reduce((sum, order) => {
      const payment = Number(order.paidAmount);
      return Number.isFinite(payment) && payment > 0 ? sum + payment : sum;
    }, 0);
    const customerCount = aggregateOrderCustomers(orders, profiles).length;
    const chartSeries = buildChartSeries(orders);
    const dailyVolume = chartSeries.daily.map((d) => ({
      date: d.label,
      label: d.label,
      count: d.completed,
    }));

    const serviceCountByName = new Map(services.map((service) => [service.serviceName.trim().toLocaleLowerCase(), service.id]));
    const orderCountByService = new Map<string, number>();
    const customDemand = new Map<string, { serviceName: string; count: number }>();
    for (const order of orders) {
      const matched = order.serviceId && services.some((service) => service.id === order.serviceId)
        ? order.serviceId
        : serviceCountByName.get(order.orderItem.trim().toLocaleLowerCase());
      if (matched) {
        orderCountByService.set(matched, (orderCountByService.get(matched) ?? 0) + 1);
      } else if (order.source === 'walk-in' || order.source === 'historical') {
        const key = order.orderItem.trim().toLocaleLowerCase();
        if (!key) continue;
        const current = customDemand.get(key);
        customDemand.set(key, { serviceName: current?.serviceName ?? order.orderItem.trim(), count: (current?.count ?? 0) + 1 });
      }
    }
    const serviceCounts = services.map((service) => ({
      serviceId: service.id,
      serviceName: service.serviceName,
      count: orderCountByService.get(service.id) ?? 0,
    }));
    const customServiceCounts = [...customDemand.entries()].map(([key, item]) => ({
      serviceId: `historical-${key.replace(/[^a-z0-9]+/gi, '-').replace(/^-|-$/g, '').slice(0, 60) || 'other'}`,
      serviceName: item.serviceName,
      count: item.count,
    }));
    const unreadInquiries = generalInquiries.filter(
      (inquiry) => inquiry.serviceId === 'General Inquiry' && isInquiryUnreadByAdmin(inquiry),
    );

    res.setHeader('Cache-Control', 'no-store');
    res.json({
      counts: {
        total: orders.length,
        pending,
        answered,
        completed,
        totalRevenuePhp,
        cancelled,
        clients: customerCount,
      },
      dailyVolume,
      chartSeries,
      serviceDemand: [...serviceCounts, ...customServiceCounts],
      recentTransactions: orders.slice(0, 8),
      recentInquiries: unreadInquiries.slice(0, 8),
    });
  });

  router.get('/order-transactions', async (req, res) => {
    const search = cleanText(req.query.search).toLocaleLowerCase();
    const requestedStatus = cleanText(req.query.status);
    const source = cleanText(req.query.source);
    const transactions = await store.listOrderTransactions();
    const filtered = transactions.filter((order) => {
      if (requestedStatus && requestedStatus !== 'All' && order.status !== requestedStatus) return false;
      if (source && source !== 'All' && order.source !== source) return false;
      return !search || `${order.referenceCode} ${order.customerName} ${order.orderItem}`.toLocaleLowerCase().includes(search);
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ transactions: filtered, total: filtered.length });
  });

  router.delete('/order-transactions/:id', requireAdminSession(store, {
    minStage: 'mfa_verified',
    allowedRoles: ['owner', 'admin'],
    requireReauthMinutes: 5,
  }), async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    const existing = (await store.listOrderTransactions()).find((order) => order.id === id);
    if (!existing) {
      res.status(404).json({ error: 'Order record not found.' });
      return;
    }
    const deleted = await store.deleteOrderTransaction(id);
    if (!deleted) {
      res.status(404).json({ error: 'Order record was already removed.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
      category: 'orders', action: 'ORDER_TRANSACTION_DELETED',
      description: `Deleted ${existing.source} order ${existing.referenceCode} for ${existing.customerName}.`,
      targetType: 'order_transaction', targetId: existing.id,
      metadata: { source: existing.source, referenceCode: existing.referenceCode, customerName: existing.customerName },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ deletedId: id, source: existing.source, referenceCode: existing.referenceCode });
  });

  // Message Management (CRM)
  router.get('/inquiries', async (req, res) => {
    const search = cleanText(req.query.search);
    const statusRaw = cleanText(req.query.status);
    const folder = cleanText(req.query.folder);
    const status =
      statusRaw === 'Pending' || statusRaw === 'Answered' || statusRaw === 'Completed'
        ? statusRaw
        : 'All';
    let inquiries = await store.listInquirySummaries({ search, status });
    if (folder === 'active') {
      inquiries = inquiries.filter(
        (i) => i.serviceId === 'General Inquiry' && !i.archivedToHistory && !i.isArchived && !i.isBlocked,
      );
    } else if (folder === 'order-requests') {
      inquiries = inquiries.filter((i) => i.serviceId !== 'General Inquiry');
    } else if (folder === 'requests') {
      inquiries = inquiries.filter(
        (i) =>
          i.serviceId === 'General Inquiry' &&
          !i.acceptedAt &&
          !i.archivedToHistory &&
          !i.isArchived &&
          !i.isBlocked,
      );
    } else if (folder === 'archive') {
      inquiries = inquiries.filter((i) => i.serviceId === 'General Inquiry' && Boolean(i.isArchived) && !i.isBlocked);
    } else if (folder === 'history') {
      inquiries = inquiries.filter(
        (i) =>
          i.serviceId === 'General Inquiry' &&
          (Boolean(i.archivedToHistory) ||
            Boolean(i.isBlocked) ||
            Boolean(i.acceptedAt) ||
            Boolean(i.hasAdminResponse) || i.responses.some((r) => r.senderRole === 'admin')),
      );
    }
    res.json({ inquiries });
  });

  router.delete(
    '/inquiries/history/all',
    requireAdminSession(store, {
      minStage: 'mfa_verified',
      allowedRoles: ['owner', 'admin'],
      requireReauthMinutes: 5,
    }),
    async (req: AuthenticatedAdminRequest, res) => {
      const outcome = await store.deleteAllMessageHistory();
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'inquiries',
        action: 'MESSAGE_HISTORY_CLEARED',
        description: `Deleted ${outcome.deletedCount} inquiry thread(s) from Message History.`,
        targetType: 'inquiry',
        targetId: null,
        metadata: outcome,
      });
      res.json(outcome);
    },
  );

  router.get('/inquiries/:id', async (req, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const includeAttachments = cleanText(req.query.includeAttachments).toLowerCase() !== 'false';
    const inquiry = await store.getInquiryById(id, { includeAttachments });
    if (!inquiry) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    const client = inquiry.customerId ? await store.getClientById(inquiry.customerId) : null;
    const accountEmail = (inquiry.customerEmail || extractCustomerEmail(inquiry.customerContactSnapshot)).trim().toLowerCase();
    const account = accountEmail ? await store.findCustomerAccountByEmail(accountEmail) : null;
    if (account) {
      const addresses = await store.listCustomerAddresses(account.id);
      inquiry.customerAddresses = addresses.map(({ label, address }) => ({ label, address }));
      inquiry.customerEmail = account.email;
      inquiry.customerPhoneNumber = account.phoneNumber;
      inquiry.customerAvatarUrl = account.avatarUrl;
      inquiry.customerNameSnapshot = account.fullName || inquiry.customerNameSnapshot;
    }
    res.json({ inquiry, client });
  });

  router.post('/inquiries/:id/seen', async (req, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const updated = await store.markInquirySeen(id);
    if (!updated) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    res.json({ inquiry: { id: updated.id, adminSeenAt: updated.adminSeenAt, updatedAt: updated.updatedAt } });
  });

  router.post('/inquiries/:id/accept', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const outcome = await store.acceptInquiry(id);
    if (!outcome) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'inquiries',
      action: 'INQUIRY_ACCEPTED',
      description: `Accepted request ${outcome.inquiry.referenceCode}.`,
      targetType: 'inquiry',
      targetId: outcome.inquiry.id,
      metadata: { referenceCode: outcome.inquiry.referenceCode },
    });
    res.json(outcome);
  });

  router.post('/inquiries/:id/decline', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const updated = await store.archiveInquiryToHistory(id);
    if (!updated) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'inquiries',
      action: 'INQUIRY_ARCHIVED_HISTORY',
      description: `Moved ${updated.referenceCode} to Message History.`,
      targetType: 'inquiry',
      targetId: updated.id,
      metadata: { referenceCode: updated.referenceCode },
    });
    res.json({ inquiry: updated });
  });

  router.post('/inquiries/:id/archive', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const archived = (req.body as Record<string, unknown>)?.archived !== false;
    const updated = await store.setInquiryArchive(id, archived);
    if (!updated) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'inquiries',
      action: archived ? 'INQUIRY_ARCHIVED' : 'INQUIRY_UNARCHIVED',
      description: `${archived ? 'Archived' : 'Unarchived'} ${updated.referenceCode}.`,
      targetType: 'inquiry',
      targetId: updated.id,
      metadata: { referenceCode: updated.referenceCode, archived },
    });
    res.json({ inquiry: updated });
  });

  router.post('/inquiries/:id/block', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const blocked = (req.body as Record<string, unknown>)?.blocked !== false;
    const updated = await store.setInquiryBlock(id, blocked);
    if (!updated) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'inquiries',
      action: blocked ? 'CUSTOMER_MESSAGE_BLOCKED' : 'CUSTOMER_MESSAGE_UNBLOCKED',
      description: `${blocked ? 'Blocked' : 'Unblocked'} messages from ${updated.customerNameSnapshot}.`,
      targetType: 'inquiry',
      targetId: updated.id,
      metadata: { referenceCode: updated.referenceCode, blocked },
    });
    res.json({ inquiry: updated });
  });

  router.delete(
    '/inquiries',
    requireAdminSession(store, {
      minStage: 'mfa_verified',
      allowedRoles: ['owner', 'admin'],
      requireReauthMinutes: 5,
    }),
    async (req: AuthenticatedAdminRequest, res) => {
      const all = await store.listInquiries();
      const targets = all.filter((item) => item.serviceId !== 'General Inquiry');
      let deletedCount = 0;
      for (const item of targets) {
        if (await store.deleteInquiry(item.id)) deletedCount += 1;
      }
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'inquiries',
        action: 'INQUIRIES_DELETED_ALL',
        description: `Deleted ${deletedCount} order request logs.`,
        targetType: 'inquiry',
        targetId: 'all-requests',
        metadata: { deletedCount },
      });
      res.json({ deletedCount });
    },
  );

  router.delete(
    '/inquiries/:id',
    requireAdminSession(store, {
      minStage: 'mfa_verified',
      allowedRoles: ['owner', 'admin'],
      requireReauthMinutes: 5,
    }),
    async (req: AuthenticatedAdminRequest, res) => {
      const id = cleanText(req.params.id);
      if (!isValidId(id)) {
        res.status(400).json({ error: 'Invalid inquiry identifier.' });
        return;
      }
      const deleted = await store.deleteInquiry(id);
      if (!deleted) {
        res.status(404).json({ error: 'Inquiry not found.' });
        return;
      }
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'inquiries',
        action: 'INQUIRY_DELETED',
        description: `Deleted message thread ${id}.`,
        targetType: 'inquiry',
        targetId: id,
        metadata: {},
      });
      res.json({ deleted: true });
    },
  );

  router.patch('/inquiries/:id/status', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    const status = cleanText((req.body as Record<string, unknown>)?.status) as InquiryStatus;
    if (!isValidId(id) || !VALID_STATUSES.has(status)) {
      res.status(400).json({ error: 'Valid inquiry ID and status are required.' });
      return;
    }

    const previous = await store.getInquiryById(id, { includeAttachments: false });
    const updated = await store.updateInquiryStatus(id, status);
    if (!updated) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }

    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'inquiries',
      action: 'INQUIRY_STATUS_UPDATED',
      description: `Changed ${updated.referenceCode} status to ${status}.`,
      targetType: 'inquiry',
      targetId: updated.id,
      metadata: { referenceCode: updated.referenceCode, previousStatus: previous?.status, status },
    });

    res.json({ inquiry: updated });
  });

  router.post('/inquiries/:id/responses', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid inquiry identifier.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateReplyPayload(body);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    const nextStatusRaw = cleanText(body.nextStatus) as InquiryStatus;
    const nextStatus = VALID_STATUSES.has(nextStatusRaw) ? nextStatusRaw : undefined;
    const previous = await store.getInquiryById(id, { includeAttachments: false });
    const clientMessageId = cleanText(body.clientMessageId);
    if (clientMessageId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMessageId)) {
      res.status(400).json({ error: 'Invalid message identifier.' });
      return;
    }
    const alreadySavedResponse = Boolean(
      clientMessageId && previous?.responses.some((response) => response.id === clientMessageId),
    );

    const saved = await store.addInquiryResponse({
      inquiryId: id,
      responseId: clientMessageId || undefined,
      currentInquiry: previous ?? undefined,
      adminId: req.admin!.id,
      adminDisplayName: req.admin!.displayName,
      senderRole: 'admin',
      responseText: cleanText(body.responseText),
      imageDataUrl: typeof body.imageDataUrl === 'string' ? body.imageDataUrl : undefined,
      nextStatus,
    });
    if (!saved) {
      res.status(404).json({ error: 'Inquiry not found.' });
      return;
    }

    if (previous && previous.status !== saved.inquiry.status) {
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'inquiries',
        action: 'INQUIRY_STATUS_UPDATED',
        description: `Changed ${saved.inquiry.referenceCode} status to ${saved.inquiry.status}.`,
        targetType: 'inquiry',
        targetId: saved.inquiry.id,
        metadata: {
          referenceCode: saved.inquiry.referenceCode,
          previousStatus: previous.status,
          status: saved.inquiry.status,
        },
      });
    }

    if (!alreadySavedResponse) {
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'messaging',
        action: 'ADMIN_REPLY_SENT',
        description: `Sent reply on ${saved.inquiry.referenceCode}.`,
        targetType: 'inquiry',
        targetId: saved.inquiry.id,
        metadata: { referenceCode: saved.inquiry.referenceCode, status: saved.inquiry.status },
      });
    }

    res.status(201).json(saved);
  });

  router.get('/users/notifications', async (req: AuthenticatedAdminRequest, res) => {
    const seenAt = await store.getUserManagementSeenAt(req.admin!.id);
    const newUsers = await store.countNewCustomerAccounts(seenAt);
    res.setHeader('Cache-Control', 'no-store');
    res.json({ newUsers, seenAt });
  });

  router.post('/users/seen', async (req: AuthenticatedAdminRequest, res) => {
    const seenAt = new Date().toISOString();
    await store.markUserManagementSeen(req.admin!.id, seenAt);
    await store.appendActivityLog({
      actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
      category: 'customer_accounts', action: 'USER_MANAGEMENT_OPENED',
      description: 'Viewed registered customer accounts.', targetType: 'customer_account', targetId: null, metadata: {},
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ seenAt });
  });

  router.get('/users', async (req: AuthenticatedAdminRequest, res) => {
    const search = cleanText(req.query.search);
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 25) || 25));
    const accounts = await store.listCustomerAccounts(search);
    const registeredUsers = accounts.map((account) => {
      return {
        id: account.id,
        fullName: account.fullName,
        email: account.email,
        phoneNumber: account.phoneNumber ?? '',
        emailVerified: Boolean(account.emailVerified),
        signInMethod: account.googleSub ? 'Google' : 'Email and password',
        createdAt: account.createdAt,
        lastLoginAt: account.lastLoginAt,
        accountStatus: account.accountStatus ?? 'active',
        statusReason: account.statusReason ?? null,
      };
    });
    const total = registeredUsers.length;
    const users = registeredUsers.slice((page - 1) * pageSize, page * pageSize);
    res.json({ users, total, page, pageSize });
  });

  router.patch('/users/:id/status', requireAdminSession(store, {
    minStage: 'mfa_verified', allowedRoles: ['owner', 'admin'], requireReauthMinutes: 5,
  }), async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const status = body.status;
    const reason = cleanText(body.reason).slice(0, 500) || null;
    if (!isValidId(id) || (status !== 'active' && status !== 'banned') || (body.reason !== undefined && typeof body.reason !== 'string')) {
      res.status(400).json({ error: 'Choose a valid account status and optional reason.' });
      return;
    }
    const account = await store.setCustomerAccountStatus(id, status, reason);
    if (!account) { res.status(404).json({ error: 'Customer account not found.' }); return; }
    await store.appendActivityLog({
      actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
      category: 'customer_accounts', action: status === 'banned' ? 'CUSTOMER_ACCOUNT_BANNED' : 'CUSTOMER_ACCOUNT_UNBANNED',
      description: `${status === 'banned' ? 'Banned' : 'Unbanned'} customer account ${account.email}.`,
      targetType: 'customer_account', targetId: account.id,
      metadata: { status, reason: status === 'banned' ? reason : null, sessionsRevoked: status === 'banned' },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ user: { id: account.id, accountStatus: account.accountStatus ?? status, statusReason: account.statusReason ?? null } });
  });

  router.delete('/users/:id', requireAdminSession(store, {
    minStage: 'mfa_verified', allowedRoles: ['owner', 'admin'], requireReauthMinutes: 5,
  }), async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) { res.status(400).json({ error: 'Invalid customer account identifier.' }); return; }
    const account = await store.removeCustomerAccount(id);
    if (!account) { res.status(404).json({ error: 'Customer account not found.' }); return; }
    await store.appendActivityLog({
      actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
      category: 'customer_accounts', action: 'CUSTOMER_ACCOUNT_REMOVED',
      description: `Removed customer login account ${account.email}; order history was retained.`,
      targetType: 'customer_account', targetId: account.id,
      metadata: { emailHashStored: true, orderHistoryRetained: true, reviewsRetained: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ removedId: id, orderHistoryRetained: true });
  });

  // Walk-in transactions are kept separate from online profiles and inquiries.
  router.get('/walk-in-orders', async (req, res) => {
    const search = cleanText(req.query.search).slice(0, 120);
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 15) || 15));
    const result = await store.listWalkInOrders({ search, page, pageSize });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ ...result, page, pageSize });
  });

  router.post('/walk-in-orders', async (req: AuthenticatedAdminRequest, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const customerName = cleanText(body.customerName);
    const contactNumber = cleanText(body.contactNumber);
    const productService = cleanText(body.productService);
    const quantity = Number(body.quantity);
    const totalAmount = Number(body.totalAmount);
    const paymentStatus = cleanText(body.paymentStatus) as WalkInPaymentStatus;
    const completionStatus = cleanText(body.completionStatus) as WalkInCompletionStatus;
    const orderDate = cleanText(body.orderDate) || currentManilaDate();
    const idempotencyKey = cleanText(body.idempotencyKey);
    const validIdempotencyKey = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey);

    if (customerName.length < 2 || customerName.length > 100 || !isSafeText(customerName)) {
      res.status(400).json({ error: 'Enter a valid customer name (2–100 characters).' });
      return;
    }
    if (contactNumber.length < 5 || contactNumber.length > 40 || !/^[+\d()\s.-]+$/.test(contactNumber) || contactNumber.replace(/\D/g, '').length < 5) {
      res.status(400).json({ error: 'Enter a valid contact number.' });
      return;
    }
    if (productService.length < 2 || productService.length > 160 || !isSafeText(productService)) {
      res.status(400).json({ error: 'Enter a product or service (2–160 characters).' });
      return;
    }
    const activeServiceNames = new Set((await store.getServices()).filter((service) => service.isActive && !service.isDeleted).map((service) => service.serviceName));
    if (!activeServiceNames.has(productService)) {
      res.status(400).json({ error: 'Choose an active product or service from Services Setup.' });
      return;
    }
    if (!Number.isInteger(quantity) || quantity < 1 || quantity > 100000) {
      res.status(400).json({ error: 'Quantity must be a whole number between 1 and 100,000.' });
      return;
    }
    if (!Number.isFinite(totalAmount) || totalAmount < 0 || totalAmount > 9_999_999_999.99) {
      res.status(400).json({ error: 'Enter a valid total amount.' });
      return;
    }
    if (!VALID_WALK_IN_PAYMENT_STATUSES.has(paymentStatus)) {
      res.status(400).json({ error: 'Choose a valid payment status.' });
      return;
    }
    if (!VALID_WALK_IN_COMPLETION_STATUSES.has(completionStatus)) {
      res.status(400).json({ error: 'Choose a valid order completion status.' });
      return;
    }
    if (!isDateOnly(orderDate)) {
      res.status(400).json({ error: 'Choose a valid order date.' });
      return;
    }
    if (!validIdempotencyKey) {
      res.status(400).json({ error: 'Refresh the form and try saving again.' });
      return;
    }

    const order = await store.createWalkInOrder({
      customerName,
      contactNumber,
      productService,
      quantity,
      totalAmount: Math.round(totalAmount * 100) / 100,
      paymentStatus,
      orderDate,
      completionStatus,
      idempotencyKey,
      createdByAdminId: req.admin!.id,
    });
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'orders',
      action: 'WALK_IN_ORDER_CREATED',
      description: `Recorded walk-in order ${order.referenceCode} for ${order.customerName}.`,
      targetType: 'walk_in_order',
      targetId: order.id,
      metadata: { referenceCode: order.referenceCode, quantity: order.quantity, totalAmount: order.totalAmount, paymentStatus: order.paymentStatus, completionStatus: order.completionStatus },
    });
    res.status(201).json({ order, source: 'Walk-in Customer' });
  });

  router.patch('/walk-in-orders/:id', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid walk-in order identifier.' });
      return;
    }
    const existing = await store.getWalkInOrderById(id);
    if (!existing) {
      res.status(404).json({ error: 'Walk-in transaction not found.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const merged = {
      customerName: body.customerName === undefined ? existing.customerName : cleanText(body.customerName),
      contactNumber: body.contactNumber === undefined ? existing.contactNumber : cleanText(body.contactNumber),
      productService: body.productService === undefined ? existing.productService : cleanText(body.productService),
      quantity: body.quantity === undefined ? existing.quantity : Number(body.quantity),
      totalAmount: body.totalAmount === undefined ? existing.totalAmount : Number(body.totalAmount),
      paymentStatus: body.paymentStatus === undefined
        ? existing.paymentStatus
        : cleanText(body.paymentStatus) === 'Unknown' ? null : cleanText(body.paymentStatus) as WalkInPaymentStatus,
      orderDate: body.orderDate === undefined ? existing.orderDate : cleanText(body.orderDate),
      completionStatus: (body.completionStatus === undefined ? existing.completionStatus : cleanText(body.completionStatus)) as WalkInRecordCompletionStatus,
    };
    if (merged.productService !== existing.productService) {
      const activeServiceNames = new Set((await store.getServices()).filter((service) => service.isActive && !service.isDeleted).map((service) => service.serviceName));
      if (!activeServiceNames.has(merged.productService)) {
        res.status(400).json({ error: 'Choose an active product or service from Services Setup.' });
        return;
      }
    }
    if (merged.customerName.length < 2 || merged.customerName.length > 100 || !isSafeText(merged.customerName)) {
      res.status(400).json({ error: 'Enter a valid customer name (2–100 characters).' });
      return;
    }
    if ((!existing.sourceHistoricalLogId || merged.contactNumber) && (merged.contactNumber.length < 5 || merged.contactNumber.length > 40 || !/^[+\d()\s.-]+$/.test(merged.contactNumber) || merged.contactNumber.replace(/\D/g, '').length < 5)) {
      res.status(400).json({ error: 'Enter a valid contact number.' });
      return;
    }
    if (merged.productService.length < 2 || merged.productService.length > 160 || !isSafeText(merged.productService)) {
      res.status(400).json({ error: 'Enter a product or service (2–160 characters).' });
      return;
    }
    if (!Number.isInteger(merged.quantity) || merged.quantity < 1 || merged.quantity > 100000) {
      res.status(400).json({ error: 'Quantity must be a whole number between 1 and 100,000.' });
      return;
    }
    if (!Number.isFinite(merged.totalAmount) || merged.totalAmount < 0 || merged.totalAmount > 9_999_999_999.99) {
      res.status(400).json({ error: 'Enter a valid total amount.' });
      return;
    }
    if ((merged.paymentStatus !== null && !VALID_WALK_IN_PAYMENT_STATUSES.has(merged.paymentStatus))
      || (merged.paymentStatus === null && !existing.sourceHistoricalLogId)
      || !VALID_WALK_IN_EDIT_COMPLETION_STATUSES.has(merged.completionStatus)
      || (merged.completionStatus === 'Cancelled' && !existing.sourceHistoricalLogId)
      || !isDateOnly(merged.orderDate)) {
      res.status(400).json({ error: 'Choose valid payment, completion, and order date values.' });
      return;
    }

    const order = await store.updateWalkInOrder(id, {
      ...merged,
      totalAmount: Math.round(merged.totalAmount * 100) / 100,
    });
    if (!order) {
      res.status(404).json({ error: 'Walk-in transaction not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'orders',
      action: 'WALK_IN_ORDER_UPDATED',
      description: `Updated walk-in order ${order.referenceCode}.`,
      targetType: 'walk_in_order',
      targetId: order.id,
      metadata: { referenceCode: order.referenceCode, quantity: order.quantity, totalAmount: order.totalAmount, paymentStatus: order.paymentStatus, completionStatus: order.completionStatus },
    });
    res.json({ order, source: 'Walk-in Customer' });
  });

  router.delete('/walk-in-orders/:id', requireAdminSession(store, {
    minStage: 'mfa_verified',
    allowedRoles: ['owner', 'admin'],
    requireReauthMinutes: 5,
  }), async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid walk-in order identifier.' });
      return;
    }
    const existing = await store.getWalkInOrderById(id);
    if (!existing) {
      res.status(404).json({ error: 'Walk-in transaction not found.' });
      return;
    }
    if (!(await store.deleteWalkInOrder(id))) {
      res.status(404).json({ error: 'Walk-in transaction not found.' });
      return;
    }
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: 'orders',
      action: 'WALK_IN_ORDER_DELETED',
      description: `Deleted walk-in order ${existing.referenceCode}.`,
      targetType: 'walk_in_order',
      targetId: existing.id,
      metadata: { referenceCode: existing.referenceCode },
    });
    res.json({ deletedId: id });
  });

  // Customer Records Management (sorted, paginated, role + reauth guarded delete)
  router.get('/clients', async (req, res) => {
    const search = cleanText(req.query.search);
    const scope = cleanText(req.query.scope);
    if (scope === 'logs') {
      res.status(404).json({ error: 'Logs have been removed.' });
      return;
    }
    const dateFilter = cleanText(req.query.date);
    const fromTime = cleanText(req.query.fromTime);
    const toTime = cleanText(req.query.toTime);
    const timeQuery = cleanText(req.query.timeQuery).toLowerCase();
    const sort = cleanText(req.query.sort) || 'newest';
    const page = Math.max(1, Number(req.query.page ?? 1) || 1);
    const pageSize = Math.min(100, Math.max(1, Number(req.query.pageSize ?? 12) || 12));

    if (scope === 'customer-records') {
      const source = cleanText(req.query.source) || 'all';
      const [orders, profiles] = await Promise.all([store.listOrderTransactions(), store.listClients()]);
      // Keep a single identity row for every customer with an order, regardless
      // of status. Completed-order totals are calculated separately in profiles.
      let records = aggregateOrderCustomers(orders, profiles);
      if (source === 'online') {
        records = records.filter((record) => record.client.sourceTypes.some((kind) => kind === 'online' || kind === 'legacy'));
      } else if (source === 'walk-in') {
        records = records.filter((record) => record.client.sourceTypes.some((kind) => kind === 'walk-in' || kind === 'historical'));
      }
      if (search) {
        const query = search.toLocaleLowerCase();
        records = records.filter(({ client, orders: customerOrders }) =>
          `${client.fullName} ${client.contactInfo} ${client.referenceCode} ${customerOrders.map((order) => `${order.referenceCode} ${order.orderItem}`).join(' ')}`
            .toLocaleLowerCase().includes(query),
        );
      }
      if (dateFilter || fromTime || toTime || timeQuery) {
        records = records.filter(({ orders: customerOrders }) => customerOrders.some((order) => {
          const timestamp = order.statusUpdatedAt || order.orderDate;
          const date = new Date(timestamp);
          const localDate = Number.isNaN(date.getTime()) ? timestamp.slice(0, 10) : manilaDateKey(date);
          const time = Number.isNaN(date.getTime())
            ? timestamp.slice(11, 16)
            : date.toLocaleTimeString('en-GB', { timeZone: 'Asia/Manila', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
          const formatted = Number.isNaN(date.getTime()) ? timestamp : date.toLocaleString('en-US', {
            timeZone: 'Asia/Manila', year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
          }).toLowerCase();
          if (dateFilter && localDate !== dateFilter && order.orderDate.slice(0, 10) !== dateFilter) return false;
          if (fromTime && time < fromTime) return false;
          if (toTime && time > toTime) return false;
          if (timeQuery && !localDate.includes(timeQuery) && !order.orderDate.toLowerCase().includes(timeQuery) && !time.includes(timeQuery) && !formatted.includes(timeQuery)) return false;
          return true;
        }));
      }
      if (sort === 'name') records.sort((a, b) => a.client.fullName.localeCompare(b.client.fullName));
      else if (sort === 'oldest' || sort === 'date_asc' || sort === 'time_asc') records.sort((a, b) => new Date(a.client.orderDate ?? a.client.createdAt).getTime() - new Date(b.client.orderDate ?? b.client.createdAt).getTime());
      else records.sort((a, b) => new Date(b.client.orderDate ?? b.client.createdAt).getTime() - new Date(a.client.orderDate ?? a.client.createdAt).getTime());
      const total = records.length;
      const clients = records.slice((page - 1) * pageSize, page * pageSize).map((record) => record.client);
      res.setHeader('Cache-Control', 'no-store');
      res.json({ clients, total, page, pageSize });
      return;
    }

    const [clientItems, inquiryHistory] = await Promise.all([
      store.listClients(),
      store.listInquirySummaries({ includeResponses: false }),
    ]);
    let items = clientItems;
    const historyByClient = new Map<string, typeof inquiryHistory>();
    for (const inquiry of inquiryHistory) {
      if (!inquiry.customerId || inquiry.serviceId === 'General Inquiry') continue;
      const linked = historyByClient.get(inquiry.customerId) ?? [];
      linked.push(inquiry);
      historyByClient.set(inquiry.customerId, linked);
    }
    if (scope === 'pending') {
      items = items.filter((c) => (c.orderStatus ?? 'Pending') === 'Pending');
    } else if (scope === 'completed' || scope === 'done') {
      items = items.filter((c) => c.orderStatus === 'Done');
    } else if (scope === 'cancelled') {
      items = items.filter((c) => c.orderStatus === 'Cancelled');
    }

    if (dateFilter || fromTime || toTime || timeQuery) {
      items = items.filter((c) => {
        const tsIso = c.statusUpdatedAt ?? c.updatedAt;
        const d = new Date(tsIso);
        const localDate = Number.isNaN(d.getTime())
          ? tsIso.slice(0, 10)
          : `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
        const hhmm = Number.isNaN(d.getTime()) ? tsIso.slice(11, 16) : d.toTimeString().slice(0, 5);
        const formatted = Number.isNaN(d.getTime())
          ? tsIso
          : d
              .toLocaleString('en-US', {
                year: 'numeric',
                month: 'short',
                day: 'numeric',
                hour: 'numeric',
                minute: '2-digit',
              })
              .toLowerCase();

        if (dateFilter && localDate !== dateFilter && (c.orderDate ?? '') !== dateFilter) {
          return false;
        }
        if (fromTime && hhmm < fromTime) return false;
        if (toTime && hhmm > toTime) return false;
        if (
          timeQuery &&
          !localDate.includes(timeQuery) &&
          !(c.orderDate ?? '').toLowerCase().includes(timeQuery) &&
          !hhmm.includes(timeQuery) &&
          !formatted.includes(timeQuery)
        ) {
          return false;
        }
        return true;
      });
    }

    if (sort === 'name') {
      items = [...items].sort((a, b) => a.fullName.localeCompare(b.fullName));
    } else if (sort === 'oldest' || sort === 'date_asc') {
      items = [...items].sort(
        (a, b) =>
          new Date(a.statusUpdatedAt ?? a.updatedAt).getTime() -
          new Date(b.statusUpdatedAt ?? b.updatedAt).getTime(),
      );
    } else if (sort === 'date_desc') {
      items = [...items].sort(
        (a, b) =>
          new Date(b.statusUpdatedAt ?? b.updatedAt).getTime() -
          new Date(a.statusUpdatedAt ?? a.updatedAt).getTime(),
      );
    } else if (sort === 'time_asc' || sort === 'time_desc') {
      const toMinutes = (iso: string) => {
        const d = new Date(iso);
        return Number.isNaN(d.getTime()) ? 0 : d.getHours() * 60 + d.getMinutes();
      };
      items = [...items].sort((a, b) => {
        const diff =
          toMinutes(a.statusUpdatedAt ?? a.updatedAt) -
          toMinutes(b.statusUpdatedAt ?? b.updatedAt);
        return sort === 'time_asc' ? diff : -diff;
      });
    }

    let enriched = items.map((c) => {
        const linked = historyByClient.get(c.id) ?? [];
        const completed = linked.filter((inquiry) =>
          (inquiry.status === 'Completed' || Boolean(inquiry.completedAt)) && inquiry.serviceId !== 'General Inquiry',
        );
        const legacyCompletedOnly = completed.length === 0 && c.orderStatus === 'Done';
        const latestCompletedAt = completed
          .map((inquiry) => inquiry.completedAt ?? inquiry.updatedAt)
          .sort((first, second) => new Date(second).getTime() - new Date(first).getTime())[0]
          ?? (legacyCompletedOnly ? c.statusUpdatedAt ?? c.updatedAt : undefined);
        return {
          ...c,
          inquiryCount: linked.length,
          completedOrderCount: completed.length || (legacyCompletedOnly ? 1 : 0),
          latestCompletedAt,
          referenceCode: linked[0]?.referenceCode ?? `CL-${c.id.slice(0, 6).toUpperCase()}`,
        };
      });

    if (search) {
      const q = search.toLowerCase();
      enriched = enriched.filter(
        (c) =>
          c.fullName.toLowerCase().includes(q) ||
          c.contactInfo.toLowerCase().includes(q) ||
          (c.orderItem ?? '').toLowerCase().includes(q) ||
          (c.referenceCode ?? '').toLowerCase().includes(q),
      );
    }

    const total = enriched.length;
    const withCounts = enriched.slice((page - 1) * pageSize, page * pageSize);

    res.json({ clients: withCounts, total, page, pageSize });
  });

  router.delete('/clients/:id/records', requireAdminSession(store, {
    minStage: 'mfa_verified', allowedRoles: ['owner', 'admin'], requireReauthMinutes: 5,
  }), async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    const [orders, profiles] = await Promise.all([store.listOrderTransactions(), store.listClients()]);
    const recordId = normalizeAggregateCustomerId(id);
    const record = aggregateOrderCustomers(orders, profiles).find((item) => item.client.id === recordId);
    if (!record) { res.status(404).json({ error: 'Customer order records not found.' }); return; }
    const deleted = await store.deleteOrderTransactions(record.orders.map((order) => order.id));
    if (deleted.length === 0) { res.status(404).json({ error: 'No customer order records could be removed.' }); return; }
    await store.appendActivityLog({
      actorType: 'admin', actorId: req.admin!.id, actorIdentity: req.admin!.email,
      category: 'orders', action: 'CUSTOMER_ORDER_RECORDS_DELETED',
      description: `Deleted ${deleted.length} of ${record.orders.length} order record(s) for ${record.client.fullName}. The customer login account was not changed.`,
      targetType: 'customer_record', targetId: id,
      metadata: { requestedCount: record.orders.length, deletedCount: deleted.length, sources: [...new Set(deleted.map((order) => order.source))], referenceCodes: deleted.map((order) => order.referenceCode), customerAccountUntouched: true },
    });
    res.setHeader('Cache-Control', 'no-store');
    res.json({ deletedCount: deleted.length, requestedCount: record.orders.length, partial: deleted.length !== record.orders.length });
  });

  router.get('/clients/:id', async (req, res) => {
    const id = cleanText(req.params.id);
    if (id.startsWith('record:') || isValidId(id)) {
      const [orders, profiles] = await Promise.all([store.listOrderTransactions(), store.listClients()]);
      const recordId = normalizeAggregateCustomerId(id);
      const record = aggregateOrderCustomers(orders, profiles).find((item) => item.client.id === recordId);
      if (!record && id.startsWith('record:')) {
        res.status(404).json({ error: 'Customer not found.' });
        return;
      }
      if (record) {
      const client = profiles.find((profile) => profile.id === record.client.id) ?? null;
      const inquiriesById = new Map<string, Awaited<ReturnType<typeof store.getInquiryById>>>();
      if (client) {
        for (const inquiry of await store.getClientInquiries(client.id)) inquiriesById.set(inquiry.id, inquiry);
      }
      const unlinkedOnlineOrders = record.orders.filter((order) => order.source === 'online');
      const missingInquiries = await Promise.all(unlinkedOnlineOrders.map(async (order) => {
        const inquiryId = order.id.replace(/^online:/, '');
        if (inquiriesById.has(inquiryId)) return null;
        return store.getInquiryById(inquiryId, { includeAttachments: false });
      }));
      for (const inquiry of missingInquiries) {
        if (inquiry) inquiriesById.set(inquiry.id, inquiry);
      }
      const inquiries = [...inquiriesById.values()].filter((inquiry): inquiry is NonNullable<typeof inquiry> => Boolean(inquiry));
      const email = record.orders.find((order) => order.customerEmail)?.customerEmail?.toLowerCase()
        ?? extractCustomerEmail(record.client.contactInfo);
      const account = email ? await store.findCustomerAccountByEmail(email) : null;
      const addresses = account ? await store.listCustomerAddresses(account.id) : [];
      const avatarUrl = account?.avatarUrl
        ?? inquiries.find((inquiry) => inquiry.customerAvatarUrl)?.customerAvatarUrl;
      const hasWalkInOrder = record.orders.some((order) => order.source === 'walk-in');
      const hasHistoricalOrder = record.orders.some((order) => order.source === 'historical');
      const accountStatus = account
        ? (account.emailVerified ? 'Verified' : 'Unverified')
        : hasWalkInOrder
          ? 'Walk-in'
          : hasHistoricalOrder ? 'Historical' : 'Guest';
      res.setHeader('Cache-Control', 'no-store');
      res.json({
        client: record.client,
        inquiries,
        orders: record.orders,
        profile: {
          email: account?.email || email || undefined,
          phoneNumber: account?.phoneNumber || extractCustomerPhone(record.client.contactInfo)
            || record.orders.map((order) => extractCustomerPhone(order.contactInfo)).find(Boolean) || undefined,
          avatarUrl,
          accountStatus,
          accountCreatedAt: account?.createdAt ?? client?.createdAt ?? record.client.createdAt,
          addresses: addresses.map(({ label, address }) => ({ label, address })),
        },
      });
      return;
      }
    }
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const client = await store.getClientById(id);
    if (!client) {
      res.status(404).json({ error: 'Customer not found.' });
      return;
    }
    const inquiries = await store.getClientInquiries(id);
    const email = inquiries.find((inquiry) => inquiry.customerEmail)?.customerEmail?.toLowerCase()
      ?? extractCustomerEmail(client.contactInfo);
    const account = email ? await store.findCustomerAccountByEmail(email) : null;
    const addresses = account ? await store.listCustomerAddresses(account.id) : [];
    const avatarUrl = account?.avatarUrl
      ?? inquiries.find((inquiry) => inquiry.customerAvatarUrl)?.customerAvatarUrl;
    res.json({
      client,
      inquiries,
      profile: {
        email: account?.email || email || undefined,
        phoneNumber: account?.phoneNumber || extractCustomerPhone(client.contactInfo) || undefined,
        avatarUrl,
        accountStatus: account ? (account.emailVerified ? 'Verified' : 'Unverified') : 'Guest',
        accountCreatedAt: account?.createdAt,
        addresses: addresses.map(({ label, address }) => ({ label, address })),
      },
    });
  });

  router.post('/clients', async (_req: AuthenticatedAdminRequest, res) => {
    res.status(409).json({ error: 'Customer records are created automatically when an order is marked Completed.' });
  });

  router.patch('/clients/:id', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid client ID.' });
      return;
    }
    const existing = await store.getClientById(id);
    if (!existing) {
      res.status(404).json({ error: 'Customer record not found.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    if (body.orderStatus !== undefined) {
      res.status(409).json({ error: 'Change request status in Order Requests so each order keeps its own history.' });
      return;
    }
    const normalizedBody = {
      ...body,
      fullName: cleanText(body.fullName) || existing.fullName,
      contactInfo:
        body.contactInfo !== undefined ? cleanText(body.contactInfo) : existing.contactInfo,
      notes: body.notes !== undefined ? cleanText(body.notes) : existing.notes,
    };
    const err = validateClientPayload(normalizedBody);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }
    const orderStatusRaw = cleanText(body.orderStatus) as ClientOrderStatus;
    const qtyRaw = body.quantity !== undefined ? Number(body.quantity) : undefined;
    const totalRaw = body.totalPrice !== undefined ? Number(body.totalPrice) : undefined;
    const resFeeVal =
      body.reservationFee === undefined
        ? undefined
        : body.reservationFee === null || body.reservationFee === ''
          ? null
          : Number(body.reservationFee);
    const updated = await store.updateClient(id, {
      fullName: normalizedBody.fullName,
      contactInfo: normalizedBody.contactInfo,
      notes: normalizedBody.notes,
      ...(body.orderItem !== undefined ? { orderItem: cleanText(body.orderItem) } : {}),
      ...(qtyRaw !== undefined && Number.isFinite(qtyRaw) && qtyRaw >= 1 ? { quantity: Math.round(qtyRaw) } : {}),
      ...(totalRaw !== undefined && Number.isFinite(totalRaw) && totalRaw >= 0 ? { totalPrice: totalRaw } : {}),
      ...(resFeeVal !== undefined
        ? {
            reservationFee:
              resFeeVal !== null && Number.isFinite(resFeeVal) && resFeeVal >= 0 ? resFeeVal : null,
          }
        : {}),
      ...(body.orderDate !== undefined ? { orderDate: cleanText(body.orderDate) } : {}),
      ...(VALID_ORDER_STATUSES.has(orderStatusRaw) ? { orderStatus: orderStatusRaw } : {}),
    });
    if (!updated) {
      res.status(404).json({ error: 'Customer record not found.' });
      return;
    }
    const statusChanged = updated.orderStatus !== existing.orderStatus;
    const statusAction = statusChanged
      ? updated.orderStatus === 'Done'
        ? 'ORDER_COMPLETED'
        : updated.orderStatus === 'Cancelled'
          ? 'ORDER_CANCELLED'
          : 'ORDER_REOPENED'
      : 'CLIENT_UPDATED';
    await store.appendActivityLog({
      actorType: 'admin',
      actorId: req.admin!.id,
      actorIdentity: req.admin!.email,
      category: statusChanged ? 'orders' : 'clients',
      action: statusAction,
      description: statusChanged
        ? `Marked ${updated.orderItem || updated.fullName} for ${updated.fullName} as ${updated.orderStatus === 'Done' ? 'completed' : updated.orderStatus === 'Cancelled' ? 'cancelled' : 'pending'}.`
        : `Updated customer record ${updated.fullName}.`,
      targetType: 'client',
      targetId: updated.id,
      metadata: { previousOrderStatus: existing.orderStatus, orderStatus: updated.orderStatus },
    });
    res.json({ client: updated });
  });

  router.delete(
    '/clients/:id',
    requireAdminSession(store, {
      minStage: 'mfa_verified',
      allowedRoles: ['owner', 'admin'],
      requireReauthMinutes: 5,
    }),
    async (req: AuthenticatedAdminRequest, res) => {
      const id = cleanText(req.params.id);
      if (!isValidId(id)) {
        res.status(400).json({ error: 'Invalid client ID.' });
        return;
      }
      const existing = await store.getClientById(id);
      if (!existing) {
        res.status(404).json({ error: 'Customer record not found.' });
        return;
      }
      const linkedHistory = await store.getClientInquiries(id);
      if (existing.orderStatus === 'Done' || linkedHistory.some((inquiry) => inquiry.status === 'Completed' || Boolean(inquiry.completedAt))) {
        res.status(409).json({ error: 'This customer has completed order history. Keep the customer record so the order history remains linked.' });
        return;
      }
      const outcome = await store.deleteClient(id);
      if (!outcome) {
        res.status(409).json({ error: 'This customer record cannot be deleted while it has completed order history.' });
        return;
      }
      await store.appendActivityLog({
        actorType: 'admin',
        actorId: req.admin!.id,
        actorIdentity: req.admin!.email,
        category: 'clients',
        action: 'CLIENT_DELETED',
        description: `Deleted client ${id}; anonymized ${outcome.archivedInquiryCount} linked inquiries.`,
        targetType: 'client',
        targetId: id,
        metadata: { archivedInquiryCount: outcome.archivedInquiryCount },
      });
      res.json(outcome);
    },
  );

  // Active Sessions Monitoring & Revocation
  router.get('/sessions', async (req: AuthenticatedAdminRequest, res) => {
    const sessions = await store.listAdminSessions(
      req.admin!.role === 'owner' ? undefined : req.admin!.id,
    );
    const active = sessions
      .filter((s) => !s.revokedAt && new Date(s.expiresAt).getTime() > Date.now())
      .map((s) => ({
        id: s.id,
        adminId: s.adminId,
        authStage: s.authStage,
        ipAddress: s.ipAddress,
        userAgent: s.userAgent,
        lastActiveAt: s.lastActiveAt,
        expiresAt: s.expiresAt,
        createdAt: s.createdAt,
        isCurrent: s.id === req.adminSession!.id,
      }));
    res.json({ sessions: active });
  });

  router.delete('/sessions/others', async (req: AuthenticatedAdminRequest, res) => {
    const count = await store.revokeAllOtherSessions(req.admin!.id, req.adminSession!.id);
    await store.appendSecurityLog({
      eventType: 'OTHER_SESSIONS_REVOKED',
      severity: 'info',
      actorIdentity: req.admin!.email,
      ipAddress: getClientIp(req),
      description: `Revoked ${count} other active session(s).`,
      targetId: req.admin!.id,
      details: { count },
    });
    res.json({ revokedCount: count });
  });

  router.delete('/sessions/:id', async (req: AuthenticatedAdminRequest, res) => {
    const id = cleanText(req.params.id);
    if (!isValidId(id)) {
      res.status(400).json({ error: 'Invalid session ID.' });
      return;
    }
    const all = await store.listAdminSessions(req.admin!.role === 'owner' ? undefined : req.admin!.id);
    const target = all.find((s) => s.id === id);
    if (!target) {
      res.status(404).json({ error: 'Session not found.' });
      return;
    }
    if (target.id === req.adminSession!.id) {
      res.status(409).json({ error: 'The current session cannot be revoked from this page. Use Log out to end it.' });
      return;
    }
    await store.revokeSession(id);
    await store.appendSecurityLog({
      eventType: 'SESSION_REVOKED',
      severity: 'info',
      actorIdentity: req.admin!.email,
      ipAddress: getClientIp(req),
      description: `Revoked session ${id}.`,
      targetId: id,
      details: {},
    });
    res.json({ revoked: true });
  });

  return router;
}
