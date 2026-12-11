import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  handleGateway,
  handleMonitoring,
  isSafeToRetry,
  orderTargets,
  parseBackendTargets,
  resetGatewayLocalStateForTests,
  type BackendState,
  type BackendTarget,
} from '../../gateway/gateway';

const cleanState = (): BackendState => ({
  healthy: true,
  cooldownUntil: 0,
  latencyEwmaMs: 0,
  lastObservedAt: 0,
  lastHealthCheckAt: 0,
  lastStatus: 0,
  requests: 0,
  successes: 0,
  failures: 0,
  clientErrors: 0,
});

function makeRequest(path = '/api/services', method = 'GET', body?: string): Request {
  return new Request(`https://rjhubprinting.com${path}`, {
    method,
    headers: {
      'x-vercel-forwarded-for': '203.0.113.10',
      ...(body ? { 'content-type': 'application/json' } : {}),
    },
    ...(body ? { body } : {}),
  });
}

function envFor(names: Array<{ name: string; url: string; weight?: number }>): Record<string, string> {
  return {
    NODE_ENV: 'test',
    API_BACKENDS: JSON.stringify(names.map((target) => ({ ...target, enabled: true }))),
    GATEWAY_UNHEALTHY_COOLDOWN_MS: '30000',
    GATEWAY_CACHE_TTL_SECONDS: '20',
  };
}

afterEach(() => {
  resetGatewayLocalStateForTests();
  vi.restoreAllMocks();
});

describe('API gateway routing', () => {
  it('rejects unsafe or malformed production backend targets and keeps Cloud Run disabled', () => {
    const targets = parseBackendTargets(JSON.stringify([
      { name: 'railway', url: 'https://railway.example', weight: 2 },
      { name: 'render', url: 'https://render.example', weight: 1 },
      { name: 'cloud-run', url: '', weight: 1, enabled: false },
    ]));
    expect(targets.map(({ name }) => name)).toEqual(['railway', 'render']);
    expect(() => parseBackendTargets(JSON.stringify([
      { name: 'railway', url: 'http://unsafe.example' },
    ]))).toThrow(/secure HTTPS/);
    expect(() => parseBackendTargets('{bad json')).toThrow(/JSON array/);
  });

  it('distributes by weighted round robin and increases the share of faster servers', () => {
    const targets: BackendTarget[] = [
      { name: 'railway', url: 'https://railway.example', weight: 2, enabled: true },
      { name: 'render', url: 'https://render.example', weight: 1, enabled: true },
    ];
    const states = new Map(targets.map((target) => [target.name, cleanState()]));
    expect(orderTargets(targets, states, 0, 1)[0]?.name).toBe('railway');
    expect(orderTargets(targets, states, 1, 1)[0]?.name).toBe('render');

    states.get('railway')!.latencyEwmaMs = 100;
    states.get('render')!.latencyEwmaMs = 900;
    const fasterShare = Array.from({ length: 3 }, (_, index) =>
      orderTargets(targets, states, index, 1)[0]?.name);
    expect(fasterShare.filter((name) => name === 'railway').length).toBeGreaterThan(1);
  });

  it('fails over safe reads and lets a cooled-down backend recover on real traffic', async () => {
    let currentTime = 1_000_000;
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      const host = new URL(input.toString()).hostname;
      if (host === 'railway.example' && currentTime < 1_030_000) throw new Error('railway offline');
      return new Response(JSON.stringify({ host }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const dependencies = {
      env: envFor([
        { name: 'railway', url: 'https://railway.example' },
        { name: 'render', url: 'https://render.example' },
      ]),
      fetcher: fetcher as typeof fetch,
      now: () => currentTime,
    };

    const failedOver = await handleGateway(makeRequest('/api/health'), dependencies);
    expect(failedOver.status).toBe(200);
    expect(failedOver.headers.get('x-gateway-backend')).toBe('render');
    expect(fetcher).toHaveBeenCalledTimes(2);

    currentTime += 30_001;
    await handleGateway(makeRequest('/api/health'), dependencies);
    const recovered = await handleGateway(makeRequest('/api/health'), dependencies);
    expect(recovered.headers.get('x-gateway-backend')).toBe('railway');
  });

  it('never retries a write after a backend transport failure', async () => {
    const fetcher = vi.fn(async () => { throw new Error('offline'); });
    const response = await handleGateway(
      makeRequest('/api/inquiries', 'POST', JSON.stringify({ submissionKey: 'existing-idempotency-key' })),
      {
        env: envFor([
          { name: 'railway', url: 'https://railway.example' },
          { name: 'render', url: 'https://render.example' },
        ]),
        fetcher: fetcher as typeof fetch,
      },
    );
    expect(response.status).toBe(503);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(isSafeToRetry('GET')).toBe(true);
    expect(isSafeToRetry('POST')).toBe(false);
    expect(isSafeToRetry('PATCH')).toBe(false);
  });

  it('caches public data, bypasses cookie-bearing requests, and invalidates after updates', async () => {
    let reads = 0;
    const fetcher = vi.fn(async (_input: RequestInfo | URL) => {
      reads += 1;
      return new Response(JSON.stringify({ version: reads }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    });
    const dependencies = {
      env: envFor([{ name: 'railway', url: 'https://railway.example' }]),
      fetcher: fetcher as typeof fetch,
    };

    const first = await handleGateway(makeRequest(), dependencies);
    const cached = await handleGateway(makeRequest(), dependencies);
    expect(first.headers.get('x-gateway-cache')).toBe('MISS');
    expect(cached.headers.get('x-gateway-cache')).toBe('HIT');
    expect(await cached.json()).toEqual({ version: 1 });
    expect(reads).toBe(1);

    await handleGateway(
      makeRequest('/api/admin/services', 'PATCH', JSON.stringify({ serviceName: 'Updated' })),
      dependencies,
    );
    const refreshed = await handleGateway(makeRequest(), dependencies);
    expect(refreshed.headers.get('x-gateway-cache')).toBe('MISS');
    expect(reads).toBe(3);

    const privateResponse = await handleGateway(
      new Request('https://rjhubprinting.com/api/services', { headers: { cookie: 'rjhub_customer_session=private' } }),
      dependencies,
    );
    expect(privateResponse.headers.get('x-gateway-cache')).toBeNull();
    expect(reads).toBe(4);
  });

  it('falls back to a backend when Redis is down and protects monitoring with a token', async () => {
    const fetcher = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes('upstash.example')) return new Response('redis down', { status: 503 });
      return new Response('{"ok":true}', { headers: { 'content-type': 'application/json' } });
    });
    const env = {
      ...envFor([{ name: 'railway', url: 'https://railway.example' }]),
      UPSTASH_REDIS_REST_URL: 'https://upstash.example',
      UPSTASH_REDIS_REST_TOKEN: 'test-token',
      GATEWAY_MONITORING_TOKEN: 'monitor-secret',
    };
    const response = await handleGateway(makeRequest(), { env, fetcher: fetcher as typeof fetch });
    expect(response.status).toBe(200);
    expect(fetcher.mock.calls.some(([input]) => String(input).includes('railway.example'))).toBe(true);

    const unauthorized = await handleMonitoring(new Request('https://rjhubprinting.com/api/monitoring'), { env });
    expect(unauthorized.status).toBe(401);
  });
});
