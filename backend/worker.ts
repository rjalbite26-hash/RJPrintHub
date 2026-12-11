import { httpServerHandler } from 'cloudflare:node';
import express from 'express';
import { createApp } from './src/createApp.js';

const requiredSecrets = [
  'SUPABASE_URL',
  'SUPABASE_SERVICE_ROLE_KEY',
  'TOTP_ENCRYPTION_KEY',
  'ADMIN_JWT_SECRET',
] as const;
const missingSecrets = requiredSecrets.filter((name) => !process.env[name]?.trim());

if (missingSecrets.length) {
  throw new Error(`Cloudflare deployment is missing required secrets: ${missingSecrets.join(', ')}.`);
}

const port = 8787;
const app = createApp(undefined, express());
app.listen(port);

export default httpServerHandler({ port });
