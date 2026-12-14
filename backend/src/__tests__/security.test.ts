import supertestRequest from 'supertest';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createApp } from '../createApp.js';
import { LocalFileStore } from '../db/store.js';
import type { ServiceOrderFieldRecord } from '../db/types.js';
import {
  decryptSecret,
  encryptSecret,
  generateRecoveryCodes,
  generateTotpCode,
  generateTotpSecret,
  hashArgon2,
  sha256Hex,
} from '../security/crypto.js';
import { IDLE_TIMEOUT_MS } from '../middleware/auth.js';

const TEST_GATEWAY_SECRET = 'backend-test-gateway-secret-longer-than-32-characters';
const ORIGINAL_GATEWAY_SECRET = process.env.BACKEND_GATEWAY_SECRET;
const ORIGINAL_COOKIE_DOMAIN = process.env.COOKIE_DOMAIN;

function request(app: ReturnType<typeof createApp>) {
  const agent = supertestRequest(app);
  const requestMethods = new Set(['get', 'head', 'options', 'post', 'put', 'patch', 'delete', 'del']);
  return new Proxy(agent, {
    get(target, property) {
      const method = Reflect.get(target, property, target);
      if (typeof property === 'string' && requestMethods.has(property) && typeof method === 'function') {
        return (...args: unknown[]) => method.apply(target, args).set('X-Api-Gateway-Secret', TEST_GATEWAY_SECRET);
      }
      return typeof method === 'function' ? method.bind(target) : method;
    },
  });
}

function extractCookie(setCookies: string | string[] | undefined, name: string): string {
  const lines = Array.isArray(setCookies) ? setCookies : setCookies ? [setCookies] : [];
  for (const line of lines) {
    if (line.startsWith(`${name}=`)) {
      return line.split(';')[0]!.slice(name.length + 1);
    }
  }
  return '';
}

async function setupEnv() {
  const store = new LocalFileStore(null);
  const totpSecret = generateTotpSecret();
  const recovery = generateRecoveryCodes(4);

  const owner = await store.upsertProvisionedAdmin({
    email: 'owner@rjhubprinting.com',
    displayName: 'RJ Owner',
    role: 'owner',
    passwordHash: hashArgon2('StrongOwner@2026!'),
    pinHash: hashArgon2('246810'),
    totpSecretEncrypted: encryptSecret(totpSecret),
    mfaEnabled: true,
    recoveryCodeHashes: recovery.hashes,
    lastTotpStep: null,
    failedLoginAttempts: 0,
    lockedUntil: null,
    pinFailedAttempts: 0,
    pinLockedUntil: null,
    lastLoginAt: null,
  });

  const staff = await store.upsertProvisionedAdmin({
    email: 'staff@rjhubprinting.com',
    displayName: 'RJ Staff',
    role: 'staff',
    passwordHash: hashArgon2('StrongStaff@2026!'),
    pinHash: hashArgon2('135790'),
    totpSecretEncrypted: null,
    mfaEnabled: false,
    recoveryCodeHashes: [],
    lastTotpStep: null,
    failedLoginAttempts: 0,
    lockedUntil: null,
    pinFailedAttempts: 0,
    pinLockedUntil: null,
    lastLoginAt: null,
  });

  const app = createApp(store);
  return { app, store, owner, staff, totpSecret, recoveryCodes: recovery.plain };
}

async function authenticateOwner(
  app: ReturnType<typeof createApp>,
  totpSecret: string,
  stepOffset = 0,
) {
  const l1 = await request(app)
    .post('/api/admin/auth/login')
    .send({ email: 'owner@rjhubprinting.com', password: 'StrongOwner@2026!' });
  expect(l1.status).toBe(200);
  const s1 = extractCookie(l1.headers['set-cookie'], 'rjhub_admin_session');
  const c1 = extractCookie(l1.headers['set-cookie'], 'rjhub_csrf');

  const l2 = await request(app)
    .post('/api/admin/auth/verify-pin')
    .set('Cookie', [`rjhub_admin_session=${s1}`, `rjhub_csrf=${c1}`])
    .set('X-CSRF-Token', c1)
    .send({ pin: '246810' });
  expect(l2.status).toBe(200);
  const s2 = extractCookie(l2.headers['set-cookie'], 'rjhub_admin_session');
  const c2 = extractCookie(l2.headers['set-cookie'], 'rjhub_csrf');

  const code = generateTotpCode(totpSecret, Math.floor(Date.now() / 1000 / 30) + stepOffset);
  const l3 = await request(app)
    .post('/api/admin/auth/verify-mfa')
    .set('Cookie', [`rjhub_admin_session=${s2}`, `rjhub_csrf=${c2}`])
    .set('X-CSRF-Token', c2)
    .send({ code });
  expect(l3.status).toBe(200);
  const session = extractCookie(l3.headers['set-cookie'], 'rjhub_admin_session');
  const csrf = extractCookie(l3.headers['set-cookie'], 'rjhub_csrf');
  return { session, csrf, oldSession: s1 };
}

async function createTestCustomerSession(store: LocalFileStore, email: string, fullName: string) {
  const account = await store.upsertGoogleCustomer({
    googleSub: `test-${email}`,
    email,
    fullName,
  });
  const token = `test-customer-${email}-${Date.now()}-${Math.random()}`;
  const now = new Date();
  await store.createCustomerSession({
    customerAccountId: account.id,
    tokenHash: sha256Hex(token),
    lastActiveAt: now.toISOString(),
    expiresAt: new Date(now.getTime() + 60 * 60 * 1000).toISOString(),
    revokedAt: null,
  });
  return { account, cookie: `rjhub_customer_session=${token}` };
}

function futurePreferredDate(): string {
  const date = new Date();
  date.setDate(date.getDate() + 2);
  return date.toISOString().slice(0, 10);
}

describe('RJ HUB Printing — 12-Case Backend & Admin Security Test Suite', () => {
  let ctx: Awaited<ReturnType<typeof setupEnv>>;

  beforeEach(async () => {
    process.env.BACKEND_GATEWAY_SECRET = TEST_GATEWAY_SECRET;
    ctx = await setupEnv();
  });

  afterEach(() => {
    if (ORIGINAL_GATEWAY_SECRET === undefined) delete process.env.BACKEND_GATEWAY_SECRET;
    else process.env.BACKEND_GATEWAY_SECRET = ORIGINAL_GATEWAY_SECRET;
    if (ORIGINAL_COOKIE_DOMAIN === undefined) delete process.env.COOKIE_DOMAIN;
    else process.env.COOKIE_DOMAIN = ORIGINAL_COOKIE_DOMAIN;
  });

  it('1. Rejects direct unauthenticated admin API calls and blocks public admin registration', async () => {
    const res = await request(ctx.app).get('/api/admin/dashboard');
    expect(res.status).toBe(401);

    const reg = await request(ctx.app)
      .post('/api/admin/auth/register')
      .send({ email: 'attacker@example.com', password: 'Password@12345' });
    expect(reg.status).toBe(403);
  });

  it('keeps customer APIs public while Admin APIs still require the PIN-created session', async () => {
    const services = await request(ctx.app).get('/api/services');
    expect(services.status).toBe(200);

    const dashboard = await request(ctx.app).get('/api/admin/dashboard');
    expect(dashboard.status).toBe(401);

    const pinLogin = await request(ctx.app).post('/api/admin/auth/pin-login').send({ pin: '246810' });
    expect(pinLogin.status).toBe(200);
    expect(pinLogin.body.stage).toBe('authenticated');
  });

  it('allows only the exact production Vercel origins plus local development origins', async () => {
    const previousPublicOrigin = process.env.PUBLIC_ORIGIN;
    const previousAdminOrigin = process.env.ADMIN_ORIGIN;
    const previousCorsOrigins = process.env.CORS_ALLOWED_ORIGINS;
    const previousNodeEnv = process.env.NODE_ENV;
    process.env.PUBLIC_ORIGIN = 'https://rj-print-hub-customer-five.vercel.app/';
    process.env.ADMIN_ORIGIN = 'https://rj-print-hub-admin-theta.vercel.app/';
    process.env.CORS_ALLOWED_ORIGINS = '';
    try {
      const app = createApp(new LocalFileStore(null));
      for (const origin of [
        'https://rj-print-hub-customer-five.vercel.app',
        'https://rj-print-hub-admin-theta.vercel.app',
        'http://localhost:5173',
        'http://localhost:5174',
        'http://127.0.0.1:5173',
        'http://127.0.0.1:5174',
      ]) {
        const response = await request(app).get('/api/services').set('Origin', origin);
        expect(response.status).toBe(200);
        expect(response.headers['access-control-allow-origin']).toBe(origin);
      }

      const rejected = await request(app).get('/api/services').set('Origin', 'https://rjhubprinting.com');
      expect(rejected.status).toBe(403);
      expect(rejected.headers['access-control-allow-origin']).toBeUndefined();

      process.env.NODE_ENV = 'production';
      const productionApp = createApp(new LocalFileStore(null));
      for (const origin of [
        'https://rj-print-hub-customer-five.vercel.app',
        'https://rj-print-hub-admin-theta.vercel.app',
      ]) {
        const response = await request(productionApp).get('/api/services').set('Origin', origin);
        expect(response.status).toBe(200);
        expect(response.headers['access-control-allow-origin']).toBe(origin);
      }
      for (const origin of ['http://localhost:5173', 'https://rjhubprinting.com']) {
        const response = await request(productionApp).get('/api/services').set('Origin', origin);
        expect(response.status).toBe(403);
        expect(response.headers['access-control-allow-origin']).toBeUndefined();
      }
    } finally {
      if (previousPublicOrigin === undefined) delete process.env.PUBLIC_ORIGIN;
      else process.env.PUBLIC_ORIGIN = previousPublicOrigin;
      if (previousAdminOrigin === undefined) delete process.env.ADMIN_ORIGIN;
      else process.env.ADMIN_ORIGIN = previousAdminOrigin;
      if (previousCorsOrigins === undefined) delete process.env.CORS_ALLOWED_ORIGINS;
      else process.env.CORS_ALLOWED_ORIGINS = previousCorsOrigins;
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
  });

  it('2. Uses uniform errors for unknown emails vs wrong passwords (prevents user enumeration)', async () => {
    const unknown = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'nobody@rjhubprinting.com', password: 'WrongPassword@2026!' });
    const wrongPw = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'owner@rjhubprinting.com', password: 'WrongPassword@2026!' });

    expect(unknown.status).toBe(401);
    expect(wrongPw.status).toBe(401);
    expect(unknown.body.error).toBe(wrongPw.body.error);
  });

  it('3. Locks out PIN verification after 3 failed 6-digit attempts and revokes partial session', async () => {
    const l1 = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'owner@rjhubprinting.com', password: 'StrongOwner@2026!' });
    const s1 = extractCookie(l1.headers['set-cookie'], 'rjhub_admin_session');
    const c1 = extractCookie(l1.headers['set-cookie'], 'rjhub_csrf');

    for (let i = 0; i < 2; i += 1) {
      const bad = await request(ctx.app)
        .post('/api/admin/auth/verify-pin')
        .set('Cookie', [`rjhub_admin_session=${s1}`, `rjhub_csrf=${c1}`])
        .set('X-CSRF-Token', c1)
        .send({ pin: '000000' });
      expect(bad.status).toBe(401);
    }

    const third = await request(ctx.app)
      .post('/api/admin/auth/verify-pin')
      .set('Cookie', [`rjhub_admin_session=${s1}`, `rjhub_csrf=${c1}`])
      .set('X-CSRF-Token', c1)
      .send({ pin: '000000' });
    expect(third.status).toBe(423);
    expect(third.headers['retry-after']).toBeDefined();

    const logs = await ctx.store.listSecurityLogs({});
    expect(logs.items.some((l) => l.eventType === 'PIN_LOCKOUT_TRIGGERED')).toBe(true);
  });

  it('4. Rejects TOTP replay and single-use recovery code reuse', async () => {
    const l1 = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'owner@rjhubprinting.com', password: 'StrongOwner@2026!' });
    const s1 = extractCookie(l1.headers['set-cookie'], 'rjhub_admin_session');
    const c1 = extractCookie(l1.headers['set-cookie'], 'rjhub_csrf');

    const l2 = await request(ctx.app)
      .post('/api/admin/auth/verify-pin')
      .set('Cookie', [`rjhub_admin_session=${s1}`, `rjhub_csrf=${c1}`])
      .set('X-CSRF-Token', c1)
      .send({ pin: '246810' });
    const s2 = extractCookie(l2.headers['set-cookie'], 'rjhub_admin_session');
    const c2 = extractCookie(l2.headers['set-cookie'], 'rjhub_csrf');

    const step = Math.floor(Date.now() / 1000 / 30);
    const code = generateTotpCode(decryptSecret(ctx.owner.totpSecretEncrypted!), step);

    const first = await request(ctx.app)
      .post('/api/admin/auth/verify-mfa')
      .set('Cookie', [`rjhub_admin_session=${s2}`, `rjhub_csrf=${c2}`])
      .set('X-CSRF-Token', c2)
      .send({ code });
    expect(first.status).toBe(200);

    // Replay same TOTP step cleanly rejected
    const l1b = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'owner@rjhubprinting.com', password: 'StrongOwner@2026!' });
    const s1b = extractCookie(l1b.headers['set-cookie'], 'rjhub_admin_session');
    const c1b = extractCookie(l1b.headers['set-cookie'], 'rjhub_csrf');
    const l2b = await request(ctx.app)
      .post('/api/admin/auth/verify-pin')
      .set('Cookie', [`rjhub_admin_session=${s1b}`, `rjhub_csrf=${c1b}`])
      .set('X-CSRF-Token', c1b)
      .send({ pin: '246810' });
    const s2b = extractCookie(l2b.headers['set-cookie'], 'rjhub_admin_session');
    const c2b = extractCookie(l2b.headers['set-cookie'], 'rjhub_csrf');

    const replay = await request(ctx.app)
      .post('/api/admin/auth/verify-mfa')
      .set('Cookie', [`rjhub_admin_session=${s2b}`, `rjhub_csrf=${c2b}`])
      .set('X-CSRF-Token', c2b)
      .send({ code });
    expect(replay.status).toBe(401);

    // Single-use recovery code succeeds once, fails on reuse
    const rec = ctx.recoveryCodes[0]!;
    const okRec = await request(ctx.app)
      .post('/api/admin/auth/verify-mfa')
      .set('Cookie', [`rjhub_admin_session=${s2b}`, `rjhub_csrf=${c2b}`])
      .set('X-CSRF-Token', c2b)
      .send({ code: rec });
    expect(okRec.status).toBe(200);
    const s3 = extractCookie(okRec.headers['set-cookie'], 'rjhub_admin_session');
    const c3 = extractCookie(okRec.headers['set-cookie'], 'rjhub_csrf');
    expect(s3).toBeTruthy();
    expect(c3).toBeTruthy();

    const updatedOwner = await ctx.store.findAdminById(ctx.owner.id);
    expect(updatedOwner?.recoveryCodeHashes.length).toBe(ctx.recoveryCodes.length - 1);
  });

  it('5. Enforces session rotation, 15-minute idle timeout, and logout revocation', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);

    // Old pre-MFA rotated session token is invalid
    const stale = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.oldSession}`]);
    expect(stale.status).toBe(401);

    // Idle timeout > 15m expires session
    const sess = await ctx.store.findSessionByTokenHash(sha256Hex(auth.session));
    expect(sess).toBeTruthy();
    await ctx.store.updateSession(sess!.id, {
      lastActiveAt: new Date(Date.now() - IDLE_TIMEOUT_MS - 5000).toISOString(),
    });
    const idleRes = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(idleRes.status).toBe(401);

    // Re-auth with next valid TOTP window step (+1) then logout revokes token permanently
    const fresh = await authenticateOwner(ctx.app, ctx.totpSecret, 1);
    const logout = await request(ctx.app)
      .post('/api/admin/auth/logout')
      .set('Cookie', [`rjhub_admin_session=${fresh.session}`, `rjhub_csrf=${fresh.csrf}`])
      .set('X-CSRF-Token', fresh.csrf);
    expect(logout.status).toBe(200);

    const postLogout = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${fresh.session}`]);
    expect(postLogout.status).toBe(401);
  });

  it('6. Requires fresh PIN reauthentication before deleting a client and anonymizes inquiry history', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const client = await ctx.store.createClient({
      fullName: 'Elena Cruz',
      contactInfo: '09171234567',
      notes: 'VIP client',
    });
    const inq = await ctx.store.createInquiry({
      customerName: 'Elena Cruz',
      contactInfo: '09171234567',
      serviceId: 'sintra-board',
      message: 'Need 5 pieces A3 Sintra Board prints.',
    });

    const sess = await ctx.store.findSessionByTokenHash(sha256Hex(auth.session));
    await ctx.store.updateSession(sess!.id, {
      reauthVerifiedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });

    const blocked = await request(ctx.app)
      .delete(`/api/admin/clients/${client.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(blocked.status).toBe(403);

    const reauth = await request(ctx.app)
      .post('/api/admin/auth/reauth')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ pin: '246810' });
    expect(reauth.status).toBe(200);

    const allowed = await request(ctx.app)
      .delete(`/api/admin/clients/${client.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(allowed.status).toBe(200);
    expect(allowed.body.archivedInquiryCount).toBe(1);

    const retained = await ctx.store.getInquiryById(inq.id);
    expect(retained?.customerNameSnapshot).toBe('Elena Cruz');
    expect(retained?.customerId).toBeNull();
  });

  it('records payment changes once and synchronizes net revenue across admin views', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const session = await ctx.store.findSessionByTokenHash(sha256Hex(auth.session));
    await ctx.store.updateSession(session!.id, {
      reauthVerifiedAt: new Date(Date.now() - 10 * 60 * 1000).toISOString(),
    });
    const client = await ctx.store.createClient({
      fullName: 'Revenue Test Customer',
      contactInfo: '09171234567',
      notes: '',
      orderItem: 'Custom print',
      quantity: 1,
      totalPrice: 120,
      orderStatus: 'Done',
    });
    const transactionId = `legacy:${client.id}`;

    const notReauthenticated = await request(ctx.app)
      .patch(`/api/admin/order-transactions/${encodeURIComponent(transactionId)}/payment`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ paidAmount: 75, refundedAmount: 15, nonRefundableAmount: 0 });
    expect(notReauthenticated.status).toBe(403);

    const reauth = await request(ctx.app)
      .post('/api/admin/auth/reauth')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ pin: '246810' });
    expect(reauth.status).toBe(200);

    const saved = await request(ctx.app)
      .patch(`/api/admin/order-transactions/${encodeURIComponent(transactionId)}/payment`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ paidAmount: 75, refundedAmount: 15, nonRefundableAmount: 0 });
    expect(saved.status).toBe(200);
    expect(saved.body.transaction).toMatchObject({ paidAmount: 75, refundedAmount: 15, revenueAmount: 60, paymentSource: 'recorded' });

    const dashboard = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(dashboard.body.counts.totalRevenuePhp).toBe(60);
    const transactions = await request(ctx.app)
      .get('/api/admin/order-transactions?status=All')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(transactions.body.transactions.filter((row: { id: string }) => row.id === transactionId)).toHaveLength(1);
    expect(transactions.body.transactions.find((row: { id: string }) => row.id === transactionId)?.revenueAmount).toBe(60);

    const records = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(records.body.clients.find((row: { fullName: string }) => row.fullName === 'Revenue Test Customer')?.id).toBe(client.id);
  });

  it('7. Applies centralized rate limiting across repeated login and inquiry submissions', async () => {
    for (let i = 0; i < 8; i += 1) {
      await request(ctx.app)
        .post('/api/admin/auth/login')
        .send({ email: 'owner@rjhubprinting.com', password: 'WrongPassword@2026!' });
    }
    const ninth = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'owner@rjhubprinting.com', password: 'WrongPassword@2026!' });
    expect(ninth.status).toBe(429);
    expect(ninth.headers['retry-after']).toBeDefined();
  });

  it('8. Rejects state-changing admin requests without matching double-submit CSRF token', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const res = await request(ctx.app)
      .post('/api/admin/clients')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .send({ fullName: 'CSRF Test', contactInfo: '09171234567', notes: '' });
    expect(res.status).toBe(403);
  });

  it('9. Sets strict security HTTP headers (CSP, DENY, nosniff, no-store on admin routes)', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const res = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);

    expect(res.headers['x-content-type-options']).toBe('nosniff');
    expect(res.headers['x-frame-options']).toBe('DENY');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('10. Enforces role RBAC & IDOR target validation (staff cannot delete clients; malformed IDs rejected)', async () => {
    const sLogin1 = await request(ctx.app)
      .post('/api/admin/auth/login')
      .send({ email: 'staff@rjhubprinting.com', password: 'StrongStaff@2026!' });
    const ss1 = extractCookie(sLogin1.headers['set-cookie'], 'rjhub_admin_session');
    const sc1 = extractCookie(sLogin1.headers['set-cookie'], 'rjhub_csrf');

    const sLogin2 = await request(ctx.app)
      .post('/api/admin/auth/verify-pin')
      .set('Cookie', [`rjhub_admin_session=${ss1}`, `rjhub_csrf=${sc1}`])
      .set('X-CSRF-Token', sc1)
      .send({ pin: '135790' });
    const staffSess = extractCookie(sLogin2.headers['set-cookie'], 'rjhub_admin_session');
    const staffCsrf = extractCookie(sLogin2.headers['set-cookie'], 'rjhub_csrf');

    const staffDel = await request(ctx.app)
      .delete('/api/admin/clients/non-existent-id')
      .set('Cookie', [`rjhub_admin_session=${staffSess}`, `rjhub_csrf=${staffCsrf}`])
      .set('X-CSRF-Token', staffCsrf);
    expect(staffDel.status).toBe(403);

    const ownerAuth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const ownerSessions = await request(ctx.app)
      .get('/api/admin/sessions')
      .set('Cookie', [`rjhub_admin_session=${ownerAuth.session}`]);
    const currentSession = ownerSessions.body.sessions.find((session: { isCurrent: boolean }) => session.isCurrent);
    expect(currentSession).toBeTruthy();
    const revokeCurrent = await request(ctx.app)
      .delete(`/api/admin/sessions/${currentSession.id}`)
      .set('Cookie', [`rjhub_admin_session=${ownerAuth.session}`, `rjhub_csrf=${ownerAuth.csrf}`])
      .set('X-CSRF-Token', ownerAuth.csrf);
    expect(revokeCurrent.status).toBe(409);
    const badId = await request(ctx.app)
      .get('/api/admin/inquiries/../../etc/passwd')
      .set('Cookie', [`rjhub_admin_session=${ownerAuth.session}`]);
    expect([400, 404]).toContain(badId.status);
  }, 15_000);

  it('11. Blocks XSS and SQL injection patterns in public inquiry and admin inputs', async () => {
    const xss = await request(ctx.app)
      .post('/api/inquiries')
      .send({
        customerName: 'Attacker',
        contactInfo: '09171234567',
        email: 'a@example.com',
        serviceId: 'lamination',
        message: '<script>alert(1)</script> urgent print',
      });
    expect(xss.status).toBe(400);

    const sqli = await request(ctx.app)
      .post('/api/inquiries')
      .send({
        customerName: 'Attacker',
        contactInfo: '09171234567',
        serviceId: 'lamination',
        message: "test'; DROP TABLE inquiries; --",
      });
    expect(sqli.status).toBe(400);
  });

  it('12. Removes Logs API access while keeping stored security records free of secrets', async () => {
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);

    const mutAct = await request(ctx.app)
      .delete('/api/admin/logs/activity')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect([404, 405]).toContain(mutAct.status);

    const secLogs = await request(ctx.app)
      .get('/api/admin/logs/security')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(secLogs.status).toBe(404);
    const storedSecLogs = await ctx.store.listSecurityLogs({ page: 1, pageSize: 100 });
    const dumped = JSON.stringify(storedSecLogs.items);
    expect(dumped).not.toContain('StrongOwner@2026!');
    expect(dumped).not.toContain('246810');
    expect(dumped).not.toContain(ctx.totpSecret);
  });

  it('13. Supports provisioned 6-digit PIN-only admin sign-in and enforces 3-attempt lockout', async () => {
    for (let attempt = 1; attempt <= 2; attempt += 1) {
      const bad = await request(ctx.app)
        .post('/api/admin/auth/pin-login')
        .send({ pin: '999999' });
      expect(bad.status).toBe(401);
      expect(bad.body.remainingAttempts).toBe(3 - attempt);
      expect(bad.body.error).not.toMatch(/[()]/);
      expect(bad.body.error).toContain(`${3 - attempt} ${3 - attempt === 1 ? 'attempt' : 'attempts'} remaining`);
    }

    const locked = await request(ctx.app)
      .post('/api/admin/auth/pin-login')
      .send({ pin: '999999' });
    expect(locked.status).toBe(423);

    // Fresh store/router verifies direct PIN sign-in opens authenticated session
    const fresh = await setupEnv();
    const previousNodeEnv = process.env.NODE_ENV;
    let loginStatus = 0;
    let loginStage = '';
    let sessionCookieHeader = '';
    try {
      process.env.NODE_ENV = 'production';
      process.env.COOKIE_DOMAIN = '';
      const ok = await request(fresh.app)
        .post('/api/admin/auth/pin-login')
        .send({ pin: '246810' });
      loginStatus = ok.status;
      loginStage = ok.body.stage;
      const cookies = Array.isArray(ok.headers['set-cookie']) ? ok.headers['set-cookie'] : [ok.headers['set-cookie'] ?? ''];
      sessionCookieHeader = cookies.find((cookie) => cookie.startsWith('rjhub_admin_session=')) ?? '';
    } finally {
      if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
      else process.env.NODE_ENV = previousNodeEnv;
    }
    expect(loginStatus).toBe(200);
    expect(loginStage).toBe('authenticated');
    expect(sessionCookieHeader).toContain('HttpOnly');
    expect(sessionCookieHeader).toContain('Secure');
    expect(sessionCookieHeader).toContain('SameSite=Strict');
    expect(sessionCookieHeader).toContain('Max-Age=28800');
    expect(sessionCookieHeader).not.toMatch(/;\s*Domain=/i);

    const sess = sessionCookieHeader.split(';')[0]!.slice('rjhub_admin_session='.length);
    expect(sess).not.toBe('');
    const dash = await request(fresh.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${sess}`]);
    expect(dash.status).toBe(200);
  }, 15_000);

  it('14. Persists validated customer reviews with zero pre-seeded demo data', async () => {
    const initial = await request(ctx.app).get('/api/reviews');
    expect(initial.status).toBe(200);
    expect(initial.body.reviews).toEqual([]);

    const bad = await request(ctx.app)
      .post('/api/reviews')
      .send({ author: 'Tester', quote: '<script>alert(1)</script> ok', rating: 5 });
    expect(bad.status).toBe(400);

    const ok = await request(ctx.app)
      .post('/api/reviews')
      .send({
        author: 'Ana Reyes',
        role: 'Google Signed-In Client',
        quote: 'Clean mug print and fast turnaround.',
        rating: 5,
        avatarUrl: 'https://example.com/avatar.png',
      });
    expect(ok.status).toBe(201);
    expect(ok.body.review.author).toBe('Ana Reyes');
    expect(ok.body.review.role).toBe('Verified Customer');
    expect(ok.body.review.avatarUrl).toBe('https://example.com/avatar.png');

    const after = await request(ctx.app).get('/api/reviews');
    expect(after.status).toBe(200);
    expect(after.body.reviews).toHaveLength(1);
    expect(after.body.reviews[0].avatarUrl).toBe('https://example.com/avatar.png');
  });

  it('15. Syncs customer avatar onto inquiries and accepts admin reply on /responses', async () => {
    const bianca = await createTestCustomerSession(ctx.store, 'bianca@gmail.com', 'Bianca Navarro');
    const inqRes = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [bianca.cookie])
      .send({
        customerName: 'Bianca Navarro',
        contactInfo: '09171234567',
        email: 'bianca@gmail.com',
        serviceId: 'mug-customization',
        message: 'Checking delivery schedule for custom mugs.',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
        attachmentFileName: 'mug-design.png',
        orderFieldAnswers: [{ key: 'artworkUpload', label: 'Upload Photo / Design', value: 'mug-design.png' }],
      });
    expect(inqRes.status).toBe(201);
    const inquiryId = inqRes.body.inquiry.id as string;

    const samplePng = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    const profRes = await request(ctx.app)
      .post('/api/auth/profile')
      .set('Cookie', [bianca.cookie])
      .send({ email: 'bianca@gmail.com', fullName: 'Bianca Navarro', avatarUrl: samplePng });
    expect(profRes.status).toBe(200);

    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const listRes = await request(ctx.app)
      .get('/api/admin/inquiries')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(listRes.status).toBe(200);
    expect(listRes.body.inquiries[0].customerAvatarUrl).toBeUndefined();
    expect(JSON.stringify(listRes.body)).not.toContain(samplePng);
    const detailRes = await request(ctx.app)
      .get(`/api/admin/inquiries/${inquiryId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(detailRes.body.inquiry.customerAvatarUrl).toBe(samplePng);
    expect(detailRes.body.inquiry.responses[0].imageDataUrl).toBe(samplePng);

    const replyRes = await request(ctx.app)
      .post(`/api/admin/inquiries/${inquiryId}/responses`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ responseText: 'Ready for pickup tomorrow at 2 PM.', nextStatus: 'Answered' });
    expect(replyRes.status).toBe(201);
    expect(replyRes.body.response.responseText).toContain('Ready for pickup');

    const refCode = inqRes.body.inquiry.referenceCode as string;
    const customerPoll = await request(ctx.app).get(`/api/inquiries/by-ref/${refCode}`).set('Cookie', [bianca.cookie]);
    expect(customerPoll.status).toBe(200);
    expect(customerPoll.body.inquiry.status).toBe('Answered');
    const adminReply = customerPoll.body.inquiry.responses.find((response: { senderRole: string }) => response.senderRole === 'admin');
    expect(adminReply?.responseText).toContain('Ready for pickup');
  });

  it('16. Tracks availability and preserves completed order history after Logs removal', async () => {
    const offlineHealth = await request(ctx.app).get('/api/health');
    expect(offlineHealth.status).toBe(200);
    expect(offlineHealth.body.adminOnline).toBe(false);

    const alice = await createTestCustomerSession(ctx.store, 'alice@gmail.com', 'Alice Reyes');
    const bob = await createTestCustomerSession(ctx.store, 'bob@gmail.com', 'Bob Cruz');

    // Distinct avatars per Google user
    const avatarA = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    const avatarB = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGP4z8BQDwAEgAF/pooBPQAAAABJRU5ErkJggg==';
    await request(ctx.app)
      .post('/api/auth/profile')
      .set('Cookie', [alice.cookie])
      .send({ email: 'alice@gmail.com', fullName: 'Alice Reyes', avatarUrl: avatarA });
    await request(ctx.app)
      .post('/api/auth/profile')
      .set('Cookie', [bob.cookie])
      .send({ email: 'bob@gmail.com', fullName: 'Bob Cruz', avatarUrl: avatarB });

    const inqA = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [alice.cookie])
      .send({
        customerName: 'Alice Reyes',
        contactInfo: '09171111111',
        email: 'alice@gmail.com',
        serviceId: 'sintra-board',
        quantity: 3,
        wantsReservation: true,
        message: '3 pcs A4 Sintra Board with reservation.',
        imageDataUrl: avatarA,
        attachmentFileName: 'sintra-board.png',
        orderFieldAnswers: [
          { key: 'boardSize', label: 'Board size', value: 'A4 Sintra Board Stand' },
          { key: 'orientation', label: 'Orientation', value: 'Portrait' },
          { key: 'artworkDetails', label: 'Artwork or display details', value: 'Sintra board design attached.' },
          { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'sintra-board.png' },
        ],
      });
    const inqB = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [bob.cookie])
      .send({
        customerName: 'Bob Cruz',
        contactInfo: '09172222222',
        email: 'bob@gmail.com',
        serviceId: 'mug-customization',
        quantity: 2,
        message: '2 pcs white ceramic mugs.',
        imageDataUrl: avatarB,
        attachmentFileName: 'mug-design.png',
        orderFieldAnswers: [{ key: 'artworkUpload', label: 'Upload Photo / Design', value: 'mug-design.png' }],
      });
    expect(inqA.status).toBe(201);
    expect(inqB.status).toBe(201);

    // Customer polling shows adminOffline & not yet seen
    const pollBefore = await request(ctx.app).get(
      `/api/inquiries/by-ref/${inqA.body.inquiry.referenceCode}`,
    ).set('Cookie', [alice.cookie]);
    expect(pollBefore.body.adminOnline).toBe(false);
    expect(pollBefore.body.inquiry.adminSeenAt).toBeNull();

    // Admin signs in -> adminOnline becomes true
    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const allRegisteredUsers = await request(ctx.app)
      .get('/api/admin/users')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(allRegisteredUsers.body.users.map((user: { email: string }) => user.email)).toEqual(
      expect.arrayContaining(['alice@gmail.com', 'bob@gmail.com']),
    );
    const onlineHealth = await request(ctx.app).get('/api/health');
    expect(onlineHealth.body.adminOnline).toBe(true);

    // Customer orders stay out of dashboard message notifications; orders remain in the order-request folder.
    const dashBefore = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(dashBefore.body.recentInquiries).toHaveLength(0);
    expect(dashBefore.body.chartSeries.weekly.length).toBe(4);

    const separatedOrders = await request(ctx.app)
      .get('/api/admin/inquiries?folder=order-requests')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(separatedOrders.body.inquiries.map((inquiry: { id: string }) => inquiry.id)).toEqual(
      expect.arrayContaining([inqA.body.inquiry.id, inqB.body.inquiry.id]),
    );

    const aliceRow = separatedOrders.body.inquiries.find((i: { id: string }) => i.id === inqA.body.inquiry.id);
    const bobRow = separatedOrders.body.inquiries.find((i: { id: string }) => i.id === inqB.body.inquiry.id);
    expect(aliceRow.customerAvatarUrl).toBeUndefined();
    expect(bobRow.customerAvatarUrl).toBeUndefined();
    expect(JSON.stringify(separatedOrders.body)).not.toContain(avatarA);
    expect(JSON.stringify(separatedOrders.body)).not.toContain(avatarB);
    const aliceOrderDetail = await request(ctx.app)
      .get(`/api/admin/inquiries/${inqA.body.inquiry.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(aliceOrderDetail.body.inquiry.customerAvatarUrl).toBe(avatarA);
    expect(aliceOrderDetail.body.inquiry.responses[0].imageDataUrl).toBe(avatarA);

    // Marking seen removes from dashboard recentInquiries and unlocks customer Seen state
    await request(ctx.app)
      .post(`/api/admin/inquiries/${inqA.body.inquiry.id}/seen`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    const pollSeen = await request(ctx.app).get(
      `/api/inquiries/by-ref/${inqA.body.inquiry.referenceCode}`,
    ).set('Cookie', [alice.cookie]);
    expect(pollSeen.body.adminOnline).toBe(true);
    expect(pollSeen.body.inquiry.adminSeenAt).toBeTruthy();

    // Accept the order request without creating a Customer Record until completion; archive stays in Order Requests.
    const acceptA = await request(ctx.app)
      .post(`/api/admin/inquiries/${inqA.body.inquiry.id}/accept`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(acceptA.status).toBe(200);
    expect(acceptA.body.client).toBeNull();
    expect(acceptA.body.inquiry.customerId).toBeNull();
    const customerRecordsBeforeCompletion = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(customerRecordsBeforeCompletion.body.clients.some((client: { id: string; fullName: string }) =>
      client.fullName === 'Alice Reyes',
    )).toBe(false);

    await request(ctx.app)
      .post(`/api/admin/inquiries/${inqB.body.inquiry.id}/decline`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);

    const activeAfter = await request(ctx.app)
      .get('/api/admin/inquiries?folder=active')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(activeAfter.body.inquiries.some((i: { id: string }) => i.id === inqB.body.inquiry.id)).toBe(false);

    const historyAfter = await request(ctx.app)
      .get('/api/admin/inquiries?folder=history')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(historyAfter.body.inquiries.some((i: { id: string }) => i.id === inqB.body.inquiry.id)).toBe(false);
    const archivedOrder = await request(ctx.app)
      .get('/api/admin/inquiries?folder=order-requests')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(archivedOrder.body.inquiries.some((i: { id: string; archivedToHistory?: boolean }) =>
      i.id === inqB.body.inquiry.id && i.archivedToHistory === true,
    )).toBe(true);

    // Completing the order creates its customer record and retains the link in the request.
    const updDone = await request(ctx.app)
      .patch(`/api/admin/inquiries/${inqA.body.inquiry.id}/status`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ status: 'Completed' });
    expect(updDone.status).toBe(200);
    const clientAId = updDone.body.inquiry.customerId as string;
    expect(clientAId).toBeTruthy();
    expect((await ctx.store.getInquiryById(inqA.body.inquiry.id))?.status).toBe('Completed');

    const pendingClients = await request(ctx.app)
      .get('/api/admin/clients?scope=pending')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(pendingClients.body.clients.some((c: { id: string }) => c.id === clientAId)).toBe(false);

    const removedLogsScope = await request(ctx.app)
      .get('/api/admin/clients?scope=logs&sort=date_desc')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(removedLogsScope.status).toBe(404);

    // A repeat inquiry from the same customer creates a separate order request.
    const secondAlice = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [alice.cookie])
      .send({
        customerName: 'Alice Reyes',
        contactInfo: '09171111111',
        email: 'alice@gmail.com',
        serviceId: 'mug-customization',
        quantity: 1,
        message: 'Adding a follow-up mug inquiry on the same Gmail.',
        imageDataUrl: avatarA,
        attachmentFileName: 'alice-follow-up-design.png',
        orderFieldAnswers: [{ key: 'artworkUpload', label: 'Upload Photo / Design', value: 'alice-follow-up-design.png' }],
      });
    expect(secondAlice.status).toBe(201);
    expect(secondAlice.body.inquiry.id).not.toBe(inqA.body.inquiry.id);
    expect((await ctx.store.getInquiryById(inqA.body.inquiry.id))?.status).toBe('Completed');

    const dashUnified = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(dashUnified.body.counts.total).toBe(3); // Two first orders plus Alice's later order.

    const healthAfter = await request(ctx.app).get('/api/health');
    expect(healthAfter.body.totalInquiries).toBe(3); // 3 total submissions (+1 each time)

    // Returning customer recovers only their own order history by authenticated account.
    const historyLookup = await request(ctx.app).get('/api/inquiries/by-customer?email=alice@gmail.com').set('Cookie', [alice.cookie]);
    expect(historyLookup.status).toBe(200);
    expect(historyLookup.body.inquiries.map((inquiry: { id: string }) => inquiry.id)).toEqual(
      expect.arrayContaining([inqA.body.inquiry.id, secondAlice.body.inquiry.id]),
    );
    expect(historyLookup.body.inquiries.find((inquiry: { id: string }) => inquiry.id === inqA.body.inquiry.id).status).toBe('Completed');

    // Customer Records cannot be created by hand; users belong in User Management until an order is completed.
    const manualClient = await request(ctx.app)
      .post('/api/admin/clients')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({
        fullName: 'Walk-in Client',
        contactInfo: '',
        notes: '',
        orderItem: 'Lamination',
        quantity: 4,
        totalPrice: 80,
      });
    expect(manualClient.status).toBe(409);
    expect(manualClient.body.error).toMatch(/created automatically.*Completed/i);

    // Seed a legacy cancelled summary for archive coverage without creating it through the public admin workflow.
    await ctx.store.createClient({
        fullName: 'Cancelled Order Client',
        contactInfo: '',
        notes: '',
        orderItem: 'Mug Customization',
        quantity: 2,
        totalPrice: 240,
        orderStatus: 'Cancelled',
      });

    // Do not accept an email address as a substitute for the required order phone number.
    const emailOnlyInq = await request(ctx.app)
      .post('/api/inquiries')
      .send({
        customerName: 'Email Only Google User',
        contactInfo: 'emailonly@gmail.com',
        email: 'emailonly@gmail.com',
        serviceId: 'mug-customization',
        message: 'Mug request submitted from signed-in chat.',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
        attachmentFileName: 'mug-artwork.png',
        orderFieldAnswers: [
          { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'mug-artwork.png' },
        ],
      });
    expect(emailOnlyInq.status).toBe(400);
    expect(emailOnlyInq.body.error).toMatch(/11-digit Philippine mobile number/i);

    await request(ctx.app)
      .post('/api/admin/auth/reauth')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ pin: '246810' });

    const deleteCompletedCustomer = await request(ctx.app)
      .delete(`/api/admin/clients/${clientAId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(deleteCompletedCustomer.status).toBe(409);
    expect(deleteCompletedCustomer.body.error).toMatch(/completed order history/i);

    const removedArchiveAction = await request(ctx.app)
      .post('/api/admin/clients/logs/archive-all')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(removedArchiveAction.status).toBe(404);

    const removedLogsScopeAfterAction = await request(ctx.app)
      .get('/api/admin/clients?scope=logs')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(removedLogsScopeAfterAction.status).toBe(404);

    const pendingRecords = await request(ctx.app)
      .get('/api/admin/clients?scope=pending')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(pendingRecords.body.clients.some((c: { fullName: string }) => c.fullName === 'Walk-in Client')).toBe(false);

    const aliceStillInInbox = await request(ctx.app)
      .get(`/api/admin/inquiries/${inqA.body.inquiry.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(aliceStillInInbox.status).toBe(200);
    expect(aliceStillInInbox.body.inquiry.customerNameSnapshot).toBe('Alice Reyes');
    expect(aliceStillInInbox.body.inquiry.orderItem).toContain('Sintra Board');
    expect(aliceStillInInbox.body.inquiry.orderItem).not.toContain('Quaff Mug - Customize');
    const aliceSecondOrder = await request(ctx.app)
      .get(`/api/admin/inquiries/${secondAlice.body.inquiry.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(aliceSecondOrder.status).toBe(200);
    expect(aliceSecondOrder.body.inquiry.orderItem).toContain('Quaff Mug - Customize');
    expect(aliceSecondOrder.body.inquiry.status).toBe('Pending');

    const customerRecordsAfterLogsRemoval = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(customerRecordsAfterLogsRemoval.body.clients.some((client: { id: string }) => client.id === clientAId)).toBe(true);
    const completedHistoryAfterArchive = await request(ctx.app)
      .get(`/api/admin/clients/${clientAId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(completedHistoryAfterArchive.body.inquiries.some((inquiry: { id: string; status: string }) =>
      inquiry.id === inqA.body.inquiry.id && inquiry.status === 'Completed',
    )).toBe(true);

    // Removing the Logs feature leaves completed customer history and status intact.
    const dashAfterWalkIn = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(dashAfterWalkIn.body.counts.total).toBe(4);
    expect(dashAfterWalkIn.body.counts.completed).toBe(1);

    const completedOrderBeforeChat = await ctx.store.getInquiryById(inqA.body.inquiry.id);
    expect(completedOrderBeforeChat?.status).toBe('Completed');

    // Chat metadata cannot add a service to or reopen a submitted/completed order.
    const addAnotherRes = await request(ctx.app)
      .post(`/api/inquiries/by-ref/${inqA.body.inquiry.referenceCode}/messages`)
      .set('Cookie', [alice.cookie])
      .send({
        senderName: 'Alice Reyes',
        messageText: 'Adding another item: Lamination (₱20 / pcs)',
        serviceId: 'lamination',
        serviceNames: ['Lamination'],
        quantity: 2,
      });
    expect(addAnotherRes.status).toBe(201);
    expect(addAnotherRes.body.inquiry.orderItem).toBe(completedOrderBeforeChat?.orderItem);
    expect(addAnotherRes.body.inquiry.quantity).toBe(completedOrderBeforeChat?.quantity);
    expect(addAnotherRes.body.inquiry.totalPrice).toBe(completedOrderBeforeChat?.totalPrice);
    expect(addAnotherRes.body.inquiry.status).toBe('Completed');
    expect(addAnotherRes.body.inquiry.completedAt).toBe(completedOrderBeforeChat?.completedAt);
    const clientOrderAfterChat = await ctx.store.getClientById(clientAId);
    expect(clientOrderAfterChat?.orderItem).toBe(completedOrderBeforeChat?.orderItem);
    expect(clientOrderAfterChat?.orderStatus).toBe('Done');

    // Message History contains conversations only; clearing it must not remove submitted orders.
    const customerChatSession = await createTestCustomerSession(ctx.store, 'history@gmail.com', 'History Customer');
    const customerChat = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [customerChatSession.cookie])
      .send({
        customerName: 'History Customer',
        contactInfo: 'history@gmail.com',
        email: 'history@gmail.com',
        serviceId: 'General Inquiry',
        message: 'Question about shop hours.',
      });
    expect(customerChat.status).toBe(201);
    const customerChatId = customerChat.body.inquiry.id as string;
    const chatReply = await request(ctx.app)
      .post(`/api/admin/inquiries/${customerChatId}/responses`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ responseText: 'We are open until 6 PM.' });
    expect(chatReply.status).toBe(201);

    const clearHistRes = await request(ctx.app)
      .delete('/api/admin/inquiries/history/all')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(clearHistRes.status).toBe(200);
    expect(clearHistRes.body.deletedCount).toBe(1);
    expect(await ctx.store.getInquiryById(customerChatId)).toBeNull();
    const retainedOrder = await ctx.store.getInquiryById(inqA.body.inquiry.id);
    expect(retainedOrder?.status).toBe('Completed');
    expect(retainedOrder?.orderItem).toBe(completedOrderBeforeChat?.orderItem);
    expect((await ctx.store.getClientInquiries(clientAId)).some((order) => order.id === inqA.body.inquiry.id)).toBe(true);
  });

  it('17. Captures phone numbers from chat, filters client scopes with referenceCode, and enforces Archive/Block/Delete', async () => {
    const marco = await createTestCustomerSession(ctx.store, 'marco@gmail.com', 'Marco Santos');
    const custRes = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [marco.cookie])
      .send({
        customerName: 'Marco Santos',
        contactInfo: '09170000000',
        email: 'marco@gmail.com',
        serviceId: 'sintra-board',
        message: 'Please print an A4 Sintra board for pickup.',
        imageDataUrl: 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==',
        attachmentFileName: 'sintra-board.png',
        orderFieldAnswers: [
          { key: 'boardSize', label: 'Board size', value: 'A4 Sintra Board Stand' },
          { key: 'orientation', label: 'Orientation', value: 'Portrait' },
          { key: 'artworkDetails', label: 'Artwork or display details', value: 'Sintra board artwork attached.' },
          { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'sintra-board.png' },
        ],
      });
    expect(custRes.status).toBe(201);
    const inqId = custRes.body.inquiry.id as string;
    const refCode = custRes.body.inquiry.referenceCode as string;

    // Customer sends phone number later in chat message
    const phoneMsgRes = await request(ctx.app)
      .post(`/api/inquiries/by-ref/${refCode}/messages`)
      .set('Cookie', [marco.cookie])
      .send({
        senderName: 'Marco Santos',
        messageText: 'Call me at +63 917 888 1234 please.',
      });
    expect(phoneMsgRes.status).toBe(201);
    expect(phoneMsgRes.body.inquiry.customerContactSnapshot).toContain('09178881234');

    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);

    // An uncompleted order is not a Customer Record, while its registered account remains in User Management.
    const allClients = await request(ctx.app)
      .get('/api/admin/clients?scope=all')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(allClients.status).toBe(200);
    expect(allClients.body.clients.some((c: { referenceCode?: string }) => c.referenceCode === refCode)).toBe(false);
    const registeredUsers = await request(ctx.app)
      .get('/api/admin/users')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(registeredUsers.body.users.some((user: { email: string }) => user.email === 'marco@gmail.com')).toBe(true);
    const orderRequests = await request(ctx.app)
      .get('/api/admin/inquiries?folder=order-requests')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(orderRequests.body.inquiries.some((inquiry: { referenceCode: string }) => inquiry.referenceCode === refCode)).toBe(true);

    // Submitted orders belong in Order Requests, not the Messages/Chat inbox.
    const reqList = await request(ctx.app)
      .get('/api/admin/inquiries?folder=active')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(reqList.body.inquiries.some((i: { id: string }) => i.id === inqId)).toBe(false);

    // A separate general chat thread appears in Messages/Chat and supports archive/block actions.
    const chatRes = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [marco.cookie])
      .send({
        customerName: 'Marco Santos',
        contactInfo: 'marco@gmail.com',
        email: 'marco@gmail.com',
        serviceId: 'General Inquiry',
        message: 'Question about the shop.',
      });
    expect(chatRes.status).toBe(201);
    const chatId = chatRes.body.inquiry.id as string;
    const chatRefCode = chatRes.body.inquiry.referenceCode as string;
    expect(chatRes.body.inquiry.serviceId).toBe('General Inquiry');
    const chatList = await request(ctx.app)
      .get('/api/admin/inquiries?folder=active')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(chatList.status).toBe(200);
    expect(chatList.body.inquiries.map((i: { id: string }) => i.id)).toContain(chatId);

    const archRes = await request(ctx.app)
      .post(`/api/admin/inquiries/${chatId}/archive`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ archived: true });
    expect(archRes.status).toBe(200);
    expect(archRes.body.inquiry.isArchived).toBe(true);

    const archList = await request(ctx.app)
      .get('/api/admin/inquiries?folder=archive')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(archList.body.inquiries.some((i: { id: string }) => i.id === chatId)).toBe(true);

    // Block prevents subsequent customer messages with 403
    const blockRes = await request(ctx.app)
      .post(`/api/admin/inquiries/${chatId}/block`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ blocked: true });
    expect(blockRes.status).toBe(200);
    expect(blockRes.body.inquiry.isBlocked).toBe(true);

    const blockedFollowUp = await request(ctx.app)
      .post(`/api/inquiries/by-ref/${chatRefCode}/messages`)
      .set('Cookie', [marco.cookie])
      .send({ senderName: 'Marco Santos', messageText: 'Still blocked?' });
    expect(blockedFollowUp.status).toBe(403);

    // Single delete removes thread
    const delRes = await request(ctx.app)
      .delete(`/api/admin/inquiries/${chatId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(delRes.status).toBe(200);
    expect(delRes.body.deleted).toBe(true);
  });
  it('18. Uses owner service settings in customer pricing and preserves the customer-to-admin-to-customer order flow', async () => {
    const alice = await createTestCustomerSession(ctx.store, 'flow-alice@gmail.com', 'Flow Alice');
    const bob = await createTestCustomerSession(ctx.store, 'flow-bob@gmail.com', 'Flow Bob');

    const unauthenticatedProfile = await request(ctx.app)
      .post('/api/auth/profile')
      .send({ email: 'flow-bob@gmail.com', fullName: 'Changed by stranger' });
    expect(unauthenticatedProfile.status).toBe(401);

    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const forbiddenServiceSetup = await request(ctx.app).get('/api/admin/services');
    expect(forbiddenServiceSetup.status).toBe(401);

    const serviceOverride = {
      id: 'mug-customization',
      slug: 'quaff-mug-customize',
      code: '10',
      serviceName: 'Quaff Mug - Customize',
      category: 'keepsakes-gifts',
      categoryLabel: 'Personalized gifts',
      accent: 'cyan',
      pastelHex: '#E0F2FE',
      pricePhp: '₱130 per mug',
      basePricePhp: 130,
      reservationFeePhp: 'Price confirmed with the shop',
      reservationFeeAmount: null,
      imageSrc: '/services/mug.jpg',
      sizeNote: '11 oz · 15 oz',
      description: 'Personalized ceramic mug printing.',
      inquiryGuidance: 'Choose packaging and upload artwork.',
      orderFields: [
        {
          key: 'mugPackaging', label: 'Mug packaging', kind: 'select',
          options: ['No Box', 'With Box'], required: false,
        },
        {
          key: 'artworkUpload', label: 'Upload Photo / Design', kind: 'artwork',
          required: false, artworkAccept: 'images', maxFileSizeMb: 5,
        },
      ],
      isActive: true,
    };
    const saveService = await request(ctx.app)
      .patch('/api/admin/services/mug-customization')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send(serviceOverride);
    expect(saveService.status).toBe(200);

    const customerCatalog = await request(ctx.app).get('/api/services');
    const updatedMug = customerCatalog.body.services.find((service: { id: string }) => service.id === 'mug-customization');
    expect(updatedMug.basePricePhp).toBe(130);
    expect(updatedMug.orderFields.some((field: { key: string }) => field.key === 'mugPackaging')).toBe(true);

    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    const sintraPayload = {
      customerName: 'Flow Sintra', contactInfo: '09173336666', email: 'sintra@example.com',
      serviceId: 'sintra-board', quantity: 1, totalPrice: 180,
      submissionKey: '00000000-0000-4000-8000-000000000001',
      message: 'Please print an A4 Sintra board.', imageDataUrl: image, attachmentFileName: 'sintra-artwork.png',
      orderFieldAnswers: [
        { key: 'boardSize', label: 'Board size', value: 'A4 Sintra Board Stand' },
        { key: 'orientation', label: 'Orientation', value: 'Portrait' },
        { key: 'artworkDetails', label: 'Artwork or display details', value: 'A4 display board artwork.' },
        { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'sintra-artwork.png' },
      ],
    };

    const storageFailure = vi.spyOn(ctx.store, 'createInquiry')
      .mockRejectedValueOnce(new Error('Simulated database attachment constraint failure'));
    const failedSintraRequest = await request(ctx.app).post('/api/inquiries').send(sintraPayload);
    expect(failedSintraRequest.status).toBe(503);
    expect(failedSintraRequest.body.error).toContain('Your details are still in the form');
    expect(failedSintraRequest.body.error).toContain('duplicate protection is active');
    expect((await ctx.store.listInquiries()).some((inquiry) => inquiry.serviceId === 'sintra-board')).toBe(false);
    storageFailure.mockRestore();

    const sintraRequest = await request(ctx.app).post('/api/inquiries').send(sintraPayload);
    expect(sintraRequest.status).toBe(201);
    expect(sintraRequest.body.inquiry.submissionKey).toBe(sintraPayload.submissionKey);
    expect(sintraRequest.body.inquiry.responses).toHaveLength(1);
    expect(sintraRequest.body.inquiry.responses[0].responseText).toBe('Sent attachment');
    expect(sintraRequest.body.inquiry.responses[0].imageDataUrl).toBe(image);
    expect(sintraRequest.body.inquiry.responses[0].attachmentFileName).toBe('sintra-artwork.png');
    expect(sintraRequest.body.inquiry.orderFieldAnswers['sintra-board'].map((answer: { key: string }) => answer.key)).toEqual([
      'boardSize', 'orientation', 'artworkDetails', 'artworkUpload',
    ]);

    const sintraRetry = await request(ctx.app).post('/api/inquiries').send(sintraPayload);
    expect(sintraRetry.status).toBe(201);
    expect(sintraRetry.body.inquiry.id).toBe(sintraRequest.body.inquiry.id);
    expect(sintraRetry.body.inquiry.quantity).toBe(sintraRequest.body.inquiry.quantity);
    expect(sintraRetry.body.inquiry.responses).toHaveLength(1);

    const invalidIdempotencyKey = await request(ctx.app)
      .post('/api/inquiries')
      .send({ ...sintraPayload, submissionKey: 'not-a-uuid' });
    expect(invalidIdempotencyKey.status).toBe(400);

    const adminSintraOrders = await request(ctx.app)
      .get('/api/admin/inquiries?status=All')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(adminSintraOrders.status).toBe(200);
    expect(adminSintraOrders.body.inquiries.some((inquiry: { id: string }) => inquiry.id === sintraRequest.body.inquiry.id)).toBe(true);

    const aliceRequest = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [alice.cookie])
      .send({
        customerName: 'Flow Alice', contactInfo: '09173334444', email: 'spoof@example.com',
        serviceId: 'mug-customization', quantity: 2, totalPrice: 999,
        message: 'Please print two personalized mugs.', imageDataUrl: image, attachmentFileName: 'alice-design.pdf',
        orderFieldAnswers: [
          { key: 'mugPackaging', label: 'Mug packaging', value: 'With Box' },
          { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'alice-design.png' },
        ],
      });
    expect(aliceRequest.status).toBe(201);
    expect(aliceRequest.body.inquiry.customerEmail).toBe('flow-alice@gmail.com');
    expect(aliceRequest.body.inquiry.totalPrice).toBe(300);
    const aliceId = aliceRequest.body.inquiry.id as string;
    const aliceRef = aliceRequest.body.inquiry.referenceCode as string;

    const missingUpload = await request(ctx.app)
      .post('/api/inquiries')
      .send({
        customerName: 'Flow Optional Artwork', contactInfo: '09173336666', email: 'optional-artwork@example.com',
        serviceId: 'mug-customization', quantity: 1,
        submissionKey: '20000000-0000-4000-8000-000000000001',
        message: 'Please print one mug without an attachment.',
        orderFieldAnswers: [
          { key: 'mugPackaging', label: 'Mug packaging', value: 'No Box' },
          { key: 'preferredDate', label: 'Preferred Date', value: futurePreferredDate() },
        ],
      });
    expect(missingUpload.status).toBe(400);
    expect(missingUpload.body.error).toContain('Upload a photo or file before submitting');

    const bobRequest = await request(ctx.app)
      .post('/api/inquiries')
      .set('Cookie', [bob.cookie])
      .send({
        customerName: 'Flow Bob', contactInfo: '09173335555', email: 'wrong@example.com',
        serviceId: 'mug-customization', quantity: 2, totalPrice: 999,
        message: 'Please print two mugs without a box.',
        imageDataUrl: image,
        attachmentFileName: 'bob-design.png',
        orderFieldAnswers: [
          { key: 'mugPackaging', label: 'Mug packaging', value: 'No Box' },
          { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'bob-design.png' },
        ],
      });
    expect(bobRequest.status).toBe(201);
    expect(bobRequest.body.inquiry.totalPrice).toBe(260);

    const blockedBobLookup = await request(ctx.app)
      .get(`/api/inquiries/by-ref/${aliceRef}`)
      .set('Cookie', [bob.cookie]);
    expect(blockedBobLookup.status).toBe(404);

    const customerRequests = await request(ctx.app)
      .get('/api/inquiries/mine')
      .set('Cookie', [alice.cookie]);
    expect(customerRequests.body.inquiries).toHaveLength(1);
    expect(customerRequests.body.inquiries[0].responses[0].imageDataUrl).toBeUndefined();
    expect(customerRequests.body.inquiries[0].responses[0].attachmentFileName).toBe('alice-design.png');

    const customerRequestDetail = await request(ctx.app)
      .get(`/api/inquiries/by-ref/${aliceRef}`)
      .set('Cookie', [alice.cookie]);
    expect(customerRequestDetail.status).toBe(200);
    expect(customerRequestDetail.body.inquiry.responses[0].imageDataUrl).toBe(image);

    const adminDetail = await request(ctx.app)
      .get(`/api/admin/inquiries/${aliceId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.inquiry.orderFieldAnswers['mug-customization'][0].value).toBe('With Box');
    expect(adminDetail.body.inquiry.responses[0].imageDataUrl).toBe(image);
    expect(adminDetail.body.inquiry.responses[0].attachmentFileName).toBe('alice-design.png');

    const accepted = await request(ctx.app)
      .post(`/api/admin/inquiries/${aliceId}/accept`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf);
    expect(accepted.status).toBe(200);
    expect(accepted.body.client).toBeNull();
    expect(accepted.body.inquiry.customerId).toBeNull();
    expect(accepted.body.inquiry.totalPrice).toBe(300);

    const completed = await request(ctx.app)
      .patch(`/api/admin/inquiries/${aliceId}/status`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ status: 'Completed' });
    expect(completed.status).toBe(200);
    expect(completed.body.inquiry.status).toBe('Completed');
    const completedCustomerId = completed.body.inquiry.customerId as string;
    expect(completedCustomerId).toBeTruthy();
    const customerRecords = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(customerRecords.body.clients.some((client: { id: string }) => client.id === completedCustomerId)).toBe(true);
    const dashboard = await request(ctx.app)
      .get('/api/admin/dashboard')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(dashboard.body.counts.completed).toBe(1);

    const customerCompleted = await request(ctx.app)
      .get(`/api/inquiries/by-ref/${aliceRef}`)
      .set('Cookie', [alice.cookie]);
    expect(customerCompleted.body.inquiry.status).toBe('Completed');

    const customerFollowUp = await request(ctx.app)
      .post(`/api/inquiries/by-ref/${aliceRef}/messages`)
      .set('Cookie', [alice.cookie])
      .send({ messageText: 'Could you confirm pickup details?' });
    expect(customerFollowUp.status).toBe(201);
    expect(customerFollowUp.body.inquiry.status).toBe('Completed');
    expect(customerFollowUp.body.inquiry.completedAt).toBe(completed.body.inquiry.completedAt);
    expect((await ctx.store.getClientById(completedCustomerId))?.orderStatus).toBe('Done');

    const adminReply = await request(ctx.app)
      .post(`/api/admin/inquiries/${aliceId}/responses`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ responseText: 'Pickup is available from seven to eight.', nextStatus: 'Answered' });
    expect(adminReply.status).toBe(201);
    const customerSeesReply = await request(ctx.app)
      .get(`/api/inquiries/by-ref/${aliceRef}`)
      .set('Cookie', [alice.cookie]);
    expect(customerSeesReply.body.inquiry.status).toBe('Completed');
    expect(customerSeesReply.body.inquiry.completedAt).toBe(completed.body.inquiry.completedAt);
    expect(customerSeesReply.body.inquiry.responses.at(-1).responseText).toContain('Pickup is available');
    const customerRecordsAfterConversation = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(customerRecordsAfterConversation.body.clients.some((client: { id: string }) => client.id === completedCustomerId)).toBe(true);

    const reopened = await request(ctx.app)
      .patch(`/api/admin/inquiries/${aliceId}/status`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`, `rjhub_csrf=${auth.csrf}`])
      .set('X-CSRF-Token', auth.csrf)
      .send({ status: 'Pending' });
    expect(reopened.status).toBe(200);
    expect(reopened.body.inquiry.status).toBe('Pending');
    expect(reopened.body.inquiry.completedAt).toBe(completed.body.inquiry.completedAt);
    const customerRecordsAfterReopen = await request(ctx.app)
      .get('/api/admin/clients?scope=customer-records')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(customerRecordsAfterReopen.body.clients.some((client: { id: string }) => client.id === completedCustomerId)).toBe(true);
  }, 20_000);

  it('19. Requires customer artwork uploads and preserves uploaded files in order details', async () => {
    const service = (await ctx.store.getServices()).find((item) => item.id === 'sintra-board');
    expect(service).toBeDefined();
    const optionalArtworkFields: ServiceOrderFieldRecord[] = [
      { key: 'boardSize', label: 'Board size', kind: 'select', options: ['A4', 'A3'], required: true },
      { key: 'orientation', label: 'Orientation', kind: 'select', options: ['Portrait', 'Landscape'], required: true },
      { key: 'artworkDetails', label: 'Artwork or display details', kind: 'textarea', required: true, requiredWithoutArtwork: true },
      { key: 'artworkUpload', label: 'Upload Photo / Design', kind: 'artwork', required: false, artworkAccept: 'images' },
    ];
    await ctx.store.saveServiceOverride({
      ...service!,
      orderFormConfigured: true,
      imageOptions: [
        { id: 'sintra-test-a4', fieldKey: 'boardSize', label: 'A4', pricePhp: 100, imageSrc: '/services/sintra-board.jpg' },
        { id: 'sintra-test-a3', fieldKey: 'boardSize', label: 'A3', pricePhp: 200, imageSrc: '/services/sintra-board.jpg' },
      ],
      orderFields: optionalArtworkFields,
    });

    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLItAAAAABJRU5ErkJggg==';
    const makePayload = (options: {
      customer: string;
      phone: string;
      key: string;
      artworkDetails: string;
      attach?: boolean;
    }) => ({
      customerName: options.customer,
      contactInfo: options.phone,
      email: `${options.customer.toLowerCase().replaceAll(' ', '.')}@example.com`,
      serviceId: 'sintra-board',
      quantity: 1,
      submissionKey: options.key,
      message: 'Please prepare this A4 Sintra board request.',
      ...(options.attach ? { imageDataUrl: image, attachmentFileName: 'sintra-board.png' } : {}),
      orderFieldAnswers: [
        { key: 'boardSize', label: 'Board size', value: 'A4' },
        { key: 'orientation', label: 'Orientation', value: 'Portrait' },
        { key: 'artworkDetails', label: 'Artwork or display details', value: options.artworkDetails },
        ...(options.attach ? [{ key: 'artworkUpload', label: 'Upload Photo / Design', value: 'sintra-board.png' }] : []),
      ],
    });

    const noAttachment = await request(ctx.app).post('/api/inquiries').send(makePayload({
      customer: 'Sintra Text Only', phone: '09170000001', key: '10000000-0000-4000-8000-000000000001',
      artworkDetails: 'A4 sign with the shop name.',
    }));
    expect(noAttachment.status).toBe(400);
    expect(noAttachment.body.error).toContain('Upload a photo or file before submitting');
    expect((await ctx.store.listInquiries()).some((item) => item.customerNameSnapshot === 'Sintra Text Only')).toBe(false);

    const uploadedRequest = await request(ctx.app).post('/api/inquiries').send(makePayload({
      customer: 'Sintra File Only', phone: '09170000002', key: '10000000-0000-4000-8000-000000000002',
      artworkDetails: '', attach: true,
    }));
    expect(uploadedRequest.status).toBe(201);
    expect(uploadedRequest.body.inquiry.responses[0].imageDataUrl).toBe(image);
    expect(uploadedRequest.body.inquiry.responses[0].attachmentFileName).toBe('sintra-board.png');

    const missingBoth = await request(ctx.app).post('/api/inquiries').send(makePayload({
      customer: 'Sintra Missing Artwork', phone: '09170000003', key: '10000000-0000-4000-8000-000000000003',
      artworkDetails: '',
    }));
    expect(missingBoth.status).toBe(400);
    expect(missingBoth.body.error).toContain('Upload a photo or file before submitting');
    expect((await ctx.store.listInquiries()).some((item) => item.customerNameSnapshot === 'Sintra Missing Artwork')).toBe(false);

    await ctx.store.saveServiceOverride({
      ...service!,
      orderFormConfigured: true,
      imageOptions: [
        { id: 'sintra-test-a4', fieldKey: 'boardSize', label: 'A4', pricePhp: 100, imageSrc: '/services/sintra-board.jpg' },
        { id: 'sintra-test-a3', fieldKey: 'boardSize', label: 'A3', pricePhp: 200, imageSrc: '/services/sintra-board.jpg' },
      ],
      orderFields: optionalArtworkFields.map((field) => field.key === 'artworkUpload' ? { ...field, required: true } : field),
    });
    const requiredMissing = await request(ctx.app).post('/api/inquiries').send(makePayload({
      customer: 'Sintra Required Missing', phone: '09170000004', key: '10000000-0000-4000-8000-000000000004',
      artworkDetails: 'A4 sign with text.',
    }));
    expect(requiredMissing.status).toBe(400);
    expect(requiredMissing.body.error).toContain('Upload a photo or file before submitting');

    const requiredAttachment = await request(ctx.app).post('/api/inquiries').send(makePayload({
      customer: 'Sintra Required File', phone: '09170000005', key: '10000000-0000-4000-8000-000000000005',
      artworkDetails: '', attach: true,
    }));
    expect(requiredAttachment.status).toBe(201);
    expect(requiredAttachment.body.inquiry.responses[0].attachmentFileName).toBe('sintra-board.png');

    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const adminOrders = await request(ctx.app)
      .get('/api/admin/inquiries?status=All')
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(adminOrders.status).toBe(200);
    expect(adminOrders.body.inquiries.some((item: { id: string }) => item.id === uploadedRequest.body.inquiry.id)).toBe(true);
    expect(adminOrders.body.inquiries.some((item: { id: string }) => item.id === requiredAttachment.body.inquiry.id)).toBe(true);
    expect(JSON.stringify(adminOrders.body)).not.toContain(image);
    const requiredOrderSummary = adminOrders.body.inquiries.find((item: { id: string }) => item.id === requiredAttachment.body.inquiry.id);
    expect(requiredOrderSummary.responses[0].imageDataUrl).toBeUndefined();

    const adminDetail = await request(ctx.app)
      .get(`/api/admin/inquiries/${requiredAttachment.body.inquiry.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(adminDetail.status).toBe(200);
    expect(adminDetail.body.inquiry.responses[0].imageDataUrl).toBe(image);
    expect(adminDetail.body.inquiry.responses[0].attachmentFileName).toBe('sintra-board.png');
    const lightweightDetail = await request(ctx.app)
      .get(`/api/admin/inquiries/${requiredAttachment.body.inquiry.id}?includeAttachments=false`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(lightweightDetail.status).toBe(200);
    expect(lightweightDetail.body.inquiry.responses[0].imageDataUrl).toBeUndefined();
    expect(lightweightDetail.body.inquiry.responses[0].attachmentFileName).toBe('sintra-board.png');
  }, 30_000);

  it('20. Saves a selected laser engraving item and rejects a placement for another item', async () => {
    const service = (await ctx.store.getServices()).find((item) => item.id === 'laser-engraving');
    expect(service).toBeDefined();
    await ctx.store.saveServiceOverride({
      ...service!,
      orderFormConfigured: true,
      orderFields: [
        { key: 'engravingItem', label: 'Item to engrave', kind: 'select', options: ['Bamboo hairbrush', 'Bamboo pen', 'Plaque'], required: true },
        { key: 'engravingText', label: 'Engraving text or artwork details', kind: 'textarea', required: true },
        { key: 'engravingPlacement', label: 'Engraving placement', kind: 'select', options: ['Front handle', 'Back handle', 'Center'], required: true },
        { key: 'engravingFont', label: 'Engraving style', kind: 'select', options: ['Simple lettering', 'Script lettering', 'Logo or artwork', 'Confirm with shop'], required: true },
        { key: 'artworkUpload', label: 'Upload Photo / Design', kind: 'artwork', required: true, artworkAccept: 'images', maxFileSizeMb: 5 },
      ],
    });

    const image = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    const validPayload = {
      customerName: 'Laser Fan Customer',
      contactInfo: '09173336666',
      email: 'laser-fan@example.com',
      serviceId: 'laser-engraving',
      quantity: 1,
      submissionKey: '30000000-0000-4000-8000-000000000001',
      message: 'Please engrave this wooden fan with a name.',
      imageDataUrl: image,
      attachmentFileName: 'fan-artwork.png',
      orderFieldAnswers: [
        { key: 'engravingItem', label: 'Item to engrave', value: 'Wooden Fan' },
        { key: 'engravingText', label: 'Engraving text or design details', value: 'Anna' },
        { key: 'engravingPlacement', label: 'Engraving placement', value: 'Fan panels' },
        { key: 'engravingFont', label: 'Engraving style', value: 'Simple lettering' },
        { key: 'artworkUpload', label: 'Upload Photo / Design', value: 'fan-artwork.png' },
      ],
    };

    const valid = await request(ctx.app).post('/api/inquiries').send(validPayload);
    expect(valid.status).toBe(201);
    expect(valid.body.inquiry.orderFieldAnswers['laser-engraving']).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'engravingItem', value: 'Wooden Fan' }),
      expect.objectContaining({ key: 'engravingPlacement', value: 'Fan panels' }),
    ]));
    const saved = (await ctx.store.listInquiries()).find((inquiry) => inquiry.id === valid.body.inquiry.id);
    expect(saved?.orderFieldAnswers?.['laser-engraving']).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: 'engravingItem', value: 'Wooden Fan' }),
    ]));

    const invalid = await request(ctx.app).post('/api/inquiries').send({
      ...validPayload,
      customerName: 'Laser Invalid Placement',
      email: 'laser-invalid@example.com',
      submissionKey: '30000000-0000-4000-8000-000000000002',
      orderFieldAnswers: validPayload.orderFieldAnswers.map((answer) => answer.key === 'engravingPlacement'
        ? { ...answer, value: 'Pen barrel' }
        : answer),
    });
    expect(invalid.status).toBe(400);
    expect(invalid.body.error).toContain('valid option for Engraving placement');
    expect((await ctx.store.listInquiries()).some((inquiry) => inquiry.customerNameSnapshot === 'Laser Invalid Placement')).toBe(false);
  }, 20_000);

  it('21. Syncs saved customer profile changes through orders, customer records, chat, and public reviews safely', async () => {
    const customer = await createTestCustomerSession(ctx.store, 'profile-sync@gmail.com', 'Old Customer Name');
    const address = await ctx.store.createCustomerAddress(customer.account.id, {
      label: 'Home',
      address: '123 Sample Street, Andili, Mawab',
      latitude: 7.1001,
      longitude: 125.9001,
      phoneNumber: '09171112222',
    });
    const initialInquiry = await ctx.store.createInquiry({
      customerName: 'Old Customer Name',
      contactInfo: '09171112222',
      email: 'profile-sync@gmail.com',
      serviceId: 'lamination',
      quantity: 2,
      message: 'Please laminate two certificates.',
      orderFieldAnswers: [{ key: 'quantity', label: 'Quantity', value: '2' }],
    });
    const inquiryId = initialInquiry.id;
    const orderBefore = await ctx.store.getInquiryById(inquiryId);
    expect(orderBefore).toBeTruthy();
    await ctx.store.updateInquiryStatus(inquiryId, 'Completed');
    await ctx.store.createServiceReview({
      inquiryId,
      customerAccountId: customer.account.id,
      serviceId: 'lamination',
      authorName: 'Old Customer Name',
      authorAvatarUrl: undefined,
      rating: 5,
      reviewText: 'The print finish looks excellent.',
      photoUrls: [],
    });
    const client = await ctx.store.createClient({
      fullName: 'Old Customer Name',
      contactInfo: '09171112222 · profile-sync@gmail.com',
      notes: '',
      orderItem: 'Lamination',
      orderStatus: 'Done',
    });

    const avatar = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR4nGNgYGBgAAAABQABpfZFQAAAAABJRU5ErkJggg==';
    const saved = await request(ctx.app)
      .post('/api/auth/profile')
      .set('Cookie', [customer.cookie])
      .send({ fullName: 'Alyssa Reyes', phoneNumber: '09179998877', avatarUrl: avatar });
    expect(saved.status).toBe(200);
    expect(saved.body.customer).toMatchObject({
      id: customer.account.id,
      fullName: 'Alyssa Reyes',
      email: 'profile-sync@gmail.com',
      phoneNumber: '09179998877',
      avatarUrl: avatar,
    });

    const accountAfter = await ctx.store.findCustomerAccountById(customer.account.id);
    expect(accountAfter?.id).toBe(customer.account.id);
    expect((await ctx.store.listCustomerAddresses(customer.account.id)).map(({ id }) => id)).toEqual([address.id]);
    const orderAfter = await ctx.store.getInquiryById(inquiryId);
    expect(orderAfter).toMatchObject({
      customerNameSnapshot: 'Alyssa Reyes',
      customerEmail: 'profile-sync@gmail.com',
      customerPhoneNumber: '09179998877',
      customerAvatarUrl: avatar,
      status: 'Completed',
      quantity: orderBefore?.quantity,
      totalPrice: orderBefore?.totalPrice,
      orderFieldAnswers: orderBefore?.orderFieldAnswers,
    });
    expect(orderAfter?.customerContactSnapshot).toContain('09179998877');

    const customerRequests = await request(ctx.app)
      .get('/api/inquiries/mine')
      .set('Cookie', [customer.cookie]);
    expect(customerRequests.body.inquiries[0]).toMatchObject({
      customerNameSnapshot: 'Alyssa Reyes',
      customerEmail: 'profile-sync@gmail.com',
      customerPhoneNumber: '09179998877',
      customerAvatarUrl: avatar,
    });

    const auth = await authenticateOwner(ctx.app, ctx.totpSecret);
    const orderDetail = await request(ctx.app)
      .get(`/api/admin/inquiries/${inquiryId}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(orderDetail.status).toBe(200);
    expect(orderDetail.body.inquiry).toMatchObject({
      customerNameSnapshot: 'Alyssa Reyes',
      customerEmail: 'profile-sync@gmail.com',
      customerPhoneNumber: '09179998877',
      customerAvatarUrl: avatar,
      customerAddresses: [{ label: 'Home', address: '123 Sample Street, Andili, Mawab' }],
    });
    const clientDetail = await request(ctx.app)
      .get(`/api/admin/clients/${client.id}`)
      .set('Cookie', [`rjhub_admin_session=${auth.session}`]);
    expect(clientDetail.status).toBe(200);
    expect(clientDetail.body.client).toMatchObject({ fullName: 'Alyssa Reyes' });
    expect(clientDetail.body.profile).toMatchObject({
      email: 'profile-sync@gmail.com',
      phoneNumber: '09179998877',
      avatarUrl: avatar,
      addresses: [{ label: 'Home', address: '123 Sample Street, Andili, Mawab' }],
    });

    const publicReviews = await request(ctx.app).get('/api/service-reviews?scope=all');
    expect(publicReviews.status).toBe(200);
    expect(publicReviews.body.reviews[0]).toMatchObject({ authorName: 'Alyssa Reyes', authorAvatarUrl: avatar });
    const publicReviewJson = JSON.stringify(publicReviews.body.reviews[0]);
    expect(publicReviewJson).not.toContain('profile-sync@gmail.com');
    expect(publicReviewJson).not.toContain('09179998877');
    expect(publicReviewJson).not.toContain('123 Sample Street');

    const unverifiedEmailChange = await request(ctx.app)
      .post('/api/auth/profile')
      .set('Cookie', [customer.cookie])
      .send({ email: 'new-profile@gmail.com' });
    expect(unverifiedEmailChange.status).toBe(400);
    expect((await ctx.store.findCustomerAccountById(customer.account.id))?.email).toBe('profile-sync@gmail.com');
  }, 30_000);
});
