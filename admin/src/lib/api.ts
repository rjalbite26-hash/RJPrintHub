// Production calls go through the admin site's same-origin Vercel rewrite so
// browser session cookies are first-party. Vite's dev server still uses the
// configured backend URL when one is provided.
const BASE_URL = (import.meta.env.PROD ? '' : import.meta.env.VITE_API_BASE_URL ?? '').replace(/\/$/, '');

const responseCache = new Map<string, unknown>();
const inFlightGets = new Map<string, Promise<unknown>>();
const cacheVersions = new Map<string, number>();
const DEFAULT_TIMEOUT_MS = 20_000;
const MAX_CACHED_RESPONSES = 40;

function cacheResponse(path: string, payload: unknown): void {
  responseCache.delete(path);
  responseCache.set(path, payload);
  while (responseCache.size > MAX_CACHED_RESPONSES) {
    const oldestPath = responseCache.keys().next().value as string | undefined;
    if (!oldestPath) break;
    responseCache.delete(oldestPath);
  }
}

function readCookie(name: string): string {
  const prefix = `${name}=`;
  for (const part of document.cookie.split(';')) {
    const trimmed = part.trim();
    if (trimmed.startsWith(prefix)) return decodeURIComponent(trimmed.slice(prefix.length));
  }
  return '';
}

export class ApiError extends Error {
  status: number;
  data: Record<string, unknown>;
  constructor(status: number, message: string, data: Record<string, unknown>) {
    super(message);
    this.status = status;
    this.data = data;
  }
}

export function getCachedApiResponse<T>(path: string): T | undefined {
  const cached = responseCache.get(path);
  if (cached === undefined) return undefined;
  responseCache.delete(path);
  responseCache.set(path, cached);
  return cached as T;
}

export function clearAdminApiCache(): void {
  responseCache.clear();
  for (const key of inFlightGets.keys()) cacheVersions.set(key, (cacheVersions.get(key) ?? 0) + 1);
  inFlightGets.clear();
}

function shouldCacheGet(path: string): boolean {
  const endpoint = path.split('?')[0] ?? path;
  if (/^\/api\/admin\/inquiries\/[^/]+$/.test(endpoint)) return false;
  if (/^\/api\/admin\/clients\/[^/]+$/.test(endpoint)) return false;
  return true;
}

function affectedCachePaths(path: string): string[] {
  if (path.startsWith('/api/admin/inquiries')) {
    return ['/api/admin/inquiries', '/api/admin/order-transactions', '/api/admin/dashboard', '/api/admin/clients'];
  }
  if (path.startsWith('/api/admin/clients')) return ['/api/admin/clients', '/api/admin/order-transactions', '/api/admin/dashboard'];
  if (path.startsWith('/api/admin/walk-in-orders')) return ['/api/admin/walk-in-orders', '/api/admin/order-transactions', '/api/admin/clients', '/api/admin/dashboard'];
  if (path.startsWith('/api/admin/order-transactions')) return ['/api/admin/order-transactions', '/api/admin/clients', '/api/admin/dashboard'];
  if (path.startsWith('/api/admin/services')) return ['/api/admin/services', '/api/admin/dashboard'];
  if (path.startsWith('/api/admin/shop-hours')) return ['/api/admin/shop-hours'];
  if (path.startsWith('/api/admin/blog-photos')) return ['/api/admin/blog-photos'];
  if (path.startsWith('/api/admin/blog-posts')) return ['/api/admin/blog-posts'];
  if (path.startsWith('/api/admin/users')) return ['/api/admin/users', '/api/admin/users/notifications'];
  return [];
}

function invalidateCacheForMutation(path: string): void {
  const roots = affectedCachePaths(path);
  const affectedKeys = new Set([...responseCache.keys(), ...inFlightGets.keys()]);
  for (const key of affectedKeys) {
    if (roots.some((root) => key === root || key.startsWith(`${root}?`) || key.startsWith(`${root}/`))) {
      responseCache.delete(key);
      cacheVersions.set(key, (cacheVersions.get(key) ?? 0) + 1);
      inFlightGets.delete(key);
    }
  }
}

async function fetchApi<T>(path: string, options: { method: string; body?: unknown; timeoutMs?: number }): Promise<T> {
  const { method, body } = options;
  const headers: Record<string, string> = {};
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  if (method !== 'GET' && method !== 'HEAD') {
    const csrf = readCookie('rjhub_csrf');
    if (csrf) headers['X-CSRF-Token'] = csrf;
  }

  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  let res: Response;
  let responseText: string;
  try {
    res = await fetch(`${BASE_URL}${path}`, {
      method,
      headers,
      credentials: 'include',
      // Revalidate API responses so the browser can use ETags and avoid
      // downloading an unchanged response body during the live refresh.
      cache: method === 'GET' ? 'no-cache' : 'no-store',
      signal: controller.signal,
      body: body !== undefined ? JSON.stringify(body) : undefined,
    });
    responseText = await res.text();
  } catch (error) {
    if (controller.signal.aborted) throw new Error('This request timed out. Check your connection and retry.');
    throw new ApiError(0, 'We couldn’t connect to the server. Check your connection and retry.', {});
  } finally {
    window.clearTimeout(timeoutId);
  }

  let parsed: Record<string, unknown> = {};
  try {
    parsed = responseText ? JSON.parse(responseText) as Record<string, unknown> : {};
  } catch {
    if (!res.ok) throw new ApiError(res.status, `Request failed (${res.status}). Please retry.`, {});
    throw new Error('The server returned an unreadable response. Please retry.');
  }
  if (!res.ok) {
    const requestId = typeof parsed.requestId === 'string' ? parsed.requestId : res.headers.get('X-Request-Id') ?? undefined;
    const baseMessage = typeof parsed.error === 'string' ? parsed.error : `Request failed (${res.status})`;
    const message = res.status >= 500 && requestId && !/reference id/i.test(baseMessage)
      ? `${baseMessage} (Reference ID: ${requestId})`
      : baseMessage;
    throw new ApiError(res.status, message, { ...parsed, ...(requestId ? { requestId } : {}) });
  }
  return parsed as T;
}

export async function apiRequest<T>(
  path: string,
  options: { method?: string; body?: unknown; timeoutMs?: number } = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  if (method !== 'GET' && method !== 'HEAD') {
    const payload = await fetchApi<T>(path, { method, body: options.body, timeoutMs: options.timeoutMs });
    invalidateCacheForMutation(path);
    return payload;
  }

  const existing = inFlightGets.get(path);
  if (existing) return existing as Promise<T>;
  const version = cacheVersions.get(path) ?? 0;
  const cacheable = shouldCacheGet(path);
  const pending = fetchApi<T>(path, { method, timeoutMs: options.timeoutMs })
    .then((payload) => {
      if (cacheable && (cacheVersions.get(path) ?? 0) === version) cacheResponse(path, payload);
      return payload;
    })
    .finally(() => {
      if (inFlightGets.get(path) === pending) inFlightGets.delete(path);
    });
  inFlightGets.set(path, pending);
  return pending;
}

const PREFETCH_PATHS: Record<string, string> = {
  '/dashboard': '/api/admin/dashboard',
  '/order-request': '/api/admin/inquiries?folder=order-requests&status=All',
  '/messages': '/api/admin/inquiries?folder=active',
  '/clients': '/api/admin/clients?scope=customer-records&search=&sort=newest&source=all&page=1&pageSize=15',
  '/users': '/api/admin/users?search=&page=1&pageSize=25',
};

export function prefetchAdminPageData(pathname: string, canViewServices: boolean): void {
  const path = pathname === '/services-setup'
    ? (canViewServices ? '/api/admin/services' : undefined)
    : PREFETCH_PATHS[pathname];
  if (!path || responseCache.has(path) || inFlightGets.has(path)) return;
  void apiRequest(path).catch(() => undefined);
}

export function formatDateTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
}

export let SERVICE_NAMES: Record<string, string> = {
  lamination: 'Lamination',
  'souvenir-making': 'Acrylic Medal - Customize',
  'document-printing': 'Document Print',
  'sintra-board': 'A4 Stand Sintra Board',
  'laser-engraving': 'Engraving Laser - Customize',
  'mug-customization': 'Quaff Mug - Customize',
  'custom-keychains': 'Keychain - Customize',
  'a4-calendar': 'A4 Calendar',
  'refrigerator-magnets': 'Acrylic Magnet & Ordinary Magnet',
  'sticker-printing': 'Sticker - Customize',
  'id-picture-printing': 'ID Picture',
  'customized-printing-services': 'Sintra Plaque - Customize',
  'photo-copy': 'Photo Copy',
  'document-photo-scan': 'Document or Photo Scan',
  't-shirt-logo-printing': 'T-Shirt Logo Print',
  'General Inquiry': 'General Inquiry',
};

export async function loadServiceNames(): Promise<void> {
  try {
    const payload = await apiRequest<{ overrides?: Array<{ id: string; serviceName: string }> }>('/api/service-overrides');
    SERVICE_NAMES = {
      ...SERVICE_NAMES,
      ...Object.fromEntries((payload.overrides ?? []).map((service) => [service.id, service.serviceName])),
    };
  } catch {
    // Keep the built-in service names if the API is offline.
  }
}
