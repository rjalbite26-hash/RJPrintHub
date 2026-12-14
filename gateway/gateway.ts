import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { isIP } from 'node:net';

export interface BackendTarget {
  name: string;
  url: string;
  weight: number;
  enabled: boolean;
}

export interface BackendState {
  healthy: boolean | null;
  cooldownUntil: number;
  latencyEwmaMs: number;
  lastObservedAt: number;
  lastHealthCheckAt: number;
  lastStatus: number;
  requests: number;
  successes: number;
  failures: number;
  clientErrors: number;
}

interface GatewayEnvironment {
  API_BACKENDS?: string;
  UPSTASH_REDIS_REST_URL?: string;
  UPSTASH_REDIS_REST_TOKEN?: string;
  BACKEND_GATEWAY_SECRET?: string;
  GATEWAY_MONITORING_TOKEN?: string;
  GATEWAY_REQUEST_TIMEOUT_MS?: string;
  GATEWAY_UNHEALTHY_COOLDOWN_MS?: string;
  GATEWAY_CACHE_TTL_SECONDS?: string;
  GATEWAY_RATE_LIMIT_PER_MINUTE?: string;
  GATEWAY_MAX_REQUEST_BYTES?: string;
  NODE_ENV?: string;
}

export interface GatewayDependencies {
  env?: GatewayEnvironment;
  fetcher?: typeof fetch;
  now?: () => number;
}

interface GatewaySettings {
  targets: BackendTarget[];
  redisUrl?: string;
  redisToken?: string;
  backendSecret?: string;
  monitoringToken?: string;
  requestTimeoutMs: number;
  unhealthyCooldownMs: number;
  cacheTtlSeconds: number;
  rateLimitPerMinute: number;
  maxRequestBytes: number;
}

interface CacheEntry {
  status: number;
  contentType: string;
  body: string;
}

const STATE_FIELDS = [
  'healthy',
  'cooldownUntil',
  'latencyEwmaMs',
  'lastObservedAt',
  'lastHealthCheckAt',
  'lastStatus',
  'requests',
  'successes',
  'failures',
  'clientErrors',
] as const;

const MAX_REDIS_RESPONSE_BYTES = 512 * 1024;
const REDIS_TIMEOUT_MS = 850;
// Firebase link generation plus the email provider can take longer than the
// gateway's short default timeout, especially on a cold backend instance.
const EMAIL_DELIVERY_TIMEOUT_MS = 15_000;
const LOCAL_CACHE_MAX_ENTRIES = 100;
const LOCAL_RATE_LIMIT_MAX_KEYS = 10_000;
const CACHEABLE_PATHS = new Set([
  '/api/services',
  '/api/service-overrides',
  '/api/blog-photos',
  '/api/blog-posts',
  '/api/reviews',
]);
const EMAIL_DELIVERY_PATHS = new Set([
  '/api/auth/email/signup',
  '/api/auth/email/verification/resend',
  '/api/auth/password/forgot',
  '/api/auth/profile/email/change',
]);
const PUBLIC_SERVICE_REVIEWS_KEY = '/api/service-reviews?scope=all';
const SAFE_RETRY_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const ALLOWED_METHODS = new Set(['GET', 'HEAD', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS']);
const IDEMPOTENCY_KEY_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REDIS_FIXED_WINDOW_SCRIPT = [
  "local count = redis.call('INCR', KEYS[1])",
  "if count == 1 then redis.call('EXPIRE', KEYS[1], ARGV[1]) end",
  'return count',
].join('\n');
const REDIS_OBSERVATION_SCRIPT = [
  "local previous = tonumber(redis.call('HGET', KEYS[1], 'latencyEwmaMs') or ARGV[2])",
  'local latency = math.floor(previous * 0.7 + tonumber(ARGV[2]) * 0.3)',
  "redis.call('HINCRBY', KEYS[1], 'requests', 1)",
  "if tonumber(ARGV[1]) >= 500 then redis.call('HINCRBY', KEYS[1], 'failures', 1)",
  "elseif tonumber(ARGV[1]) >= 400 then redis.call('HINCRBY', KEYS[1], 'clientErrors', 1)",
  "else redis.call('HINCRBY', KEYS[1], 'successes', 1) end",
  "redis.call('HSET', KEYS[1], 'healthy', ARGV[4], 'cooldownUntil', ARGV[5], 'latencyEwmaMs', latency, 'lastObservedAt', ARGV[3], 'lastStatus', ARGV[1])",
  "if ARGV[6] == '1' then redis.call('HSET', KEYS[1], 'lastHealthCheckAt', ARGV[3]) end",
  'redis.call(\'EXPIRE\', KEYS[1], 2592000)',
  'return latency',
].join('\n');
const REDIS_CACHE_COUNTER_SCRIPT = [
  "redis.call('HINCRBY', KEYS[1], ARGV[1], 1)",
  "redis.call('EXPIRE', KEYS[1], 2592000)",
  'return 1',
].join('\n');

const localStates = new Map<string, BackendState>();
const localCache = new Map<string, { value: CacheEntry; expiresAt: number }>();
const localRateLimits = new Map<string, { count: number; expiresAt: number }>();
let localRoundRobinCounter = 0;
let redisUnavailableUntil = 0;

function boundedNumber(value: string | undefined, fallback: number, min: number, max: number): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.max(min, Math.min(max, Math.round(parsed))) : fallback;
}

export function parseBackendTargets(serialized: string | undefined, production = true): BackendTarget[] {
  if (!serialized?.trim()) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(serialized);
  } catch {
    throw new Error('API_BACKENDS must be a JSON array of backend server settings.');
  }
  if (!Array.isArray(parsed)) throw new Error('API_BACKENDS must be a JSON array of backend server settings.');

  const names = new Set<string>();
  const targets: BackendTarget[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== 'object') throw new Error('Every API_BACKENDS item must be an object.');
    const raw = item as Record<string, unknown>;
    if (typeof raw.name !== 'string' || !/^[a-z0-9-]{1,32}$/i.test(raw.name)) {
      throw new Error('Each backend name must contain only letters, numbers, and hyphens.');
    }
    if (names.has(raw.name)) throw new Error(`Backend names must be unique: ${raw.name}.`);
    names.add(raw.name);
    const enabled = raw.enabled !== false;
    if (!enabled) continue;
    if (typeof raw.url !== 'string') throw new Error(`Backend ${raw.name} needs a URL.`);
    let url: URL;
    try {
      url = new URL(raw.url);
    } catch {
      throw new Error(`Backend ${raw.name} has an invalid URL.`);
    }
    if (
      (url.protocol !== 'https:' && !(url.protocol === 'http:' && !production))
      || url.username
      || url.password
      || url.search
      || url.hash
      || (url.pathname !== '/' && url.pathname !== '')
    ) {
      throw new Error(`Backend ${raw.name} must use a secure HTTPS origin without credentials, a path, or query string.`);
    }
    const weight = Number(raw.weight ?? 1);
    if (!Number.isInteger(weight) || weight < 1 || weight > 20) {
      throw new Error(`Backend ${raw.name} weight must be an integer from 1 to 20.`);
    }
    targets.push({ name: raw.name, url: url.origin, weight, enabled: true });
  }
  return targets;
}

function readSettings(env: GatewayEnvironment): GatewaySettings {
  const targets = parseBackendTargets(env.API_BACKENDS, env.NODE_ENV === 'production');
  return {
    targets,
    redisUrl: env.UPSTASH_REDIS_REST_URL?.trim() || undefined,
    redisToken: env.UPSTASH_REDIS_REST_TOKEN?.trim() || undefined,
    backendSecret: env.BACKEND_GATEWAY_SECRET?.trim() || undefined,
    monitoringToken: env.GATEWAY_MONITORING_TOKEN?.trim() || undefined,
    requestTimeoutMs: boundedNumber(env.GATEWAY_REQUEST_TIMEOUT_MS, 2_500, 250, 8_000),
    unhealthyCooldownMs: boundedNumber(env.GATEWAY_UNHEALTHY_COOLDOWN_MS, 30_000, 2_000, 300_000),
    cacheTtlSeconds: boundedNumber(env.GATEWAY_CACHE_TTL_SECONDS, 20, 1, 120),
    rateLimitPerMinute: boundedNumber(env.GATEWAY_RATE_LIMIT_PER_MINUTE, 120, 30, 2_000),
    maxRequestBytes: boundedNumber(env.GATEWAY_MAX_REQUEST_BYTES, 8_000_000, 1_000_000, 20_000_000),
  };
}

function redisEnabled(settings: GatewaySettings, now: number): boolean {
  return Boolean(settings.redisUrl && settings.redisToken && now >= redisUnavailableUntil);
}

function redisEndpoint(settings: GatewaySettings, path = ''): string {
  const base = settings.redisUrl!.replace(/\/+$/, '');
  return `${base}${path}`;
}

async function redisPipeline(
  settings: GatewaySettings,
  commands: string[][],
  fetcher: typeof fetch,
  now: number,
): Promise<unknown[]> {
  if (!redisEnabled(settings, now)) throw new Error('Redis is not available.');
  try {
    const response = await fetcher(redisEndpoint(settings, '/pipeline'), {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${settings.redisToken}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(commands),
      signal: AbortSignal.timeout(REDIS_TIMEOUT_MS),
    });
    if (!response.ok) throw new Error(`Upstash Redis returned ${response.status}.`);
    const result = await response.json() as Array<{ result?: unknown; error?: string }>;
    if (!Array.isArray(result) || result.some((item) => item?.error)) {
      throw new Error('Upstash Redis returned an invalid pipeline response.');
    }
    return result.map((item) => item.result);
  } catch (error) {
    redisUnavailableUntil = now + 15_000;
    throw error;
  }
}

function redisStateKey(target: BackendTarget): string {
  return `rjhub:gateway:backend:${target.name}`;
}

function emptyState(): BackendState {
  return {
    healthy: null,
    cooldownUntil: 0,
    latencyEwmaMs: 0,
    lastObservedAt: 0,
    lastHealthCheckAt: 0,
    lastStatus: 0,
    requests: 0,
    successes: 0,
    failures: 0,
    clientErrors: 0,
  };
}

function numberFromHash(value: unknown): number {
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function stateFromHash(values: unknown): BackendState {
  if (!Array.isArray(values)) return emptyState();
  const get = (field: string) => values[STATE_FIELDS.indexOf(field as typeof STATE_FIELDS[number])];
  const healthValue = get('healthy');
  return {
    healthy: healthValue === '1' || healthValue === 1 || healthValue === 'true'
      ? true
      : healthValue === '0' || healthValue === 0 || healthValue === 'false' ? false : null,
    cooldownUntil: numberFromHash(get('cooldownUntil')),
    latencyEwmaMs: numberFromHash(get('latencyEwmaMs')),
    lastObservedAt: numberFromHash(get('lastObservedAt')),
    lastHealthCheckAt: numberFromHash(get('lastHealthCheckAt')),
    lastStatus: numberFromHash(get('lastStatus')),
    requests: numberFromHash(get('requests')),
    successes: numberFromHash(get('successes')),
    failures: numberFromHash(get('failures')),
    clientErrors: numberFromHash(get('clientErrors')),
  };
}

async function getBackendStates(
  targets: BackendTarget[],
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<Map<string, BackendState>> {
  if (redisEnabled(settings, now)) {
    try {
      const results = await redisPipeline(
        settings,
        targets.map((target) => ['HMGET', redisStateKey(target), ...STATE_FIELDS]),
        fetcher,
        now,
      );
      const states = new Map<string, BackendState>();
      targets.forEach((target, index) => {
        const state = stateFromHash(results[index]);
        states.set(target.name, state);
        localStates.set(target.name, state);
      });
      return states;
    } catch {
      // Redis is an optimization; keep the gateway usable from local state.
    }
  }
  return new Map(targets.map((target) => [target.name, localStates.get(target.name) ?? emptyState()]));
}

export function isSafeToRetry(method: string): boolean {
  return SAFE_RETRY_METHODS.has(method.toUpperCase());
}

function isIdempotentInquirySubmission(request: Request): boolean {
  if (request.method.toUpperCase() !== 'POST' || new URL(request.url).pathname !== '/api/inquiries') return false;
  const key = request.headers.get('idempotency-key')?.trim() ?? '';
  return IDEMPOTENCY_KEY_PATTERN.test(key);
}

function effectiveWeights(targets: BackendTarget[], states: Map<string, BackendState>): Map<string, number> {
  const observed = targets
    .map((target) => states.get(target.name)?.latencyEwmaMs ?? 0)
    .filter((latency) => latency > 0)
    .sort((a, b) => a - b);
  const referenceLatency = observed.length ? observed[Math.floor(observed.length / 2)]! : 500;
  return new Map(targets.map((target) => {
    const latency = states.get(target.name)?.latencyEwmaMs ?? 0;
    const responsiveness = latency > 0
      ? Math.max(0.5, Math.min(2, referenceLatency / latency))
      : 1;
    return [target.name, Math.max(1, Math.round(target.weight * responsiveness * 100))];
  }));
}

export function orderTargets(
  targets: BackendTarget[],
  states: Map<string, BackendState>,
  counter: number,
  now: number,
): BackendTarget[] {
  if (!targets.length) return [];
  const available = targets.filter((target) => {
    const state = states.get(target.name);
    return state?.healthy !== false || state.cooldownUntil <= now;
  });
  const candidates = available.length ? available : [...targets].sort((a, b) => {
    const delayA = states.get(a.name)?.cooldownUntil ?? 0;
    const delayB = states.get(b.name)?.cooldownUntil ?? 0;
    return delayA - delayB;
  }).slice(0, 1);
  const weights = effectiveWeights(candidates, states);
  const slotTotal = candidates.reduce((sum, target) => sum + weights.get(target.name)!, 0);
  const targetSlot = ((counter % slotTotal) + slotTotal) % slotTotal;
  const currentWeights = new Map(candidates.map((target) => [target.name, 0]));
  let primary = candidates[0]!;
  for (let slot = 0; slot <= targetSlot; slot += 1) {
    let bestScore = Number.NEGATIVE_INFINITY;
    for (const target of candidates) {
      const score = currentWeights.get(target.name)! + weights.get(target.name)!;
      currentWeights.set(target.name, score);
      if (score > bestScore) {
        bestScore = score;
        primary = target;
      }
    }
    currentWeights.set(primary.name, currentWeights.get(primary.name)! - slotTotal);
  }
  const fallbacks = candidates
    .filter((target) => target.name !== primary.name)
    .sort((a, b) => {
      const latencyA = states.get(a.name)?.latencyEwmaMs ?? Number.MAX_SAFE_INTEGER;
      const latencyB = states.get(b.name)?.latencyEwmaMs ?? Number.MAX_SAFE_INTEGER;
      return latencyA - latencyB;
    });
  return [primary, ...fallbacks];
}

function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

function getCacheKey(request: Request): string | null {
  if (request.method.toUpperCase() !== 'GET') return null;
  if (request.headers.has('cookie') || request.headers.has('authorization')) return null;
  const url = new URL(request.url);
  if (CACHEABLE_PATHS.has(url.pathname) && !url.search) return url.pathname;
  if (url.pathname === '/api/service-reviews' && url.searchParams.get('scope') === 'all'
    && [...url.searchParams.keys()].every((key) => key === 'scope' || key === 'summary')) {
    return url.searchParams.get('summary') === 'true'
      ? `${PUBLIC_SERVICE_REVIEWS_KEY}&summary=true`
      : PUBLIC_SERVICE_REVIEWS_KEY;
  }
  return null;
}

function redisCacheKey(key: string): string {
  return `rjhub:gateway:cache:${sha256(key)}`;
}

function localCacheRead(key: string, now: number): CacheEntry | null {
  const entry = localCache.get(key);
  if (!entry || entry.expiresAt <= now) {
    localCache.delete(key);
    return null;
  }
  localCache.delete(key);
  localCache.set(key, entry);
  return entry.value;
}

function toCachedResponse(entry: CacheEntry, hit: boolean, requestId: string, ttlSeconds: number): Response {
  return new Response(entry.body, {
    status: entry.status,
    headers: {
      'Content-Type': entry.contentType,
      'Cache-Control': `public, max-age=0, s-maxage=${ttlSeconds}, stale-while-revalidate=10`,
      'X-Gateway-Cache': hit ? 'HIT' : 'MISS',
      'X-Gateway-Backend': 'shared-cache',
      'X-Request-Id': requestId,
    },
  });
}

async function readCache(
  key: string,
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<CacheEntry | null> {
  if (redisEnabled(settings, now)) {
    try {
      const result = await redisPipeline(settings, [['GET', redisCacheKey(key)]], fetcher, now);
      if (typeof result[0] === 'string') return JSON.parse(result[0]) as CacheEntry;
      return null;
    } catch {
      // Serve from origin if Redis is unavailable.
    }
  }
  return localCacheRead(key, now);
}

async function writeCache(
  key: string,
  value: CacheEntry,
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<void> {
  const serialized = JSON.stringify(value);
  if (Buffer.byteLength(serialized) > MAX_REDIS_RESPONSE_BYTES) return;
  if (redisEnabled(settings, now)) {
    try {
      await redisPipeline(settings, [[
        'SET', redisCacheKey(key), serialized, 'EX', String(settings.cacheTtlSeconds),
      ]], fetcher, now);
      return;
    } catch {
      // A bounded per-function cache keeps the response fast when Redis is down.
    }
  }
  localCache.delete(key);
  localCache.set(key, { value, expiresAt: now + settings.cacheTtlSeconds * 1000 });
  while (localCache.size > LOCAL_CACHE_MAX_ENTRIES) {
    const oldest = localCache.keys().next().value as string | undefined;
    if (!oldest) break;
    localCache.delete(oldest);
  }
}

function cacheInvalidations(method: string, pathname: string): string[] {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return [];
  if (pathname === '/api/reviews') return ['/api/reviews'];
  if (pathname === '/api/service-reviews' || pathname.startsWith('/api/admin/service-reviews')) {
    return [PUBLIC_SERVICE_REVIEWS_KEY, `${PUBLIC_SERVICE_REVIEWS_KEY}&summary=true`];
  }
  if (pathname.startsWith('/api/admin/services')) return ['/api/services', '/api/service-overrides'];
  if (pathname.startsWith('/api/admin/blog-posts')) return ['/api/blog-posts'];
  if (pathname.startsWith('/api/admin/blog-photos')) return ['/api/blog-photos'];
  return [];
}

async function invalidateCache(
  keys: string[],
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<void> {
  if (!keys.length) return;
  for (const key of keys) localCache.delete(key);
  if (!redisEnabled(settings, now)) return;
  try {
    await redisPipeline(settings, [['DEL', ...keys.map(redisCacheKey)]], fetcher, now);
  } catch {
    // The short cache TTL remains the backstop if deletion is unavailable.
  }
}

function requestClientKey(request: Request): string {
  const platformIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ?? '';
  const address = isIP(platformIp) ? platformIp : 'unknown';
  return sha256(address).slice(0, 32);
}

async function allowRequest(
  request: Request,
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<{ allowed: boolean; retryAfter: number }> {
  const windowSeconds = 60;
  const windowNumber = Math.floor(now / (windowSeconds * 1000));
  const key = `rjhub:gateway:rate:${requestClientKey(request)}:${windowNumber}`;
  if (redisEnabled(settings, now)) {
    try {
      const result = await redisPipeline(settings, [[
        'EVAL', REDIS_FIXED_WINDOW_SCRIPT, '1', key, String(windowSeconds + 5),
      ]], fetcher, now);
      const count = Number(result[0]);
      return {
        allowed: Number.isFinite(count) && count <= settings.rateLimitPerMinute,
        retryAfter: Math.max(1, (windowNumber + 1) * windowSeconds - Math.floor(now / 1000)),
      };
    } catch {
      // Existing backend limits use the shared Supabase store; the local limit is an additional guard.
    }
  }
  if (localRateLimits.size > LOCAL_RATE_LIMIT_MAX_KEYS) {
    for (const [localKey, entry] of localRateLimits) {
      if (entry.expiresAt <= now) localRateLimits.delete(localKey);
    }
  }
  const current = localRateLimits.get(key);
  const next = current && current.expiresAt > now
    ? { count: current.count + 1, expiresAt: current.expiresAt }
    : { count: 1, expiresAt: (windowNumber + 1) * windowSeconds * 1000 };
  localRateLimits.set(key, next);
  return {
    allowed: next.count <= settings.rateLimitPerMinute,
    retryAfter: Math.max(1, Math.ceil((next.expiresAt - now) / 1000)),
  };
}

async function incrementCacheMetric(
  field: 'hits' | 'misses',
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<void> {
  if (redisEnabled(settings, now)) {
    try {
      await redisPipeline(settings, [[
        'EVAL', REDIS_CACHE_COUNTER_SCRIPT, '1', 'rjhub:gateway:cache-metrics', field,
      ]], fetcher, now);
      return;
    } catch {
      // Monitoring can be incomplete while Redis is unavailable; routing remains available.
    }
  }
  const state = localStates.get('__cache__') ?? emptyState();
  state.requests += 1;
  if (field === 'hits') state.successes += 1;
  else state.clientErrors += 1;
  localStates.set('__cache__', state);
}

async function nextRoundRobinCounter(
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<number> {
  if (redisEnabled(settings, now)) {
    try {
      const result = await redisPipeline(settings, [['INCR', 'rjhub:gateway:round-robin']], fetcher, now);
      const value = Number(result[0]);
      if (Number.isFinite(value)) return value - 1;
    } catch {
      // A local counter preserves service while Redis recovers.
    }
  }
  return localRoundRobinCounter++;
}

async function observeBackend(
  target: BackendTarget,
  status: number,
  latencyMs: number,
  requestPath: string,
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<void> {
  const healthy = status < 500;
  const cooldownUntil = healthy ? 0 : now + settings.unhealthyCooldownMs;
  const state = localStates.get(target.name) ?? emptyState();
  const previous = state.latencyEwmaMs || latencyMs;
  state.healthy = healthy;
  state.cooldownUntil = cooldownUntil;
  state.latencyEwmaMs = Math.round(previous * 0.7 + latencyMs * 0.3);
  state.lastObservedAt = now;
  state.lastStatus = status;
  state.requests += 1;
  if (status >= 500) state.failures += 1;
  else if (status >= 400) state.clientErrors += 1;
  else state.successes += 1;
  if (requestPath === '/health' || requestPath === '/api/health') state.lastHealthCheckAt = now;
  localStates.set(target.name, state);

  if (!redisEnabled(settings, now)) return;
  try {
    await redisPipeline(settings, [[
      'EVAL',
      REDIS_OBSERVATION_SCRIPT,
      '1',
      redisStateKey(target),
      String(status),
      String(Math.round(latencyMs)),
      String(now),
      healthy ? '1' : '0',
      String(cooldownUntil),
      requestPath === '/health' || requestPath === '/api/health' ? '1' : '0',
    ]], fetcher, now);
  } catch {
    // Metrics are best-effort and never block a customer response.
  }
}

function makeErrorResponse(status: number, error: string, requestId: string, retryAfter?: number): Response {
  return new Response(JSON.stringify({ error, requestId }), {
    status,
    headers: {
      'Cache-Control': 'no-store',
      'Content-Type': 'application/json; charset=utf-8',
      'X-Request-Id': requestId,
      ...(retryAfter ? { 'Retry-After': String(retryAfter) } : {}),
    },
  });
}

function validateTargetRequest(request: Request, settings: GatewaySettings, requestId: string): Response | null {
  if (!ALLOWED_METHODS.has(request.method.toUpperCase())) {
    return makeErrorResponse(405, 'This HTTP method is not supported by the API gateway.', requestId);
  }
  if (!settings.targets.length) {
    return makeErrorResponse(503, 'No backend servers are enabled. Configure API_BACKENDS to enable the API.', requestId);
  }
  const length = Number(request.headers.get('content-length') ?? 0);
  if (Number.isFinite(length) && length > settings.maxRequestBytes) {
    return makeErrorResponse(413, 'The request is larger than the API gateway limit.', requestId);
  }
  return null;
}

function backendUrl(target: BackendTarget, requestUrl: string): URL {
  const incoming = new URL(requestUrl);
  const destination = new URL(target.url);
  destination.pathname = incoming.pathname;
  destination.search = incoming.search;
  return destination;
}

function backendRequestHeaders(request: Request, requestId: string, sharedSecret?: string): Headers {
  const headers = new Headers(request.headers);
  for (const header of [
    'host',
    'connection',
    'content-length',
    'transfer-encoding',
    'accept-encoding',
    'x-vercel-deployment-url',
  ]) headers.delete(header);
  headers.set('Accept-Encoding', 'identity');
  headers.set('X-Request-Id', requestId);
  headers.delete('x-api-gateway-secret');
  headers.delete('x-real-ip');
  if (sharedSecret) headers.set('X-Api-Gateway-Secret', sharedSecret);
  const platformClientIp = request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim();
  if (platformClientIp && isIP(platformClientIp)) headers.set('X-Real-IP', platformClientIp);
  return headers;
}

function withGatewayHeaders(response: Response, target: BackendTarget, requestId: string, latencyMs: number): Response {
  const headers = new Headers(response.headers);
  headers.set('X-Request-Id', requestId);
  headers.set('X-Gateway-Backend', target.name);
  headers.set('Server-Timing', `upstream;dur=${Math.max(0, Math.round(latencyMs))}`);
  return new Response(response.body, { status: response.status, statusText: response.statusText, headers });
}

async function bodySize(request: Request): Promise<number> {
  if (!request.body) return 0;
  const contentLength = Number(request.headers.get('content-length'));
  if (Number.isFinite(contentLength) && contentLength > 0) return contentLength;
  const copy = request.clone();
  const reader = copy.body?.getReader();
  if (!reader) return 0;
  let total = 0;
  while (true) {
    const part = await reader.read();
    if (part.done) break;
    total += part.value.byteLength;
  }
  return total;
}

export async function handleGateway(
  request: Request,
  dependencies: GatewayDependencies = {},
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const fetcher = dependencies.fetcher ?? fetch;
  const now = dependencies.now ?? Date.now;
  const requestId = request.headers.get('x-request-id')?.slice(0, 100) || randomUUID();
  let settings: GatewaySettings;
  try {
    settings = readSettings(env);
  } catch (error) {
    return makeErrorResponse(503, error instanceof Error ? error.message : 'The API gateway is not configured.', requestId);
  }

  if (env.NODE_ENV === 'production' && !settings.backendSecret) {
    return makeErrorResponse(503, 'The API gateway shared backend secret is not configured.', requestId);
  }

  const invalidRequest = validateTargetRequest(request, settings, requestId);
  if (invalidRequest) return invalidRequest;
  const requestUrl = new URL(request.url);
  const requestTimeoutMs = EMAIL_DELIVERY_PATHS.has(requestUrl.pathname)
    ? Math.max(settings.requestTimeoutMs, EMAIL_DELIVERY_TIMEOUT_MS)
    : settings.requestTimeoutMs;
  const mayRetry = isSafeToRetry(request.method) || isIdempotentInquirySubmission(request);
  let requestBytes = 0;
  try {
    requestBytes = await bodySize(request);
  } catch {
    return makeErrorResponse(400, 'The request body could not be read.', requestId);
  }
  if (requestBytes > settings.maxRequestBytes) {
    return makeErrorResponse(413, 'The request is larger than the API gateway limit.', requestId);
  }

  // Inquiry submissions carry a database-enforced idempotency key. Buffer only
  // retryable request bodies so each backend receives the same bytes on failover.
  let replayableBody: ArrayBuffer | undefined;
  if (mayRetry && request.body) {
    try {
      replayableBody = await request.clone().arrayBuffer();
    } catch {
      return makeErrorResponse(400, 'The request body could not be replayed safely.', requestId);
    }
  }

  const rateLimit = await allowRequest(request, settings, fetcher, now());
  if (!rateLimit.allowed) {
    return makeErrorResponse(429, 'Too many requests. Please wait before trying again.', requestId, rateLimit.retryAfter);
  }

  const cacheKey = getCacheKey(request);
  if (cacheKey) {
    const cached = await readCache(cacheKey, settings, fetcher, now());
    await incrementCacheMetric(cached ? 'hits' : 'misses', settings, fetcher, now());
    if (cached) return toCachedResponse(cached, true, requestId, settings.cacheTtlSeconds);
  }

  const states = await getBackendStates(settings.targets, settings, fetcher, now());
  const counter = await nextRoundRobinCounter(settings, fetcher, now());
  const orderedCandidates = orderTargets(settings.targets, states, counter, now());
  // Non-idempotent writes are never replayed after a timeout. Prefer Railway
  // while it is healthy so a sleeping free Render instance cannot become the
  // primary and turn a login/order submission into a 503.
  const railwayTarget = !mayRetry
    ? orderedCandidates.find((target) => target.name === 'railway')
    : undefined;
  const candidates = railwayTarget
    ? [railwayTarget, ...orderedCandidates.filter((target) => target !== railwayTarget)]
    : orderedCandidates;
  for (let index = 0; index < candidates.length; index += 1) {
    const target = candidates[index]!;
    const targetStartedAt = now();
    try {
      const response = await fetcher(backendUrl(target, request.url), {
        method: request.method,
        headers: backendRequestHeaders(request, requestId, settings.backendSecret),
        ...(request.method !== 'GET' && request.method !== 'HEAD' && request.body
          ? { body: replayableBody?.slice(0) ?? request.body, duplex: 'half' } as RequestInit
          : {}),
        signal: AbortSignal.timeout(requestTimeoutMs),
        redirect: 'manual',
      });
      const latencyMs = Math.max(0, now() - targetStartedAt);
      await observeBackend(target, response.status, latencyMs, requestUrl.pathname, settings, fetcher, now());
      const retryableFailure = response.status >= 500;
      if (retryableFailure && mayRetry && index < candidates.length - 1) {
        await response.body?.cancel().catch(() => undefined);
        continue;
      }

      const body = await response.arrayBuffer();
      if (body.byteLength > settings.maxRequestBytes) {
        return makeErrorResponse(502, 'The backend response is larger than the API gateway limit.', requestId);
      }
      const headers = new Headers(response.headers);
      const isCacheableResponse = Boolean(cacheKey && response.status === 200
        && (headers.get('content-type') ?? '').includes('application/json')
        && body.byteLength <= MAX_REDIS_RESPONSE_BYTES);
      if (cacheKey && isCacheableResponse) {
        const entry: CacheEntry = {
          status: response.status,
          contentType: headers.get('content-type') ?? 'application/json; charset=utf-8',
          body: new TextDecoder().decode(body),
        };
        await writeCache(cacheKey, entry, settings, fetcher, now());
      }
      if (response.status >= 200 && response.status < 300) {
        await invalidateCache(cacheInvalidations(request.method.toUpperCase(), requestUrl.pathname), settings, fetcher, now());
      }
      const proxied = withGatewayHeaders(
        new Response(body.byteLength ? body : null, { status: response.status, headers }),
        target,
        requestId,
        latencyMs,
      );
      if (cacheKey && isCacheableResponse) {
        proxied.headers.set('X-Gateway-Cache', 'MISS');
        proxied.headers.set('Cache-Control', `public, max-age=0, s-maxage=${settings.cacheTtlSeconds}, stale-while-revalidate=10`);
      } else if (cacheKey) {
        proxied.headers.set('Cache-Control', 'no-store');
      }
      return proxied;
    } catch (error) {
      const latencyMs = Math.max(0, now() - targetStartedAt);
      await observeBackend(target, 599, latencyMs, requestUrl.pathname, settings, fetcher, now());
      if (mayRetry && index < candidates.length - 1) continue;
      break;
    }
  }

  return makeErrorResponse(503, 'All available backend servers are temporarily unavailable. Please retry shortly.', requestId, 2);
}

function tokenMatches(expected: string, provided: string): boolean {
  const expectedBuffer = Buffer.from(expected);
  const providedBuffer = Buffer.from(provided);
  return expectedBuffer.length === providedBuffer.length && timingSafeEqual(expectedBuffer, providedBuffer);
}

async function readMonitoringState(
  targets: BackendTarget[],
  settings: GatewaySettings,
  fetcher: typeof fetch,
  now: number,
): Promise<{ states: Map<string, BackendState>; cacheStats: { hits: number; misses: number } }> {
  const commands: string[][] = [
    ...targets.map((target) => ['HMGET', redisStateKey(target), ...STATE_FIELDS]),
    ['HMGET', 'rjhub:gateway:cache-metrics', 'hits', 'misses'],
  ];
  const values = await redisPipeline(settings, commands, fetcher, now);
  const states = new Map<string, BackendState>();
  targets.forEach((target, index) => states.set(target.name, stateFromHash(values[index])));
  const cacheResult = values[values.length - 1];
  const cacheValues = Array.isArray(cacheResult) ? cacheResult : [];
  return {
    states,
    cacheStats: { hits: numberFromHash(cacheValues[0]), misses: numberFromHash(cacheValues[1]) },
  };
}

export async function handleMonitoring(
  request: Request,
  dependencies: GatewayDependencies = {},
): Promise<Response> {
  const env = dependencies.env ?? process.env;
  const fetcher = dependencies.fetcher ?? fetch;
  const now = dependencies.now ?? Date.now;
  const requestId = request.headers.get('x-request-id')?.slice(0, 100) || randomUUID();
  const settings = readSettings(env);
  const authorization = request.headers.get('authorization') ?? '';
  const providedToken = authorization.startsWith('Bearer ') ? authorization.slice(7) : '';
  if (!settings.monitoringToken || !tokenMatches(settings.monitoringToken, providedToken)) {
    return makeErrorResponse(401, 'A valid monitoring token is required.', requestId);
  }
  if (request.method !== 'GET') {
    return makeErrorResponse(405, 'Monitoring data is available with GET requests only.', requestId);
  }
  if (!redisEnabled(settings, now()) || !settings.redisUrl || !settings.redisToken) {
    return makeErrorResponse(503, 'Shared monitoring data is unavailable because Upstash Redis is not configured.', requestId);
  }

  try {
    const { states, cacheStats } = await readMonitoringState(settings.targets, settings, fetcher, now());
    const servers = settings.targets.map((target) => {
      const state = states.get(target.name) ?? emptyState();
      const active = state.lastObservedAt > 0 && now() - state.lastObservedAt <= 5 * 60 * 1000;
      const errorRate = state.requests > 0 ? (state.failures / state.requests) * 100 : 0;
      const status = !active ? 'unknown' : state.healthy ? 'online' : 'offline';
      return {
        name: target.name,
        enabled: target.enabled,
        status,
        active,
        responseTimeMs: state.latencyEwmaMs,
        totalHandledRequests: state.requests,
        successfulRequests: state.successes,
        failedRequests: state.failures,
        clientErrorRequests: state.clientErrors,
        errorRatePercent: Math.round(errorRate * 100) / 100,
        lastObservedAt: state.lastObservedAt ? new Date(state.lastObservedAt).toISOString() : null,
        lastHealthCheck: state.lastHealthCheckAt ? new Date(state.lastHealthCheckAt).toISOString() : null,
        cooldownUntil: state.cooldownUntil > now() ? new Date(state.cooldownUntil).toISOString() : null,
      };
    });
    const totalCacheRequests = cacheStats.hits + cacheStats.misses;
    return new Response(JSON.stringify({
      timestamp: new Date(now()).toISOString(),
      activeBackends: servers.filter((server) => server.active).length,
      totalBackends: servers.length,
      cache: {
        hits: cacheStats.hits,
        misses: cacheStats.misses,
        hitRatePercent: totalCacheRequests ? Math.round((cacheStats.hits / totalCacheRequests) * 10000) / 100 : 0,
      },
      servers,
    }), {
      status: 200,
      headers: { 'Cache-Control': 'no-store', 'Content-Type': 'application/json; charset=utf-8' },
    });
  } catch {
    return makeErrorResponse(503, 'Shared monitoring data is temporarily unavailable.', requestId);
  }
}

export function resetGatewayLocalStateForTests(): void {
  localStates.clear();
  localCache.clear();
  localRateLimits.clear();
  localRoundRobinCounter = 0;
  redisUnavailableUntil = 0;
}
