import type { Request, Response } from 'express';

type ErrorLike = Error & { code?: unknown };

function safeErrorSummary(error: unknown): Record<string, unknown> {
  const candidate = error instanceof Error ? error as ErrorLike : null;
  const code = candidate?.code;
  const stackFrames = candidate?.stack
    ?.split('\n')
    .slice(1, 7)
    .map((frame) => frame.trim().slice(0, 220));

  return {
    errorName: candidate?.name || 'UnknownError',
    // Firebase error codes are namespaced (for example, auth/invalid-continue-uri).
    ...(typeof code === 'string' && /^[A-Z0-9_./-]{1,80}$/i.test(code) ? { errorCode: code } : {}),
    ...(stackFrames?.length ? { stackFrames } : {}),
  };
}

export function requestIdFor(res: Response): string {
  return typeof res.locals.requestId === 'string' ? res.locals.requestId : 'unavailable';
}

/** Log operation and stack context without exception messages, request bodies, or customer identifiers. */
function serverDiagnosticContext(req: Request, res: Response, error: unknown): Record<string, unknown> {
  return {
    requestId: requestIdFor(res),
    method: req.method,
    apiArea: req.path.startsWith('/api/admin') ? 'admin' : req.path.startsWith('/api/auth') ? 'customer-auth' : 'customer',
    endpoint: typeof req.route?.path === 'string' ? `${req.baseUrl}${req.route.path}` : 'unmatched',
    ...safeErrorSummary(error),
  };
}

export function logServerDiagnostic(
  event: string,
  req: Request,
  res: Response,
  error: unknown,
): void {
  console.error(`[backend] ${event}`, serverDiagnosticContext(req, res, error));
}

export function logServerWarningDiagnostic(
  event: string,
  req: Request,
  res: Response,
  error: unknown,
): void {
  console.warn(`[backend] ${event}`, serverDiagnosticContext(req, res, error));
}

export function logBackgroundDiagnostic(event: string, error: unknown): void {
  console.error(`[backend] ${event}`, safeErrorSummary(error));
}
