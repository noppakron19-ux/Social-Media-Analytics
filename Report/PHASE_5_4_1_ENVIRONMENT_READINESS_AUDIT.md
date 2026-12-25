# Phase 5.4.1 — Environment & Configuration Readiness Audit

**Date:** 2026-12-21
**Type:** Static, read-only source and documentation audit
**Target Page:** `472557406152242`
**Overall classification:** **NOT READY for controlled live integration** — configuration documentation and operator invocation gaps remain, and Meta-side facts are externally unverified.

> **Important limit:** This audit did not call Meta Graph API, connect to PostgreSQL, connect to Firebase/Firestore, execute `scripts/sync-facebook.js`, run synchronization/seed/migration/database writes, install dependencies, modify `.env`, change application code, or start a live test. No credential/token value was requested, printed, copied, or exposed. Only non-secret templates and documentation were read. Static inspection does **not** prove that Meta or PostgreSQL is operational.

## 1. Files Inspected

### Application/configuration source

- `server/src/config/env.ts`
- `server/src/sync/syncConfig.ts`
- `server/src/sync/pageRepository.ts`
- `server/src/sync/postMapper.ts`
- `server/src/sync/postRepository.ts`
- `server/src/sync/syncLogRepository.ts`
- `server/src/sync/checkpointStore.ts`
- `server/src/sync/syncService.ts`
- `server/src/meta/graphClient.ts`
- `server/src/db/pool.ts`
- `server/src/db/verify-db.ts`
- `server/src/index.ts`
- `server/src/app.ts`
- `server/src/routes/health.routes.ts`

### Environment documentation / repository config

- `server/.env.example`
- `.env.example` (root/Frontend template)
- `scripts/.env.example` (legacy script template; read only, not executed)
- `scripts/package.json` (read only, script not executed)
- `.gitignore`
- root `package.json`

### Existing phase documentation reviewed for consistency

- `Report/PHASE_5_1_META_API_READINESS_AUDIT.md`
- `Report/PHASE_5_2_POSTGRESQL_INGESTION_DESIGN.md`
- `Report/PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md`
- `Report/PHASE_5_2_2_FINAL_INGESTION_CONTRACT.md`
- `Report/PHASE_5_3_1_INGESTION_FOUNDATION_REPORT.md`
- `PHASE_5_3_5_CHECKPOINT_STORE_REPORT.md`
- `PHASE_5_3_7_INGESTION_INTEGRATION_REPORT.md`
- `PHASE_5_3_8_CRITICAL_SECURITY_REMEDIATION_REPORT.md`
- `PHASE_5_3_9_FINAL_INGESTION_VERIFICATION_REPORT.md`

Actual local secret files were not read.

## 2. Required Environment Variables and Purpose

### 2.1 Core server environment — `server/src/config/env.ts`

| Variable | Required | Default | Validation | Used for | Status |
|---|---|---|---|---|---|
| `NODE_ENV` | No | `development` | Must be `development`, `test`, or `production` | Runtime mode | PASS |
| `PORT` | No | `3001` | Integer `1..65535` | Backend listen port; bound to `127.0.0.1` in `index.ts` | PASS |
| `CORS_ORIGIN` | No | `http://localhost:5173` | Comma-separated HTTP(S) origins only | CORS allowlist for read API | PASS |
| `TRACKED_FACEBOOK_PAGE_ID` | Yes | — | Digits only | API Page filtering; also consumed by ingestion config | PASS |
| `PGHOST` | No | `localhost` | Trimmed string | PostgreSQL host | PASS |
| `PGPORT` | No | `5432` | Integer `1..65535` | PostgreSQL port | PASS |
| `PGDATABASE` | No | `social_analytics` | Trimmed string | PostgreSQL database | PASS |
| `PGUSER` | Yes | — | Non-empty after trim | PostgreSQL user | PASS |
| `PGPASSWORD` | Yes | — | Non-empty after trim | PostgreSQL password | PASS |
| `PGSSLMODE` | No | `disable` | `disable`, `require`, or `verify-full` | Pool SSL mode | PASS |

`env.ts` loads `server/.env` via `dotenv`. Required-value errors name only the variable, never its value.

### 2.2 Ingestion environment — `server/src/sync/syncConfig.ts`

`loadSyncConfig()` defaults to `process.env`, and uses the same `server/.env` when loaded via modules that import `env.ts`/`pool.ts` (including `createDefaultSyncService()`).

| Variable | Required | Default | Validation | Purpose | Documentation status |
|---|---|---|---|---|---|
| `TRACKED_FACEBOOK_PAGE_ID` | Yes | — | Digits only **and** exact match to hard-coded `472557406152242` | Single tracked Page | In `server/.env.example`; exact-match rule not stated there |
| `META_GRAPH_API_VERSION` | Yes | — | Regex `^v\d+\.\d+$` format only | Graph API version in endpoint/paths | **Missing from `server/.env.example`** |
| `META_PAGE_ACCESS_TOKEN` | Yes | — | Non-empty, no whitespace; value hidden in errors; `VITE_META_PAGE_ACCESS_TOKEN` must be blank | Server-only Bearer token | **Missing from `server/.env.example`** |
| `META_SYNC_PAGE_SIZE` | No | `50` | Digits-only integer `1..100` | Meta `limit` per page | **Missing from template** |
| `META_SYNC_MAX_PAGES` | No | `5` | Digits-only integer `1..100` | Max successful page responses per run | **Missing from template** |
| `META_SYNC_RETRY_COUNT` | No | `2` | Digits-only integer `0..5` | Extra retry attempts per page | **Missing from template** |
| `META_SYNC_CHECKPOINT_PATH` | Yes | — | Must be absolute local path; `CheckpointStore` further rejects filesystem root, traversal segments, and symlink directory components | Directory for checkpoint artifacts | **Missing from template** |

### 2.3 Variables intentionally not used by the new ingestion path

- `META_PAGE_ID`, `META_PAGE_SIZE` — used by the legacy `scripts/` utility only.
- `VITE_FIREBASE_*`, `VITE_BACKEND_API_URL` — public Frontend configuration only.
- `VITE_META_PAGE_ACCESS_TOKEN` — explicitly rejected by `loadSyncConfig()`.

## 3. Configuration Validation Results

| ID | Finding | Classification |
|---|---|---|
| F-01 | `env.ts` validates all core server variables with safe, value-free error messages. `PORT`, `PGPORT` bounded; `NODE_ENV`, `PGSSLMODE`, and CORS protocols restricted. | **PASS** |
| F-02 | `loadSyncConfig()` validates required/optional ingestion variables with explicit bounds and defaults: page size 50 (1–100), max pages 5 (1–100), retry 2 (0–5). Invalid values throw before network/database access. | **PASS** |
| F-03 | Single-Page architecture is enforced: `TARGET_FACEBOOK_PAGE_ID` is hard-coded to `472557406152242`, and ingestion refuses any other `TRACKED_FACEBOOK_PAGE_ID`. `pageRepository` resolves the external ID to one active internal UUID via parameterized query. | **PASS** |
| F-04 | Graph API version format is validated as `vN.N`. No default is assumed. `v27.0` appears only in documentation/tests/legacy template; code does not confirm current Meta support. | **PASS** for format; external support **UNVERIFIED** |
| F-05 | Token remains server-side: `META_PAGE_ACCESS_TOKEN` is read only from server env, sent as Bearer header, never in URL/checkpoint, and any `VITE_META_PAGE_ACCESS_TOKEN` value causes a hard failure. Root template explicitly warns not to put tokens in `VITE_*`. | **PASS** |
| F-06 | No token/secret is logged or returned by inspected modules. `pool.on('error')` logs only `error.code`; API error handler is generic; health response exposes only `{ api, database }`; sync result exposes only status/log ID/counters/safe error code. `verify-db.ts` prints non-secret Page/category rows to console only. | **PASS** |
| F-07 | Checkpoint path validation is fail-closed: absolute path required; fixed filename `.facebook-sync-checkpoint.json`; no root directory, traversal, or symlink components; atomic temp-file write + fsync + rename; `0600`/`0700` attempted where POSIX modes apply. | **PASS** |
| F-08 | `META_SYNC_CHECKPOINT_PATH` is a **directory**, not a file path. This is documented in a Phase 5.3.5 report but not in `server/.env.example`. No `.gitignore` rule covers `.facebook-sync-checkpoint.json` or `.corrupt.*` artifacts if an operator places the directory inside the repository. | **WARNING** |
| F-09 | On Windows, POSIX `chmod` calls are best-effort/no-op and ACLs govern access. Tests skip authoritative POSIX permission checks on Windows. Operator must choose a genuinely private directory. | **WARNING** |
| F-10 | PostgreSQL pool settings are explicit: `max: 10`, `connectionTimeoutMillis: 5000`, `idleTimeoutMillis: 30000`, `application_name`; SSL is disabled only when `PGSSLMODE=disable`, otherwise `rejectUnauthorized: true`. | **PASS** |
| F-11 | No `statement_timeout`/query timeout is configured for PostgreSQL, and the advisory-lock session is intentionally reserved for a whole run. A hung DB query could hold that session/lock longer than expected; Meta cancellation via `AbortSignal` does not cancel PostgreSQL queries. | **WARNING** |
| F-12 | Current Phase 5.3.8/5.3.9 source contains the remediations: `redirect: 'manual'` plus 3xx rejection; checkpoint ownership verified/transferred before Meta access; batch client destroyed on uncertain rollback. | **PASS** |
| F-13 | No public sync trigger exists: `app.ts` mounts only read APIs and CORS allows `GET, OPTIONS`. `SyncService` is not wired to any route or scheduler. | **PASS** (safety) |
| F-14 | `TRACKED_FACEBOOK_PAGE_ID` is validated twice with different strictness: `env.ts` requires digits only, `syncConfig.ts` additionally requires the exact target constant. Ingestion fails closed, but the API can start with a different Page ID than ingestion accepts. | **WARNING** |
| F-15 | `NODE_ENV` defaults to `development` when unset. A live-like controlled test should set it explicitly. | **WARNING** |

## 4. Security Findings

1. **Token exposure — PASS.** No real or placeholder token value is printed by the inspected code paths. `loadSyncConfig()` error text hides the value, `GraphClientError` redacts configured token variants, `sanitizeSyncLogError()` removes secrets/bearer strings/URLs, and repository/service results contain no token.
2. **Raw response/body logging — PASS.** No raw Meta body is logged; service records safe codes such as `META_API_ERROR_190` and `CHECKPOINT_*`. Redirect responses in Phase 5.3.8 are rejected without returning `Location` or body.
3. **Post content in operational logs — PASS.** No sync module logs Post messages. `verify-db.ts` logs database rows to local console, but those are read-only verification rows, not Meta Post payloads, and are not API responses.
4. **Continuation/redirect security — PASS (static).** `graphClient.ts` validates HTTPS host, port, userinfo, path, hash, and token before requests, strips matching `access_token`, uses `redirect: 'manual'`, and rejects 3xx responses. Checkpoint store additionally forbids credential query keys.
5. **Checkpoint file security — PASS/WARNING.** File content/permission behavior is hardened; however, the operator-selected directory must be outside source control or explicitly protected, and Windows ACL assumptions must be verified by the operator.
6. **No public synchronization endpoint — PASS.** There is no POST route or scheduler; CORS allows only read methods. This is appropriate for the current unauthenticated API.

## 5. Missing or Undocumented Configuration

| ID | Gap | Impact | Classification |
|---|---|---|---|
| F-16 | `server/.env.example` omits all three **required** ingestion variables: `META_GRAPH_API_VERSION`, `META_PAGE_ACCESS_TOKEN`, `META_SYNC_CHECKPOINT_PATH`. | An operator following the checked-in template cannot construct a valid ingestion environment; cooperation would depend on undocumented knowledge. | **BLOCKER** |
| F-17 | `server/.env.example` omits the three **optional** ingestion variables: `META_SYNC_PAGE_SIZE`, `META_SYNC_MAX_PAGES`, `META_SYNC_RETRY_COUNT`. Defaults are safe, but controlled-test bounds are not discoverable from the template. | Configuration drift / unintended run scope. | **WARNING** |
| F-18 | `scripts/.env.example` uses `META_PAGE_ID` and `META_PAGE_SIZE`, plus `META_PAGE_ACCESS_TOKEN` in a different env file. The new ingestion path uses `TRACKED_FACEBOOK_PAGE_ID`, `META_SYNC_PAGE_SIZE`, and `server/.env`. | Risk of copying legacy names/location and pointing the wrong token/config at the live test. | **WARNING** |
| F-19 | No `server/src/sync/runSync.ts` and no npm script such as `server:sync-facebook` exist. `createDefaultSyncService()` is exported but unused; only `sync:facebook` (legacy Firestore) and API server scripts exist. | There is no documented, approved operator invocation path for the new PostgreSQL ingestion, even though no live test was authorized. | **BLOCKER** |
| F-20 | Meta token validity, permission grants, App Review/App mode, and current Graph API version support are not verifiable statically and were not checked live. | Live Meta behavior remains unknown; must be confirmed by the system owner outside chat. | **BLOCKER (external)** |

## 6. Blockers Before Live Integration

1. **Complete `server/.env.example` with variable names only** for all required and optional ingestion settings, and state that ingestion reads `server/.env`/server process environment, not `scripts/.env` or `VITE_*`. (F-16, F-17, F-18)
2. **Provide and document a safe operator entry point** that calls `createDefaultSyncService()` with sanitized exit output and explicit authorization, without adding a public route or scheduler. Keep it separate from the legacy `sync:facebook` command. (F-19)
3. **Owner-side Meta verification**: token validity/type/expiry, `pages_read_engagement` and any required Page tasks, App mode/App Review status, and current Graph API version/field support. Mark these UNVERIFIED until confirmed. (F-04, F-20)
4. **Confirm checkpoint directory location and ACL**, ensure it is absolute and private/outside source control, and document the directory-vs-file semantics. (F-08, F-09)
5. **Only after the above**, obtain explicit authorization for a controlled live test; this audit does not authorize one.

## 7. Recommended Next Steps

1. Update `server/.env.example` with names and comments only — never values — for `META_GRAPH_API_VERSION`, `META_PAGE_ACCESS_TOKEN`, `META_SYNC_PAGE_SIZE`, `META_SYNC_MAX_PAGES`, `META_SYNC_RETRY_COUNT`, and `META_SYNC_CHECKPOINT_PATH`; clarify that the checkpoint value is a directory.
2. Add a CLI/operator command in a later phase, using the already-exported `createDefaultSyncService()`, with bounded defaults, no public route, no scheduler, and sanitized status-only output. Add a distinct npm script so the legacy Firestore script is not accidentally invoked.
3. Have the system owner verify Meta Dashboard/token facts using their own tools, without sharing credentials in chat.
4. Decide and document the checkpoint directory/ACL/retention policy; add ignore rules if any checkpoint artifact could be written inside the repository.
5. Consider adding a PostgreSQL `statement_timeout` and an explicit non-local `PGSSLMODE` policy in a later implementation phase.
6. Re-run this static readiness audit after documentation/entry-point changes; then proceed only with a separately authorized controlled trial.
7. Preserve the known limitations already documented in Phase 5.3.9: no exactly-once accounting across the DB-commit/checkpoint-write crash window, possible stale `running` Sync Log after abrupt termination, no `Retry-After`, and no dedicated request timeout.

## 8. Final Classification

| Area | Classification |
|---|---|
| Core server environment validation | PASS |
| Ingestion config validation/defaults | PASS |
| Single-Page architecture and Graph format validation | PASS |
| Server-only token handling and secret/log safety | PASS |
| Checkpoint path validation and file hardening | PASS with WARNINGS |
| PostgreSQL validation and pool settings | PASS with WARNING |
| Env template completeness | **BLOCKER** |
| Operator invocation path for new ingestion | **BLOCKER** |
| Meta token/permissions/App Review/Graph support | **BLOCKER (UNVERIFIED externally)** |

**Phase 5.4.1 is complete. No Phase 5.4.2 was started. No live integration was performed, and Meta/PostgreSQL operational status is not claimed.**

No real Meta Graph API, Firebase, Firestore, PostgreSQL connection/write, legacy sync execution, dependency installation, `.env` modification, application-code change, or live synchronization occurred in this phase.
