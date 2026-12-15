import { createHmac, randomInt } from 'node:crypto';
import os from 'node:os';
import { Router } from 'express';
import type { BackendStore, CustomerAccountRecord, CustomerAddressInput, InquiryRecord, ServiceOrderFieldRecord, ServiceReviewRecord } from '../db/types.js';
import { logBackgroundDiagnostic, logServerDiagnostic } from '../utils/diagnostics.js';
const SINTRA_BOARD_SIZE_OPTIONS = ['A4 Sintra Board Stand', 'A4 Sintra Board Box', 'A3 Sintra Board Box'];

function imageOptionLabels(service: { imageOptions?: Array<{ fieldKey: string; label: string }> } | undefined, fieldKey: string, fallback: string[]): string[] {
  const labels = service?.imageOptions?.filter((option) => option.fieldKey === fieldKey).map((option) => option.label) ?? [];
  return labels.length ? labels : fallback;
}
import { getClientIp, IDLE_TIMEOUT_MS } from '../middleware/auth.js';
import { randomToken, sha256Hex, timingSafeEqualStr } from '../security/crypto.js';
import { CUSTOMER_COOKIE_NAME } from '../security/csrf.js';
import { enforceRateLimit } from '../security/rateLimit.js';
import { hashCustomerPassword, verifyCustomerPassword } from '../security/password.js';
import { sendCustomerEmailCode, sendCustomerPasswordResetCode } from '../services/email.js';
import { isFirebaseCustomerEmailVerified, sendFirebaseCustomerVerificationEmail } from '../services/firebaseVerification.js';
import {
  cleanText,
  isValidEmail,
  isValidId,
  isValidPhPhone,
  isSafeText,
  validateInquiryPayload,
  validateServiceOrderFieldAnswers,
  validateReplyPayload,
  validateReviewPayload,
  validateServiceReviewPayload,
} from '../security/validation.js';

interface GoogleTokenInfo {
  sub?: string;
  email?: string;
  email_verified?: string | boolean;
  name?: string;
  picture?: string;
  aud?: string;
}

function extractEmailFromText(value: string): string {
  return /[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}/i.exec(value)?.[0]?.toLowerCase() ?? '';
}

function normalizeCustomerContinuePath(value: unknown): string | undefined {
  if (typeof value !== 'string' || value.length > 500) return undefined;
  const path = value.trim();
  if (!path.startsWith('/') || path.startsWith('//') || path.startsWith('/login')) return undefined;
  return path;
}

function sanitizeAvatarUrl(raw: unknown): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 3_000_000) return undefined;
  if (trimmed.startsWith('data:')) {
    const match = /^data:image\/(?:png|jpeg|jpg|webp|gif);base64,([A-Za-z0-9+/=]+)$/i.exec(trimmed);
    if (!match || match[1]!.length * 0.75 > 2 * 1024 * 1024) return undefined;
  }
  if (/^(https:\/\/|\/services\/|data:image\/(?:png|jpeg|jpg|webp|gif);base64,)/i.test(trimmed)) {
    return trimmed;
  }
  return undefined;
}

const BAMBOO_ENGRAVING_FIELD_LABELS: Record<string, string> = {
  bambooEngravingText: 'Engraving text',
  bambooEngravingOrientation: 'Engraving orientation',
  bambooEngravingPlacement: 'Engraving placement',
  bambooEngravingFontFamily: 'Engraving font family',
  bambooEngravingFontSize: 'Engraving font size',
  bambooEngravingBold: 'Bold engraving',
  bambooEngravingHorizontalPosition: 'Engraving left/right position',
  bambooEngravingVerticalPosition: 'Engraving up/down position',
  bambooEngravingFlipHorizontal: 'Flip engraving horizontally',
  bambooEngravingFlipVertical: 'Flip engraving vertically',
};

function validateBambooEngravingAnswers(raw: unknown): { error: string | null; answers: Array<{ key: string; label: string; value: string }> } {
  if (raw === undefined || (Array.isArray(raw) && raw.length === 0)) return { error: null, answers: [] };
  if (!Array.isArray(raw) || raw.length > 10) return { error: 'Please review the hairbrush engraving details and try again.', answers: [] };

  const values = new Map<string, string>();
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry)) return { error: 'Please review the hairbrush engraving details and try again.', answers: [] };
    const item = entry as Record<string, unknown>;
    const key = typeof item.key === 'string' ? item.key : '';
    const value = typeof item.value === 'string' ? item.value.trim() : '';
    if (!Object.prototype.hasOwnProperty.call(BAMBOO_ENGRAVING_FIELD_LABELS, key) || values.has(key) || value.length > 500 || !isSafeText(value)) {
      return { error: 'Please review the hairbrush engraving details and try again.', answers: [] };
    }
    values.set(key, value);
  }

  const optionalKeys = new Set(['bambooEngravingBold', 'bambooEngravingFlipHorizontal', 'bambooEngravingFlipVertical']);
  const requiredKeys = Object.keys(BAMBOO_ENGRAVING_FIELD_LABELS).filter((key) => !optionalKeys.has(key));
  if (requiredKeys.some((key) => !values.has(key))) return { error: 'The hairbrush engraving details are incomplete. Return to the homepage and try again.', answers: [] };
  const text = values.get('bambooEngravingText') ?? '';
  const orientation = values.get('bambooEngravingOrientation') ?? '';
  const placement = values.get('bambooEngravingPlacement') ?? '';
  const fontFamily = values.get('bambooEngravingFontFamily') ?? '';
  const fontSize = Number(/^([0-9]{1,3})\s*px$/i.exec(values.get('bambooEngravingFontSize') ?? '')?.[1]);
  const horizontal = Number(values.get('bambooEngravingHorizontalPosition'));
  const vertical = Number(values.get('bambooEngravingVerticalPosition'));
  const bold = values.get('bambooEngravingBold') ?? 'No';
  const flipHorizontal = values.get('bambooEngravingFlipHorizontal') ?? 'No';
  const flipVertical = values.get('bambooEngravingFlipVertical') ?? 'No';
  if ((text !== '(none)' && text.length > 28)
    || !['Portrait', 'Landscape'].includes(orientation)
    || !['Handle (front)', 'Handle', 'Brush head'].includes(placement)
    || !['Arial', 'Georgia', 'Times New Roman', 'Verdana', 'Courier New'].includes(fontFamily)
    || !Number.isInteger(fontSize) || fontSize < 20 || fontSize > 600
    || !Number.isInteger(horizontal) || horizontal < -50 || horizontal > 50
    || !Number.isInteger(vertical) || vertical < -50 || vertical > 50
    || !['Yes', 'No'].includes(bold)
    || !['Yes', 'No'].includes(flipHorizontal)
    || !['Yes', 'No'].includes(flipVertical)) {
    return { error: 'One or more hairbrush engraving options are invalid. Return to the homepage and check your choices.', answers: [] };
  }

  return {
    error: null,
    answers: Object.entries(BAMBOO_ENGRAVING_FIELD_LABELS)
      .filter(([key]) => values.has(key) || optionalKeys.has(key))
      .map(([key, label]) => ({ key, label, value: values.get(key) ?? 'No' })),
  };
}

function customerProfilePayload(account: CustomerAccountRecord) {
  return {
    provider: account.googleSub ? 'google' as const : 'email' as const,
    phoneNumber: account.phoneNumber ?? null,
    preferredLanguage: account.preferredLanguage ?? null,
    onboardingCompletedAt: account.onboardingCompletedAt === undefined
      ? account.createdAt
      : account.onboardingCompletedAt,
  };
}

function publicServiceReviewPayload(
  review: ServiceReviewRecord,
  likes: { likeCount: number; likedByViewer: boolean } = { likeCount: 0, likedByViewer: false },
) {
  return {
    id: review.id,
    serviceId: review.serviceId,
    authorName: review.authorName,
    authorAvatarUrl: review.authorAvatarUrl,
    rating: review.rating,
    reviewText: review.reviewText,
    photoUrls: review.photoUrls,
    verifiedPurchase: true,
    createdAt: review.createdAt,
    likeCount: likes.likeCount,
    likedByViewer: likes.likedByViewer,
  };
}

function validateCustomerAddress(raw: unknown): { value?: CustomerAddressInput; error?: string } {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'Enter a valid address.' };
  const body = raw as Record<string, unknown>;
  const label = cleanText(body.label);
  const address = cleanText(body.address);
  const phoneNumber = cleanText(body.phoneNumber);
  const latitude = Number(body.latitude);
  const longitude = Number(body.longitude);
  if (label.length < 1 || label.length > 60 || !isSafeText(label)) return { error: 'Address label must be 1–60 safe characters.' };
  if (address.length < 3 || address.length > 500 || !isSafeText(address)) return { error: 'Enter a valid address (3–500 characters).' };
  if (!Number.isFinite(latitude) || latitude < -90 || latitude > 90 || !Number.isFinite(longitude) || longitude < -180 || longitude > 180) {
    return { error: 'Select a valid map location.' };
  }
  if (!isValidPhPhone(phoneNumber)) return { error: 'Enter a valid 11-digit Philippine mobile number starting with 09.' };
  return { value: { label, address, latitude, longitude, phoneNumber: phoneNumber.replace(/\D/g, '') } };
}

function validateCustomerAddressList(raw: unknown): { value?: CustomerAddressInput[]; error?: string } {
  if (!Array.isArray(raw) || raw.length > 5) return { error: 'At most five saved addresses can be imported.' };
  const addresses: CustomerAddressInput[] = [];
  for (const candidate of raw) {
    const validated = validateCustomerAddress(candidate);
    if (!validated.value) return { error: validated.error };
    addresses.push(validated.value);
  }
  return { value: addresses };
}

function sanitizeInquiryAttachment(raw: unknown, allowDocuments = false, maxImageSizeMb = 5, maxDocumentSizeMb = 3): string | undefined {
  if (typeof raw !== 'string') return undefined;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 7_500_000) return undefined;
  if (/^(https:\/\/|\/services\/|data:image\/(?:png|jpeg|jpg|webp|gif|avif|bmp);base64,)/i.test(trimmed)) {
    if (trimmed.startsWith('data:')) {
      const comma = trimmed.indexOf(',');
      const encodedBytes = comma >= 0 ? trimmed.length - comma - 1 : 0;
      if (encodedBytes * 0.75 > maxImageSizeMb * 1024 * 1024) return undefined;
    }
    return trimmed;
  }
  const documentDataUrl = /^data:(?:application\/pdf|application\/msword|application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document|text\/plain);base64,/i;
  if (allowDocuments && documentDataUrl.test(trimmed)) {
    const comma = trimmed.indexOf(',');
    const encodedBytes = comma >= 0 ? trimmed.length - comma - 1 : 0;
    if (encodedBytes * 0.75 <= maxDocumentSizeMb * 1024 * 1024) return trimmed;
  }
  return undefined;
}

function sanitizeAttachmentFileName(raw: unknown, dataUrl?: string): string | undefined {
  const mimeType = dataUrl?.match(/^data:([^;,]+);base64,/i)?.[1]?.toLowerCase();
  if (!mimeType) return undefined;
  const extensionByMimeType: Record<string, string> = {
    'image/png': 'png',
    'image/jpeg': 'jpg',
    'image/jpg': 'jpg',
    'image/webp': 'webp',
    'image/gif': 'gif',
    'image/avif': 'avif',
    'image/bmp': 'bmp',
    'application/pdf': 'pdf',
    'application/msword': 'doc',
    'application/vnd.openxmlformats-officedocument.wordprocessingml.document': 'docx',
    'text/plain': 'txt',
  };
  const extension = extensionByMimeType[mimeType];
  if (!extension) return undefined;
  const pathlessName = typeof raw === 'string'
    ? raw.trim().replace(/\\/g, '/').split('/').pop() ?? ''
    : '';
  const safeName = pathlessName.replace(/[<>:"|?*\u0000-\u001f\u007f]/g, '_').trim().slice(0, 120);
  const stem = safeName.replace(/\.[^.]*$/, '').replace(/[. ]+$/g, '') || 'customer-upload';
  return `${stem}.${extension}`;
}

async function isAnyAdminOnline(store: BackendStore): Promise<boolean> {
  const now = new Date();
  return store.hasOnlineAdminSession({
    now: now.toISOString(),
    activeAfter: new Date(now.getTime() - IDLE_TIMEOUT_MS).toISOString(),
  });
}

export function createPublicRouter(store: BackendStore): Router {
  const router = Router();
  const isProd = process.env.NODE_ENV === 'production';
  const cookieDomain = process.env.COOKIE_DOMAIN?.trim() || undefined;
  const customerCookieOptions = {
    httpOnly: true,
    sameSite: isProd ? 'none' as const : 'lax' as const,
    secure: isProd,
    path: '/',
    ...(cookieDomain ? { domain: cookieDomain } : {}),
  };
  const emailOtpLifetimeMs = 10 * 60 * 1000;

  function hashCustomerEmailCode(email: string, code: string): string {
    const secret = process.env.CUSTOMER_EMAIL_OTP_SECRET?.trim();
    if (!secret || secret.length < 32) {
      throw new Error('Customer email verification is not configured.');
    }
    return createHmac('sha256', secret).update(`${email}\0${code}`).digest('hex');
  }

  async function issueCustomerSession(account: CustomerAccountRecord, res: import('express').Response) {
    const token = randomToken(32);
    const now = new Date();
    const expiresAt = new Date(now.getTime() + 24 * 60 * 60 * 1000).toISOString();
    await store.createCustomerSession({
      customerAccountId: account.id,
      tokenHash: sha256Hex(token),
      lastActiveAt: now.toISOString(),
      expiresAt,
      revokedAt: null,
    });
    res.cookie(CUSTOMER_COOKIE_NAME, token, {
      ...customerCookieOptions,
      maxAge: 24 * 60 * 60 * 1000,
    });
  }

  async function getCustomerAccount(
    req: import('express').Request,
    res: import('express').Response,
    allowUnverified = false,
  ) {
    const token = req.cookies?.[CUSTOMER_COOKIE_NAME];
    if (typeof token !== 'string' || !token) return null;
    const customerSession = await store.findCustomerSessionByTokenHash(sha256Hex(token));
    if (!customerSession || customerSession.revokedAt || Date.now() >= new Date(customerSession.expiresAt).getTime()) {
      if (customerSession && !customerSession.revokedAt) await store.revokeCustomerSession(customerSession.id);
      res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
      return null;
    }
    const account = await store.findCustomerAccountById(customerSession.customerAccountId);
    if (!account) {
      await store.revokeCustomerSession(customerSession.id);
      res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
      return null;
    }
    if (account.accountStatus === 'banned') {
      await store.revokeCustomerSession(customerSession.id);
      res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
      return null;
    }
    if (!allowUnverified && !(account.emailVerified ?? Boolean(account.googleSub))) return null;
    if (Date.now() - new Date(customerSession.lastActiveAt).getTime() > 60_000) {
      await store.updateCustomerSession(customerSession.id, { lastActiveAt: new Date().toISOString() });
    }
    return account;
  }

  function customerOwnsInquiry(account: CustomerAccountRecord, inquiry: InquiryRecord): boolean {
    const inquiryEmail = (inquiry.customerEmail || extractEmailFromText(inquiry.customerContactSnapshot)).trim().toLowerCase();
    // Password accounts are created without proving control of their email address.
    // Let them access requests submitted after account creation, but do not expose
    // older email-matched requests that could belong to someone else.
    const canUseEmailMatch = Boolean(account.googleSub) ||
      new Date(inquiry.submittedAt).getTime() >= new Date(account.createdAt).getTime();
    return Boolean(
      (canUseEmailMatch && inquiryEmail && inquiryEmail === account.email.trim().toLowerCase()) ||
      (account.customerId && inquiry.customerId === account.customerId),
    );
  }

  function customerInquiryPayload(inquiry: InquiryRecord, account: CustomerAccountRecord) {
    return {
      id: inquiry.id,
      referenceCode: inquiry.referenceCode,
      customerId: null,
      customerNameSnapshot: account.fullName || inquiry.customerNameSnapshot,
      customerContactSnapshot: inquiry.customerContactSnapshot,
      customerEmail: account.email,
      customerAvatarUrl: account.avatarUrl,
      customerPhoneNumber: account.phoneNumber,
      isCustomerArchived: false,
      serviceId: inquiry.serviceId,
      orderItem: inquiry.orderItem,
      message: inquiry.message,
      orderFieldAnswers: inquiry.orderFieldAnswers ?? {},
      status: inquiry.status,
      completedAt: inquiry.completedAt ?? (inquiry.status === 'Completed' ? inquiry.updatedAt : null),
      adminSeenAt: inquiry.adminSeenAt ?? null,
      acceptedAt: inquiry.acceptedAt ?? null,
      quantity: inquiry.quantity ?? 1,
      totalPrice: inquiry.totalPrice ?? 0,
      reservationFee: inquiry.reservationFee ?? null,
      submittedAt: inquiry.submittedAt,
      updatedAt: inquiry.updatedAt,
      responses: inquiry.responses.map((response) => ({
        id: response.id,
        adminId: null,
        adminDisplayName: response.adminDisplayName,
        senderRole: response.senderRole,
        responseText: response.responseText,
        imageDataUrl: response.imageDataUrl,
        attachmentFileName: response.attachmentFileName,
        respondedAt: response.respondedAt,
      })),
    };
  }

  router.get('/health', async (_req, res) => {
    const [adminOnline, totalInquiries, completedRequestCount] = await Promise.all([
      isAnyAdminOnline(store),
      store.getTotalInquirySubmissions(),
      store.getCompletedInquiryCount(),
    ]);
    res.setHeader('Cache-Control', 'no-store');
    res.json({
      ok: true,
      instanceId: process.env.INSTANCE_ID?.trim() || `${os.hostname()}-${process.pid}`,
      adminOnline,
      totalInquiries,
      completedRequestCount,
      storage:
        process.env.SUPABASE_URL?.trim() && process.env.SUPABASE_SERVICE_ROLE_KEY?.trim()
          ? 'supabase'
          : 'local',
      timestamp: new Date().toISOString(),
    });
  });

  router.get('/services', async (_req, res) => {
    const services = await store.getServices();
    res.setHeader('Cache-Control', 'public, max-age=30, stale-while-revalidate=60');
    res.json({ services });
  });

  router.get('/shop-hours', async (_req, res) => {
    const shopHours = await store.getShopHours();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ timezone: 'Asia/Manila', schedule: shopHours.schedule, updatedAt: shopHours.updatedAt });
  });

  router.get('/service-overrides', async (_req, res) => {
    const overrides = await store.getServiceOverrides();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ overrides });
  });

  router.get('/blog-photos', async (_req, res) => {
    const photos = await store.listBlogPhotos(true);
    res.json({ photos });
  });

  router.get('/blog-posts', async (_req, res) => {
    const overrides = await store.listBlogPostOverrides();
    res.setHeader('Cache-Control', 'no-store');
    res.json({ overrides: overrides.map((post) => ({
      ...post,
      imageUrl: post.imageHidden ? null : post.imageUrl,
    })) });
  });

  router.get('/reviews', async (_req, res) => {
    const reviews = await store.listReviews();
    res.json({ reviews });
  });

  router.post('/reviews', async (req, res) => {
    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_review_create', [ip], 10, 600);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many reviews submitted. Please wait shortly.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateReviewPayload(body);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    const author = cleanText(body.author);
    const parts = author.split(/\s+/).filter(Boolean);
    const initials =
      parts.length === 0
        ? 'RJ'
        : parts.length === 1
          ? parts[0]!.slice(0, 2).toUpperCase()
          : `${parts[0]![0] ?? ''}${parts[parts.length - 1]![0] ?? ''}`.toUpperCase();

    const rawRole = cleanText(body.role);
    const normalizedRole =
      !rawRole || rawRole === 'Google Signed-In Client' ? 'Verified Customer' : rawRole;
    const review = await store.createReview({
      author,
      initials,
      role: normalizedRole,
      quote: cleanText(body.quote),
      rating: Number(body.rating ?? 5),
      avatarUrl: sanitizeAvatarUrl(body.avatarUrl),
    });

    res.status(201).json({ review });
  });

  router.get('/service-reviews', async (req, res) => {
    const serviceId = cleanText(req.query.serviceId);
    const includeAllServices = cleanText(req.query.scope) === 'all';
    const summaryOnly = cleanText(req.query.summary) === 'true';
    if (!includeAllServices && !isValidId(serviceId)) {
      res.status(400).json({ error: 'Choose a valid service.' });
      return;
    }
    const reviews = await store.listServiceReviews(includeAllServices ? undefined : serviceId);
    const ratingTotal = reviews.reduce((sum, review) => sum + review.rating, 0);
    const satisfactionRate = reviews.length
      ? Math.round((ratingTotal / (reviews.length * 5)) * 100)
      : null;
    let reviewPayloads: ReturnType<typeof publicServiceReviewPayload>[] | undefined;
    if (!summaryOnly) {
      const customer = await getCustomerAccount(req, res, true);
      const guestVoterId = cleanText(req.query.voterId);
      const voterHash = customer
        ? sha256Hex(`customer:${customer.id}`)
        : /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(guestVoterId)
          ? sha256Hex(`guest:${guestVoterId.toLowerCase()}`)
          : null;
      const likeSummaries = await store.getServiceReviewLikeSummaries(voterHash);
      const likesByReviewId = new Map(likeSummaries.map((summary) => [summary.reviewId, summary]));
      reviewPayloads = reviews.map((review) => {
        const summary = likesByReviewId.get(review.id);
        return publicServiceReviewPayload(review, summary ?? { likeCount: 0, likedByViewer: false });
      });
    }
    res.json({
      averageRating: reviews.length ? Math.round((ratingTotal / reviews.length) * 10) / 10 : null,
      reviewCount: reviews.length,
      satisfactionRate,
      ...(reviewPayloads ? { reviews: reviewPayloads } : {}),
    });
  });

  router.put('/service-reviews/:id/like', async (req, res) => {
    const reviewId = cleanText(req.params.id);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const guestVoterId = cleanText(body.voterId);
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(reviewId)) {
      res.status(400).json({ error: 'Choose a valid review.' });
      return;
    }
    if (typeof body.liked !== 'boolean') {
      res.status(400).json({ error: 'Choose whether you want to like this review.' });
      return;
    }
    const customer = await getCustomerAccount(req, res, true);
    if (!customer && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(guestVoterId)) {
      res.status(400).json({ error: 'Refresh the page and try liking this review again.' });
      return;
    }
    const voterHash = sha256Hex(customer ? `customer:${customer.id}` : `guest:${guestVoterId.toLowerCase()}`);
    const ipLimit = await enforceRateLimit(store, 'pub_service_review_like_ip', [getClientIp(req)], 60, 600);
    const voterLimit = await enforceRateLimit(store, 'pub_service_review_like_voter', [voterHash], 240, 3600);
    if (!ipLimit.allowed || !voterLimit.allowed) {
      const retryAfter = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, voterLimit.allowed ? 0 : voterLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({ error: 'Too many review likes in a short time. Please try again later.' });
      return;
    }
    const summary = await store.setServiceReviewLike(reviewId, voterHash, body.liked);
    if (!summary) {
      res.status(404).json({ error: 'This review is no longer available.' });
      return;
    }
    res.json({ likeCount: summary.likeCount, likedByViewer: summary.likedByViewer });
  });

  router.post('/service-reviews', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Sign in with your verified customer account to review an order.' });
      return;
    }

    const limit = await enforceRateLimit(store, 'pub_service_review_create', [account.id, getClientIp(req)], 5, 3600);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'You have submitted several reviews recently. Please try again later.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const validationError = validateServiceReviewPayload(body);
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const inquiryId = cleanText(body.inquiryId);
    const inquiry = await store.getInquiryById(inquiryId, { includeAttachments: false });
    if (!inquiry || !customerOwnsInquiry(account, inquiry)) {
      res.status(404).json({ error: 'That order was not found in your account history.' });
      return;
    }
    if (inquiry.serviceId === 'General Inquiry') {
      res.status(400).json({ error: 'Only completed service orders can be reviewed.' });
      return;
    }
    if (inquiry.status !== 'Completed') {
      res.status(409).json({ error: 'You can review this service after the order is marked completed.' });
      return;
    }
    if (await store.getServiceReviewByInquiry(inquiry.id)) {
      res.status(409).json({ error: 'You have already reviewed this order.' });
      return;
    }

    const photoDataUrls = body.photoDataUrls as string[] | undefined ?? [];
    const uploadedPhotoUrls: string[] = [];
    try {
      for (const imageDataUrl of photoDataUrls) {
        uploadedPhotoUrls.push(await store.savePublicImage('service-reviews', imageDataUrl));
      }
      const review = await store.createServiceReview({
        inquiryId: inquiry.id,
        customerAccountId: account.id,
        serviceId: inquiry.serviceId,
        authorName: account.fullName.trim().slice(0, 100),
        authorAvatarUrl: sanitizeAvatarUrl(account.avatarUrl),
        rating: Number(body.rating),
        reviewText: cleanText(body.reviewText),
        photoUrls: uploadedPhotoUrls,
      });
      res.status(201).json({ review: publicServiceReviewPayload(review) });
    } catch (error) {
      logServerDiagnostic('Service review save failed', req, res, error);
      await Promise.allSettled(uploadedPhotoUrls.map((imageUrl) => store.deletePublicImage(imageUrl)));
      const message = error instanceof Error ? error.message : '';
      if (/already been submitted/i.test(message)) {
        res.status(409).json({ error: 'You have already reviewed this order.' });
      } else if (/choose a valid JPG/i.test(message)) {
        res.status(400).json({ error: 'Choose a valid JPG, PNG, or WebP photo and try again.' });
      } else {
        res.status(503).json({ error: 'Your review could not be saved. Check your connection and try again.' });
      }
    }
  });

  router.patch('/service-reviews/:id', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Sign in with your verified customer account to edit a review.' });
      return;
    }

    const limit = await enforceRateLimit(store, 'pub_service_review_update', [account.id, getClientIp(req)], 10, 3600);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'You have saved several review updates recently. Please try again later.' });
      return;
    }

    const reviewId = cleanText(req.params.id);
    if (!isValidId(reviewId)) {
      res.status(400).json({ error: 'That review could not be found.' });
      return;
    }
    const existingReview = (await store.listCustomerServiceReviews(account.id)).find((review) => review.id === reviewId);
    if (!existingReview) {
      res.status(404).json({ error: 'That review could not be found in your account.' });
      return;
    }

    const inquiry = await store.getInquiryById(existingReview.inquiryId, { includeAttachments: false });
    if (!inquiry || inquiry.isCustomerArchived || !customerOwnsInquiry(account, inquiry)) {
      res.status(404).json({ error: 'That order was not found in your account history.' });
      return;
    }
    if (inquiry.status !== 'Completed' || inquiry.serviceId !== existingReview.serviceId) {
      res.status(409).json({ error: 'This review can no longer be edited because its order is unavailable.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const validationError = validateServiceReviewPayload({ ...body, inquiryId: existingReview.inquiryId });
    if (validationError) {
      res.status(400).json({ error: validationError });
      return;
    }

    const retainedPhotoUrls: unknown = body.photoUrls === undefined ? existingReview.photoUrls : body.photoUrls;
    if (
      !Array.isArray(retainedPhotoUrls) ||
      retainedPhotoUrls.length > 3 ||
      retainedPhotoUrls.some((url) => typeof url !== 'string' || !existingReview.photoUrls.includes(url)) ||
      new Set(retainedPhotoUrls).size !== retainedPhotoUrls.length
    ) {
      res.status(400).json({ error: 'Choose only photos already attached to this review.' });
      return;
    }
    const existingPhotoUrlsToKeep = retainedPhotoUrls as string[];
    const photoDataUrls = body.photoDataUrls as string[] | undefined ?? [];
    if (existingPhotoUrlsToKeep.length + photoDataUrls.length > 3) {
      res.status(400).json({ error: 'Upload up to 3 photos with your review.' });
      return;
    }

    const uploadedPhotoUrls: string[] = [];
    try {
      for (const imageDataUrl of photoDataUrls) {
        uploadedPhotoUrls.push(await store.savePublicImage('service-reviews', imageDataUrl));
      }
      const updatedReview = await store.updateServiceReview(existingReview.id, account.id, {
        rating: Number(body.rating),
        reviewText: cleanText(body.reviewText),
        photoUrls: [...existingPhotoUrlsToKeep, ...uploadedPhotoUrls],
      });
      if (!updatedReview) {
        await Promise.allSettled(uploadedPhotoUrls.map((imageUrl) => store.deletePublicImage(imageUrl)));
        res.status(404).json({ error: 'That review could not be found in your account.' });
        return;
      }
      const removedPhotoUrls = existingReview.photoUrls.filter((url) => !existingPhotoUrlsToKeep.includes(url));
      await Promise.allSettled(removedPhotoUrls.map((imageUrl) => store.deletePublicImage(imageUrl)));
      res.json({ review: publicServiceReviewPayload(updatedReview) });
    } catch (error) {
      logServerDiagnostic('Service review update failed', req, res, error);
      await Promise.allSettled(uploadedPhotoUrls.map((imageUrl) => store.deletePublicImage(imageUrl)));
      res.status(503).json({ error: 'Your review could not be saved. Check your connection and try again.' });
    }
  });

  router.post('/auth/email/signup', async (req, res) => {
    const ip = getClientIp(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = cleanText(body.email).toLowerCase();
    const firstName = cleanText(body.firstName);
    const middleName = cleanText(body.middleName);
    const lastName = cleanText(body.lastName);
    const phoneNumber = cleanText(body.phoneNumber).replace(/\D/g, '');
    const password = typeof body.password === 'string' ? body.password : '';
    const termsAccepted = body.termsAccepted === true;
    const requestedFullName = [firstName, middleName, lastName].filter(Boolean).join(' ');

    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (await store.findRemovedCustomerRestriction({ email })) {
      res.status(403).json({ code: 'ACCOUNT_REMOVED', error: 'This customer login account was removed. Contact the shop if you need help accessing your retained order history.' });
      return;
    }
    if (
      firstName.length < 1 || firstName.length > 60 || !isSafeText(firstName) ||
      lastName.length < 1 || lastName.length > 60 || !isSafeText(lastName) ||
      middleName.length > 60 || !isSafeText(middleName) ||
      requestedFullName.length > 100 ||
      !isValidPhPhone(phoneNumber)
    ) {
      res.status(400).json({ error: 'Enter valid first and last names and a Philippine mobile number starting with 09.' });
      return;
    }
    if (password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Password must be between 8 and 128 characters.' });
      return;
    }
    if (!termsAccepted) {
      res.status(400).json({ error: 'Accept the Terms of Service and Privacy Policy to create an account.' });
      return;
    }

    const ipLimit = await enforceRateLimit(store, 'pub_customer_signup_ip', [ip], 5, 900);
    const emailLimit = await enforceRateLimit(store, 'pub_customer_signup_email', [email], 3, 900);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, emailLimit.allowed ? 0 : emailLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many sign-up attempts. Please wait before trying again.' });
      return;
    }

    if (await store.findCustomerAccountByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists. Log in or use Forgot password.' });
      return;
    }

    let account: CustomerAccountRecord;
    try {
      account = await store.createPasswordCustomer({
        email,
        firstName,
        middleName: middleName || undefined,
        lastName,
        phoneNumber: phoneNumber || undefined,
        passwordHash: await hashCustomerPassword(password),
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : '';
      if (message.includes('already exists')) {
        res.status(409).json({ error: 'An account with this email already exists. Log in or use Forgot password.' });
        return;
      }
      throw error;
    }

    await store.appendActivityLog({
      actorType: 'customer',
      actorId: account.id,
      actorIdentity: account.email,
      category: 'customer_auth',
      action: 'CUSTOMER_PASSWORD_SIGNUP',
      description: `Customer ${account.fullName} created an account.`,
      targetType: 'customer_account',
      targetId: account.id,
      metadata: { ip, termsAccepted: true, emailVerified: false },
    });
    let emailVerified = Boolean(account.emailVerified ?? Boolean(account.googleSub));
    let emailSent = false;
    try {
      emailVerified = emailVerified || await isFirebaseCustomerEmailVerified(email);
      if (emailVerified) {
        await store.updateCustomerEmailVerified(email);
      } else {
        emailSent = await sendFirebaseCustomerVerificationEmail(
          email,
          account.fullName,
          normalizeCustomerContinuePath(body.returnTo),
        );
      }
    } catch (error) {
      logServerDiagnostic('Customer signup verification delivery failed', req, res, error);
    }

    await issueCustomerSession(account, res);
    res.status(201).json({
      customer: { id: account.id, fullName: account.fullName, email: account.email, ...customerProfilePayload(account) },
      emailVerified,
      verificationRequired: !emailVerified,
      emailSent,
      message: emailVerified
        ? 'Your email is verified. Your account is ready.'
        : emailSent
          ? 'We sent a verification link. Open it to activate your account.'
          : 'Your account was created, but we could not send the verification email. Use Resend verification email to try again.',
    });
  });

  router.post('/auth/email/login', async (req, res) => {
    const ip = getClientIp(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = cleanText(body.email).toLowerCase();
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email) || password.length < 1 || password.length > 128) {
      res.status(400).json({ error: 'Enter your email and password.' });
      return;
    }

    const ipLimit = await enforceRateLimit(store, 'pub_customer_password_login_ip', [ip], 20, 900);
    const emailLimit = await enforceRateLimit(store, 'pub_customer_password_login_email', [email], 10, 900);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, emailLimit.allowed ? 0 : emailLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many sign-in attempts. Please wait before trying again.' });
      return;
    }

    const account = await store.findCustomerAccountByEmail(email);
    const passwordMatches = account?.passwordHash
      ? await verifyCustomerPassword(password, account.passwordHash)
      : false;
    if (!account && await store.findRemovedCustomerRestriction({ email })) {
      res.status(403).json({ code: 'ACCOUNT_REMOVED', error: 'This customer login account was removed by the RJ Print HUB administrator. You no longer have access to this account.' });
      return;
    }
    if (!account || !passwordMatches) {
      res.status(401).json({ error: 'Email or password is incorrect. Google-only accounts can use Continue with Google.' });
      return;
    }
    if (account.accountStatus === 'banned') {
      res.status(403).json({ code: 'ACCOUNT_BANNED', error: 'This customer account is currently restricted. Contact the shop if you believe this is a mistake.' });
      return;
    }

    let emailVerified = Boolean(account.emailVerified ?? Boolean(account.googleSub));
    if (!emailVerified) {
      try {
        emailVerified = await isFirebaseCustomerEmailVerified(email);
        if (emailVerified) await store.updateCustomerEmailVerified(email);
      } catch (error) {
        logServerDiagnostic('Customer login verification check failed', req, res, error);
        res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again shortly.' });
        return;
      }
    }

    await store.appendActivityLog({
      actorType: 'customer',
      actorId: account.id,
      actorIdentity: account.email,
      category: 'customer_auth',
      action: 'CUSTOMER_PASSWORD_LOGIN',
      description: `Customer ${account.fullName} signed in with email and password.`,
      targetType: 'customer_account',
      targetId: account.id,
      metadata: { ip },
    });

    await issueCustomerSession(account, res);
    if (!emailVerified) {
      res.json({
        customer: { id: account.id, fullName: account.fullName, email: account.email, avatarUrl: account.avatarUrl, ...customerProfilePayload(account) },
        emailVerified: false,
        verificationRequired: true,
        message: 'Verify your email before using your customer account. You can resend the verification link below.',
      });
      return;
    }
    res.json({
      customer: {
        id: account.id,
        fullName: account.fullName,
        email: account.email,
        avatarUrl: account.avatarUrl,
        ...customerProfilePayload(account),
      },
    });
  });

  router.get('/auth/email/verification/status', async (req, res) => {
    const account = await getCustomerAccount(req, res, true);
    if (!account) {
      res.status(401).json({ error: 'Customer verification session not found. Please log in again.' });
      return;
    }

    let emailVerified = Boolean(account.emailVerified ?? Boolean(account.googleSub));
    if (!emailVerified) {
      try {
        emailVerified = await isFirebaseCustomerEmailVerified(account.email);
        if (emailVerified) await store.updateCustomerEmailVerified(account.email);
      } catch (error) {
        logServerDiagnostic('Customer email verification status check failed', req, res, error);
        res.status(503).json({ error: 'We could not check verification status right now. Please try again.' });
        return;
      }
    }

    res.json({
      verified: emailVerified,
      email: account.email,
      customer: emailVerified
        ? { id: account.id, fullName: account.fullName, email: account.email, avatarUrl: account.avatarUrl, ...customerProfilePayload(account) }
        : undefined,
    });
  });

  router.post('/auth/email/verification/resend', async (req, res) => {
    const account = await getCustomerAccount(req, res, true);
    if (!account) {
      res.status(401).json({ error: 'Customer verification session not found. Please log in again.' });
      return;
    }

    let emailVerified = Boolean(account.emailVerified ?? Boolean(account.googleSub));
    if (!emailVerified) {
      try {
        emailVerified = await isFirebaseCustomerEmailVerified(account.email);
        if (emailVerified) await store.updateCustomerEmailVerified(account.email);
      } catch (error) {
        logServerDiagnostic('Customer email verification resend check failed', req, res, error);
        res.status(503).json({ error: 'Email verification is temporarily unavailable. Please try again.' });
        return;
      }
    }
    if (emailVerified) {
      res.json({ verified: true, message: 'Your email is already verified.' });
      return;
    }

    const ip = getClientIp(req);
    const ipLimit = await enforceRateLimit(store, 'pub_customer_verification_resend_ip', [ip], 6, 900);
    const emailLimit = await enforceRateLimit(store, 'pub_customer_verification_resend_email', [account.email], 3, 900);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, emailLimit.allowed ? 0 : emailLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many verification emails requested. Please wait before trying again.' });
      return;
    }

    try {
      const sent = await sendFirebaseCustomerVerificationEmail(
        account.email,
        account.fullName,
        normalizeCustomerContinuePath((req.body as Record<string, unknown> | undefined)?.returnTo),
      );
      res.json({ verified: false, emailSent: sent, message: 'A new verification link has been sent to your email.' });
    } catch (error) {
      logServerDiagnostic('Customer verification email delivery failed', req, res, error);
      res.status(502).json({ error: 'We could not send the verification email. Please try again later.' });
    }
  });

  router.post('/auth/password/forgot', async (req, res) => {
    const ip = getClientIp(req);
    const email = cleanText((req.body as Record<string, unknown> | undefined)?.email).toLowerCase();
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    const ipLimit = await enforceRateLimit(store, 'pub_customer_password_reset_send_ip', [ip], 10, 900);
    const emailLimit = await enforceRateLimit(store, 'pub_customer_password_reset_send_email', [email], 3, 900);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, emailLimit.allowed ? 0 : emailLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many reset requests. Please wait before trying again.' });
      return;
    }
    const otpSecret = process.env.CUSTOMER_EMAIL_OTP_SECRET?.trim();
    const emailDeliveryConfigured = Boolean(
      otpSecret && otpSecret.length >= 32 && process.env.EMAIL_FROM?.trim() &&
      process.env.SMTP_HOST?.trim() && process.env.SMTP_USER?.trim() && process.env.SMTP_PASS?.trim(),
    );
    if (!emailDeliveryConfigured) {
      res.status(503).json({ error: 'Password reset email is not configured yet. Please contact the shop.' });
      return;
    }

    const account = await store.findCustomerAccountByEmail(email);
    if (account) {
      const code = String(randomInt(0, 10_000)).padStart(4, '0');
      const codeHash = hashCustomerEmailCode(email, code);
      const expiresAt = new Date(Date.now() + emailOtpLifetimeMs).toISOString();
      await store.saveCustomerEmailOtp({ email, codeHash, expiresAt, purpose: 'password_reset' });
      try {
        await sendCustomerPasswordResetCode(email, code);
      } catch {
        await store.consumeCustomerEmailOtp(email, codeHash);
        res.status(502).json({ error: 'We could not send the reset email. Please try again shortly.' });
        return;
      }
    }
    res.json({ message: 'If an account exists for that email, password reset instructions have been sent.' });
  });

  router.post('/auth/password/change', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Sign in again to change your password.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const currentPassword = typeof body.currentPassword === 'string' ? body.currentPassword : '';
    const newPassword = typeof body.newPassword === 'string' ? body.newPassword : '';
    if (!currentPassword || currentPassword.length > 128 || newPassword.length < 8 || newPassword.length > 128) {
      res.status(400).json({ error: 'Enter your current password and a new password between 8 and 128 characters.' });
      return;
    }

    const ip = getClientIp(req);
    const ipLimit = await enforceRateLimit(store, 'pub_customer_password_change_ip', [ip], 10, 900);
    const accountLimit = await enforceRateLimit(store, 'pub_customer_password_change_account', [account.id], 5, 900);
    if (!ipLimit.allowed || !accountLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, accountLimit.allowed ? 0 : accountLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many password change attempts. Please wait and try again.' });
      return;
    }

    if (!account.passwordHash) {
      res.status(400).json({ error: 'This account does not have a password. Use the sign-in provider linked to your account.' });
      return;
    }
    if (!(await verifyCustomerPassword(currentPassword, account.passwordHash))) {
      res.status(401).json({ error: 'Your current password is incorrect.' });
      return;
    }
    if (currentPassword === newPassword) {
      res.status(400).json({ error: 'Choose a new password that is different from your current password.' });
      return;
    }

    const updated = await store.updateCustomerPassword(account.email, await hashCustomerPassword(newPassword));
    if (!updated) {
      res.status(409).json({ error: 'We could not update this password. Please try again.' });
      return;
    }

    await store.revokeCustomerSessionsForAccount(account.id);
    await issueCustomerSession(account, res);
    await store.appendActivityLog({
      actorType: 'customer',
      actorId: account.id,
      actorIdentity: account.email,
      category: 'customer_auth',
      action: 'CUSTOMER_PASSWORD_CHANGE',
      description: `Customer ${account.fullName} changed their password.`,
      targetType: 'customer_account',
      targetId: account.id,
      metadata: { ip },
    });
    res.json({ message: 'Password changed successfully.' });
  });

  router.post('/auth/password/reset', async (req, res) => {
    const ip = getClientIp(req);
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = cleanText(body.email).toLowerCase();
    const code = cleanText(body.code);
    const password = typeof body.password === 'string' ? body.password : '';
    if (!isValidEmail(email) || !/^\d{4}$/.test(code) || password.length < 8 || password.length > 128) {
      res.status(400).json({ error: 'Enter a valid reset code and a password between 8 and 128 characters.' });
      return;
    }
    const ipLimit = await enforceRateLimit(store, 'pub_customer_password_reset_verify_ip', [ip], 15, 900);
    const emailLimit = await enforceRateLimit(store, 'pub_customer_password_reset_verify_email', [email], 5, 900);
    if (!ipLimit.allowed || !emailLimit.allowed) {
      const retryAfterSec = Math.max(ipLimit.allowed ? 0 : ipLimit.retryAfterSec, emailLimit.allowed ? 0 : emailLimit.retryAfterSec);
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many code attempts. Request a new reset code later.' });
      return;
    }
    const otpSecret = process.env.CUSTOMER_EMAIL_OTP_SECRET?.trim();
    if (!otpSecret || otpSecret.length < 32) {
      res.status(503).json({ error: 'Password reset is not configured yet. Please contact the shop.' });
      return;
    }
    const challenge = await store.getCustomerEmailOtp(email);
    if (!challenge || challenge.purpose !== 'password_reset' || new Date(challenge.expiresAt).getTime() <= Date.now()) {
      if (challenge?.purpose === 'password_reset') await store.consumeCustomerEmailOtp(email, challenge.codeHash);
      res.status(400).json({ error: 'This code has expired. Request a new one.' });
      return;
    }
    const codeHash = hashCustomerEmailCode(email, code);
    if (!timingSafeEqualStr(codeHash, challenge.codeHash)) {
      res.status(400).json({ error: 'That code is incorrect. Check the email and try again.' });
      return;
    }
    if (!(await store.consumeCustomerEmailOtp(email, codeHash))) {
      res.status(400).json({ error: 'This code was already used. Request a new one.' });
      return;
    }
    const account = await store.findCustomerAccountByEmail(email);
    if (!account) {
      res.status(400).json({ error: 'This reset request is no longer valid. Request a new code.' });
      return;
    }
    const updated = await store.updateCustomerPassword(email, await hashCustomerPassword(password));
    if (!updated) {
      res.status(400).json({ error: 'This reset request is no longer valid. Request a new code.' });
      return;
    }
    await store.revokeCustomerSessionsForAccount(account.id);
    await store.appendActivityLog({
      actorType: 'customer',
      actorId: account.id,
      actorIdentity: account.email,
      category: 'customer_auth',
      action: 'CUSTOMER_PASSWORD_RESET',
      description: `Customer ${account.fullName} reset their password.`,
      targetType: 'customer_account',
      targetId: account.id,
      metadata: { ip },
    });
    res.json({ message: 'Password updated. You can now log in with your new password.' });
  });

  router.post('/auth/google', async (req, res) => {
    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_google_auth', [ip], 15, 300);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many sign-in attempts. Try again shortly.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const credential = cleanText(body.credential);
    const authCode = cleanText(body.code);
    const configuredClientId = process.env.GOOGLE_CLIENT_ID?.trim();
    const configuredClientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();

    // Google Identity Services popup codes are bound to the origin that opened
    // the popup. Prefer the browser's Origin header over a caller-supplied
    // redirectUri so stale clients cannot redeem codes with the legacy
    // "postmessage" URI.
    let googleRedirectUri = '';
    const requestOrigin = req.get('origin');
    if (requestOrigin) {
      try {
        const originUrl = new URL(requestOrigin);
        if ((originUrl.protocol === 'https:' || originUrl.protocol === 'http:') && originUrl.origin !== 'null') {
          googleRedirectUri = originUrl.origin;
        }
      } catch {
        // Invalid or opaque origins are rejected below.
      }
    }

    let googleSub = '';
    let email = '';
    let fullName = '';
    let avatarUrl: string | undefined;

    if (authCode && configuredClientId && configuredClientSecret) {
      if (!googleRedirectUri) {
        res.status(400).json({ error: 'Restart Google sign-in from this website and try again.' });
        return;
      }
      try {
        const tokenResp = await fetch('https://oauth2.googleapis.com/token', {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
          signal: AbortSignal.timeout(10_000),
          body: new URLSearchParams({
            code: authCode,
            client_id: configuredClientId,
            client_secret: configuredClientSecret,
            redirect_uri: googleRedirectUri,
            grant_type: 'authorization_code',
          }),
        });
        if (!tokenResp.ok) {
          const googleError = (await tokenResp.json().catch(() => null)) as
            | { error?: string; error_description?: string }
            | null;
          console.warn('[Google OAuth] authorization-code exchange rejected', {
            requestId: res.locals.requestId,
            status: tokenResp.status,
            providerError: typeof googleError?.error === 'string' && /^[a-z0-9_-]{1,60}$/i.test(googleError.error)
              ? googleError.error
              : 'unspecified',
          });
          res.status(401).json({ error: 'Invalid Google authorization code.' });
          return;
        }
        const tokens = (await tokenResp.json()) as { access_token?: string; id_token?: string };
        if (tokens.access_token) {
          const userResp = await fetch('https://openidconnect.googleapis.com/v1/userinfo', {
            headers: { Authorization: `Bearer ${tokens.access_token}` },
            signal: AbortSignal.timeout(10_000),
          });
          if (!userResp.ok) {
            res.status(401).json({ error: 'Unable to fetch Google profile.' });
            return;
          }
          const info = (await userResp.json()) as GoogleTokenInfo;
          if (!info.sub || !info.email) {
            res.status(401).json({ error: 'Verified Google email required.' });
            return;
          }
          googleSub = info.sub;
          email = info.email.toLowerCase();
          fullName = info.name?.trim() || email.split('@')[0] || 'Google Customer';
          avatarUrl = info.picture;
        } else if (tokens.id_token) {
          const infoResp = await fetch(
            `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(tokens.id_token)}`,
            { signal: AbortSignal.timeout(10_000) },
          );
          if (!infoResp.ok) {
            res.status(401).json({ error: 'Invalid Google token.' });
            return;
          }
          const info = (await infoResp.json()) as GoogleTokenInfo;
          if (!info.sub || !info.email) {
            res.status(401).json({ error: 'Verified Google email required.' });
            return;
          }
          googleSub = info.sub;
          email = info.email.toLowerCase();
          fullName = info.name?.trim() || email.split('@')[0] || 'Google Customer';
          avatarUrl = info.picture;
        } else {
          res.status(401).json({ error: 'Google token exchange failed.' });
          return;
        }
      } catch (error) {
        logServerDiagnostic('Google authorization-code verification failed', req, res, error);
        res.status(502).json({ error: 'Unable to verify Google authorization right now.' });
        return;
      }
    } else if (credential) {
      try {
        const resp = await fetch(
          `https://oauth2.googleapis.com/tokeninfo?id_token=${encodeURIComponent(credential)}`,
          { signal: AbortSignal.timeout(10_000) },
        );
        if (!resp.ok) {
          res.status(401).json({ error: 'Invalid Google credential.' });
          return;
        }
        const info = (await resp.json()) as GoogleTokenInfo;
        if (configuredClientId && info.aud !== configuredClientId) {
          res.status(401).json({ error: 'Google token audience mismatch.' });
          return;
        }
        if (!info.sub || !info.email || (info.email_verified !== true && info.email_verified !== 'true')) {
          res.status(401).json({ error: 'Verified Google email required.' });
          return;
        }
        googleSub = info.sub;
        email = info.email.toLowerCase();
        fullName = info.name?.trim() || email.split('@')[0] || 'Google Customer';
        avatarUrl = info.picture;
      } catch (error) {
        logServerDiagnostic('Google credential verification failed', req, res, error);
        res.status(502).json({ error: 'Unable to verify Google token right now.' });
        return;
      }
    } else if (!configuredClientId || (authCode && !configuredClientSecret)) {
      res.status(503).json({ error: 'Google Sign-In is not configured on the server.' });
      return;
    } else {
      res.status(400).json({ error: 'Google credential token is required.' });
      return;
    }

    const removedRestriction = await store.findRemovedCustomerRestriction({ email, googleSub });
    if (removedRestriction) {
      res.status(403).json({ code: 'ACCOUNT_REMOVED', error: 'This customer login account was removed. Contact the shop if you need help accessing your retained order history.' });
      return;
    }
    const existingGoogleAccount = await store.findCustomerAccountByGoogleSub(googleSub);
    const existingEmailAccount = existingGoogleAccount ?? await store.findCustomerAccountByEmail(email);
    if (existingEmailAccount?.accountStatus === 'banned') {
      res.status(403).json({ code: 'ACCOUNT_BANNED', error: 'This customer account is currently restricted. Contact the shop if you believe this is a mistake.' });
      return;
    }

    const account = await store.upsertGoogleCustomer({
      googleSub,
      email,
      fullName,
      avatarUrl,
    });

    await store.appendActivityLog({
      actorType: 'customer',
      actorId: account.id,
      actorIdentity: account.email,
      category: 'customer_auth',
      action: 'CUSTOMER_GOOGLE_SIGNIN',
      description: `Customer ${account.fullName} signed in.`,
      targetType: 'customer_account',
      targetId: account.id,
      metadata: { ip },
    });

    await issueCustomerSession(account, res);

    res.json({
      customer: {
        id: account.id,
        fullName: account.fullName,
        email: account.email,
        avatarUrl: account.avatarUrl,
        ...customerProfilePayload(account),
      },
    });
  });

  router.post('/auth/profile', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_profile_update', [ip], 20, 300);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many profile updates. Wait a moment.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    if (typeof body.email === 'string' && body.email.trim().toLowerCase() !== account.email.toLowerCase()) {
      res.status(400).json({ error: 'Verify your new email address before changing it.' });
      return;
    }
    const hasPhoneNumber = Object.prototype.hasOwnProperty.call(body, 'phoneNumber');
    const phoneNumber = cleanText(body.phoneNumber).replace(/\D/g, '');
    if (hasPhoneNumber && phoneNumber && !isValidPhPhone(phoneNumber)) {
      res.status(400).json({ error: 'Enter an 11-digit Philippine mobile number starting with 09.' });
      return;
    }

    const hasAvatarUrl = Object.prototype.hasOwnProperty.call(body, 'avatarUrl');
    const hasFullName = Object.prototype.hasOwnProperty.call(body, 'fullName');
    const fullName = hasFullName ? cleanText(body.fullName) : undefined;
    if (fullName !== undefined && (fullName.length < 2 || fullName.length > 100 || !isSafeText(fullName))) {
      res.status(400).json({ error: 'Enter a name between 2 and 100 characters.' });
      return;
    }
    let avatarUrl: string | null | undefined;
    if (hasAvatarUrl) {
      avatarUrl = body.avatarUrl === null ? null : sanitizeAvatarUrl(body.avatarUrl);
      if (avatarUrl === undefined) {
        res.status(400).json({ error: 'Choose a supported profile image up to 2 MB.' });
        return;
      }
    }

    try {
      const updatedAccount = await store.updateCustomerProfileById(account.id, {
        ...(fullName !== undefined ? { fullName } : {}),
        ...(hasPhoneNumber ? { phoneNumber: phoneNumber || null } : {}),
        ...(hasAvatarUrl ? { avatarUrl: avatarUrl ?? null } : {}),
      });
      if (!updatedAccount) throw new Error('Saved profile could not be confirmed.');
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ ok: true, customer: {
        id: updatedAccount.id,
        fullName: updatedAccount.fullName,
        email: updatedAccount.email,
        avatarUrl: updatedAccount.avatarUrl,
        ...customerProfilePayload(updatedAccount),
      } });
    } catch (error) {
      logServerDiagnostic('Customer profile update failed', req, res, error);
      const message = error instanceof Error ? error.message : '';
      if (/already exists/i.test(message)) {
        res.status(409).json({ error: 'An account with this email already exists.' });
        return;
      }
      res.status(503).json({ error: hasPhoneNumber ? 'Unable to save your phone number. Please try again.' : 'Unable to save your profile. Please try again.' });
      return;
    }
  });

  router.post('/auth/profile/email/change', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const email = cleanText((req.body as Record<string, unknown> | undefined)?.email).toLowerCase();
    if (!isValidEmail(email)) {
      res.status(400).json({ error: 'Enter a valid email address.' });
      return;
    }
    if (email === account.email.toLowerCase()) {
      res.status(400).json({ error: 'That is already the email on your account.' });
      return;
    }
    const ip = getClientIp(req);
    const limits = await Promise.all([
      enforceRateLimit(store, 'pub_profile_email_change_ip', [ip], 10, 900),
      enforceRateLimit(store, 'pub_profile_email_change_account', [account.id], 5, 900),
      enforceRateLimit(store, 'pub_profile_email_change_target', [email], 3, 900),
    ]);
    if (limits.some((limit) => !limit.allowed)) {
      const retryAfterSec = Math.max(...limits.filter((limit) => !limit.allowed).map((limit) => limit.retryAfterSec));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many email change attempts. Please wait before trying again.' });
      return;
    }
    if (await store.findCustomerAccountByEmail(email)) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    try {
      const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
      const codeHash = hashCustomerEmailCode(email, code);
      const expiresAt = new Date(Date.now() + emailOtpLifetimeMs).toISOString();
      await store.saveCustomerEmailOtp({
        email,
        codeHash,
        expiresAt,
        purpose: 'email_change',
        payload: { accountId: account.id, oldEmail: account.email.toLowerCase() },
      });
      await sendCustomerEmailCode(email, code);
      res.json({ ok: true, email, message: 'A verification code was sent to your new email address.' });
    } catch (error) {
      logServerDiagnostic('Customer email verification code delivery failed', req, res, error);
      try {
        const challenge = await store.getCustomerEmailOtp(email);
        if (challenge?.purpose === 'email_change' && challenge.payload?.accountId === account.id) {
          await store.consumeCustomerEmailOtp(email, challenge.codeHash);
        }
      } catch { /* leave the original profile unchanged if cleanup is unavailable */ }
      const notConfigured = error instanceof Error && /not configured/i.test(error.message);
      res.status(notConfigured ? 503 : 502).json({
        error: notConfigured ? 'Email verification is not configured yet. Please contact the shop.' : 'We could not send a verification code. Check the address and try again.',
      });
    }
  });

  router.post('/auth/profile/email/verify', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const body = (req.body ?? {}) as Record<string, unknown>;
    const email = cleanText(body.email).toLowerCase();
    const code = cleanText(body.code);
    if (!isValidEmail(email) || !/^\d{6}$/.test(code)) {
      res.status(400).json({ error: 'Enter the six-digit code sent to your new email address.' });
      return;
    }
    const ip = getClientIp(req);
    const limits = await Promise.all([
      enforceRateLimit(store, 'pub_profile_email_verify_ip', [ip], 15, 900),
      enforceRateLimit(store, 'pub_profile_email_verify_account', [account.id], 8, 900),
    ]);
    if (limits.some((limit) => !limit.allowed)) {
      const retryAfterSec = Math.max(...limits.filter((limit) => !limit.allowed).map((limit) => limit.retryAfterSec));
      res.setHeader('Retry-After', String(retryAfterSec));
      res.status(429).json({ error: 'Too many verification attempts. Request a new code later.' });
      return;
    }
    const challenge = await store.getCustomerEmailOtp(email);
    if (!challenge || challenge.purpose !== 'email_change'
      || challenge.payload?.accountId !== account.id
      || challenge.payload?.oldEmail !== account.email.toLowerCase()
      || new Date(challenge.expiresAt).getTime() <= Date.now()) {
      if (challenge?.purpose === 'email_change' && challenge.payload?.accountId === account.id) {
        await store.consumeCustomerEmailOtp(email, challenge.codeHash);
      }
      res.status(400).json({ error: 'This verification code expired or is no longer valid. Request a new code.' });
      return;
    }
    const codeHash = hashCustomerEmailCode(email, code);
    if (!timingSafeEqualStr(codeHash, challenge.codeHash)) {
      res.status(400).json({ error: 'That code is incorrect. Check your email and try again.' });
      return;
    }
    const duplicate = await store.findCustomerAccountByEmail(email);
    if (duplicate && duplicate.id !== account.id) {
      res.status(409).json({ error: 'An account with this email already exists.' });
      return;
    }
    try {
      const updatedAccount = await store.updateCustomerProfileById(account.id, { email });
      if (!updatedAccount || updatedAccount.email.toLowerCase() !== email) throw new Error('Email update could not be confirmed.');
      await store.consumeCustomerEmailOtp(email, codeHash);
      await store.appendActivityLog({
        actorType: 'customer',
        actorId: account.id,
        actorIdentity: email,
        category: 'customer_profile',
        action: 'CUSTOMER_EMAIL_CHANGED',
        description: `Customer ${account.id} verified a new email address.`,
        targetType: 'customer_account',
        targetId: account.id,
        metadata: { previousEmail: account.email.toLowerCase(), ip },
      });
      res.setHeader('Cache-Control', 'private, no-store');
      res.json({ ok: true, customer: {
        id: updatedAccount.id,
        fullName: updatedAccount.fullName,
        email: updatedAccount.email,
        avatarUrl: updatedAccount.avatarUrl,
        ...customerProfilePayload(updatedAccount),
      } });
    } catch (error) {
      logServerDiagnostic('Verified customer email change failed', req, res, error);
      const message = error instanceof Error ? error.message : '';
      res.status(/already exists/i.test(message) ? 409 : 503).json({
        error: /already exists/i.test(message) ? 'An account with this email already exists.' : 'Unable to save your verified email change. Please try again.',
      });
    }
  });

  router.post('/auth/onboarding', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    if (account.onboardingCompletedAt) {
      res.status(409).json({ error: 'Customer onboarding is already complete.' });
      return;
    }

    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_customer_onboarding', [ip, account.email], 20, 300);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many onboarding updates. Please wait a moment.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const preferredLanguage = body.preferredLanguage;
    if (preferredLanguage !== 'en' && preferredLanguage !== 'tl') {
      res.status(400).json({ error: 'Choose English or Tagalog.' });
      return;
    }

    const hasPhoneNumber = Object.prototype.hasOwnProperty.call(body, 'phoneNumber');
    const phoneNumber = cleanText(body.phoneNumber).replace(/\D/g, '');
    if (hasPhoneNumber && !isValidPhPhone(phoneNumber)) {
      res.status(400).json({ error: 'Enter an 11-digit Philippine mobile number starting with 09.' });
      return;
    }

    const savedPhoneNumber = hasPhoneNumber ? phoneNumber : account.phoneNumber;
    const needsGooglePhone = Boolean(account.googleSub) && !savedPhoneNumber;
    const onboardingCompletedAt = needsGooglePhone ? undefined : new Date().toISOString();
    let updatedAccount: CustomerAccountRecord | null;
    try {
      await store.updateCustomerOnboarding({
        email: account.email,
        preferredLanguage,
        ...(hasPhoneNumber ? { phoneNumber } : {}),
        ...(onboardingCompletedAt ? { onboardingCompletedAt } : {}),
      });
      updatedAccount = await store.findCustomerAccountById(account.id);
      if (!updatedAccount || (hasPhoneNumber && updatedAccount.phoneNumber !== phoneNumber)) {
        throw new Error('Saved onboarding details could not be confirmed.');
      }
    } catch (error) {
      logServerDiagnostic('Customer onboarding update failed', req, res, error);
      res.status(503).json({ error: 'Unable to save your onboarding details. Please try again.' });
      return;
    }

    res.json({
      ok: true,
      customer: {
        phoneNumber: updatedAccount.phoneNumber ?? null,
        preferredLanguage: updatedAccount.preferredLanguage ?? null,
        onboardingCompletedAt: updatedAccount.onboardingCompletedAt ?? null,
      },
    });
  });

  router.get('/auth/customer/me', async (req, res) => {
    const rawToken = req.cookies?.[CUSTOMER_COOKIE_NAME];
    if (typeof rawToken === 'string' && rawToken) {
      const sessionTokenHash = sha256Hex(rawToken);
      const removed = await store.findRemovedCustomerRestriction({ sessionTokenHash });
      if (removed) {
        res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
        res.setHeader('Cache-Control', 'no-store');
        res.status(403).json({ code: 'ACCOUNT_REMOVED', error: 'This customer login account was removed. Contact the shop if you need help accessing your retained order history.' });
        return;
      }
      const storedSession = await store.findCustomerSessionByTokenHash(sessionTokenHash);
      if (storedSession) {
        const account = await store.findCustomerAccountById(storedSession.customerAccountId);
        if (account?.accountStatus === 'banned') {
          res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
          res.setHeader('Cache-Control', 'no-store');
          res.status(403).json({ code: 'ACCOUNT_BANNED', error: 'This customer account is currently restricted. Contact the shop if you believe this is a mistake.' });
          return;
        }
      }
    }
    const account = await getCustomerAccount(req, res, true);
    if (!account) {
      // This endpoint also hydrates an optional customer session on public
      // pages. Anonymous browsing is a normal state, so return an empty
      // session instead of a 401 that browsers log as a console error.
      res.setHeader('Cache-Control', 'no-store');
      res.json({ customer: null });
      return;
    }
    const emailVerified = Boolean(account.emailVerified ?? Boolean(account.googleSub));
    res.json({ customer: {
      id: account.id,
      fullName: account.fullName,
      email: account.email,
      avatarUrl: account.avatarUrl,
      ...customerProfilePayload(account),
      emailVerified,
      verificationRequired: !emailVerified,
    } });
  });

  router.get('/auth/customer/addresses', async (req, res) => {
    res.setHeader('Cache-Control', 'private, no-store');
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    try {
      const addresses = await store.listCustomerAddresses(account.id);
      res.json({ addresses: addresses.map(({ id, label, address, latitude, longitude, phoneNumber }) => ({
        id, label, address, latitude, longitude, phoneNumber,
      })) });
    } catch (error) {
      logServerDiagnostic('Customer saved addresses could not be loaded', req, res, error);
      res.status(503).json({ error: 'Unable to load saved addresses. Please try again.' });
    }
  });

  router.post('/auth/customer/addresses', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const validated = validateCustomerAddress(req.body);
    if (!validated.value) {
      res.status(400).json({ error: validated.error });
      return;
    }
    try {
      const address = await store.createCustomerAddress(account.id, validated.value);
      res.status(201).json({ address: {
        id: address.id, label: address.label, address: address.address,
        latitude: address.latitude, longitude: address.longitude, phoneNumber: address.phoneNumber,
      } });
    } catch (error) {
      if (!/five addresses|maximum of five/i.test(error instanceof Error ? error.message : '')) {
        logServerDiagnostic('Customer address save failed', req, res, error);
      }
      const message = error instanceof Error ? error.message : '';
      const isLimit = /five addresses|maximum of five/i.test(message);
      res.status(isLimit ? 409 : 503).json({ error: isLimit ? 'You can save up to five addresses.' : 'Unable to save this address. Please try again.' });
    }
  });

  router.post('/auth/customer/addresses/import', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const validated = validateCustomerAddressList((req.body as Record<string, unknown> | undefined)?.addresses);
    if (!validated.value) {
      res.status(400).json({ error: validated.error });
      return;
    }
    try {
      const result = await store.importCustomerAddresses(account.id, validated.value);
      res.json({
        imported: result.imported,
        addresses: result.addresses.map(({ id, label, address, latitude, longitude, phoneNumber }) => ({
          id, label, address, latitude, longitude, phoneNumber,
        })),
      });
    } catch (error) {
      logServerDiagnostic('Customer address import failed', req, res, error);
      res.status(503).json({ error: 'Unable to migrate saved addresses. Your browser copy is still available.' });
    }
  });

  router.delete('/auth/customer/addresses/:addressId', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required.' });
      return;
    }
    const addressId = cleanText(req.params.addressId);
    if (!isValidId(addressId)) {
      res.status(400).json({ error: 'Invalid address.' });
      return;
    }
    try {
      const deleted = await store.deleteCustomerAddress(account.id, addressId);
      if (!deleted) {
        res.status(404).json({ error: 'Saved address not found.' });
        return;
      }
      res.json({ ok: true });
    } catch (error) {
      logServerDiagnostic('Customer address removal failed', req, res, error);
      res.status(503).json({ error: 'Unable to remove this address. Please try again.' });
    }
  });

  router.post('/auth/customer/logout', async (req, res) => {
    const token = req.cookies?.[CUSTOMER_COOKIE_NAME];
    if (typeof token === 'string' && token) {
      const current = await store.findCustomerSessionByTokenHash(sha256Hex(token));
      if (current && !current.revokedAt) await store.revokeCustomerSession(current.id);
    }
    res.clearCookie(CUSTOMER_COOKIE_NAME, customerCookieOptions);
    res.json({ ok: true });
  });

  router.post('/inquiries', async (req, res) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    const submissionKey = typeof body.submissionKey === 'string' ? body.submissionKey.trim() : '';
    const idempotencyKey = req.get('Idempotency-Key')?.trim() ?? '';
    if (idempotencyKey && (
      !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(idempotencyKey)
      || submissionKey !== idempotencyKey
    )) {
      res.status(400).json({ error: 'The idempotency key must match this request’s submission key.' });
      return;
    }

    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_inquiry_create', [ip], 8, 600);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Too many inquiries submitted. Please wait before sending another.' });
      return;
    }

    if (submissionKey && !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(submissionKey)) {
      res.status(400).json({ error: 'This request could not be safely retried. Refresh the page and try again.' });
      return;
    }
    const signedInCustomer = await getCustomerAccount(req, res);
    const validationBody = {
      ...body,
      customerName: signedInCustomer?.fullName || body.customerName,
      contactInfo: signedInCustomer?.phoneNumber || cleanText(body.contactInfo) || signedInCustomer?.email || '',
      email: signedInCustomer?.email || body.email,
    };
    const validationErr = validateInquiryPayload(validationBody);
    if (validationErr) {
      res.status(400).json({ error: validationErr });
      return;
    }

    const selectedServiceId = cleanText(body.serviceId);
    const selectedService = selectedServiceId === 'General Inquiry'
      ? undefined
      : (await store.getServices()).find((service) => service.id === selectedServiceId);
    if (selectedService?.category === 'physical-services') {
      res.status(400).json({ error: 'This service is available in person at the shop and cannot be requested online.' });
      return;
    }
    const submittedContact = cleanText(body.contactInfo);
    const contactInfo = signedInCustomer?.phoneNumber || (selectedService
      ? (isValidPhPhone(submittedContact) ? submittedContact : '')
      : submittedContact || signedInCustomer?.email || '');
    if (selectedService && !isValidPhPhone(contactInfo)) {
      res.status(400).json({ error: 'Enter a valid 11-digit Philippine mobile number before submitting this order.' });
      return;
    }

    const isBlocked = await store.isCustomerBlocked({
      name: signedInCustomer?.fullName ?? cleanText(body.customerName),
      contact: contactInfo,
      email: signedInCustomer?.email ?? (cleanText(body.email) || undefined),
    });
    if (isBlocked) {
      res.status(403).json({ error: 'Unable to submit message at this time.' });
      return;
    }

    const hasLegacyServiceFields = Boolean(selectedService?.orderFields?.length);
    const configuredServiceFields = selectedService?.orderFields ?? [];
    const configuredKeychainFields = configuredServiceFields.filter((field) =>
      field.key !== 'keychainStyle'
        && field.label.trim().toLowerCase() !== 'keychain style'
        && field.key !== 'preferredDate'
        && !field.label.trim().toLowerCase().startsWith('preferred date'),
    );
    const configuredKeychainSize = configuredKeychainFields.find((field) => field.key === 'keychainDimensions');
    const keychainSizeOptions = imageOptionLabels(selectedService, 'keychainDimensions', ['3.3 × 8.3 cm', '3.6 × 6.2 cm']);
    const keychainSizeField: ServiceOrderFieldRecord = {
      ...(configuredKeychainSize ?? {}),
      key: 'keychainDimensions',
      label: 'Keychain size',
      kind: 'select',
      options: keychainSizeOptions,
      defaultValue: configuredKeychainSize?.defaultValue && keychainSizeOptions.includes(configuredKeychainSize.defaultValue)
        ? configuredKeychainSize.defaultValue
        : keychainSizeOptions[0],
      required: true,
    };
    const keychainFields: ServiceOrderFieldRecord[] = configuredKeychainFields.length
      ? configuredKeychainSize
        ? configuredKeychainFields.map((field) => field.key === 'keychainDimensions' ? keychainSizeField : field)
        : [...configuredKeychainFields, keychainSizeField]
      : [
          keychainSizeField,
          { key: 'printSides', label: 'Printed sides', kind: 'select', options: ['Front only', 'Front and back'], required: true },
          { key: 'artworkDetails', label: 'Artwork or personalization details', kind: 'textarea', placeholder: 'Add names, text, colors, or front/back design notes.', required: true, requiredWithoutArtwork: true, helperText: 'Enter these details or attach a file or image.' },
        ];
    if (!keychainFields.some((field) => field.kind === 'artwork')) {
      keychainFields.push({ key: 'artworkUpload', label: 'Upload Photo / Design', kind: 'artwork', required: true, artworkAccept: 'images', maxFileSizeMb: 5, helperText: 'JPG, PNG, WEBP, GIF, AVIF, or BMP.' });
    }
    const activeCalendarTemplates = selectedService?.calendarTemplates?.filter((template) => template.isActive) ?? [];
    const calendarFields: ServiceOrderFieldRecord[] = selectedServiceId === 'a4-calendar' && selectedService
      ? [
          ...(activeCalendarTemplates.length ? [{
            key: 'calendarTemplate', label: 'Template', kind: 'select' as const,
            options: activeCalendarTemplates.map((template) => template.name),
            defaultValue: activeCalendarTemplates[0]!.name, required: true,
          }] : []),
          ...(selectedService.orderFormConfigured
            ? configuredServiceFields.filter((field) => field.key !== 'calendarTemplate')
            : configuredServiceFields.length ? configuredServiceFields : [
                { key: 'calendarYear', label: 'Calendar year', kind: 'text' as const, placeholder: 'For example, 2027', required: true, validation: 'calendar-year' as const, maxLength: 4 },
                { key: 'calendarHeader', label: 'Header title or name', kind: 'text' as const, placeholder: 'Name, family title, business name, or event.' },
                { key: 'artworkDetails', label: 'Photo or calendar design details', kind: 'textarea' as const, placeholder: 'Describe the photo, header, or theme, or attach a file.', requiredWithoutArtwork: true, helperText: 'Enter these details or attach a file or image.' },
              ]).filter((field) => field.key !== 'calendarTemplate'),
        ]
      : [];
    const configuredMagnetStyle = configuredServiceFields.find((field) => field.key === 'magnetStyle');
    const configuredMagnetOptions = configuredMagnetStyle?.options?.map((option) => option.trim()).filter(Boolean);
    const magnetStyleOptions = imageOptionLabels(
      selectedService,
      'magnetStyle',
      configuredMagnetOptions?.length ? configuredMagnetOptions : ['Acrylic magnet', 'Flexible magnetic sheet', 'Custom magnet'],
    );
    const magnetStyleField: ServiceOrderFieldRecord = {
      ...(configuredMagnetStyle ?? {}),
      key: 'magnetStyle',
      label: configuredMagnetStyle?.label || 'Magnet style',
      kind: 'select',
      options: magnetStyleOptions,
      defaultValue: configuredMagnetStyle?.defaultValue && magnetStyleOptions.includes(configuredMagnetStyle.defaultValue)
        ? configuredMagnetStyle.defaultValue
        : magnetStyleOptions[0],
      required: true,
    };
    const magnetFields: ServiceOrderFieldRecord[] = selectedServiceId === 'refrigerator-magnets' && selectedService
      ? [
          magnetStyleField,
          ...(selectedService.orderFormConfigured || configuredServiceFields.length
            ? configuredServiceFields.filter((field) => field.key !== 'magnetStyle')
            : [
                { key: 'magnetDimensions', label: 'Magnet size', kind: 'text' as const, placeholder: 'Catalog sizes: 2.7 × 3.5 in · 3 × 4 in or enter another size.', required: true },
                { key: 'magnetShape', label: 'Shape', kind: 'select' as const, options: ['Rectangle', 'Rounded rectangle', 'Custom shape'], required: true },
                { key: 'artworkDetails', label: 'Artwork or personalization details', kind: 'textarea' as const, placeholder: 'Add names, event details, colors, or design notes.', requiredWithoutArtwork: true, helperText: 'Enter these details or attach a file or image.' },
              ]),
        ]
      : [];
    const documentPrintManagedKeys = new Set([
      'printSize', 'colorMode', 'customColorDetails', 'printSides', 'paperType',
      'pageCount', 'coloredPageCount', 'numberOfCopies', 'artworkDetails', 'artworkUpload',
    ]);
    const documentPrintAdditionalFields = configuredServiceFields.filter((field) =>
      !documentPrintManagedKeys.has(field.key)
        && field.kind !== 'artwork'
        && field.key !== 'preferredDate'
        && !field.label.trim().toLowerCase().startsWith('preferred date'),
    );
    const configuredDocumentPrintNotes = configuredServiceFields.find((field) => field.key === 'artworkDetails' && field.kind === 'textarea');
    const configuredDocumentPrintArtwork = configuredServiceFields.find((field) => field.kind === 'artwork');
    const configuredSintraBoardSize = configuredServiceFields.find((field) => field.key === 'boardSize' && field.kind === 'select');
    const sintraBoardSizeOptions = imageOptionLabels(selectedService, 'boardSize', SINTRA_BOARD_SIZE_OPTIONS);
    const sintraRemainingFields = configuredServiceFields.filter((field) =>
      field.key !== 'boardSize'
        && field.key !== 'boardThickness'
        && field.key !== 'holographicFinish'
        && !['board thickness', 'holographic finish'].includes(field.label.trim().toLowerCase())
        && field.key !== 'preferredDate'
        && !field.label.trim().toLowerCase().startsWith('preferred date'),
    );
    const sintraOrientationField = sintraRemainingFields.find((field) => field.key === 'orientation')
      ?? { key: 'orientation', label: 'Orientation', kind: 'select' as const, options: ['Portrait', 'Landscape'], required: true };
    const sintraFollowingFields: ServiceOrderFieldRecord[] = sintraRemainingFields.length
      ? sintraRemainingFields.filter((field) => field.key !== 'orientation')
      : [{ key: 'artworkDetails', label: 'Artwork or display details', kind: 'textarea', placeholder: 'Describe the artwork, text, or display use.', required: true, requiredWithoutArtwork: true, helperText: 'Enter these details or attach a file or image.' }];
    const sintraFields: ServiceOrderFieldRecord[] = [
      {
        ...(configuredSintraBoardSize ?? {}),
        key: 'boardSize',
        label: 'Board size',
        kind: 'select',
        options: sintraBoardSizeOptions,
        required: true,
        defaultValue: configuredSintraBoardSize?.defaultValue && sintraBoardSizeOptions.includes(configuredSintraBoardSize.defaultValue)
          ? configuredSintraBoardSize.defaultValue
          : sintraBoardSizeOptions[0],
      },
      sintraOrientationField,
      ...sintraFollowingFields,
    ];
    if (!sintraFields.some((field) => field.kind === 'artwork')) {
      sintraFields.push({ key: 'artworkUpload', label: 'Upload Photo / Design', kind: 'artwork', required: true, artworkAccept: 'images', maxFileSizeMb: 5, helperText: 'JPG, PNG, WEBP, GIF, AVIF, or BMP.' });
    }
    const laserEngravingPlacements: Record<string, string[]> = {
      'Wooden Hair Brush': ['Brush back', 'Handle'],
      'Wooden Pen': ['Pen barrel', 'Clip side'],
      'Wooden Fan': ['Fan panels', 'Handle'],
    };
    const laserItemOptions = imageOptionLabels(selectedService, 'engravingItem', Object.keys(laserEngravingPlacements));
    const configuredLaserItem = configuredServiceFields.find((field) => field.key === 'engravingItem');
    const configuredLaserPlacement = configuredServiceFields.find((field) => field.key === 'engravingPlacement');
    const laserItemField: ServiceOrderFieldRecord = {
      ...(configuredLaserItem ?? {}),
      key: 'engravingItem',
      label: 'Item to engrave',
      kind: 'select',
      options: laserItemOptions,
      defaultValue: laserItemOptions.includes(configuredLaserItem?.defaultValue ?? '')
        ? configuredLaserItem?.defaultValue
        : laserItemOptions[0],
      required: true,
      requiredWithoutArtwork: false,
      condition: undefined,
    };
    const laserPlacementField: ServiceOrderFieldRecord = {
      ...(configuredLaserPlacement ?? {}),
      key: 'engravingPlacement',
      label: 'Engraving placement',
      kind: 'select',
      options: laserEngravingPlacements['Wooden Hair Brush'],
      defaultValue: laserEngravingPlacements['Wooden Hair Brush']?.includes(configuredLaserPlacement?.defaultValue ?? '')
        ? configuredLaserPlacement?.defaultValue
        : laserEngravingPlacements['Wooden Hair Brush']?.[0],
      required: true,
      requiredWithoutArtwork: false,
      condition: undefined,
    };
    const laserEngravingTextField: ServiceOrderFieldRecord = {
      key: 'engravingText',
      label: 'Engraving text or design details',
      kind: 'textarea',
      placeholder: 'Enter the exact text, name, or describe the artwork.',
      required: true,
      requiredWithoutArtwork: true,
      helperText: 'Enter the text or attach a logo/artwork file.',
    };
    const laserEngravingFontField: ServiceOrderFieldRecord = {
      key: 'engravingFont',
      label: 'Engraving style',
      kind: 'select',
      options: ['Simple lettering', 'Script lettering', 'Logo or artwork', 'Confirm with shop'],
      required: true,
    };
    const laserFields: ServiceOrderFieldRecord[] = configuredServiceFields.length
      ? configuredServiceFields
        .filter((field) => field.key !== 'preferredDate' && !field.label.trim().toLowerCase().startsWith('preferred date'))
        .map((field) => field.key === 'engravingItem' ? laserItemField : field.key === 'engravingPlacement' ? laserPlacementField : field)
      : [laserItemField, laserEngravingTextField, laserPlacementField, laserEngravingFontField];
    if (configuredServiceFields.length) {
      const configuredLaserKeys = new Set(configuredServiceFields.map((field) => field.key));
      if (!configuredLaserKeys.has('engravingItem')) laserFields.unshift(laserItemField);
      if (!configuredLaserKeys.has('engravingText')) laserFields.push(laserEngravingTextField);
      if (!configuredLaserKeys.has('engravingPlacement')) laserFields.push(laserPlacementField);
      if (!configuredLaserKeys.has('engravingFont')) laserFields.push(laserEngravingFontField);
    }
    const selectedServiceOrderFields: ServiceOrderFieldRecord[] = selectedServiceId === 'a4-calendar' && selectedService
      ? calendarFields
      : selectedServiceId === 'refrigerator-magnets' && selectedService
        ? magnetFields
      : selectedServiceId === 'document-printing' && selectedService
      ? [
          { key: 'paperType', label: 'Paper Type', kind: 'select' as const, options: ['A2', 'A4', 'A3', 'Short', 'Long'], required: true },
          { key: 'pageCount', label: 'How many pages?', kind: 'number' as const, placeholder: 'Enter the total number of pages.', required: true, min: 1, max: 9999, validation: 'positive-whole-number' as const },
          { key: 'coloredPageCount', label: 'How many of those pages are colored?', kind: 'number' as const, placeholder: 'Enter 0 if none are colored.', required: true, min: 0, max: 9999, validation: 'whole-number' as const },
          { key: 'numberOfCopies', label: 'Number of copies', kind: 'number' as const, placeholder: 'Enter the number of copies.', required: true, min: 1, max: 999, validation: 'positive-whole-number' as const },
          ...documentPrintAdditionalFields,
          {
            ...(configuredDocumentPrintNotes ?? { key: 'artworkDetails', label: 'Instruction (Optional)', kind: 'textarea' as const, placeholder: 'Describe any optional details about the pages or photos to print.' }),
            label: 'Instruction (Optional)',
            required: false,
            requiredWithoutArtwork: false,
            condition: undefined,
            helperText: 'Add any optional notes for your print job.',
          },
          {
            ...(configuredDocumentPrintArtwork ?? { key: 'artworkUpload', label: 'Upload File or Image', kind: 'artwork' as const }),
            key: 'artworkUpload',
            label: 'Upload File or Image',
            kind: 'artwork' as const,
            required: true,
            condition: undefined,
            artworkAccept: 'documents-and-images' as const,
            maxFileSizeMb: configuredDocumentPrintArtwork?.maxFileSizeMb ?? 5,
            helperText: 'PDF, DOC, DOCX, TXT, JPG, PNG, WEBP, GIF, AVIF, or BMP.',
          },
        ]
      : selectedServiceId === 'sintra-board' && selectedService
        ? sintraFields
        : selectedServiceId === 'custom-keychains' && selectedService
          ? keychainFields
        : selectedServiceId === 'laser-engraving' && selectedService
          ? laserFields
        : [...configuredServiceFields];
    for (let index = selectedServiceOrderFields.length - 1; index >= 0; index -= 1) {
      const field = selectedServiceOrderFields[index];
      if (field?.key === 'preferredDate' || field?.label.trim().toLowerCase().startsWith('preferred date')) {
        selectedServiceOrderFields.splice(index, 1);
      }
    }
    if (!selectedService?.orderFormConfigured && hasLegacyServiceFields) {
      for (let index = 0; index < selectedServiceOrderFields.length; index += 1) {
        const field = selectedServiceOrderFields[index]!;
        if (field.key === 'calendarYear') {
          selectedServiceOrderFields[index] = { ...field, validation: field.validation ?? 'calendar-year', maxLength: field.maxLength ?? 4 };
        }
      }
    }
    const rawOrderAnswers = Array.isArray(body.orderFieldAnswers)
      ? body.orderFieldAnswers.filter((raw) => {
        if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
        const answer = raw as Record<string, unknown>;
        const key = typeof answer.key === 'string' ? answer.key : '';
        const label = typeof answer.label === 'string' ? answer.label.trim().toLowerCase() : '';
        return key !== 'preferredDate'
          && !(selectedServiceId === 'sintra-board' && ['boardThickness', 'holographicFinish'].includes(key))
          && !label.startsWith('preferred date')
          && !(selectedServiceId === 'sintra-board' && ['board thickness', 'holographic finish'].includes(label));
      })
      : [];
    const bambooEngravingAnswersRaw = selectedServiceId === 'laser-engraving'
      ? rawOrderAnswers.filter((raw) => raw && typeof raw === 'object' && !Array.isArray(raw)
        && String((raw as Record<string, unknown>).key ?? '').startsWith('bambooEngraving'))
      : [];
    const sharedFulfillmentKeys = new Set(['requestFulfillmentMethod', 'requestDeliveryAddress']);
    const serviceOrderAnswersRaw = rawOrderAnswers.filter((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return true;
      const key = String((raw as Record<string, unknown>).key ?? '');
      return !sharedFulfillmentKeys.has(key) && !key.startsWith('bambooEngraving');
    });
    const submittedOrderValues = new Map(rawOrderAnswers.flatMap((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
      const answer = raw as Record<string, unknown>;
      return typeof answer.key === 'string' && typeof answer.value === 'string'
        ? [[answer.key, answer.value] as const]
        : [];
    }));
    if (selectedServiceId === 'laser-engraving') {
      const placementField = selectedServiceOrderFields.find((field) => field.key === 'engravingPlacement');
      if (placementField) {
        placementField.options = laserEngravingPlacements[submittedOrderValues.get('engravingItem') ?? '']
          ?? laserEngravingPlacements['Wooden Hair Brush'];
      }
    }
    const submittedMessage = cleanText(body.message);
    const savedMessage = selectedServiceId === 'sintra-board'
      ? submittedMessage.split(/\r?\n/)
        .filter((line) => !/^\s*[•*-]?\s*(?:board thickness|holographic finish)\s*:/i.test(line))
        .join('\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim()
      : submittedMessage;
    if (!selectedService?.orderFormConfigured && hasLegacyServiceFields && selectedServiceId === 'mug-customization' && !selectedServiceOrderFields.some((field) => field.key === 'mugPackaging')) {
      selectedServiceOrderFields.push({
        key: 'mugPackaging',
        label: 'Mug packaging',
        kind: 'select',
        options: imageOptionLabels(selectedService, 'mugPackaging', ['No Box', 'With Box']),
        defaultValue: imageOptionLabels(selectedService, 'mugPackaging', ['No Box', 'With Box'])[0],
        required: true,
      });
    }
    if (selectedService) {
      const artworkIsRequired = selectedServiceId !== 'souvenir-making';
      const artworkFields = selectedServiceOrderFields
        .map((field, index) => ({ field, index }))
        .filter(({ field }) => field.kind === 'artwork');
      if (artworkFields.length === 0) {
        const isDocumentPrint = selectedServiceId === 'document-printing';
        selectedServiceOrderFields.push({
          key: 'artworkUpload',
          label: isDocumentPrint ? 'Upload File or Image' : 'Upload Photo / Design',
          kind: 'artwork',
          required: artworkIsRequired,
          artworkAccept: isDocumentPrint ? 'documents-and-images' : 'images',
          maxFileSizeMb: 5,
          helperText: isDocumentPrint
            ? 'PDF, DOC, DOCX, TXT, JPG, PNG, WEBP, GIF, AVIF, or BMP.'
            : 'JPG, PNG, WEBP, GIF, AVIF, or BMP.',
        });
      } else {
        for (const { field, index } of artworkFields) {
          selectedServiceOrderFields[index] = {
            ...field,
            required: artworkIsRequired,
            requiredWithoutArtwork: false,
            condition: undefined,
            maxFileSizeMb: field.maxFileSizeMb ?? 5,
          };
        }
      }
    }
    const visibleArtworkField = selectedServiceOrderFields.find((field) => {
      if (field.kind !== 'artwork') return false;
      if (!field.condition) return true;
      const parentField = selectedServiceOrderFields.find((candidate) => candidate.key === field.condition?.fieldKey);
      const parentValue = submittedOrderValues.get(field.condition.fieldKey) ?? (parentField?.kind === 'checkbox' ? 'false' : '');
      return parentValue === field.condition.value;
    });
    const allowDocumentAttachment = Boolean(selectedService && (
      visibleArtworkField?.artworkAccept === 'documents-and-images' ||
      (!selectedService.orderFormConfigured && selectedServiceId === 'document-printing')
    ));
    const maxImageSizeMb = visibleArtworkField?.maxFileSizeMb ?? 5;
    const maxDocumentSizeMb = Math.min(maxImageSizeMb, 3);
    const hasSubmittedAttachment = typeof body.imageDataUrl === 'string' && Boolean(body.imageDataUrl.trim());
    const sanitizedAttachment = sanitizeInquiryAttachment(
      body.imageDataUrl,
      allowDocumentAttachment,
      maxImageSizeMb,
      maxDocumentSizeMb,
    );
    if (hasSubmittedAttachment && !sanitizedAttachment) {
      res.status(400).json({
        error: allowDocumentAttachment
          ? 'The attachment is too large or is not a supported file. Use an image up to 5 MB or a document up to 3 MB.'
          : 'The image is too large or is not a supported file. Choose a supported image up to 5 MB.',
      });
      return;
    }
    const hasUploadedArtworkAnswer = Boolean(visibleArtworkField && submittedOrderValues.get(visibleArtworkField.key)?.trim());
    if (selectedService && selectedServiceId !== 'souvenir-making'
      && (!visibleArtworkField || !sanitizedAttachment || !hasUploadedArtworkAnswer)) {
      res.status(400).json({ error: 'Upload a photo or file before submitting this request.' });
      return;
    }
    const configuredAnswers = validateServiceOrderFieldAnswers(
      selectedServiceOrderFields,
      serviceOrderAnswersRaw,
      Boolean(sanitizedAttachment?.startsWith('data:')),
      Boolean(selectedService && !['document-printing', 'sintra-board', 'laser-engraving', 'a4-calendar', 'refrigerator-magnets'].includes(selectedServiceId) && !selectedService.orderFormConfigured && !hasLegacyServiceFields),
    );
    if (configuredAnswers.error) {
      res.status(400).json({ error: configuredAnswers.error });
      return;
    }
    const bambooEngravingAnswers = validateBambooEngravingAnswers(bambooEngravingAnswersRaw);
    if (bambooEngravingAnswers.error) {
      res.status(400).json({ error: bambooEngravingAnswers.error });
      return;
    }
    const fulfillmentAnswerKeys = rawOrderAnswers.flatMap((raw) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return [];
      const key = String((raw as Record<string, unknown>).key ?? '');
      return sharedFulfillmentKeys.has(key) ? [key] : [];
    });
    if (new Set(fulfillmentAnswerKeys).size !== fulfillmentAnswerKeys.length) {
      res.status(400).json({ error: 'Please choose one fulfillment method and delivery address.' });
      return;
    }
    const rawFulfillmentMethod = submittedOrderValues.get('requestFulfillmentMethod');
    const normalizedFulfillmentMethod = rawFulfillmentMethod?.trim().toLowerCase();
    if (rawFulfillmentMethod !== undefined && !['delivery', 'pick-up', 'pickup'].includes(normalizedFulfillmentMethod ?? '')) {
      res.status(400).json({ error: 'Choose Delivery or Pick-up for your request.' });
      return;
    }
    const fulfillmentAnswers: Array<{ key: string; label: string; value: string }> = [];
    if (rawFulfillmentMethod !== undefined) {
      const isDeliveryRequest = normalizedFulfillmentMethod === 'delivery';
      fulfillmentAnswers.push({
        key: 'requestFulfillmentMethod',
        label: 'Delivery or pick-up',
        value: isDeliveryRequest ? 'Delivery' : 'Pick-up',
      });
      if (isDeliveryRequest) {
        const deliveryAddress = cleanText(submittedOrderValues.get('requestDeliveryAddress') ?? '');
        if (!deliveryAddress || deliveryAddress.length > 500 || !/\bandili\b/i.test(deliveryAddress)) {
          res.status(400).json({ error: 'Delivery is available only for addresses in Andili, Mawab. Pick-up is available for other locations.' });
          return;
        }
        fulfillmentAnswers.push({ key: 'requestDeliveryAddress', label: 'Delivery Address', value: deliveryAddress });
      }
    }
    const savedOrderAnswers = [...configuredAnswers.answers, ...bambooEngravingAnswers.answers, ...fulfillmentAnswers];
    const submittedOrderAnswers = new Map(configuredAnswers.answers.map((answer) => [answer.key, answer.value]));
    if (selectedServiceId === 'document-printing') {
      const pageCount = Number(submittedOrderAnswers.get('pageCount'));
      const coloredPageCount = Number(submittedOrderAnswers.get('coloredPageCount'));
      if (!Number.isInteger(pageCount) || pageCount < 1 || pageCount > 9999) {
        res.status(400).json({ error: 'Enter a valid total page count.' });
        return;
      }
      if (!Number.isInteger(coloredPageCount) || coloredPageCount < 0 || coloredPageCount > pageCount) {
        res.status(400).json({ error: 'Colored pages cannot exceed the total page count.' });
        return;
      }
      const copies = Number(submittedOrderAnswers.get('numberOfCopies'));
      if (!Number.isInteger(copies) || copies < 1 || copies > 999) {
        res.status(400).json({ error: 'Enter a valid number of copies.' });
        return;
      }
    }

    const qtyRaw = Number(body.quantity);
    const totalRaw = Number(body.totalPrice);
    const resRaw = body.reservationFee !== undefined && body.reservationFee !== null ? Number(body.reservationFee) : undefined;
    let inquiry;
    try {
      inquiry = await store.createInquiry({
        customerName: signedInCustomer?.fullName ?? cleanText(body.customerName),
        contactInfo,
        email: signedInCustomer?.email ?? (cleanText(body.email) || undefined),
        serviceId: cleanText(body.serviceId),
        message: savedMessage,
        referenceCode: typeof body.referenceCode === 'string' ? cleanText(body.referenceCode) : undefined,
        submissionKey: submissionKey || undefined,
        avatarUrl: signedInCustomer?.avatarUrl ?? sanitizeAvatarUrl(body.avatarUrl),
        quantity: selectedServiceId === 'document-printing'
          ? Number(submittedOrderAnswers.get('numberOfCopies'))
          : Number.isFinite(qtyRaw) && qtyRaw >= 1 ? Math.round(qtyRaw) : undefined,
        totalPrice: Number.isFinite(totalRaw) && totalRaw >= 0 ? totalRaw : undefined,
        reservationFee: resRaw !== undefined && Number.isFinite(resRaw) && resRaw >= 0 ? resRaw : undefined,
        wantsReservation: body.wantsReservation === true,
        imageDataUrl: sanitizedAttachment,
        attachmentFileName: sanitizeAttachmentFileName(body.attachmentFileName, sanitizedAttachment),
        orderFieldAnswers: savedOrderAnswers,
      });
    } catch (error) {
      logServerDiagnostic('Customer order request could not be saved', req, res, error);
      res.status(503).json({
        error: 'We could not confirm if your request was saved. Your details are still in the form. Please retry safely; duplicate protection is active.',
      });
      return;
    }

    void store.appendActivityLog({
      actorType: 'customer',
      actorId: inquiry.customerId,
      actorIdentity: inquiry.customerNameSnapshot,
      category: 'inquiries',
      action: 'INQUIRY_CREATED',
      description: `New customer inquiry ${inquiry.referenceCode} (${inquiry.serviceId}).`,
      targetType: 'inquiry',
      targetId: inquiry.id,
      metadata: { referenceCode: inquiry.referenceCode, serviceId: inquiry.serviceId },
    }).catch((error) => logBackgroundDiagnostic('Inquiry saved but activity logging failed', error));

    res.status(201).json({ inquiry });
  });

  async function listCustomerInquiries(account: CustomerAccountRecord) {
    const email = account.email.trim().toLowerCase();
    return (await store.listCustomerInquiries({
      email,
      customerId: account.customerId,
      includeAttachments: false,
    }))
      .filter((inquiry) => {
        const inquiryEmail = (inquiry.customerEmail || extractEmailFromText(inquiry.customerContactSnapshot)).toLowerCase();
        const canUseEmailMatch = Boolean(account.googleSub) ||
          new Date(inquiry.submittedAt).getTime() >= new Date(account.createdAt).getTime();
        return !inquiry.isCustomerArchived && Boolean(
          (canUseEmailMatch && email && inquiryEmail === email.toLowerCase()) ||
          (account.customerId && inquiry.customerId === account.customerId),
        );
      })
      .sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());
  }

  router.get('/service-reviews/mine', async (req, res) => {
    // Eligibility is account-specific. Keep intermediaries and browser caches from
    // reusing one customer's review options for another signed-in account.
    res.setHeader('Cache-Control', 'private, no-store');
    try {
      const account = await getCustomerAccount(req, res);
      if (!account) {
        res.status(401).json({ error: 'Customer sign-in required to review completed orders.' });
        return;
      }

      // Review eligibility only needs order identity and status. Loading the full
      // customer inquiry list also reads every uploaded artwork data URL, which can
      // add megabytes and cause this otherwise small request to time out.
      const completedOrders = (await store.listInquirySummaries({ status: 'Completed' }))
        .filter((inquiry) =>
          !inquiry.isCustomerArchived &&
          inquiry.serviceId !== 'General Inquiry' &&
          inquiry.status === 'Completed' &&
          customerOwnsInquiry(account, inquiry),
        );
      const existingReviews = await store.listCustomerServiceReviews(account.id);
      const reviewsByOrderId = new Map(existingReviews.map((review) => [review.inquiryId, review]));
      res.json({
        eligibleOrders: completedOrders.map((inquiry) => {
          const review = reviewsByOrderId.get(inquiry.id);
          return {
            inquiryId: inquiry.id,
            serviceId: inquiry.serviceId,
            referenceCode: inquiry.referenceCode,
            reviewSubmitted: Boolean(review),
            reviewSubmittedAt: review?.createdAt ?? null,
            ...(review ? { review: publicServiceReviewPayload(review) } : {}),
          };
        }),
      });
    } catch (error) {
      logServerDiagnostic('Customer review eligibility could not be loaded', req, res, error);
      res.status(503).json({ error: 'Review options are temporarily unavailable. Please try again.' });
    }
  });

  router.get('/inquiries/mine', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required to view requests.' });
      return;
    }
    const inquiries = await listCustomerInquiries(account);
    const adminOnline = await isAnyAdminOnline(store);
    res.json({
      adminOnline,
      inquiries: inquiries.map((inquiry) => customerInquiryPayload(inquiry, account)),
    });
  });

  router.get('/inquiries/by-customer', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required to view requests.' });
      return;
    }
    const inquiries = await listCustomerInquiries(account);
    res.json({ adminOnline: await isAnyAdminOnline(store), inquiries: inquiries.map((inquiry) => customerInquiryPayload(inquiry, account)), inquiry: inquiries[0] ? customerInquiryPayload(inquiries[0], account) : null });
  });

  router.get('/inquiries/by-ref/:ref', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required to view this request.' });
      return;
    }
    const ref = cleanText(req.params.ref);
    if (!isValidId(ref)) {
      res.status(400).json({ error: 'Invalid inquiry reference.' });
      return;
    }
    const inquiry = await store.getInquiryByRef(ref);
    if (!inquiry || !customerOwnsInquiry(account, inquiry)) {
      res.status(404).json({ error: 'Inquiry reference not found.' });
      return;
    }
    if (inquiry.isBlocked) {
      res.status(403).json({ error: 'Unable to send message at this time.' });
      return;
    }
    const adminOnline = await isAnyAdminOnline(store);
    res.json({ adminOnline, inquiry: customerInquiryPayload(inquiry, account) });
  });

  router.post('/inquiries/by-ref/:ref/messages', async (req, res) => {
    const account = await getCustomerAccount(req, res);
    if (!account) {
      res.status(401).json({ error: 'Customer sign-in required to send a message.' });
      return;
    }
    const ip = getClientIp(req);
    const limit = await enforceRateLimit(store, 'pub_inquiry_msg', [ip], 20, 300);
    if (!limit.allowed) {
      res.setHeader('Retry-After', String(limit.retryAfterSec));
      res.status(429).json({ error: 'Rate limit reached. Please wait a moment.' });
      return;
    }

    const ref = cleanText(req.params.ref);
    if (!isValidId(ref)) {
      res.status(400).json({ error: 'Invalid inquiry reference.' });
      return;
    }

    const body = (req.body ?? {}) as Record<string, unknown>;
    const err = validateReplyPayload(body);
    if (err) {
      res.status(400).json({ error: err });
      return;
    }

    const inquiry = await store.getInquiryByRef(ref);
    if (!inquiry || !customerOwnsInquiry(account, inquiry)) {
      res.status(404).json({ error: 'Inquiry reference not found.' });
      return;
    }
    if (inquiry.isBlocked) {
      res.status(403).json({ error: 'Unable to send message at this time.' });
      return;
    }

    let imageDataUrl: string | undefined;
    let attachmentFileName: string | undefined;
    if (typeof body.imageDataUrl === 'string' && body.imageDataUrl.trim()) {
      const service = (await store.getServices()).find((item) => item.id === inquiry.serviceId);
      const savedAnswers = inquiry.orderFieldAnswers?.[inquiry.serviceId] ?? [];
      const savedValues = new Map(savedAnswers.map((answer) => [answer.key, answer.value]));
      const artworkField = service?.orderFields?.find((field) => field.kind === 'artwork'
        && (!field.condition || savedValues.get(field.condition.fieldKey) === field.condition.value));
      const allowDocuments = Boolean(artworkField?.artworkAccept === 'documents-and-images'
        || (!service?.orderFormConfigured && inquiry.serviceId === 'document-printing'));
      const maxImageSizeMb = artworkField?.maxFileSizeMb ?? 5;
      const safeAttachment = sanitizeInquiryAttachment(
        body.imageDataUrl,
        allowDocuments,
        maxImageSizeMb,
        Math.min(maxImageSizeMb, 3),
      );
      if (!safeAttachment) {
        res.status(400).json({
          error: allowDocuments
            ? 'This file is too large or unsupported. Use an allowed image up to the service limit or a PDF, DOC, DOCX, or TXT file up to 3 MB.'
            : `This image is too large or unsupported. Choose a supported image up to ${maxImageSizeMb} MB.`,
        });
        return;
      }
      imageDataUrl = safeAttachment;
      if (safeAttachment.startsWith('data:')) {
        attachmentFileName = sanitizeAttachmentFileName(body.attachmentFileName, safeAttachment);
        if (!attachmentFileName) {
          res.status(400).json({ error: 'The attachment filename or file type is invalid.' });
          return;
        }
      }
    }

    const clientMessageId = cleanText(body.clientMessageId);
    if (clientMessageId && !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(clientMessageId)) {
      res.status(400).json({ error: 'Invalid message identifier.' });
      return;
    }
    const saved = await store.addInquiryResponse({
      inquiryId: inquiry.id,
      responseId: clientMessageId || undefined,
      currentInquiry: inquiry,
      adminId: null,
      adminDisplayName: account.fullName,
      senderRole: 'customer',
      responseText: cleanText(body.messageText ?? body.responseText),
      imageDataUrl,
      attachmentFileName,
    });

    if (!saved) {
      logServerDiagnostic('Customer chat message could not be confirmed as saved', req, res, new Error('Message save returned no result.'));
      res.status(503).json({ error: 'Your message could not be confirmed as sent. It is still available to retry.' });
      return;
    }

    res.status(201).json({ inquiry: customerInquiryPayload(saved.inquiry, account), response: {
      id: saved.response.id,
      adminDisplayName: saved.response.adminDisplayName,
      senderRole: saved.response.senderRole,
      responseText: saved.response.responseText,
      imageDataUrl: saved.response.imageDataUrl,
      attachmentFileName: saved.response.attachmentFileName,
      respondedAt: saved.response.respondedAt,
    } });
  });

  return router;
}
