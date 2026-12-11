# RJ HUB Printing Backend

The backend is an Express API deployed as Node.js containers on Railway and Render. The Vercel API gateway routes requests across configured instances, shares rate limits and cache state through Upstash Redis, and requires each backend to verify a shared gateway secret. Supabase remains the persistent store. See the [multi-server deployment guide](../docs/multi-server-deployment.md) for deployment, secrets, GitHub Actions, free-tier limits, and operations.

## Local development

Use Node.js 24.7 or newer. The backend uses `crypto.argon2Sync`, which Node.js added in 24.7.

```powershell
npm install
npm run dev
```

The Node development server reads `backend/.env` and uses `backend/.local-data/store.json` when Supabase credentials are absent. Production requires both `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY`; it never falls back to the local JSON store.

## Production requirements

Production startup validates the Supabase credentials, `BACKEND_GATEWAY_SECRET`, `TOTP_ENCRYPTION_KEY`, `ADMIN_JWT_SECRET`, Google OAuth credentials, customer email OTP secret, and email delivery settings. Set these as Railway/Render secrets, not in the image or repository. Configure either SMTP credentials or `BREVO_API_KEY`; the HTTPS provider is supported on Render's free plan, where common outbound SMTP ports are blocked.

The unauthenticated `/health` endpoint reports instance identity and checks basic Supabase readiness without returning customer counts. Public API routes require the Vercel gateway secret. Do not expose a backend URL directly to browsers.

## Legacy Cloudflare files

`worker.ts` and `wrangler.jsonc` are retained as legacy project files. The current production workflow described above uses Node containers; do not deploy the legacy Worker alongside the gateway unless the deployment architecture is intentionally changed.
