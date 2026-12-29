# Backend Deployment Audit — Social Media Analytics

## 1. Current Architecture

The repository is a single source tree with a Vite/React frontend at the root and an Express/TypeScript backend under `server/`. The root `package.json` owns dependencies and scripts for both. The Vercel config currently builds the frontend into `dist` and sends unmatched requests to the SPA entry point. No deployment was performed and no Vercel dashboard settings were inspected.

The frontend API client reads the build-time public variable `VITE_BACKEND_API_URL`, appends `/api/v1`, and sends browser `fetch` requests. In development it uses the Vite proxy `/api/v1` → `http://127.0.0.1:3001`. The Express app currently exposes GET APIs for health, categories, posts, dashboard, topics, and reports.

The 502 cannot be attributed from repository inspection alone. A missing production `VITE_BACKEND_API_URL` would lead the API client to a configuration error; an HTTP 502 means an upstream response was received, but the actual deployed URL, Vercel routing, backend logs, and environment configuration are unknown. Do not infer the exact cause without checking those deployment records.

## 2. Backend Structure Audit

| File / area | Observed role | Deployment implication |
|---|---|---|
| `server/src/app.ts` | Creates and exports a named Express `app`, mounts `/api/v1/*` GET routers, CORS, 404 and error handling. | This is the closest reusable request handler for a serverless adapter; it does not call `listen()`. It is not a default-exported Vercel function entry by itself. |
| `server/src/index.ts` | Imports `app`, the PostgreSQL pool, SyncService, readiness check, and node-cron scheduler; calls `app.listen(env.port, '127.0.0.1', ...)`; installs shutdown handlers. | This is a long-running process bootstrap, not a safe direct serverless handler. It binds loopback explicitly and starts the scheduler lifecycle after the listener starts. |
| `server/src/db/pool.ts` | Creates one module-level `pg.Pool` from server config; `max: 10`, 5s connect timeout, 30s idle timeout. | Pool is reused within one process/Function instance. Serverless concurrency can create multiple instances and therefore multiple pools. |
| `server/src/config/env.ts` | Loads dotenv from the path resolved relative to the module (`server/.env` in local layout), then reads `process.env`. | In hosted production, provide server variables through the host's secret/environment settings. No local `.env` value was read for this audit. |
| `server/src/sync/syncService.ts` | Runs ingestion with PostgreSQL advisory locking, bounded Meta pagination, transactions, sync logs, and checkpoint continuation. | The service can be reused by an authorized worker/trigger, but this audit does not authorize running it. |
| `server/src/sync/checkpointStore.ts` and `checkpointInspection.ts` | Store/read a checkpoint file under configured absolute directory; readiness inspection is non-mutating. | Requires durable filesystem semantics for reliable resume. Serverless `/tmp` is instance-local and ephemeral. |
| `server/src/sync/schedulerConfig.ts`, `syncScheduler.ts` | `node-cron` scheduler, default disabled, timezone-aware schedule and readiness gate. | Depends on a process remaining alive; a scheduled function is a different execution model. |
| Root `package.json` | Contains `server:start`, `server:dev`, `server:sync-postgres`, `server:probe-db-readonly`, and frontend scripts. `tsx` is a root dev dependency; `pg`/Express are root dependencies. | There is no `server/package.json`; a separate deployment rooted at `server/` needs deliberate install/build configuration or a package manifest. |

## 3. Vercel Compatibility Assessment

### Current deployment

`vercel.json` currently declares:

- Framework: `vite`
- Build command: `npm run build`
- Output directory: `dist`
- Rewrite: `/(.*)` → `/index.html`

These are consistent with the existing root Vite frontend. The config has no `functions`, `services`, or API routing declaration. There is no root `api/` directory shown in the repository inventory. Therefore the current Vercel project is configured as a frontend deployment and does not deploy the Express API. The catch-all SPA rewrite would also handle same-origin paths such as `/api/v1/...` unless a Function/service route is added with correct precedence.

The actual Vercel **Root Directory**, dashboard Build Command/Output Directory overrides, and Production/Preview environment settings are **UNVERIFIED**. The file at repository root suggests the intended frontend root is the repository root, but it cannot prove the Vercel dashboard setting.

### Express on Vercel

Vercel currently documents support for Express on Node.js Functions, including running the Express app as one Vercel Function. That means Express itself is not a blocker. The current project wiring is the blocker: the Vercel deployment has no API entry/routing, `app.ts` exports a named app, and `index.ts` is a process bootstrap with `app.listen()` and scheduler initialization. A Vercel adapter/entry and explicit API-before-SPA routing would be needed for a one-project serverless deployment. Do not point a serverless deployment at `server/src/index.ts` without separating the long-running bootstrap behavior.

### Build and output recommendations for the existing frontend project

| Vercel setting | Root frontend value supported by repository |
|---|---|
| Root Directory | Repository root, subject to dashboard verification |
| Framework preset | Vite |
| Build Command | `npm run build` |
| Output Directory | `dist` |
| Install Command | Vercel's npm install from root lockfile, commonly `npm ci`; actual setting unverified |

Keep this frontend configuration if the API is deployed separately. If API Functions are added to the same Vercel project, replace/extend the blanket rewrite so `/api/v1/*` reaches the API handler before the SPA fallback.

Official references: [Vercel Express deployment](https://vercel.com/docs/frameworks/backend/express), [Vercel Services](https://vercel.com/docs/services), [Vercel monorepos](https://vercel.com/docs/monorepos).

## 4. PostgreSQL Connectivity Assessment

The backend uses `pg.Pool` and explicit host/port/database/user/password settings, with `PGHOST` defaulting to `localhost`, `PGPORT` to `5432`, database to `social_analytics`, and SSL mode defaulting to `disable`. Production values were not read.

`localhost` inside a Vercel Function or external hosting container means that Function/container itself; it does not point to the operator's local Docker machine. The current locally hosted Docker database cannot be assumed reachable from a public deployment. The database must be hosted on a network reachable from the backend, or have a securely configured network path. Do not expose PostgreSQL publicly without TLS, network restrictions, and a verified access policy.

Vercel's Node.js runtime supports backend database access, but Function instances can scale and each instance has its own module-level pool. The current pool maximum of 10 is per process, not a global connection cap. For Vercel Functions, use a PostgreSQL provider/pooler suited to serverless and follow Vercel's pool lifecycle guidance (including `attachDatabasePool` where appropriate). Select a Function region near the database. `pg` TCP should run in Node.js runtime, not Edge.

Official references: [Vercel database pool lifecycle](https://vercel.com/docs/functions/functions-api-reference/vercel-functions-package), [Vercel Function runtimes](https://vercel.com/docs/functions/runtimes), [Vercel Function limits](https://vercel.com/docs/functions/limitations).

## 5. Scheduled Sync Compatibility

The repository includes the ingredients for a persistent-process scheduler:

- `SYNC_SCHEDULER_ENABLED` defaults to `false` in `schedulerConfig.ts` and `server/.env.example`.
- `server/src/index.ts` calls `startSchedulerIfEnabled()` only after the HTTP listener starts. With the default disabled value it returns without creating a scheduler.
- When enabled, scheduler startup runs a readiness check, then arms a timezone-aware `node-cron` timer; the inspected startup sequence does not call SyncService immediately.
- SyncService uses a PostgreSQL advisory lock, and supports bounded checkpoint continuation and clean shutdown handling.

The actual production value of `SYNC_SCHEDULER_ENABLED` is unknown because production settings were not inspected. Keep it explicitly false during API deployment and smoke tests.

Vercel Functions are request-driven and can be archived/suspended; Vercel guidance says not to rely on a process running continuously between requests. An in-process `node-cron` timer in a Function instance is therefore not a reliable scheduler. Vercel Schedules/Cron can trigger a Function, but this repository currently has no protected sync-trigger endpoint and no public POST route; adding a trigger requires a separate security design. Current Vercel Node Functions have a read-only filesystem except for instance-local ephemeral `/tmp`, so the existing file checkpoint cannot be assumed to survive instance suspension/replacement or be shared across instances.

If using a long-running backend host, the current in-process scheduler model is a closer fit, but the host must keep one process alive and the checkpoint directory must be on persistent storage. Advisory locking protects against concurrent database syncs, but does not make local checkpoint files shared or durable. Prefer one scheduler/worker instance unless checkpoint storage is redesigned.

Official references: [Vercel backends and long-running process guidance](https://vercel.com/docs/frameworks/backend), [Vercel filesystem behavior](https://vercel.com/docs/functions/runtimes), [Vercel Schedules/Cron management](https://vercel.com/docs/schedules/cron-jobs/manage-cron-jobs).

## 6. Deployment Options Comparison

| Option | Fit for current APIs | Fit for current scheduled sync/checkpoint | Cost/maintenance shape | Main required work |
|---|---|---|---|---|
| **Keep frontend on Vercel; run backend as an always-on container/web service** | Strong; use public HTTPS API origin and configured CORS. | Stronger fit for `node-cron` and local checkpoint if one instance has durable storage. | Low operations on managed PaaS, but always-on compute and persistent disk cost money. A VPS can reduce monthly platform cost but adds patching, firewall, TLS, backups, and monitoring work. | Bind externally on `0.0.0.0` and host-provided `PORT`; the current index binds `127.0.0.1`. Put PostgreSQL on a reachable private/managed network. Persist checkpoint path. Keep scheduler disabled by default. |
| **Vercel Functions for backend + external PostgreSQL** | Good for short request/response GET APIs; Express is supported. | Weak for current in-process scheduler and file checkpoint. Could use Vercel Schedules plus a protected trigger and durable checkpoint storage, or a separate worker. | Low infrastructure operations for API; usage-based Function/DB costs and database connection pooling considerations. Schedules/Cron limits and plan behavior must be checked before selection. | Add serverless Express entry/routing, fix SPA rewrite ordering, configure pool lifecycle, remote DB/pooler, CORS, and redesign scheduled execution/checkpoint persistence. |
| **Two Vercel projects from one monorepo** | Possible with separate project roots/deployments. | Still serverless lifecycle constraints unless scheduler/worker is external. | Separate deployment settings and URLs; easy preview separation, more config coordination. | Backend root currently has no `package.json`; define build/install/start settings or packaging. Configure API CORS and frontend URL. |
| **Single Vercel project with Vercel Services** | Officially supports routing between services under a shared Vercel project/domain. | Still unsuitable for in-process cron/local checkpoint. | One platform and shared routing, but more routing/build configuration. | Define backend service root and `/api/` routing before catch-all; add an Express Function entry and external DB. |
| **Cloud Run service + Cloud Scheduler (or Cloud Run Job)** | Good managed container option for Express and APIs. | Use a separate authenticated scheduled trigger/job rather than in-process `node-cron`; checkpoint must be durable/shared. | Pay-per-use and managed infra; introduces cloud project/IAM/scheduler setup. Exact cost depends on usage and region. | Container/runtime configuration, remote PostgreSQL connectivity, OIDC-authenticated schedule trigger, durable checkpoint storage. |

Vercel Schedules is currently documented as public beta and has plan-dependent quotas/pricing; verify current terms before adoption. No cost estimate is asserted here.

Additional references: [Vercel Services](https://vercel.com/docs/services), [Cloud Scheduler with Cloud Run](https://docs.cloud.google.com/run/docs/triggering/using-scheduler), [Render web services and port binding](https://render.com/docs/web-services), [Render private networking](https://render.com/docs/private-network), [Render persistent disk limitations](https://render.com/docs/disks).

## 7. Recommended Architecture

**Recommended lowest-risk architecture for the current SyncService:**

1. Keep the existing Vite frontend as a Vercel static deployment.
2. Deploy the Express backend as a separate, always-on Node.js web service/container on a host that can reach the PostgreSQL database over a private or otherwise secured network.
3. Keep scheduler and sync execution on that persistent backend host, with `SYNC_SCHEDULER_ENABLED=false` initially. Configure the checkpoint directory on durable storage and begin with one backend/scheduler instance.
4. Set Vercel's public `VITE_BACKEND_API_URL` to the backend HTTPS origin (this is a public URL, not a secret) and configure backend `CORS_ORIGIN` to the exact production frontend origin.
5. Keep all PostgreSQL credentials and Meta token variables only in the backend host's secret environment store. Never use `VITE_` for these secrets.

This preserves the current Express routers, PostgreSQL service layer, SyncService and checkpoint design more closely than moving the entire process into Vercel Functions. It does require one networking correction: standard PaaS web services require binding to `0.0.0.0`; current `server/src/index.ts` binds to `127.0.0.1`. A managed always-on PaaS has lower maintenance; a small VPS may have lower direct hosting cost but requires more operator work. PostgreSQL hosting/network placement is a separate required decision; local Docker on a workstation is not a production endpoint for a remote host.

If a single-platform Vercel architecture is preferred, use Vercel Functions for read APIs and keep scheduled sync in a separate persistent worker or authenticated scheduled job. Do not run `node-cron` inside the serverless Function or rely on `/tmp` for checkpoint durability.

## 8. Required Changes (Planning Only)

No files were changed in this audit. Before production deployment, likely changes/configuration include:

- **External persistent backend option:** change server listener host from loopback to a host setting/default `0.0.0.0` for deployed service; keep `PORT` from host environment. Consider a separate start script only if needed by the host. Preserve local development behavior if desired.
- Decide and provision a reachable PostgreSQL endpoint/private network; add production DB variables in hosting secret settings, not source control. Ensure TLS/SSL mode matches provider requirements.
- Set backend `CORS_ORIGIN` for the Vercel production origin (and separately controlled Preview origins if used).
- Set Vercel `VITE_BACKEND_API_URL` to the backend HTTPS origin and redeploy frontend so Vite embeds the new build-time value.
- Ensure checkpoint path points to durable private storage on the backend host. Do not assume serverless `/tmp` is durable.
- If choosing Vercel Functions: add an Express Function adapter/entry; route `/api/v1/*` before SPA fallback; consider pool lifecycle/connection limits; design a protected trigger and durable checkpoint strategy before scheduled sync.
- Keep scheduler false through backend and API smoke tests. Enabling scheduled sync is a separate future authorization, not part of deployment.

## 9. Security Risks

- Frontend calls a browser-visible backend URL; this URL is not a secret. Database credentials and Meta token must remain backend-only.
- Production CORS allowlist currently defaults to `http://localhost:5173`; the real production environment was not inspected. A deployed Vercel origin must be explicitly allowed or browsers will block cross-origin calls.
- Any public sync trigger would be a sensitive write-capable operation. Current API routes are GET-oriented and no such route exists; do not add an unprotected trigger.
- `server/src/index.ts` currently binds to `127.0.0.1`, which blocks normal external proxy access on hosts that require `0.0.0.0`.
- Vercel Function instance scaling plus `Pool.max = 10` can create many total database connections; use a hosted pooler and tune per-instance pool size for expected concurrency.
- A checkpoint on a local ephemeral or instance-private filesystem can disappear or diverge. Use persistent single-instance storage or a durable checkpoint design.
- Deployment environment variables and actual Vercel Root Directory/build overrides remain unverified.
- The app currently configures CORS but the inspected routes do not show application authentication. Before making sensitive operations public, add an appropriate authentication/authorization boundary; read-only APIs still expose database-backed content.

## 10. Step-by-Step Deployment Plan

This is a plan only; no deployment or configuration change was performed.

1. **Inspect Vercel project settings manually:** confirm Root Directory, framework, Build Command, Output Directory, and Production/Preview `VITE_BACKEND_API_URL` state. Do not paste secrets into chat.
2. **Choose backend/database network placement:** select a host reachable from the PostgreSQL service. Decide whether PostgreSQL will be a managed remote service or run alongside backend on secured infrastructure. Do not use remote `localhost` as the database host.
3. **Choose backend runtime model:** for minimal changes, use an always-on Node service/container. Avoid serverless for the current in-process scheduler/checkpoint design unless scheduling and checkpoint durability are separately adapted.
4. **Prepare deployment-specific bind configuration:** set public service binding to `0.0.0.0` and host-provided `PORT`; retain the current root `server:start` command if suitable. Keep scheduler disabled.
5. **Provision backend environment through the host dashboard/secret store:** provide PostgreSQL host/port/database/user/password and SSL settings; `TRACKED_FACEBOOK_PAGE_ID`; Meta token/config only when separately authorized; `CORS_ORIGIN`; and a private durable `META_SYNC_CHECKPOINT_PATH`. Do not deploy with `SYNC_SCHEDULER_ENABLED=true`.
6. **Deploy backend only after review/authorization:** check startup logs for sanitized output and call `GET /api/v1/health`; then test read-only GET endpoints. Avoid sync routes/commands and avoid database writes.
7. **Configure frontend:** set Vercel `VITE_BACKEND_API_URL` to the backend origin and redeploy the static frontend. Verify browser requests use `/api/v1/*` on the backend and CORS accepts the exact origin.
8. **Diagnose the 502 using actual deployment evidence:** inspect the built frontend's configured API URL (without exposing secrets), Vercel request/function logs, backend service logs, health endpoint, and DB connection logs. Do not assume the earlier 502 root cause from source alone.
9. **Verify production behavior without sync:** test health and representative GET APIs; confirm no browser request points to localhost, no credentials appear in frontend assets, and scheduler remains off.
10. **Treat scheduler activation separately:** only after readiness, persistent checkpoint, advisory-lock, and controlled SyncService checks are approved should scheduling be considered. Do not enable it as part of initial backend deployment.

## 11. Final Recommendation

**Backend-on-Vercel: technically possible for the short GET APIs, but not a direct deploy of the current long-running bootstrap and not a good fit for the current in-process scheduler plus local checkpoint.** The current Vercel config deploys only the frontend and routes unmatched paths to `index.html`, so it cannot serve the Express API as-is.

For the smallest risk to the existing ingestion architecture, keep Frontend on Vercel and deploy the Backend as a persistent Node service with durable checkpoint storage, placed on the same private network as a reachable PostgreSQL database. Correct the loopback bind for the selected host and configure the frontend API URL/CORS. Keep scheduler disabled until a separately approved Phase 5.8 production plan.

The 502's exact root cause, Vercel dashboard Root Directory/overrides, deployed `VITE_BACKEND_API_URL`, CORS environment, production PostgreSQL reachability, and actual scheduler flag cannot be verified from the workspace and were not inspected externally.

## Scope and Operations Confirmation

- Source/configuration inspection only; no source file was changed.
- No `.env` values were read or shown.
- No database connection/write, Meta API request, Firestore access, sync, scheduler activation, deployment, or publish occurred.

