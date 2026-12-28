# Phase 5.6.1 — PostgreSQL Integration Test Readiness Audit

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Readiness audit for PostgreSQL integration testing with a database isolated from production/development data.  
**Overall status:** **NOT READY**

**Blocking reason:** No isolated PostgreSQL test database exists. A read-only catalog query found only `postgres` and `social_analytics`. Because the task requires an isolated test database and prohibits creating one during this audit, integration tests must not be run until a separately authorized test database setup phase is completed.

---

## 1. Database Configuration (A)

### Effective Server Configuration

Inspected `server/.env`, `server/src/config/env.ts`, `server/src/db/pool.ts`, and the current process environment without displaying secrets.

| Setting | Value / Status | Notes |
|---|---|---|
| `NODE_ENV` (server/.env) | `development` | Allowed values are `development`, `test`, `production`; not used to select a database or env file |
| `PGHOST` | `localhost` | Same in `server/.env`; no process-environment override present |
| `PGPORT` | `5432` | Same in `server/.env`; no process-environment override present |
| `PGDATABASE` | `social_analytics` | Same in `server/.env`; no process-environment override present |
| `PGSCHEMA` | **Not defined / unsupported** | Not present in `server/.env` or process environment; `env.ts` does not read `PGSCHEMA`; SQL targets `public` schema explicitly |
| `PGSSLMODE` | `disable` | Pool maps `disable` to `ssl: false`; other accepted values use `{ rejectUnauthorized: true }` |
| `PGUSER` | Configured, non-blank | Value not displayed |
| `PGPASSWORD` | Configured, non-blank | Value intentionally not displayed or recorded |
| `current_schema()` | `public` | Verified through read-only query |
| `search_path` | `"$user", public` | Verified through read-only query |
| PostgreSQL server | PostgreSQL `16.16` (Debian) | Read-only identity query |

### Environment Loading Behavior

- `server/src/config/env.ts` unconditionally calls `dotenv.config({ path: resolve(currentDir, '../../.env') })`, which resolves to `server/.env`.
- It does not load `.env.test`, `.env.production`, or a root `.env`.
- `dotenv` does not override variables already present in the process environment; therefore process env values could override `server/.env`, but no test-specific loader or guard exists.
- `NODE_ENV` is validated as one of `development`, `test`, or `production`, but is not otherwise used in the inspected database configuration.
- `PGDATABASE` defaults to `social_analytics` when absent.
- `PGHOST` defaults to `localhost` when absent; `PGPORT` defaults to `5432`.
- `PGUSER` and `PGPASSWORD` are required; missing values fail configuration loading.

### Connection Pool Configuration

`server/src/db/pool.ts` constructs the shared `pg.Pool` with:

| Option | Value |
|---|---|
| Host / port / database / user / password | From `env.pg` as listed above |
| SSL | `false` for `PGSSLMODE=disable`; otherwise `{ rejectUnauthorized: true }` |
| `max` | `10` |
| `connectionTimeoutMillis` | `5_000` |
| `idleTimeoutMillis` | `30_000` |
| `application_name` | `social-media-analytics-api` |

No test-specific pool, database-name allowlist, production-host denylist, or test-mode database guard exists.

---

## 2. Existing Test Databases (B)

A dedicated read-only PostgreSQL client was used with:

- Session transaction: `BEGIN TRANSACTION READ ONLY`
- Verification: `current_setting('transaction_read_only') = on`
- Statement type: `SELECT` from `pg_database` only
- Completion: `ROLLBACK`
- No writes or DDL were executed.

### Read-Only Catalog Result

Non-template databases found:

| Database | Template | Allows connections | Assessment |
|---|---|---|---|
| `postgres` | false | true | PostgreSQL default maintenance database; not an isolated application test database |
| `social_analytics` | false | true | Production/development application database currently configured by the server; **not** a test database |

**No isolated test database exists** (no `social_analytics_test`, `*_test`, or other dedicated test database was present).

`social_analytics` is the only application database and is the live database used by the application and prior authorized ingestion phases. It contains real ingested application data from prior controlled phases and must not be used for integration-test writes.

---

## 3. Production Isolation Findings (C)

| Check | Finding | Status |
|---|---|---|
| Is `social_analytics` the active application database? | Yes. It is the configured `PGDATABASE`, the `env.ts` default, and the database verified by prior read-only phases and the live verifier. | **NOT ISOLATED** |
| Does it contain production/development data? | Yes. Prior phases confirmed active application schema/Page data and controlled ingestion results in `social_analytics`. It is not a disposable test database. | **NOT ISOLATED** |
| Can test configuration connect to `social_analytics`? | Yes. With the current configuration and no explicit process override, any code path importing `server/src/config/env.ts` / `server/src/db/pool.ts` connects to `social_analytics`. `NODE_ENV=test` alone does not change the database or file loading. | **HIGH RISK** |
| Is there a guard preventing tests from running against the wrong database? | No guard in `env.ts`, `pool.ts`, `PostRepository`, or `SyncService`. The only read-only enforcement is in the standalone verifier transaction (`BEGIN TRANSACTION READ ONLY`), which is not an integration-test isolation safeguard and intentionally expects `social_analytics`. | **MISSING** |
| Are `.env.test` / `.env.production` used? | Neither exists at project root or under `server/` (`server/.env.test`, `server/.env.production` missing). Only `server/.env` is loaded by the server. Root `.env` is also absent. | **MISSING TEST ENV** |
| Is `PGSCHEMA` isolation available? | No. `PGSCHEMA` is not read by configuration; SQL and verifier checks hardcode `public`. Schema-only separation is not supported. | **NOT SUPPORTED** |
| Are there separate test credentials/host/port? | No separate test configuration was found. The current config uses the same local PostgreSQL instance and `social_analytics` database. | **MISSING** |
| Does the read-only verifier help as a test guard? | It can verify schema and read-only state, but it expects `EXPECTED_DATABASE = 'social_analytics'` and production target-Page data/identity. It is not a reusable isolated-test readiness check. | **INSUFFICIENT FOR TEST ISOLATION** |

**Conclusion:** If a PostgreSQL integration test were added now and executed with the current server environment, it could write directly to `social_analytics`. This violates the isolated-test requirement.

---

## 4. Test Infrastructure (D)

### Package Scripts and Driver

Inspect root `package.json`:

- No `test` script exists.
- Existing scripts include `dev`, `build`, `preview`, `clean`, `lint`, `sync:facebook`, `server:dev`, `server:start`, `server:sync-postgres`, token/probe scripts, `server:verify-db`, and `server:typecheck`.
- Tests are invoked manually with Node's built-in runner, e.g. `node --test <files>` or `node --import tsx --test <files>`.
- PostgreSQL driver: `pg` with installed version `8.23.1` (and `@types/pg` 8.23.1).
- No PostgreSQL test migration, seed, fixture bootstrap, or teardown script exists in the repository.
- No Docker Compose/test-container configuration was found in the project.

### Existing Test Files and Database Use

All inspected test files are mock-based and do not connect to PostgreSQL:

- `tests/phase-5-3-1-ingestion-foundation.test.mjs` — mapper/config unit tests.
- `tests/phase-5-3-2-meta-graph-client.test.mjs` — mocked fetch tests.
- `tests/phase-5-3-3-post-repository.test.mjs` — in-memory mock pool/client tests.
- `tests/phase-5-3-4-sync-log-repository.test.mjs` — mocked SQL client tests.
- `tests/phase-5-3-5-checkpoint-store.test.mjs` — temporary OS directory tests; `t.after` removes temp dirs.
- `tests/phase-5-3-6-sync-service.test.mjs` — injected fake pool/client/checkpoint collaborators.
- `tests/phase-5-3-7-ingestion-integration.test.mjs` — in-memory mock database, mocked Meta `fetchImpl`, temporary checkpoint directory under `os.tmpdir()` with cleanup in `t.after`; no real PostgreSQL/network access.
- `tests/phase-5-3-8-security-remediation.test.mjs` — mocked HTTP/security tests.
- `tests/phase-5-4-*` — operator CLI/probe/read-only verifier mock tests; verifier tests inject mock pools/clients and never connect to PostgreSQL.

No test imports `pg` or the production pool module. The `phase-5-3-7` “integration” test tests service orchestration and SQL shape against a fake database, not real PostgreSQL semantics.

### Test Helper / Teardown Pattern

- Helpers are local to each test file (e.g. `makePool`, `makeHarness`, `createDatabase`), not a shared PostgreSQL test harness.
- Mock clients implement `query`, `connect`, `release`, and sometimes `end`; rollback state is simulated in-memory.
- Temporary checkpoint tests create directories via `fs.mkdtemp` and clean them in `t.after`.
- There is no real-DB setup/teardown, connection cleanup policy, database-name assertion, or isolation fixture for integration tests.

---

## 5. Risks

| Risk | Severity | Details |
|---|---|---|
| Accidental writes to production/development database | **Critical** | Current default/configured target is `social_analytics`; no test guard prevents writes. |
| Absence of isolated test database | **Critical / Blocking** | Only `postgres` and `social_analytics` exist. |
| Test-only environment file absent | **High** | `.env.test` / `.env.production` absent; `env.ts` always loads `server/.env`. |
| `NODE_ENV=test` gives false sense of safety | **High** | `NODE_ENV` is not connected to database selection or safety checks. |
| `PGSCHEMA` assumption | **Medium** | Not supported; SQL hardcodes `public`, so schema-only separation cannot currently be used as an isolation mechanism. |
| Lack of live PostgreSQL coverage | **High for integration confidence** | Mocks verify SQL shape and simulated behavior but cannot prove real constraint, `IS DISTINCT FROM`, `COALESCE`, `ON CONFLICT`, FK, transaction rollback, or counter-rollback semantics. |
| Future test parallelization/cleanup mistakes | **Medium** | No shared lifecycle helper to guarantee fixture cleanup, serialized access, or identity verification before writes. |
| Verifier not reusable for test DB gating | **Medium** | `verify-db.ts` hardcodes `EXPECTED_DATABASE = 'social_analytics'` and production target identity/data checks. |
| Production credentials could be reused by tests | **High** | No separate test database or test role exists; current server credentials are configured for the live database. |

---

## 6. Recommended Safe Test Setup (Future Authorized Phase Only)

Do **not** execute these steps in Phase 5.6.1. They are recommendations for a later phase with explicit authorization to create/configure a test database.

1. **Provision an isolated test database**
   - Prefer a separate PostgreSQL instance/container or a dedicated database such as `social_analytics_test` with separate test-only credentials/role.
   - Use a distinct loopback host/port or Docker network if feasible to make accidental production connection unlikely.
   - Explicitly authorize creation/migration/seed operations before running them.

2. **Build the test schema from authoritative definitions**
   - Recreate the required `public` schema (`facebook_pages`, `posts`, `post_analysis`, `sync_logs`, `categories`) with matching constraints, indexes, defaults, and foreign keys, especially `posts_facebook_post_id_key`, non-negative count checks, status checks, UUID defaults, and `post_analysis` FK behavior.
   - Verify the test database with a separate identity/schema verifier or a parameterized verifier that does not require production Page IDs/data.

3. **Add fail-closed test configuration**
   - Use an explicit test config source (e.g. dedicated ignored `.env.test` or test launcher process environment) that does not load production credentials.
   - Add code-level guards before creating a pool: require `NODE_ENV=test`, require `PGDATABASE` to match an explicit test allowlist (e.g. exactly `social_analytics_test`), reject `social_analytics`, and reject unexpected non-test hosts.
   - Fail closed before connecting if the guard is not satisfied.
   - Add explicit `test:integration` script(s) separate from unit tests; ensure they cannot run with the default server environment accidentally.

4. **Add a real-DB test harness**
   - At startup, connect to the test DB, assert `current_database()` equals the allowlisted test database, and assert the expected schema exists.
   - Seed minimal synthetic fixture data only in the test DB (synthetic Page/external ID and Post IDs; never production fixtures).
   - Clean up fixtures/rows in `finally`/`after` hooks, roll back/close every test client, and serialize tests or use unique fixture IDs to avoid interference.
   - Ensure `post_analysis` fixture rows are checked for non-modification where required.

5. **Keep Meta and production operations out of integration tests**
   - Use mocked Meta/Graph responses or call repository/service methods directly.
   - Never invoke `server:sync-postgres`, real Meta Graph API, token acquisition/exchange, Firestore, or production checkpoint paths.

6. **Document and review before first execution**
   - Confirm the test DB is visibly named as test/non-production, has no production data, and credentials have no access to `social_analytics` where practical.
   - Obtain explicit authorization before the first real-DB write test run.

---

## 7. Detailed PostgreSQL Integration Test Plan (E)

All tests below are for an **isolated test database only**. Every test must first assert it is connected to the allowlisted test database and must never touch `social_analytics` or production data. Use synthetic fixture IDs and cleanup in `finally`/`after` hooks. No Meta API or Sync CLI calls are needed; use a real PostgreSQL pool/client against the isolated DB and mocked service dependencies as appropriate.

### Shared Setup Per Test Suite

- Confirm test DB identity (`current_database()`) and schema (`public`) before any write.
- Create a minimal synthetic Page row and required fixture IDs in the test DB; track inserted fixture rows for cleanup.
- Use a unique `facebook_post_id` prefix per test/test-run.
- Use `PostRepository` and `SyncLogRepository` directly or inject them into `SyncService` with mocked Graph/Page dependencies.
- Restore/delete only test-DB fixture rows in teardown; close all clients/pools even on failure.
- Record initial row counts/timestamps for invariants.

### Test 1 — INSERT New Post

- **Setup:** Empty Post fixture state in test DB; runTimestamp constant.
- **Action:** Call `PostRepository.persistPosts` with one valid new Post input.
- **Assertions:**
  - Result `insertedCount = 1`, `updatedCount = 0`, `unchangedCount = 0`, `failedCount = 0`.
  - Exactly one row exists with the test `facebook_post_id`.
  - `synced_at` and `updated_at` both equal run timestamp.
  - Valid fields stored; absent optional fields are SQL `NULL` (not empty string, zero, or fake URL).
  - Internal Post UUID generated; Page FK satisfied.
  - Repeated replay of same input produces no duplicate and no reinsert (conflict path).
  - No `post_analysis` row created or modified.

### Test 2 — UPDATE Changed Post

- **Setup:** Seed one test Post with original message, URLs, counts, timestamps, and a linked `post_analysis` fixture row if testing cascade safety.
- **Action:** Persist same `facebook_post_id`/`page_id` with changed admissible fields and a later run timestamp.
- **Assertions:**
  - Result `updatedCount = 1`, `insertedCount = 0`, `unchangedCount = 0`.
  - Only allowed source fields change (`message`, `created_time`, `post_type`, `permalink_url`, `media_url`, `like_count`, `share_count`, `comment_count`).
  - `id`, `page_id`, `facebook_post_id` remain unchanged.
  - `synced_at` and `updated_at` both equal the later run timestamp.
  - Existing `post_analysis` row is untouched (same fields/count/values).
  - Row count unchanged; no duplicate inserted.

### Test 3 — No-op Update

- **Setup:** Seed a Post with all values and fixed old `synced_at`/`updated_at`.
- **Action:** Persist identical effective source values (including optional NULLs matching stored values) with a new run timestamp.
- **Assertions:**
  - Result `updatedCount = 0`, `insertedCount = 0`, `unchangedCount = 1`.
  - Stored row values unchanged.
  - Both `synced_at` and `updated_at` remain exactly the old timestamps (no UPDATE occurred).
  - No duplicate row created.

### Test 4 — NULL Preservation

- **Setup:** Seed a Post with non-NULL `message`, `post_type`, URLs, and engagement counts.
- **Action:** Persist same ID with incoming `NULL`/blank/invalid values for optional fields (`message`, `post_type`, invalid URLs, invalid/out-of-range counts), and separately test insertion with missing optional fields.
- **Assertions:**
  - Existing update: stored non-NULL optional values are preserved via real PostgreSQL `COALESCE` behavior; result is unchanged/no-op unless another valid field changed.
  - Timestamps remain unchanged for no-op null-only input.
  - New insert: missing/invalid optional fields become actual SQL `NULL`; no fake URL/empty string/zero synthesis.
  - URL defense-in-depth: malformed, non-HTTPS, userinfo, and credential-query URLs normalize to `NULL` and do not clear existing stored URLs.

### Test 5 — Page Integrity Error

- **Setup:** Seed a Post owned by synthetic Page A (and optional `post_analysis` fixture); prepare input with same `facebook_post_id` but synthetic Page B. Include an additional valid new Post row in the same batch to verify atomicity.
- **Action:** Call `PostRepository.persistPosts` (or service path with mocked collaborators) using that batch.
- **Assertions:**
  - Operation rejects with `PAGE_INTEGRITY_ERROR` (or service reports corresponding failed outcome/safe error code).
  - Entire batch transaction rolls back: the additional new Post row is absent.
  - Original Page A Post still has `page_id = A`, same message/fields/timestamps/UUID, and is not reassigned to B.
  - `post_analysis` fixture untouched.
  - No partial insert/update remains.

### Test 6 — Transaction Rollback

- **Setup:** Seed baseline rows/counts in isolated test DB; use a transactional test path that intentionally causes a SQL failure (for example, a batch containing a valid Post plus an input that triggers a real constraint/FK failure, or an injected failure after the first statement inside a caller-owned transaction).
- **Action:** Execute the failing persistence/transaction path; capture safe error outcome.
- **Assertions:**
  - Real PostgreSQL `BEGIN`/`ROLLBACK` occurred; no `COMMIT` of partial work.
  - Zero rows from the failed unit of work persisted.
  - Pre-existing rows remain unchanged.
  - Failed/rolled-back rows are reported as failed, not inserted/updated.
  - Client cleanup succeeds; if testing service-level rollback failure handling, batch client is destroyed rather than reused in uncertain state.
  - Advisory locks (if service path is used) are released and no `running` Sync Log is left committed from the failed transaction.

### Test 7 — Sync Log Counter Rollback

- **Setup:** Seed a running Sync Log in the test DB at counters 0 and synthetic Page fixtures. Use `SyncService` with real test-DB pool/repositories but mocked Page/Graph dependencies (no Meta calls), or drive the equivalent repository/counter transaction through the same batch client. Prepare a controlled failure on the counter-increment step after Post persistence has executed, and separately a successful counter path.
- **Action:** Run one page flow where Post persistence succeeds but counter update fails; then inspect DB state. In a second case, allow counter update to succeed and commit.
- **Assertions (failure case):**
  - Post insert/update made in the same page transaction is rolled back — no new/changed Post from that page remains.
  - Sync Log counters remain at their pre-run values (no partial increment committed).
  - Sync Log is finalized safely according to service failure rules (e.g. `failed`/`partial` without exposing secrets), with no `running` row left behind.
  - `post_analysis` untouched.
  - Client transaction rolled back; cleanup/release verified.
- **Assertions (success case):**
  - Post rows and Sync Log counter increments commit atomically with real PostgreSQL.
  - `inserted_count`/`updated_count`/`failed_count` match actual persisted outcomes; `fetched_count` matches valid deduplicated rows per contract.
  - Timestamps and status are consistent; no duplicate rows.

### Test Data Hygiene and Teardown

- Assert test DB identity before every write-capable suite.
- Use only synthetic test fixtures, never copy production Posts/Pages/Sync Logs.
- Clean up test rows in `t.after`/`finally` using parameterized deletes only on the verified test database; rollback open transactions and end pools/clients even when assertions fail.
- Do not run integration tests in parallel against shared fixture IDs without serialization/unique isolation.
- Until a dedicated isolated test DB and fail-closed test configuration exist, continue running only mock/unit tests.

---

## 8. Safety Confirmation

- No PostgreSQL write occurred: no `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `ALTER`, `CREATE`, `DROP`, `COPY`, seed, or DDL.
- The only PostgreSQL statements executed in this phase were read-only catalog/metadata `SELECT` queries inside `BEGIN TRANSACTION READ ONLY`, verified `transaction_read_only = on`, followed by `ROLLBACK`.
- No database was created, dropped, or modified.
- No production data or schema was modified.
- No Meta Graph API call was made.
- No `npm run server:sync-postgres`, `sync:facebook`, or any Facebook Sync was run.
- No Token Acquisition or Token Exchange operation was performed.
- No Firestore access or write occurred.
- No production checkpoint was read, modified, renamed, deleted, or reset.
- `server/.env` and all source/config/test files were not modified.
- No Database Password, Token, App Secret, connection string, or credential value was displayed or recorded.
- Only this report was created: `Report/PHASE_5_6_1_POSTGRESQL_TEST_READINESS.md`.

**Stop condition met — Phase 5.6.1 complete with status NOT READY. No test database was created and no Phase 5.6.2 was started.**
