import type { IncomingMessage, ServerResponse } from 'node:http';
import { runNodeGatewayHandler } from '../gateway/node-adapter.js';

export const config = {
  api: { bodyParser: false },
  maxDuration: 30,
};

export default async function handler(request: IncomingMessage, response: ServerResponse): Promise<void> {
  await runNodeGatewayHandler(request, response);
}
