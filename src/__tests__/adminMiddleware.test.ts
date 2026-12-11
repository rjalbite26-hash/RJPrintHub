import { afterEach, describe, expect, it, vi } from 'vitest';
import middleware from '../../admin/middleware';

describe('Admin Vercel PIN/session middleware', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  });

  it('sends an unauthenticated Admin page directly to the existing PIN screen', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const response = await middleware(new Request('https://admin.example.com/order-request'));

    expect(response?.status).toBe(307);
    expect(response?.headers.get('location')).toBe('https://admin.example.com/login');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('leaves the PIN page, static assets, and public or protected API routes to their own handlers', async () => {
    for (const path of ['/login', '/api/services', '/api/admin/dashboard', '/assets/index.js', '/brand.svg']) {
      const response = await middleware(new Request(`https://admin.example.com${path}`));
      expect(response, path).toBeUndefined();
    }
  });

  it('allows a page only after the backend confirms an authenticated PIN session', async () => {
    const sessionToken = 'high-entropy-session-token';
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      expect(String(input)).toBe('https://rj-print-hub-customer-five.vercel.app/api/admin/auth/me');
      expect(new Headers(init?.headers).get('cookie')).toBe(`rjhub_admin_session=${sessionToken}`);
      expect(init?.cache).toBe('no-store');
      return Response.json({ stage: 'authenticated' });
    });
    vi.stubGlobal('fetch', fetchMock);

    const response = await middleware(new Request('https://admin.example.com/order-request', {
      headers: { cookie: `rjhub_admin_session=${sessionToken}` },
    }));

    expect(response).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('redirects partial, revoked, expired, and unverifiable sessions back to PIN sign-in', async () => {
    const partial = vi.fn(async () => Response.json({ stage: 'pin_required' }));
    vi.stubGlobal('fetch', partial);
    const request = new Request('https://admin.example.com/dashboard', {
      headers: { cookie: 'rjhub_admin_session=partial-session' },
    });
    const partialResponse = await middleware(request);
    expect(partialResponse?.headers.get('location')).toBe('https://admin.example.com/login');

    vi.stubGlobal('fetch', vi.fn(async () => new Response(null, { status: 401 })));
    const revokedResponse = await middleware(request);
    expect(revokedResponse?.status).toBe(307);

    vi.stubGlobal('fetch', vi.fn(async () => { throw new Error('backend offline'); }));
    const unavailableResponse = await middleware(request);
    expect(unavailableResponse?.status).toBe(307);
  });
});
