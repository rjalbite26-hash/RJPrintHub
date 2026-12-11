# RJ Print HUB — Production Setup

## Existing production sites

- Customer: [https://rj-print-hub-customer-five.vercel.app/](https://rj-print-hub-customer-five.vercel.app/)
- Admin: [https://rj-print-hub-admin-theta.vercel.app/login](https://rj-print-hub-admin-theta.vercel.app/login)

Keep the current Vercel projects, URLs, and UI. The Admin browser uses its same-origin `/api` rewrite to reach the customer Vercel API gateway. The Admin server-side session verifier uses `https://rj-print-hub-customer-five.vercel.app/api/admin/auth/me`.

## Supabase and Admin data

Use the existing Supabase project as the source of truth. Preserve every record. Never reset or recreate this populated project. Review the migration history and apply only missing migrations, in order, from `supabase/migrations/`; do not rerun migrations that are already applied.

Do not run `backend`'s `provision-admin` command against the existing production database. Preserve the current Admin PIN hash, encrypted MFA secrets, recovery codes, and existing session/encryption keys. Rotate a key only after reviewing its impact.

## Production configuration

Set secrets in the existing provider secret stores and the GitHub Actions secret store. Keep them out of source files, frontend `VITE_` variables, logs, screenshots, and chat.

Backend environment variables include `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY`, `BACKEND_GATEWAY_SECRET`, `ADMIN_JWT_SECRET`, `TOTP_ENCRYPTION_KEY`, Google/Firebase settings where configured, and email settings. Set `BACKEND_SERVER_NAME` to `railway` or `render` on the matching service. Configure `PUBLIC_ORIGIN=https://rj-print-hub-customer-five.vercel.app`, `ADMIN_ORIGIN=https://rj-print-hub-admin-theta.vercel.app`, and `CORS_ALLOWED_ORIGINS` to those exact two origins, comma-separated.

Leave `COOKIE_DOMAIN` unset. Production cookies are secure and host-only on each separate Vercel domain; `.vercel.app` cannot be used as a shared cookie domain. Keep the Admin `ADMIN_SESSION_VERIFY_URL` server-side in Vercel.

Leave `VITE_API_BASE_URL` unset in both existing frontends so browser API calls stay same-origin through the Vercel rewrites. Only configure the existing public frontend Google/Supabase values already used by the app. Never expose a Supabase server key or gateway secret to the browser.

## Deployment and verification

Follow [docs/multi-server-deployment.md](docs/multi-server-deployment.md) for the Railway/Render, Vercel gateway, Upstash, GitHub Actions, health-check, and cost details. Use the existing Railway, Render, Upstash, and Vercel projects where present, and turn off provider auto-deploy when GitHub Actions owns deployments.

Cloud Run is prepared for `asia-southeast1` but remains disabled until Google Cloud billing and possible charges are reviewed and explicitly approved. Do not enable billing or create paid resources. Do not deploy or route traffic through Cloudflare.

Never submit a real customer inquiry during deployment verification. Test the customer and Admin pages, read-only API health/services, exact-origin CORS, session behavior only with an existing authorized account, and gateway routing to healthy Railway/Render backends. Report actual live status and the Vercel function upload limit; a successful build alone is not proof of deployment.

## Local development

Copy the secret-free `.env.example` templates to local `.env` files as needed. Start the apps with `npm run dev`. Without Supabase credentials, local development may use the local JSON store; production must have the existing Supabase URL and server key configured.