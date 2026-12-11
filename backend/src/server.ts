import cluster from 'node:cluster';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createApp } from './createApp.js';

const envPath = path.resolve(process.cwd(), '.env');
if (fs.existsSync(envPath) && typeof process.loadEnvFile === 'function') {
  process.loadEnvFile(envPath);
}

if (process.env.NODE_ENV === 'production') {
  const requiredProductionVariables = [
    'SUPABASE_URL',
    'SUPABASE_SERVICE_ROLE_KEY',
    'BACKEND_GATEWAY_SECRET',
    'TOTP_ENCRYPTION_KEY',
    'ADMIN_JWT_SECRET',
    'GOOGLE_CLIENT_ID',
    'CUSTOMER_EMAIL_OTP_SECRET',
    'EMAIL_FROM',
  ];
  const missingVariables = requiredProductionVariables.filter((name) => !process.env[name]?.trim());
  if (missingVariables.length) {
    throw new Error(`Production backend is missing required environment variables: ${missingVariables.join(', ')}.`);
  }
  if (!process.env.BREVO_API_KEY?.trim()
    && (!process.env.SMTP_HOST?.trim() || !process.env.SMTP_USER?.trim() || !process.env.SMTP_PASS?.trim())) {
    throw new Error('Configure BREVO_API_KEY or all of SMTP_HOST, SMTP_USER, and SMTP_PASS for production email delivery.');
  }
  if (process.env.TOTP_ENCRYPTION_KEY === 'dev-local-only-32-byte-secret-key!'
    || process.env.ADMIN_JWT_SECRET === 'dev-admin-jwt-secret') {
    throw new Error('Production backend cannot use development authentication secrets.');
  }
  if ((process.env.BACKEND_GATEWAY_SECRET?.trim().length ?? 0) < 32
    || (process.env.TOTP_ENCRYPTION_KEY?.trim().length ?? 0) < 32
    || (process.env.ADMIN_JWT_SECRET?.trim().length ?? 0) < 32
    || (process.env.CUSTOMER_EMAIL_OTP_SECRET?.trim().length ?? 0) < 32) {
    throw new Error('Production gateway, authentication, and email secrets must each contain at least 32 characters.');
  }
}

const port = Number(process.env.PORT || 3001);
const rawWorkers = process.env.CLUSTER_WORKERS?.trim().toLowerCase();
const workerCount = rawWorkers === 'auto'
  ? Math.max(1, os.availableParallelism?.() ?? os.cpus().length)
  : Math.max(1, Number.parseInt(rawWorkers || '1', 10) || 1);

if (workerCount > 1 && cluster.isPrimary) {
  console.log(`[rjhub-backend] primary ${process.pid} starting ${workerCount} workers on port ${port}`);
  for (let i = 0; i < workerCount; i += 1) {
    cluster.fork({ ...process.env, INSTANCE_ID: `worker-${i + 1}` });
  }
  cluster.on('exit', (worker) => {
    console.warn(`[rjhub-backend] worker ${worker.process.pid} exited; respawning`);
    cluster.fork();
  });
} else {
  const app = createApp();
  const server = app.listen(port, () => {
    console.log(`[rjhub-backend] listening on http://localhost:${port} (pid=${process.pid})`);
  });
  // Keep connections open slightly longer than typical LB idle timeouts (60s) to prevent 502s.
  server.keepAliveTimeout = 65_000;
  server.headersTimeout = 66_000;
}
