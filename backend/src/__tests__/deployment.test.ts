import { afterEach, describe, expect, it } from 'vitest';
import supertestRequest from 'supertest';
import { createApp } from '../createApp.js';
import { LocalFileStore } from '../db/store.js';

const originalEnvironment = {
  nodeEnv: process.env.NODE_ENV,
  gatewaySecret: process.env.BACKEND_GATEWAY_SECRET,
  backendName: process.env.BACKEND_SERVER_NAME,
};

afterEach(() => {
  if (originalEnvironment.nodeEnv === undefined) delete process.env.NODE_ENV;
  else process.env.NODE_ENV = originalEnvironment.nodeEnv;
  if (originalEnvironment.gatewaySecret === undefined) delete process.env.BACKEND_GATEWAY_SECRET;
  else process.env.BACKEND_GATEWAY_SECRET = originalEnvironment.gatewaySecret;
  if (originalEnvironment.backendName === undefined) delete process.env.BACKEND_SERVER_NAME;
  else process.env.BACKEND_SERVER_NAME = originalEnvironment.backendName;
});

describe('production deployment controls', () => {
  it('returns readiness without exposing database or customer metrics', async () => {
    process.env.NODE_ENV = 'test';
    const app = createApp(new LocalFileStore(null));
    const response = await supertestRequest(app).get('/health');
    expect(response.status).toBe(200);
    expect(response.body).toMatchObject({ ok: true, serverName: 'local' });
    expect(response.body).not.toHaveProperty('storage');
    expect(response.body).not.toHaveProperty('totalInquiries');
  });

  it('blocks direct API access in production and accepts the private gateway header', async () => {
    process.env.NODE_ENV = 'production';
    process.env.BACKEND_GATEWAY_SECRET = 'deployment-test-secret-which-is-long-enough';
    process.env.BACKEND_SERVER_NAME = 'railway';
    const app = createApp(new LocalFileStore(null));

    const direct = await supertestRequest(app).get('/api/services');
    expect(direct.status).toBe(403);

    const gateway = await supertestRequest(app)
      .get('/api/services')
      .set('X-Api-Gateway-Secret', process.env.BACKEND_GATEWAY_SECRET);
    expect(gateway.status).toBe(200);

    const health = await supertestRequest(app).get('/health');
    expect(health.status).toBe(200);
    expect(health.body.serverName).toBe('railway');

    const gatewayHealth = await supertestRequest(app)
      .get('/api/health')
      .set('X-Api-Gateway-Secret', process.env.BACKEND_GATEWAY_SECRET!);
    expect(gatewayHealth.status).toBe(200);
    expect(gatewayHealth.body).toMatchObject({ ok: true, adminOnline: false });
  });
});
