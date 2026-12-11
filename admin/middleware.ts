declare const process: { env: { ADMIN_SESSION_VERIFY_URL?: string; ADMIN_BACKEND_ORIGIN?: string } };

const SESSION_COOKIE = 'rjhub_admin_session';
// The Admin session check goes through the customer Vercel API gateway.
const DEFAULT_BACKEND_ORIGIN = 'https://rj-print-hub-customer-five.vercel.app';

function getCookie(request: Request, name: string): string {
  const prefix = `${name}=`;
  for (const part of (request.headers.get('cookie') ?? '').split(';')) {
    const item = part.trim();
    if (item.startsWith(prefix)) return item.slice(prefix.length);
  }
  return '';
}

function isPublicAsset(pathname: string): boolean {
  return pathname === '/favicon.ico'
    || pathname.startsWith('/assets/')
    || /\.(?:css|js|mjs|map|png|jpe?g|webp|gif|svg|ico|woff2?|ttf|otf)$/i.test(pathname);
}

function loginRedirect(request: Request): Response {
  return Response.redirect(new URL('/login', request.url), 307);
}

function getSessionVerifyUrl(): string {
  const configured = process.env.ADMIN_SESSION_VERIFY_URL?.trim();
  if (configured) return configured;
  const backendOrigin = process.env.ADMIN_BACKEND_ORIGIN?.trim() || DEFAULT_BACKEND_ORIGIN;
  return new URL('/api/admin/auth/me', backendOrigin).toString();
}

export default async function middleware(request: Request) {
  const { pathname } = new URL(request.url);
  if (pathname.startsWith('/api/') || isPublicAsset(pathname) || pathname === '/login') return undefined;

  const sessionToken = getCookie(request, SESSION_COOKIE);
  if (!sessionToken) return loginRedirect(request);

  try {
    const verified = await fetch(getSessionVerifyUrl(), {
      method: 'GET',
      headers: {
        accept: 'application/json',
        cookie: `${SESSION_COOKIE}=${sessionToken}`,
      },
      cache: 'no-store',
      redirect: 'manual',
      signal: AbortSignal.timeout(5_000),
    });
    if (!verified.ok) return loginRedirect(request);

    const session = await verified.json() as { stage?: unknown };
    if (session.stage === 'authenticated') return undefined;
  } catch {
    // If the session verifier is unavailable, return the visitor to the PIN
    // screen instead of serving a protected Admin page.
  }

  return loginRedirect(request);
}

export const config = {
  matcher: '/(.*)',
};