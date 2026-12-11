import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleMonitoring } from '../gateway/gateway.js';

export const config = { maxDuration: 10 };

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  const host = request.headers['x-forwarded-host'] ?? request.headers.host ?? 'localhost';
  const protocol = request.headers['x-forwarded-proto'] ?? 'https';
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (typeof value === 'string') headers.set(name, value);
  }
  const webRequest = new Request(`${protocol}://${host}${request.url ?? '/api/monitoring'}`, {
    method: request.method ?? 'GET',
    headers,
  });
  const result = await handleMonitoring(webRequest);
  response.statusCode = result.status;
  response.setHeader('Cache-Control', 'no-store');
  response.setHeader('Content-Type', 'application/json; charset=utf-8');
  response.end(await result.text());
}
