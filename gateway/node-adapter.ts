import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleGateway } from './gateway.js';

type VercelIncomingMessage = IncomingMessage & { body?: unknown };

function incomingHeaders(request: IncomingMessage): Headers {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (Array.isArray(value)) value.forEach((item) => headers.append(name, item));
    else if (typeof value === 'string') headers.set(name, value);
  }
  return headers;
}

async function readBody(request: VercelIncomingMessage, maximumBytes: number): Promise<Uint8Array> {
  if (request.body !== undefined) {
    if (Buffer.isBuffer(request.body)) return new Uint8Array(request.body);
    if (typeof request.body === 'string') return new TextEncoder().encode(request.body);
    if (request.body && typeof request.body === 'object') {
      return new TextEncoder().encode(JSON.stringify(request.body));
    }
    return new Uint8Array();
  }

  const chunks: Buffer[] = [];
  let size = 0;
  for await (const value of request) {
    const chunk = Buffer.isBuffer(value) ? value : Buffer.from(value);
    size += chunk.byteLength;
    if (size > maximumBytes) throw new Error('The request body exceeds the configured gateway limit.');
    chunks.push(chunk);
  }
  return new Uint8Array(Buffer.concat(chunks));
}

export async function runNodeGatewayHandler(
  request: VercelIncomingMessage,
  response: ServerResponse,
): Promise<void> {
  const forwardedHost = request.headers['x-forwarded-host'];
  const host = Array.isArray(forwardedHost) ? forwardedHost[0] : forwardedHost ?? request.headers.host ?? 'localhost';
  const forwardedProtocol = request.headers['x-forwarded-proto'];
  const protocol = (Array.isArray(forwardedProtocol) ? forwardedProtocol[0] : forwardedProtocol)?.split(',')[0]?.trim()
    || 'https';
  const url = new URL(request.url ?? '/api', `${protocol}://${host}`);
  // Vercel rewrites unmatched /api/* requests to this fixed function because
  // filesystem catch-all function names are not consistently recognized by
  // the current deployment. Carry the original route in a private query key.
  const forwardedApiPath = url.searchParams.get('__rjhub_forwarded_api_path');
  if (forwardedApiPath !== null) {
    const normalizedPath = forwardedApiPath.replace(/^\/+/, '');
    const pathSegments = normalizedPath.split('/');
    if (!normalizedPath || pathSegments.some((segment) => segment === '.' || segment === '..') || normalizedPath.includes('\\')) {
      response.statusCode = 400;
      response.setHeader('Cache-Control', 'no-store');
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ error: 'The API route is invalid.' }));
      return;
    }
    url.pathname = `/api/${normalizedPath}`;
    url.searchParams.delete('__rjhub_forwarded_api_path');
  }
  const headers = incomingHeaders(request);
  const method = request.method ?? 'GET';
  const contentLength = Number(headers.get('content-length') ?? 0);
  const maxBodyBytes = Number(process.env.GATEWAY_MAX_REQUEST_BYTES) || 8_000_000;
  if (Number.isFinite(contentLength) && contentLength > maxBodyBytes) {
    response.statusCode = 413;
    response.setHeader('Content-Type', 'application/json; charset=utf-8');
    response.end(JSON.stringify({ error: 'The request is larger than the API gateway limit.' }));
    return;
  }

  let body: Uint8Array | undefined;
  if (method !== 'GET' && method !== 'HEAD') {
    try {
      body = await readBody(request, maxBodyBytes);
    } catch {
      response.statusCode = 413;
      response.setHeader('Content-Type', 'application/json; charset=utf-8');
      response.end(JSON.stringify({ error: 'The request is larger than the API gateway limit.' }));
      return;
    }
  }

  const webRequest = new Request(url, {
    method,
    headers,
    ...(body?.byteLength ? { body } : {}),
  });
  const webResponse = await handleGateway(webRequest);
  response.statusCode = webResponse.status;
  response.statusMessage = webResponse.statusText;
  for (const [name, value] of webResponse.headers) {
    if (name.toLowerCase() === 'set-cookie') continue;
    response.setHeader(name, value);
  }
  const getSetCookie = (webResponse.headers as Headers & { getSetCookie?: () => string[] }).getSetCookie;
  const setCookies = getSetCookie?.call(webResponse.headers);
  if (setCookies?.length) response.setHeader('set-cookie', setCookies);
  else {
    const setCookie = webResponse.headers.get('set-cookie');
    if (setCookie) response.setHeader('set-cookie', setCookie);
  }

  if (method === 'HEAD' || !webResponse.body) {
    response.end();
    return;
  }
  const payload = Buffer.from(await webResponse.arrayBuffer());
  response.end(payload);
}
