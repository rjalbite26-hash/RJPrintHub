import { timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';

function tokensMatch(expected: string, provided: string): boolean {
  const expectedBytes = Buffer.from(expected);
  const providedBytes = Buffer.from(provided);
  return expectedBytes.length === providedBytes.length && timingSafeEqual(expectedBytes, providedBytes);
}

/** Production API traffic must come through the Vercel gateway. */
export function requireApiGateway(req: Request, res: Response, next: NextFunction): void {
  if (process.env.NODE_ENV !== 'production') {
    next();
    return;
  }
  const expected = process.env.BACKEND_GATEWAY_SECRET?.trim() ?? '';
  if (!expected) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(503).json({ error: 'The backend gateway secret is not configured.' });
    return;
  }
  const provided = req.get('x-api-gateway-secret') ?? '';
  if (!tokensMatch(expected, provided)) {
    res.setHeader('Cache-Control', 'no-store');
    res.status(403).json({ error: 'This API is available through the configured gateway only.' });
    return;
  }
  next();
}
