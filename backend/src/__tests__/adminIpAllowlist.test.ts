import request from 'supertest';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { createApp } from '../createApp.js';
import { LocalFileStore } from '../db/store.js';
import { hashArgon2 } from '../security/crypto.js';

const ENV_KEYS = ['NODE_ENV', 'VERCEL', 'ADMIN_ALLOWED_IPS', 'ADMIN_TRUSTED_PROXY_IPS', 'BACKEND_GATEWAY_SECRET'] as const;
const TEST_GATEWAY_SECRET = 'test-gateway-secret-longer-than-32-characters';
const previousEnv = new Map<string, string | undefined>();

describe('Admin access without an IP allowlist', () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    for (const key of ENV_KEYS) previousEnv.set(key, process.env[key]);
    process.env.NODE_ENV = 'production';
    process.env.VERCEL = '1';
    process.env.BACKEND_GATEWAY_SECRET = TEST_GATEWAY_SECRET;
    // Legacy configuration must not block access from a changed network.
    process.env.ADMIN_ALLOWED_IPS = '143.44.185.176';
    delete process.env.ADMIN_TRUSTED_PROXY_IPS;
    app = createApp(new LocalFileStore(null));
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = previousEnv.get(key);
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    previousEnv.clear();
  });

  it('keeps Admin APIs protected by sign-in from any source IP', async () => {
    for (const ip of ['143.44.185.176', '198.51.100.20']) {
      const response = await request(app)
        .get('/api/admin/dashboard')
        .set('X-Api-Gateway-Secret', TEST_GATEWAY_SECRET)
        .set('x-vercel-forwarded-for', ip)
        .set('x-forwarded-for', ip)
        .set('x-real-ip', ip);
      expect(response.status).toBe(401);
    }
  });

  it('allows the PIN screen login from a different network without bypassing PIN verification', async () => {
    const store = new LocalFileStore(null);
    const provisioned = await store.upsertProvisionedAdmin({
      email: 'owner@rjhubprinting.com',
      displayName: 'RJ Owner',
      role: 'owner',
      passwordHash: hashArgon2('StrongOwner@2026!'),
      pinHash: hashArgon2('246810'),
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
    expect(provisioned.id).toBeTruthy();
    app = createApp(store);

    const wrong = await request(app)
      .post('/api/admin/auth/pin-login')
      .set('X-Api-Gateway-Secret', TEST_GATEWAY_SECRET)
      .set('x-vercel-forwarded-for', '198.51.100.20')
      .send({ pin: '000000' });
    expect(wrong.status).toBe(401);

    const valid = await request(app)
      .post('/api/admin/auth/pin-login')
      .set('X-Api-Gateway-Secret', TEST_GATEWAY_SECRET)
      .set('x-vercel-forwarded-for', '198.51.100.20')
      .send({ pin: '246810' });
    expect(valid.status).toBe(200);
    expect(valid.body.stage).toBe('authenticated');
  });

  it('keeps public customer APIs accessible from non-allowlisted IPs', async () => {
    const response = await request(app)
      .get('/api/services')
      .set('X-Api-Gateway-Secret', TEST_GATEWAY_SECRET)
      .set('x-vercel-forwarded-for', '198.51.100.20');
    expect(response.status).toBe(200);
  });
});
