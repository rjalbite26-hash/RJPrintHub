# RJ HUB multi-server deployment guide

This guide adds a Vercel API gateway in front of the existing Express API. Railway and Render run the same Dockerized backend and share one Supabase project and one Upstash Redis database. Cloud Run configuration is present but remains disabled until billing is reviewed and approved.

## Existing application

- Customer site: React 19, Vite 6, TypeScript, Three.js in the repository root. Production URL: `https://rj-print-hub-customer-five.vercel.app/`.
- Admin site: a separate React/Vite app in `admin/`. Production URL: `https://rj-print-hub-admin-theta.vercel.app/login`.
- Backend: Express 5 and TypeScript in `backend/`; the current routes include customer accounts, signed-in customer sessions, inquiries, admin sessions, reviews, chat, service catalogs and email verification.
- Database: the backend uses `@supabase/supabase-js` over Supabase HTTPS/PostgREST. It does not open a PostgreSQL connection per app instance, so these deployments do not need a separate database pool. Admin/customer sessions, rate-limit rows, inquiry idempotency keys and business records are already in the shared store.
- Database changes: the repository has ordered SQL migrations through `0027_customer_profile_sync.sql`. Existing order submission keys have a unique index in migration `0020`; the lookup indexes are in later migrations. Do not reset a populated Supabase project.
- Local development: without Supabase credentials the backend can still use its local JSON store. Production now fails closed instead of silently falling back to a per-container file.

The frontend layout and design remain in their existing Vite apps. Production API requests go through the same Vercel customer project, including requests from the Admin project.

## Architecture

```mermaid
flowchart LR
  C[Customer browser] --> V[Vercel customer site + API gateway, sin1]
  A[Admin browser] --> AV[Vercel Admin site]
  AV -->|same-origin /api rewrite| V
  V -->|weighted, latency-adjusted routing| R[Railway backend]
  V -->|weighted, latency-adjusted routing| N[Render backend, Singapore]
  V -. disabled pending billing review .-> G[Cloud Run backend, asia-southeast1]
  V <--> U[Upstash Redis REST]
  R --> S[Shared Supabase PostgreSQL / REST]
  N --> S
  G -. disabled .-> S
  R --> E[Brevo HTTPS email API or configured SMTP]
  N --> E
  GH[GitHub Actions] --> V
  GH --> R
  GH --> N
```

The gateway gives each server an initial weighted-round-robin share, then adjusts effective weight using its observed response-time average. A slow or unavailable service loses share. A healthy response clears its cooldown. Health state is passive and updates from actual API traffic; the gateway does not ping idle free services to keep them warm. The backend `/health` endpoint checks the shared store and returns the service name and runtime instance ID without exposing customer totals.

`GET`, `HEAD` and `OPTIONS` requests can fail over after a network error or a `5xx` response. Inquiry creation can also fail over when the client supplies a UUID `Idempotency-Key` that matches the request body's `submissionKey`; Supabase's unique index ensures both backends return the same saved inquiry instead of creating duplicates. Other writes are sent once and are never retried.

## Current platform limits and cost

The target is **₱0 while all free limits remain available**. These free plans sleep, pause or suspend services, so this is a school/demo architecture rather than a production uptime guarantee.

| Service | Free-tier facts to plan around |
| --- | --- |
| Vercel Hobby | Free for personal, non-commercial use. The current plan includes 1 million Function invocations and 100 GB-Hours, but Functions normally cap request and response bodies at 4.5 MB. The app accepts artwork up to 5 MiB and stores it as base64 JSON, so some existing attachment requests/responses can exceed that cap. The 20 MiB beta requires Performance 4 GB memory, which Hobby cannot configure. See [Hobby plan](https://vercel.com/docs/plans/hobby), [Function limits](https://vercel.com/docs/functions/limitations) and [large request beta](https://vercel.com/changelog/vercel-functions-now-support-request-bodies-up-to-20mib). |
| Railway Free | $0 subscription, no card, $1 monthly resource credit, up to 3 services in one project, each up to 1 vCPU/0.5 GB RAM. Idle services sleep after 5–10 minutes; they wake on a real request. Free plan does not let you choose a region. A service stops when its monthly credit is consumed. See [Railway Free plan](https://docs.railway.com/pricing/free-plan). |
| Render Free | Up to 750 active instance-hours per workspace each calendar month. A service sleeps after 15 minutes without inbound traffic and may take about a minute to start. It has an ephemeral filesystem and no multi-instance scaling. Outbound SMTP ports 25, 465 and 587 are blocked; the backend supports Brevo HTTPS API delivery for this reason. Outbound bandwidth beyond included amounts can incur charges, so watch usage. See [Render free limits](https://render.com/docs/free), [regions](https://render.com/docs/regions) and [health checks](https://render.com/docs/health-checks). |
| Supabase Free | $0, 500 MB database, 1 GB file storage and 5 GB egress. Low-activity projects can pause after a week; free projects do not include downloadable database backups. See [Supabase pricing](https://supabase.com/pricing) and [pausing](https://supabase.com/docs/guides/platform/free-project-pausing). |
| Upstash Redis Free | $0, 250 MB, 500,000 commands/month and 10 GB bandwidth. Gateway traffic uses several commands per cacheable request, so keep an eye on the Redis usage page. See [Upstash Redis pricing](https://upstash.com/pricing/redis). |
| Cloud Run | Remains disabled. A user-managed Google Cloud project needs a billing account to deploy Cloud Run, even though usage can fit within the free allowance. If later approved, use `asia-southeast1`, scale-to-zero and `max instances = 1`, then review billing and egress first. See [Cloud Run pricing](https://cloud.google.com/run/pricing) and [Google Cloud billing requirements](https://docs.cloud.google.com/docs/starter-tier). |

Two constraints need a decision before a public launch. First, Vercel Hobby's terms disallow commercial use, while this existing website represents a print shop. Keep Hobby for a non-commercial school preview; if this will serve the shop, choose a compliant hosting plan only after approving its cost. Second, preserving all existing 5 MiB artwork uploads through a Vercel Function requires a separate direct-to-private-Supabase-Storage upload flow or a Vercel plan/runtime with the larger body option. This change does not shrink the file limit; requests above Vercel's active limit will receive `413` until that upload path is implemented or an eligible larger-body plan is approved.

### Cost estimate

- **Best case, non-commercial demo under all limits:** ₱0/month. Cloud Run stays off. Railway sleeps and uses at most its $1 monthly credit; Render stays within the shared 750-hour and bandwidth allowances; Supabase and Upstash stay under their free caps.
- **Beyond free use:** do not upgrade automatically. Railway free workloads stop when credits are consumed; Render outbound bandwidth can create a bill; Vercel paid plans and Google Cloud usage can incur charges. Review the live plan and billing screen before changing a service. No paid resource has been activated by these files.
- **Business production use:** Vercel Hobby may not be eligible for the real print-shop service. Resolve that plan/terms conflict before connecting the public business domain.

## Files added or changed

- `api/[...path].ts`, `api/monitoring.ts`, `gateway/`: Vercel Node functions, safe retry rules, health/cooldown state, metrics, Upstash caching and rate limiting.
- `backend/Dockerfile`, `backend/railway.json`, `render.yaml`: one backend build used on Railway and Render.
- `.github/workflows/`: verified deployments to Vercel, Railway and Render. Cloud Run has a manual approval input plus a repository-variable gate.
- `api/.env.example`, `backend/.env.example`: secret-free variable names and routing template.
- `backend/src/middleware/requireGateway.ts`: prevents callers from bypassing the Vercel gateway on production API routes.

## 1. Prepare Supabase without losing records

1. Use the existing Supabase project only. Preserve all records; never reset, recreate, or move a populated project.
2. Review its migration history and apply only missing migrations in lexical order. Never run `supabase db reset` on the existing project.
3. Review the current table policies before exposing the project key. RLS is enabled by existing migrations for the core account, session, inquiry, response, rate-limit and override tables. The backend uses `SUPABASE_SERVICE_ROLE_KEY`; that key bypasses RLS and must only exist in backend secret settings. The browser may use the public anon key only where current frontend code already needs it.
4. Keep one database endpoint and one database project for all three hosts. The backend uses the Supabase API, not direct `DATABASE_URL` connections. No records are copied between Railway/Render/Cloud Run.
5. Do not create a replacement Supabase project or change the existing project location; preserve its current data and configuration.

Required backend secrets and shared settings:

| Variable | Source / rule |
| --- | --- |
| `SUPABASE_URL` | Existing project's Supabase URL. |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase server-side secret key only. Never put this in a `VITE_` variable. |
| `BACKEND_GATEWAY_SECRET` | Random 32+ character value, identical on Vercel, Railway and Render. Protects backend API routes from direct public access. |
| `TOTP_ENCRYPTION_KEY` | Keep the existing production value if any encrypted admin MFA secrets already exist. Rotating it can make stored MFA secrets unreadable. |
| `ADMIN_JWT_SECRET` | Same strong random value on every backend. |
| `GOOGLE_CLIENT_ID` | Same Web client ID used by the customer frontend. |
| `GOOGLE_CLIENT_SECRET` | Keep server-side; required for the authorization-code exchange sign-in path. |
| `CUSTOMER_EMAIL_OTP_SECRET` | Same strong random value on every backend. |
| `EMAIL_FROM` | A verified sender address. |
| `BREVO_API_KEY` | Recommended for Render Free because it sends mail over HTTPS. If omitted, configure `SMTP_HOST`, `SMTP_USER` and `SMTP_PASS` on providers that allow SMTP. |
| `FIREBASE_SERVICE_ACCOUNT_JSON_BASE64` | Firebase service account JSON encoded as base64; needed for Firebase customer email verification links. |
| `FIREBASE_CONTINUE_URL` | `https://rj-print-hub-customer-five.vercel.app/login?verification=complete`. |
| `PUBLIC_ORIGIN`, `ADMIN_ORIGIN` | `https://rj-print-hub-customer-five.vercel.app` and `https://rj-print-hub-admin-theta.vercel.app`. |
| `CORS_ALLOWED_ORIGINS` | Exactly the same two production origins, comma-separated. Localhost remains allowed only for development. |
| `COOKIE_DOMAIN` | Leave unset. Each Vercel host sets its own secure, host-only cookies; `.vercel.app` is not a valid shared cookie domain. |
| `BACKEND_SERVER_NAME` | Set to `railway` or `render`. |

Reuse existing production values wherever configured. Preserve `TOTP_ENCRYPTION_KEY`, `ADMIN_JWT_SECRET` and email OTP secrets when they protect existing records or sessions. Create only missing shared secrets, then store them in provider secret stores; do not paste real values into this repository or frontend variables:

```powershell
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

## 2. Create Railway and Render services

### Railway

1. Reuse the existing Railway project/service if present. Otherwise create an empty service named `rjhub-backend-railway`; leave its GitHub source disconnected so the Railway Git integration cannot deploy outside the verified workflow. The GitHub Actions job uploads only `backend/` as the deployment root with `railway up ./backend --path-as-root`. Do not create a duplicate backend service.
2. Create a public `*.up.railway.app` domain. The Free plan does not allow region selection; do not upgrade just to choose a region without approval.
3. Set `BACKEND_SERVER_NAME=railway`, `NODE_ENV=production`, and all shared secrets from the preceding table. Set `PORT` only if Railway does not inject it.
4. Set service health check path `/health`. Railway uses this for deployment readiness; it does not poll the path continuously after deployment.
5. Record the Railway public origin and the project, environment and service IDs for GitHub Actions.

### Render

1. Reuse the existing Render backend service if present. Otherwise create it from the root `render.yaml` Blueprint and connect this GitHub repository. The Blueprint selects the `backend` Docker context, `free` plan and `singapore` region.
2. Keep Render auto-deploy turned off in the service because `.github/workflows/deploy-render.yml` runs tests before using the deploy hook. Create the service's Deploy Hook in Render and save it as the GitHub secret `RENDER_DEPLOY_HOOK_URL`.
3. Set the same backend secrets and shared values as Railway, with `BACKEND_SERVER_NAME=render` and the generated Render origin in the gateway config. Use `BREVO_API_KEY` for HTTPS email delivery; SMTP port 587 is blocked on Render Free.
4. Do not attach a disk. Production data belongs in Supabase. Render's Free filesystem is ephemeral.

Before routing traffic to either backend, confirm the existing Supabase migration history includes all required migrations. Apply only missing migrations in order; never reset the project or run a backend against local JSON storage.

## 3. Configure Upstash and the Vercel gateway

1. Reuse the existing Upstash Redis REST database. Confirm its REST URL and token are already available in the customer Vercel project as `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN`; do not create a duplicate database.
2. Reuse the current `BACKEND_GATEWAY_SECRET` if one is already configured. Otherwise create it once, then store the identical value on Vercel, Railway and Render. Production API routes return 403 to direct requests without it. `/health` remains reachable by provider readiness checks.
3. Set `API_BACKENDS` as compact JSON. Replace the two placeholder origins; keep Cloud Run disabled:

```json
[
  { "name": "railway", "url": "https://YOUR-RAILWAY.up.railway.app", "weight": 2, "enabled": true },
  { "name": "render", "url": "https://YOUR-RENDER.onrender.com", "weight": 1, "enabled": true },
  { "name": "cloud-run", "url": "", "weight": 1, "enabled": false }
]
```

4. Set `GATEWAY_MONITORING_TOKEN` to an independent random secret. Keep all gateway variables server-side; do not prefix them with `VITE_`.
5. Keep both existing Vercel projects and URLs. Set the Customer Root Directory to `.` and Admin Root Directory to `admin`. The Admin `/api` rewrite forwards to `https://rj-print-hub-customer-five.vercel.app/api/:path*`, while browser requests remain same-origin.
6. The customer Vercel functions are configured for Singapore (`sin1`). The Render backend is in Singapore. Railway Free does not offer region choice. Static frontend files are delivered by Vercel's CDN.
7. Configure server-side `ADMIN_SESSION_VERIFY_URL=https://rj-print-hub-customer-five.vercel.app/api/admin/auth/me` in the existing Admin Vercel project.
8. Set frontend environment variables to their existing public values: `VITE_GOOGLE_CLIENT_ID`, `VITE_SUPABASE_URL` and the public `VITE_SUPABASE_ANON_KEY` only if used by the current frontend. Leave `VITE_API_BASE_URL` empty so each Vercel site uses its same-origin `/api` route.

The gateway caches only allowlisted public catalog/review GET responses for 20 seconds and invalidates those keys after matching successful writes. Cookie- or authorization-bearing requests and all admin/auth/inquiry responses bypass shared caching. If Redis is unavailable, the gateway serves uncached responses, uses local short-term routing state and relies on the backend's existing Supabase rate limits for sensitive operations.

## 4. GitHub Actions setup

The workflows deploy from `main` after the relevant build/tests pass. Configure repository variables and secrets:

| GitHub item | Use |
| --- | --- |
| Secret `VERCEL_TOKEN` | Deploys both Vercel projects. |
| Variables `VERCEL_ORG_ID`, `VERCEL_CUSTOMER_PROJECT_ID`, `VERCEL_ADMIN_PROJECT_ID` | Select the Vercel team and projects. |
| Secret `RAILWAY_TOKEN` | Railway project token for the backend project. |
| Variables `RAILWAY_PROJECT_ID`, `RAILWAY_ENVIRONMENT_ID`, `RAILWAY_SERVICE_ID` | Target the existing Railway service. |
| Secret `RENDER_DEPLOY_HOOK_URL` | Triggers the Render backend deploy after backend tests pass. |
| Variable `RAILWAY_BACKEND_CONFIGURED` | Keep `false` until the Railway runtime secrets are set and `/health` and `/api/health` pass. |
| Variable `RENDER_BACKEND_CONFIGURED` | Keep `false` until the Render runtime secrets and deploy hook are set and both health checks pass. |
| Variable `VERCEL_PRODUCTION_DEPLOYMENT_ENABLED` | Keep `false` until both backends are healthy, gateway secrets and `API_BACKENDS` are configured on the existing Vercel projects, and the Vercel account can deploy. |
| Variable `ENABLE_CLOUD_RUN_DEPLOYMENT` | Keep `false` until billing and expected costs are reviewed and explicitly approved. |

The three production deploy workflows require their corresponding configured flag to equal `true`; verification jobs still run while deployment is disabled. Set a flag only after its provider's environment settings and health checks are confirmed. This prevents a push to `main` from routing the customer API to a backend that cannot start or receive traffic.

Do not set GitHub or Google Cloud Run identity secrets yet. After an explicit billing review only, a future manual Cloud Run run also requires `GCP_WORKLOAD_IDENTITY_PROVIDER`, `GCP_DEPLOY_SERVICE_ACCOUNT`, `GCP_PROJECT_ID`, Cloud Run Secret Manager values and the repository variable `ENABLE_CLOUD_RUN_DEPLOYMENT=true`. The action is `workflow_dispatch` only and also requires its billing-review checkbox.

Because Actions now perform deployments, turn off any second automatic deploy integration in Vercel, Railway or Render to avoid duplicate builds. The Render Blueprint already sets `autoDeployTrigger: off`.

## 5. Protected monitoring

Query `GET https://rj-print-hub-customer-five.vercel.app/api/monitoring` with `Authorization: Bearer <GATEWAY_MONITORING_TOKEN>`. The response includes server names, online/offline/unknown state, EWMA latency, request totals, successes, 5xx failures, 4xx client errors, error rate, last observation, last routed API health check, active backends and public cache hit rate. It contains no customer records. Do not put this token in the browser.

Health data is passive. An idle Railway or Render service becomes `unknown` after five minutes without a real request, and can be classified unhealthy after an actual request fails. The cooldown lets another server serve safe reads and then permits automatic recovery on a later real request. No cron job or synthetic keep-alive is configured.

## 6. Performance measurement

No live baseline or post-deployment latency was available in this workspace, so the setup does not claim that multiple servers improved speed. After you have a previous backend origin and the Vercel gateway origin, run the read-only benchmark:

```powershell
$env:BASELINE_URL = "https://YOUR-PREVIOUS-API-ORIGIN"
$env:GATEWAY_URL = "https://rj-print-hub-customer-five.vercel.app"
$env:BENCHMARK_PATH = "/api/services"
$env:BENCHMARK_REQUESTS = "30"
$env:BENCHMARK_CONCURRENCY = "1"
node scripts/benchmark-gateway.mjs
```

It prints first-response, median and p95 latency, status counts, gateway backend distribution and cache hits. Save the before/after JSON, run from the same client/network and time window, and compare both cold first responses and warm cache results. Repeat with concurrency 5 or 10 only against a staging project; free service quotas can be exhausted by load tests. Use a public, read-only endpoint.

## 7. Validation and troubleshooting

Run local checks:

```powershell
npm test
npm run build
npm --prefix backend run build
npm --prefix backend test
npm --prefix admin run build
```

Then validate against staging before routing the public domain:

| Scenario | Safe validation |
| --- | --- |
| Normal API and frontend flow | Load `/api/services`, browse the website, and submit one test inquiry. Confirm `X-Gateway-Backend` shows Railway or Render. |
| Concurrent requests | Send parallel public GETs in staging and check responses/status counts in the protected monitor. |
| One backend offline and read failover | In staging, replace one backend URL with an unreachable test origin; issue GET requests and check the other backend returns `2xx`. Do not take a production service offline to test. |
| Write request and duplicate prevention | In a test database, submit the same inquiry `submissionKey` twice. Confirm one record. A write transport failure should return an error and must not be replayed. |
| Recovery after cooldown | Restore the valid staging origin and send a real read after the 30-second cooldown; a successful response returns that server to routing. |
| Supabase failure | In a disposable staging project, test invalid/missing database access. `/health` should return `503`; all backend replicas share the same database dependency. |
| Redis failure | In Vercel Preview only, set an invalid Upstash token. Requests should continue without shared caching; verify sensitive API limits still come from Supabase. |
| Authentication across hosts | Authenticate through one backend, then route reads to the other with the same test account. The session, cookies and secrets must validate because the session row and cryptographic secrets are shared. |
| Cache invalidation and privacy | Read `/api/services` twice (second response `X-Gateway-Cache: HIT`), update a service through Admin, then verify the next public read is a miss with updated data. Confirm admin, auth and inquiry responses have no shared-cache header. |
| CORS and frontend API | Use customer and Admin production origins. Check successful same-origin requests and confirm an unlisted origin is denied by the Express CORS allowlist. |

Troubleshooting:

- **Gateway `503`, “No backend servers are enabled”**: check that `API_BACKENDS` is valid JSON and contains at least one enabled HTTPS origin.
- **Backend `403`**: compare `BACKEND_GATEWAY_SECRET` in Vercel and both backends. Do not remove the protection to make a direct URL work.
- **Backend `/health` is `503`**: verify the Supabase URL/key pair, project availability and completed migrations. Production does not use local JSON fallback.
- **Render cold start**: expect up to about a minute after 15 minutes idle; the gateway times out a slow attempt and fails over only for safe reads. Avoid artificial probes.
- **Email is unavailable on Render**: configure a valid Brevo REST API key and verified sender; Render Free blocks SMTP's common ports.
- **`413 FUNCTION_PAYLOAD_TOO_LARGE`**: the Vercel function request/response body limit is being reached by a large attachment/conversation. Do not lower the app's 5 MiB artwork limit silently; implement direct uploads to private Supabase Storage or review an eligible Vercel body-limit plan first.
- **No/low cache hits**: only fixed public paths are eligible. Any cookie or authorization header deliberately bypasses the cache. Check Upstash command quota and the `X-Gateway-Cache` response header.
- **Cold-start benchmark looks slower**: compare first response separately from warm median/p95 and record which backend served each request. Extra servers do not improve latency when they are sleeping or farther away.

## Cloud Run stays disabled

`backend/cloudrun-service.yaml` is a scale-to-zero reference only. `.github/workflows/deploy-cloud-run.yml` has no push trigger. It deploys only after both the manual billing-review input is checked and the repository variable is explicitly set to `true`. Do not set that variable until Google Cloud billing, quotas, secrets, region and egress costs have been reviewed.
