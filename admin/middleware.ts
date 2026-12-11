declare const process: { env: { ADMIN_SESSION_VERIFY_URL?: string; ADMIN_BACKEND_ORIGIN?: string } };

const SESSION_COOKIE = 'rjhub_admin_session';
// Keep this default aligned with the /api rewrite in admin/vercel.json. These
// values are public deployment addresses, not credentials or PIN secrets.
const DEFAULT_BACKEND_ORIGIN = 'https://rjhub-printing-api-v2.rj-hub-printing-backend.workers.dev';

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

  // Public APIs, including customer APIs, are served by their own backend
  // routes. Admin APIs enforce the same session independently on the server.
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
