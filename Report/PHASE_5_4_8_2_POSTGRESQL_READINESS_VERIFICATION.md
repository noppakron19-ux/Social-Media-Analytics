# Phase 5.4.8.2 — Pre-live PostgreSQL Read-only Verification and Controlled Configuration Confirmation

**Date:** 2026-12-25  
**Target Page:** `472557406152242`  
**Expected Internal Page UUID:** `57f2fec7-83f3-41e4-ba6a-a59e02abe697`  
**Database / Schema:** `social_analytics` / `public`  
**Scope:** Preparation and static review only. No PostgreSQL connection, query, verifier execution, ingestion, or external API call occurred.

## 1. Readiness Status

**Status: BLOCKED — live PostgreSQL readiness is still unverified; a safe verification procedure is prepared and ready for authorized operator execution.**

Basis:

- The existing read-only verifier (`server/src/db/verify-db.ts`) passes static review and its 7 mocked unit tests, and its transaction/cleanup/sanitization design is sound.
- However, the verifier only performs three checks: connection ping, one target-Page lookup, and a Categories row count. It does **not** verify database identity/schema/user, PostgreSQL version, the expected internal Page UUID, uniqueness of the Page, active status as a pass condition, required tables/columns, constraints/indexes, privileges, data-integrity counts, existing checkpoint state, or existing `running`/`partial` Sync Logs.
- No successful live PostgreSQL verification is recorded. Phase 5.4.5 failed at connection setup with `ETIMEDOUT`; Phase 5.4.6 diagnosed an effective non-loopback `PGHOST` value producing `ENOTFOUND`; Phase 5.4.6.1 hardened the verifier, but the hardened verifier has not been run live.
- Actual controlled ingestion settings (`META_SYNC_PAGE_SIZE=1`, `META_SYNC_MAX_PAGES=1`, `META_SYNC_RETRY_COUNT=0`, `META_GRAPH_API_VERSION=v27.0`) and checkpoint/Sync Log state have not been confirmed. Under the rules of this phase, `server/.env` was not read and no environment values were printed.

The latest live read-only Meta probe (reported previously by the operator as `status: success`, `httpStatus: 200`, `returnedCount: 1`, `requiredFieldsPresent: true`) does not verify PostgreSQL or the full ingestion configuration.

## 2. Files Inspected

### Implementation and configuration

- `server/src/db/verify-db.ts`
  - `runReadOnlyVerification()`, `main()`, `writeSafeStartupFailure()`, `safeErrorCode()`
- `server/src/db/pool.ts`
  - shared `pg.Pool` construction, SSL selection, connection timeout, idle-error logging
- `server/src/config/env.ts`
  - server `.env` loading, `TRACKED_FACEBOOK_PAGE_ID`, PG settings validation/defaults
- `server/src/sync/syncConfig.ts`
  - `loadSyncConfig()`, `SYNC_DEFAULTS`, bounded integer parsing, Graph version syntax validation
- `server/src/sync/pageRepository.ts`
  - `resolveFacebookPage()` — production Page lookup for ingestion
- `server/src/sync/checkpointStore.ts`
  - `CheckpointStore.read()`/`write()`/`delete()`, checkpoint structure/credential validation, quarantine behavior
- `server/src/sync/syncService.ts`
  - checkpoint ownership/resume/handoff, `SyncService.run()`, status/error handling
- `server/src/sync/syncLogRepository.ts`
  - `SyncLogRepository`, `getById()`, statuses/counters/error sanitization
- `server/src/sync/operatorCli.ts`
  - safe operator output, pool shutdown handling
- `server/.env.example`
  - documented variable names, blank controlled settings, defaults
- `package.json`
  - `server:verify-db` and `server:sync-postgres` script definitions

### Tests reviewed and executed (mocked only)

- `tests/phase-5-4-6-1-read-only-verifier.test.mjs`

Command executed:

```text
node --import tsx --test tests/phase-5-4-6-1-read-only-verifier.test.mjs
```

Result: **7 passed, 0 failed, 0 skipped** (all use mock pool/client objects; no database or network access).

### Reference reports

- `Report/PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md`
- `Report/PHASE_5_4_5_POSTGRESQL_READINESS_REPORT.md`
- `Report/PHASE_5_4_6_DIAGNOSIS.md`
- `Report/PHASE_5_4_6_1_READ_ONLY_VERIFIER_HARDENING.md`
- `Report/PHASE_5_4_7_4_1_READ_ONLY_PROBE_PREPARATION.md`
- `Report/PHASE_5_4_8_1_INGESTION_READINESS_AUDIT.md`

## 3. Existing Verifier Capabilities

Source review of `server/src/db/verify-db.ts` confirms:

| Control / capability | Result | Evidence |
|---|---|---|
| One checked-out PostgreSQL client | **PASS** | Single `pool.connect()`; all queries use that same `client` variable. |
| Explicit read-only transaction | **PASS** | `BEGIN TRANSACTION READ ONLY` executed before any SELECT. |
| Safe SELECT-only queries | **PASS** | Only `SELECT 1 AS result;`, parameterized target Page lookup on `public.facebook_pages`, and `SELECT id, name, is_active FROM public.categories ORDER BY name ASC;`. No INSERT/UPDATE/DELETE/DDL. |
| Parameterized target Page lookup | **PASS** | Uses `$1` with `trackedPageId` from `env.trackedFacebookPageId`. |
| ROLLBACK in `finally` | **PASS** | Attempted whenever `client && beginAttempted`, even if BEGIN itself fails. |
| Client release exactly once | **PASS** | Released in `finally` inside `try/catch` only if a client was acquired. |
| Pool shutdown exactly once | **PASS** | `pool.end()` in `finally`; cleanup failures captured as safe codes. |
| Failure reporting without credentials | **PASS** | Output contains only fixed `status`/`stage`/safe error code; `safeErrorCode()` allows only `/^[A-Z0-9_]{1,40}$/` codes, otherwise `UNCLASSIFIED`. Raw `error.message`, host, user, password, connection string, and tokens are never printed. |
| Successful output minimized | **PASS with note** | Prints status + checks: database connected, target Page external ID/found/name/isActive, Categories count/status. No credential material. Category rows are counted only and not printed. The Page `name` is printed when found; it is non-secret but is the only non-boolean data item. |
| Exit codes | **PASS** | `0` when Page found and Categories non-empty; `2` incomplete; `1` failure. |
| Startup/config failure sanitization | **PASS** | `writeSafeStartupFailure()` prints only fixed stage and safe error code. |

Relevant limitations found in static review:

1. **Inactive Page still reports `verified` (exit 0).** `status` is computed as `pageFound && categoriesVerified`; `page.is_active` is printed but does not gate success.
2. **Duplicate target Page rows are hidden.** The Page query uses `LIMIT 1` and returns only the first row; uniqueness/count of matching external Page ID is not checked.
3. **Internal Page UUID is not selected.** The query returns `external_page_id`, `name`, `is_active` only; expected UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697` is not compared.
4. **Categories empty causes exit 2 (incomplete)** even though Categories is unrelated to ingestion (`SyncService`/repositories do not read Categories). A verified result still requires Categories non-empty.
5. **`env.ts` loads dotenv without `quiet: true`.** Depending on dotenv's informational output, a dotenv notice may appear before the JSON line; parse the final JSON line rather than assuming single-line stdout.
6. **No database identity/schema/version/user/privileges checks, no catalog checks, no data-integrity checks, no Sync Log/checkpoint checks** — see Section 4.

## 4. Missing Verification

Using the Phase 5.2.1 schema report as the reference expectation (not proof of current state), the current verifier does and does not check:

| Requirement | Existing verifier coverage | Status |
|---|---|---|
| Database identity (`current_database()`) | Not queried | **MISSING** |
| Schema (`current_schema()` / expected `public`) | Not queried; tables are qualified `public.*` only | **MISSING** |
| Current database user (`current_user`) | Not queried | **MISSING** |
| PostgreSQL version | Not queried | **MISSING** |
| Target Page existence | Queried via external ID, `LIMIT 1`; `found` boolean reported | **PARTIAL** |
| Target Page active status | Selected/reported as `isActive`, but does not affect verified status/exit code | **PARTIAL — not gating** |
| Target Page uniqueness | `LIMIT 1` hides extra rows | **MISSING** |
| Expected internal Page UUID | Column `id` not selected or compared to `57f2fec7-83f3-41e4-ba6a-a59e02abe697`; UUID format not checked by verifier (ingestion's `pageRepository.ts` does validate active/UUID at run time) | **MISSING** |
| Required tables | Only `facebook_pages` and `categories` are implicitly checked by SELECT; `posts`, `post_analysis`, `sync_logs` existence not checked | **MISSING** |
| Required columns | Not checked via `information_schema.columns` | **MISSING** |
| Column types/nullability/defaults | Not checked | **MISSING** |
| Unique constraints (e.g., `posts.facebook_post_id`, `post_analysis.post_id`, `sync_logs` PK) | Not checked | **MISSING** |
| Foreign keys (`posts.page_id → facebook_pages.id`, `post_analysis.post_id → posts.id ON DELETE CASCADE`, `sync_logs.page_id → facebook_pages.id`, `post_analysis.category_id → categories.id`) | Not checked | **MISSING** |
| Check constraints (`sync_logs.status`, non-negative counters/engagement, allowed analysis statuses) | Not checked | **MISSING** |
| Indexes / triggers | Not checked | **MISSING** |
| Required privileges (schema `public` USAGE; table `SELECT/INSERT/UPDATE` on `posts`, `sync_logs`; `SELECT` on `facebook_pages`; `EXECUTE` on UUID default function if used; `USAGE` on relevant types/sequences) | Not checked | **MISSING** |
| Data integrity (duplicate `facebook_post_id`, orphan rows, negative counters, invalid statuses, existing post/log counts) | Not checked | **MISSING** |
| Existing `running` or `partial` Sync Logs | Not checked | **MISSING** |
| Existing checkpoint directory/file/ownership | Not checked (verifier does not read checkpoint) | **MISSING** |
| Target Page expected active/UUID state alignment with ingestion `resolveFacebookPage()` | Verifier does not enforce the same conditions; ingestion does enforce active + UUID | **PARTIAL** |

The verifier therefore remains useful as a fast connection/config sanity check after fixing the database host issue, but a `verified` result is **not sufficient** for live ingestion readiness.

### Static requirements the database must satisfy (from source)

- `public.facebook_pages`: `id`, `external_page_id`, `is_active` (ingestion `pageRepository.ts`).
- `public.posts`: columns used by `postRepository.ts` — `page_id`, `facebook_post_id`, `message`, `created_time`, `post_type`, `permalink_url`, `media_url`, `like_count`, `share_count`, `comment_count`, `synced_at`, `updated_at`; conflict target `facebook_post_id`; update matches `facebook_post_id` + `page_id`.
- `public.post_analysis`: must exist and preserve FK relationship; ingestion must not write it.
- `public.sync_logs`: `id`, `page_id`, `status`, `fetched_count`, `inserted_count`, `updated_count`, `failed_count`, `error_message`, `started_at`, `completed_at` (indexes/constraints from Phase 5.2.1 should be re-verified live).
- No `posts.created_at` column is expected; ingestion SQL must not reference it.

## 5. Controlled Configuration Review (No Secret Values Read or Printed)

Reviewed only `server/src/sync/syncConfig.ts`, `server/src/config/env.ts`, and `server/.env.example`.

Code behavior for the requested controlled trial:

| Setting | Target value | Loader behavior | Confirmation status |
|---|---|---|---|
| `META_SYNC_PAGE_SIZE` | `1` | `boundedInteger` accepts integers 1–100; blank falls back to `50` | **Not confirmed in runtime environment** |
| `META_SYNC_MAX_PAGES` | `1` | Accepts 1–100; blank falls back to `5` | **Not confirmed in runtime environment** |
| `META_SYNC_RETRY_COUNT` | `0` | Accepts 0–5; blank falls back to `2` | **Not confirmed in runtime environment** |
| `META_GRAPH_API_VERSION` | `v27.0` | Only regex-validated as `vN.N`; not pinned to `v27.0` by ingestion config | **Not confirmed in runtime environment** |
| `TRACKED_FACEBOOK_PAGE_ID` | `472557406152242` | Must equal hardcoded target Page ID exactly | **Not confirmed in runtime environment** |
| `META_SYNC_CHECKPOINT_PATH` | absolute private directory | Required; `isAbsolute()` enforced; CheckpointStore additionally rejects root/traversal/symlink | **Not confirmed in runtime environment** |
| `META_PAGE_ACCESS_TOKEN` | present server-side | Required non-blank, no whitespace; `VITE_META_PAGE_ACCESS_TOKEN` must be absent/blank | **Presence not inspected** |

Important configuration facts:

- `server/.env.example` documents the controlled variables with blank values and comments that defaults are broader (`50`, `5`, `2`). The actual ignored `server/.env` must be edited/confirmed by the operator.
- `env.ts` loads `server/.env` via dotenv (no override of existing process environment) when the server config/pool modules load; `loadSyncConfig()` reads `process.env` by default. Therefore values may come from `server/.env` or the launching process environment — both must be checked.
- `env.ts` defaults `PGHOST` to `localhost` when absent, but does not validate that a provided value is resolvable or loopback-only. Per Phase 5.4.6, the effective value was non-loopback and produced `ENOTFOUND`. The operator should verify/correct `PGHOST` in the actual source that supplies it (server `.env` or launch environment), keeping the port only in `PGPORT`.
- The verifier's `trackedFacebookPageId` comes from `env.ts` (`TRACKED_FACEBOOK_PAGE_ID`), not from `syncConfig.ts`; both enforce the same target ID in their own loaders.

## 6. Safe Operator Instructions (Do Not Execute Until Authorized)

These steps are for the operator after separate authorization. None were performed in this phase.

### Step A — Correct and confirm non-secret database host configuration privately

1. Without printing credentials or the full environment, inspect the effective `PGHOST` source (`server/.env` or launching process environment). Confirm it is a resolvable loopback host (`localhost`, `127.0.0.1`, or `::1`) and that no port is embedded in `PGHOST`.
2. If it is not, correct that value in the actual source without displaying secrets. Do not use `npm run server:sync-postgres` as a connectivity test.
3. Confirm `PGPORT`/`PGDATABASE` are intended values (`5432`, `social_analytics`) via the operator's private configuration interface; do not paste credential lines into reports or chat.

### Step B — Confirm controlled settings with boolean-only output

The operator may run the following read-only local check (it reads `server/.env` only in the operator's own terminal, prints only booleans, does not connect to PostgreSQL or Meta, and does not expose values):

```powershell
node --input-type=module -e "import fs from 'node:fs'; import path from 'node:path'; import { parse } from 'dotenv'; const p='server/.env'; const file=fs.existsSync(p)?parse(fs.readFileSync(p)):{}; const x={...file,...process.env}; const out={trackedPageMatches:x.TRACKED_FACEBOOK_PAGE_ID?.trim()==='472557406152242', graphVersionIsV27:x.META_GRAPH_API_VERSION?.trim()==='v27.0', pageSizeIs1:x.META_SYNC_PAGE_SIZE?.trim()==='1', maxPagesIs1:x.META_SYNC_MAX_PAGES?.trim()==='1', retryCountIs0:x.META_SYNC_RETRY_COUNT?.trim()==='0', checkpointPathPresent:!!x.META_SYNC_CHECKPOINT_PATH?.trim(), checkpointPathAbsolute:!!x.META_SYNC_CHECKPOINT_PATH?.trim()&&path.isAbsolute(x.META_SYNC_CHECKPOINT_PATH.trim()), tokenPresent:!!x.META_PAGE_ACCESS_TOKEN?.trim(), viteTokenAbsent:!x.VITE_META_PAGE_ACCESS_TOKEN?.trim()}; console.log(JSON.stringify(out));"
```

Expected: all booleans `true`. If any is `false`, stop and fix the setting privately before requesting live verification. Do not print the underlying values.

### Step C — Inspect checkpoint directory state read-only (do not run `CheckpointStore.read()`)

`CheckpointStore.read()` can **quarantine (rename)** a corrupt or symlink checkpoint file, which is a filesystem modification. For pre-live verification, use plain read-only file inspection instead.

1. Privately identify the configured `META_SYNC_CHECKPOINT_PATH` directory (do not publish the path).
2. Read-only list the directory contents, including hidden files, e.g. (substitute the private path locally):

   ```powershell
   Get-ChildItem -Force -LiteralPath "<PRIVATE_CHECKPOINT_DIR>"
   ```

3. Confirm:
   - directory exists, is a real directory (not a symlink/reparse point), and is only accessible to the operator/service account;
   - whether `.facebook-sync-checkpoint.json` exists;
   - whether stray `.facebook-sync-checkpoint.*.tmp` or `.facebook-sync-checkpoint.corrupt.*.json` quarantine files exist (evidence of prior failed/corrupt writes);
   - whether the directory is empty for a clean first controlled run.
4. If `.facebook-sync-checkpoint.json` exists, inspect only its non-sensitive metadata without modifying it:

   ```powershell
   $c = Get-Content -Raw -LiteralPath "<PRIVATE_CHECKPOINT_DIR>\.facebook-sync-checkpoint.json" | ConvertFrom-Json
   [pscustomobject]@{
     formatVersion = $c.formatVersion
     pageId = $c.pageId
     graphApiVersion = $c.graphApiVersion
     syncRunId = $c.syncRunId
     pageOrdinal = $c.pageOrdinal
     updatedAt = $c.updatedAt
     continuationUrlPresent = [bool]$c.continuationUrl
     unexpectedFields = (@($c.PSObject.Properties.Name | Where-Object { $_ -notin @('formatVersion','pageId','graphApiVersion','syncRunId','pageOrdinal','continuationUrl','updatedAt') }) -join ',')
   } | ConvertTo-Json -Compress
   ```

   Do not print or copy the continuation URL unless needed; the checkpoint should contain no credentials or Post payloads (validated by `CheckpointStore` when ingestion runs).

5. Expected state for a clean first controlled trial: **no checkpoint file** (and preferably an empty private directory). If a checkpoint exists, treat it as a pending continuation whose `syncRunId` must match an existing same-Page Sync Log with status `running` (resume) or `partial` (handoff). A checkpoint owned by a missing, terminal (`success`/`failed`), foreign-Page, mismatched-version, or mismatched-Page log will stop safely (`failed`) and preserve the checkpoint; operator must not delete/alter it until reviewed and a separate recovery decision is made.

### Step D — Inspect existing `running`/`partial` Sync Logs read-only (after authorization)

Use only a read-only transaction and SELECT statements. Exact example SQL (not executed in this phase):

```sql
BEGIN TRANSACTION READ ONLY;

SELECT id, page_id, status,
       fetched_count, inserted_count, updated_count, failed_count,
       started_at, completed_at,
       (error_message IS NOT NULL) AS has_error_message
FROM public.sync_logs
WHERE page_id = '57f2fec7-83f3-41e4-ba6a-a59e02abe697'
  AND status IN ('running', 'partial')
ORDER BY started_at DESC
LIMIT 20;

SELECT id, page_id, status
FROM public.sync_logs
WHERE id = '<SYNC_RUN_ID_FROM_CHECKPOINT>'
LIMIT 1; -- only if a checkpoint file exists

ROLLBACK;
```

Interpretation:

- No checkpoint and no `running`/`partial` logs = clean starting state.
- Existing `running` log + matching checkpoint = same-run resume path; confirm lock is not held and no other sync process is active.
- Existing `partial` log + matching checkpoint = next authorized ingestion will create a new `running` log, atomically rewrite the checkpoint owner, and continue from the saved continuation URL.
- `running` logs without a matching checkpoint are stale history; the service will create a new log. They do not block ingestion but should be noted for audit cleanliness.
- A checkpoint whose log is terminal/missing/foreign will cause the next run to fail safely before Meta access; do not manually edit/delete it without an approved recovery procedure.
- Do not query or update `sync_logs` outside read-only SELECTs during this pre-live check.

### Step E — Run the existing read-only verifier (after authorization)

Once Steps A–B are confirmed, the operator may run:

```text
npm run server:verify-db
```

- Exit `0` + JSON `status: "verified"` proves connection, `BEGIN TRANSACTION READ ONLY`, `SELECT 1`, target Page row found (first match), and Categories non-empty.
- Exit `2` (`incomplete`) means Page missing or Categories empty (see limitations).
- Exit `1` (`failed`) includes safe `stage` and `errorCode` only; stop and address the stage/error code privately. Do not paste secrets.
- Parse the JSON output line; a dotenv informational notice from `env.ts` may precede it.

### Step F — Supplement missing live checks with read-only SQL (after authorization)

Because the built-in verifier omits most readiness checks, the operator should run the following read-only catalog/data queries (through a private PostgreSQL client using the same server credentials, never printing credentials; **none executed in this phase**). Wrap all statements in `BEGIN TRANSACTION READ ONLY;` … `ROLLBACK;`.

1. **Identity, version, schema, user**

```sql
SELECT current_database() AS database,
       current_schema() AS schema,
       current_user AS db_user,
       version() AS server_version;
```

2. **Target Page exactness (no `LIMIT`)**

```sql
SELECT id, external_page_id, name, is_active
FROM public.facebook_pages
WHERE external_page_id = '472557406152242';
```

Expected: exactly one row, `id = '57f2fec7-83f3-41e4-ba6a-a59e02abe697'`, `is_active = true`. Also confirm no duplicate rows count > 1.

3. **Required tables/columns**

```sql
SELECT table_name, column_name, data_type, character_maximum_length,
       is_nullable, column_default
FROM information_schema.columns
WHERE table_schema = 'public'
  AND table_name IN ('facebook_pages', 'posts', 'post_analysis', 'sync_logs')
ORDER BY table_name, ordinal_position;
```

Compare against Section 4 and Phase 5.2.1; confirm `posts` has no `created_at` requirement in ingestion SQL.

4. **Constraints**

```sql
SELECT conrelid::regclass AS table_name,
       conname,
       contype,
       pg_get_constraintdef(oid) AS definition
FROM pg_constraint
WHERE connamespace = 'public'::regnamespace
  AND conrelid::regclass::text IN ('facebook_pages', 'posts', 'post_analysis', 'sync_logs', 'categories')
ORDER BY table_name::text, conname;
```

Verify required PK/UNIQUE/FK/CHECK constraints, including `post_analysis.post_id` UNIQUE + FK `ON DELETE CASCADE`, `sync_logs.status` allowed list, non-negative counter checks, and `posts.facebook_post_id` UNIQUE.

5. **Indexes and user-defined triggers**

```sql
SELECT tablename, indexname, indexdef
FROM pg_indexes
WHERE schemaname = 'public'
  AND tablename IN ('posts', 'post_analysis', 'sync_logs')
ORDER BY tablename, indexname;

SELECT c.relname AS table_name, t.tgname
FROM pg_trigger t
JOIN pg_class c ON c.oid = t.tgrelid
WHERE NOT t.tgisinternal
  AND c.relnamespace = 'public'::regnamespace
ORDER BY c.relname, t.tgname;
```

6. **Privileges (current user)**

```sql
SELECT has_schema_privilege(current_user, 'public', 'USAGE') AS public_schema_usage,
       has_table_privilege(current_user, 'public.facebook_pages', 'SELECT') AS page_select,
       has_table_privilege(current_user, 'public.posts', 'SELECT,INSERT,UPDATE') AS posts_read_write,
       has_table_privilege(current_user, 'public.sync_logs', 'SELECT,INSERT,UPDATE') AS sync_logs_read_write,
       has_function_privilege(current_user, 'pg_catalog.gen_random_uuid()', 'EXECUTE') AS uuid_function_execute;
```

Confirm required privileges without writing.

7. **Data-integrity counts (no Post content exposed)**

```sql
SELECT count(*) AS duplicate_facebook_post_ids
FROM (SELECT facebook_post_id FROM public.posts GROUP BY facebook_post_id HAVING count(*) > 1) d;

SELECT count(*) AS orphan_posts_page_fk
FROM public.posts p LEFT JOIN public.facebook_pages f ON f.id = p.page_id
WHERE f.id IS NULL;

SELECT count(*) AS orphan_analysis_post_fk
FROM public.post_analysis a LEFT JOIN public.posts p ON p.id = a.post_id
WHERE p.id IS NULL;

SELECT count(*) AS negative_post_engagement
FROM public.posts
WHERE like_count < 0 OR comment_count < 0 OR share_count < 0;

SELECT count(*) AS invalid_or_negative_sync_logs
FROM public.sync_logs
WHERE status NOT IN ('running','success','partial','failed')
   OR fetched_count < 0 OR inserted_count < 0 OR updated_count < 0 OR failed_count < 0;
```

Optionally count posts/sync_logs totals for situational awareness, without selecting message/content fields.

### Step G — Only after Steps A–F pass and separate live-test authorization is granted

A controlled ingestion test (`npm run server:sync-postgres`) may be run **only after**:

- PG connectivity and all catalog/privilege/integrity checks pass;
- controlled settings report all `true`;
- checkpoint/Sync Log state is clean or intentionally handled;
- a fresh explicit authorization for live ingestion is given.

With `limit=1`, `maxPages=1`, an expected outcome may be `partial` (exit `2`) if a continuation URL exists; that alone is not a data-integrity failure. Do not run ingestion in this phase.

## 7. Exact Commands That May Be Run After Authorization

Preparation/connection checks (read-only or local only):

```text
node --import tsx --test tests/phase-5-4-6-1-read-only-verifier.test.mjs
```

```text
npm run server:verify-db
```

The boolean-only configuration check in Step B and the checkpoint filesystem inspection in Step C (read-only PowerShell). The read-only SQL blocks in Step D/F run inside `BEGIN TRANSACTION READ ONLY; ... ROLLBACK;` only through an operator-controlled database client.

Not authorized in this phase and still requiring separate explicit approval:

```text
npm run server:sync-postgres
npm run server:probe-meta-readonly
```

Neither was executed. No Meta/Firebase/PostgreSQL call was made.

## 8. Recommended Next Phase

**Phase 5.4.8.3 (operator-authorized) — Live read-only PostgreSQL verification and controlled-config attestation.**

1. Operator privately corrects/confirms `PGHOST`.
2. Operator runs Step B boolean config check, Step C checkpoint inspection, and (after authorization) `npm run server:verify-db`.
3. Because the current verifier lacks most readiness checks, operator runs the read-only catalog/privilege/integrity SQL from Step F (or a separately authorized enhancement to `verify-db.ts` adds them with mocked tests before any live run).
4. Operator records only sanitized findings (booleans, counts, fixed-safe codes; never credentials, host/connection strings, or Post content).
5. On pass, request explicit live-test authorization for one controlled `npm run server:sync-postgres` run with `PAGE_SIZE=1`, `MAX_PAGES=1`, `RETRY_COUNT=0`, `v27.0`.

Optional future code-change phase (not performed here): extend `verify-db.ts` to check active + UUID + uniqueness of Page, database/schema/user/version, required tables/columns/constraints/indexes, privileges, existing running/partial logs counts, and to gate `verified` on active Page and ingestion-relevant checks rather than Categories; add corresponding mocked tests.

## 9. Safety Confirmation

- No PostgreSQL connection, query, verifier execution, migration, seed, or schema change occurred.
- `npm run server:verify-db` was **not** executed.
- `npm run server:sync-postgres` was **not** executed.
- No Meta Graph API, Firebase, or Firestore call was made.
- `server/.env` was **not** read or printed; no credential, token, host, or actual environment value was inspected or disclosed.
- No actual checkpoint files were read, created, modified, renamed, or deleted.
- No source code, configuration, dependency, test, schema, or ingestion implementation was modified.
- Only the mocked read-only verifier test file was run: 7 passed, 0 failed.
- The only file created by this phase is `Report/PHASE_5_4_8_2_POSTGRESQL_READINESS_VERIFICATION.md`.

**Stop condition met. Await explicit operator authorization before running the verifier or any live database/ingestion operation.**
