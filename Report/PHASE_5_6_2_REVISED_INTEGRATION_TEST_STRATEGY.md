# Phase 5.6.2 — Revised Integration Test Strategy Audit (READ-ONLY)

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Read-only audit of existing PostgreSQL-related tests, repository/transaction code, and the minimum practical integration-testing strategy for a small application with only 2 users.  
**Audit result:** **Strategy defined — READY to implement a minimal temporary-database verification gate; NOT YET ready to enable automatic scheduled sync without that gate and a read-only production preflight passing.**

## 1. Executive Summary

- The repository already has strong **mock-based** test coverage for ingestion mapping, SQL call shape, transaction sequencing, checkpoint handling, advisory-lock control flow, rollback control flow, secret sanitization, and operator CLI output.
- **No existing test imports `pg` or connects to a real PostgreSQL instance.** Repository "integration" tests execute against hand-written in-memory SQL simulators, not PostgreSQL 16.16.
- `PostRepository` and `SyncLogRepository` are covered through mocks only. `pageRepository.resolveFacebookPage` has **no direct test coverage** at all; SyncService tests inject a stub `resolvePage`.
- The highest-value untested risk is not business logic; it is whether the real SQL, schema constraints, transaction boundaries, counter updates, and session advisory locks behave correctly when executed by PostgreSQL.
- For a 2-user application, a permanent test server/database or a large test framework is unnecessary. The simplest safe strategy is:
  1. **Keep all existing mock-based tests as the default regression suite.**
  2. **Add one small, opt-in, disposable PostgreSQL smoke suite** that runs only on demand (before enabling scheduled sync and after write-path changes), using a temporary isolated database/container that is destroyed after the run.
  3. **Use production PostgreSQL for read-only verification/preflight only**, never for write tests.
- No permanent test database or permanent test server is required.

## 2. Existing Backend Test Coverage

### Inventory

All tests are under `tests/` (15 files, 191 top-level `test(...)` declarations; subtests add further assertions). None imports `pg`, creates a `pg.Pool`/`Client`, or connects to PostgreSQL.

| Test file | Top-level tests | Execution style | Relevance |
|---|---:|---|---|
| `phase-5-3-1-ingestion-foundation.test.mjs` | 17 | Pure unit tests | Post mapping, validation, NULL handling, URL hygiene, dedupe, sync config |
| `phase-5-3-2-meta-graph-client.test.mjs` | 11 | Mocked `fetch` | Graph paging/retry/security, no DB |
| `phase-5-3-3-post-repository.test.mjs` | 15 | **Mock pool/client** | `PostRepository` behavior and expected SQL fragments |
| `phase-5-3-4-sync-log-repository.test.mjs` | 9 | **Mock client** | `SyncLogRepository` guards, counters, status, sanitization |
| `phase-5-3-5-checkpoint-store.test.mjs` | 12 | Real temp filesystem | Checkpoint atomic write/quarantine/delete |
| `phase-5-3-6-sync-service.test.mjs` | 21 | Fake pool/clients/checkpoint | Sync orchestration, lock flow, transaction ownership, failure/rollback paths |
| `phase-5-3-7-ingestion-integration.test.mjs` | 22 | In-memory fake database + mocked Meta + temp filesystem | End-to-end ingestion orchestration and simulated SQL/transaction behavior |
| `phase-5-3-8-security-remediation.test.mjs` | 2 | Mocked `fetch` | Redirect security |
| `phase-5-4-2-operator-cli.test.mjs` | 8 | Injected fake service/output/pool closer | CLI summary, exit codes, pool shutdown |
| `phase-5-4-6-1-read-only-verifier.test.mjs` | 5 | Mock pool/client | Verifier transaction policy and result behavior |
| `phase-5-4-7-4-1-read-only-probe.test.mjs` | 10 | Mocked `fetch` + source checks | Meta read-only probe; no DB |
| `phase-5-4-8-3-enhanced-read-only-verifier.test.mjs` | 22 | Mock pool/client | Enhanced schema/data checks and safe failures |
| `phase-4-4-5-hardening.test.mjs`, `meta-token-exchange.test.mjs`, `meta-page-token-acquisition.test.mjs` | 6 / 19 / 12 | Mocked fetch/fs, no DB | Security and Meta token handling; outside ingestion write path |

### What Is Well Covered by Mocks

- **Post ingestion mapping:** required field validation, created-time validation, engagement integer bounds, invalid values to SQL NULL, URL validation/rejection, input dedupe, latest-valid-wins behavior.
- **PostRepository control flow:** insert/update/no-op/NULL-preservation semantics, batch size and `notAttemptedCount`, dedupe, cross-Page mismatch result, rollback calls on simulated failures, caller-owned transaction client behavior, no leakage of raw SQL errors.
- **SyncLogRepository control flow:** running log creation, counter increment and overflow guards, invalid status transition guards, completion facts, error sanitization/length bound, caller-provided client behavior, parameterized query checks.
- **SyncService orchestration:** advisory-lock acquire/already-running/unlock/uncertain-release handling, checkpoint ownership and transfer, per-page transaction client sharing, Post + Sync Log counter update in one transaction, failure counter updates, client discard on uncertain transaction state, final status classification.
- **Checkpoint handling:** real temporary filesystem behavior including corruption quarantine and atomic replacement.
- **Operator CLI:** secret-free output, exit codes, pool closure after success/failure.

### Repository Test Coverage Detail

| Repository | Direct tests | Real PostgreSQL execution | Notes |
|---|---|---|---|
| `postRepository.ts` | Yes — `phase-5-3-3`, plus service/integration tests | **No** | Mock asserts regex fragments such as `ON CONFLICT (facebook_post_id) DO NOTHING`, `IS DISTINCT FROM`, and caller-owned transaction behavior; mock re-implements SQL semantics manually. |
| `syncLogRepository.ts` | Yes — `phase-5-3-4`, plus service/integration tests | **No** | Mock manually simulates UPDATE guards, counters, status changes, and `now()`-like timestamp. |
| `pageRepository.ts` | **No direct tests** | **No** | No test references `resolveFacebookPage` or `pageRepository`; SyncService tests use an injected stub `resolvePage`, bypassing this module. |
| `checkpointStore.ts` (filesystem, not SQL) | Yes — `phase-5-3-5` | N/A | Real temp filesystem tests. |
| `server/src/sync/postMapper.ts` | Yes — `phase-5-3-1` | N/A | Pure logic. |

### Can Existing Tests Detect SQL and Transaction Problems?

**Partially, but not adequately for a production write path.**

They can detect:
- Application-level mistakes in call order, use of the wrong transaction client, omitted rollback/commit calls, double release, wrong result counters, and unsafe error output.
- Some expected SQL text patterns (for example, conflict handling and `IS DISTINCT FROM` presence) via regex/assertions inside mocks.

They **cannot** reliably detect:
- PostgreSQL syntax, operator, cast, parameter-type, or CTE errors.
- Missing or mismatched schema constraints/indexes (for example, missing unique constraint required by `ON CONFLICT (facebook_post_id)`).
- Real `COALESCE`, `IS DISTINCT FROM`, `ON CONFLICT`, `ANY($1::varchar[])`, `now()`, and integer/bigint overflow behavior.
- Foreign-key, CHECK, NOT NULL, trigger, or privilege failures.
- Real transaction atomicity between `PostRepository` writes and `SyncLogRepository.incrementCounters`, actual `ROLLBACK` restoration, or real behavior after a failed rollback.
- Real session-level advisory lock contention across two database sessions/pool connections.
- Pool/client eviction behavior when `client.release(error)` is used.

Because the mocks implement their own simplified SQL semantics, a test suite can pass while real SQL fails. Prior controlled live ingestion and read-only schema verification provide useful one-time evidence, but they are not repeatable automated integration coverage.

## 3. Critical Untested Behaviors

| Behavior | Current coverage | Risk before automatic scheduled sync | Real PostgreSQL test needed? |
|---|---|---|---|
| Execute `PostRepository` INSERT/UPDATE/CTE SQL on PostgreSQL 16.16 | Mock only | **High** — SQL/schema/constraint mismatch could fail all syncs | **Yes** |
| INSERT conflict path (`ON CONFLICT ... DO NOTHING`) with real unique constraint | Mock | **High** — depends on real unique index | **Yes** |
| Changed UPDATE, no-op update, timestamp preservation (`synced_at`/`updated_at`) | Mock | **High** — core idempotency contract | **Yes** |
| NULL preservation and normalization via real `COALESCE`/casts | Mock | **High** — could overwrite stored values or fail casts | **Yes** |
| Page integrity mismatch and whole-batch rollback with real DB | Mock | **High** — must not reassign or partially insert | **Yes** |
| Foreign-key integrity (`posts.page_id`, `sync_logs.page_id`, `post_analysis`) and schema constraints | Mock approximates some | **High** — real schema can reject or accept differently | **Yes** |
| Real transaction rollback on SQL/constraint failure and batch client state handling | Mock | **High** — partial writes or aborted transaction left in pool | **Yes** |
| Sync Log counter update atomic with Post writes; rollback on counter failure | Mock | **High** — incorrect counters or committed orphan writes | **Yes** |
| Sync Log SQL guards (`status = 'running'`, overflow bounds, `success` with `failed_count = 0`, `now()`) | Mock | **Medium–High** — silent guard mismatch | **Yes** |
| Session advisory lock across two concurrent DB sessions and unlock/release | Mock | **High** — overlapping scheduled runs are the main concurrency risk | **Yes** (two real clients) |
| `pageRepository.resolveFacebookPage` real query and error branches | **None** | **Medium** — ingestion fails before lock if query/result mapping is wrong | **Yes/unit+temp DB** |
| Connection pool release after exceptions and after `release(error)` | Mock call checks only | **Medium** — pool exhaustion/poisoned client in long-running scheduler | Partly real DB |
| Multi-batch failure under caller-owned transaction | Mock | **Medium** — only matters for >100 posts; atomicity risk if broken | **Yes** — included via rollback/transaction smoke |
| Checkpoint DB commit ordering and crash-window idempotency | Mock + temp fs | **Medium** — known replay window; idempotent writes are intended protection | Existing tests + live preflight; not main blocker |
| Scheduler process overlap / repeated invocation | SyncService mocks only | **High if scheduler added without real-lock check** | **Yes** — test two concurrent service runs or lock holders on temp DB |
| Production schema/privilege/Page readiness | Existing read-only verifier | **High if skipped** | Read-only production preflight (Approach C), not write test |

## 4. Comparison of the Three Approaches

### Approach A — Continue with Mock-Based Tests Only

**Benefits**
- Already comprehensive, fast, deterministic, and fully isolated from production data.
- Zero database setup, zero production write risk, no new infrastructure or packages.
- Covers most application logic, error sanitization, call ordering, and transaction ownership.

**Risks and limitations**
- Cannot prove real PostgreSQL SQL, schema constraints, transaction atomicity, rollback behavior, or advisory locks.
- Mocks duplicate SQL semantics and can drift from PostgreSQL behavior.
- Highest risk is silent failure at first real scheduled run (for example, constraint mismatch or a cast/SQL error).

**Cost:** Lowest ongoing cost; highest residual production risk for the write path.

### Approach B — Temporary Isolated PostgreSQL Database/Container Only When Necessary

**Benefits**
- Exercises real PostgreSQL 16 behavior with real constraints and transactions.
- No permanent test server or database is required; the resource is created for one run and removed afterward.
- A very small test file can cover the critical write-path risks without over-engineering.
- Safely supports rollback, constraint-failure, counter-failure, and two-session advisory-lock tests impossible to prove with mocks.

**Risks and limitations**
- Requires an explicit future authorization to create/destroy a temporary database/container.
- Must fail closed against production: dedicated test connection settings, database-name allowlist, reject `social_analytics`, and never reuse production credentials/config.
- No migration/DDL files exist in the repository, so the minimal test schema must be authored from the verified production schema and kept in sync; schema drift between test and production is possible.
- Adds modest setup effort and depends on local PostgreSQL/Docker availability depending on chosen disposable method.
- Cleanup must be guaranteed even when tests fail.

**Cost:** Moderate one-time setup; low ongoing cost if run on demand, not on every unit-test invocation.

### Approach C — Use Production PostgreSQL for Read-Only Verification Only

**Benefits**
- Validates the actual deployed schema, constraints, indexes, triggers, privileges, target Page, and data integrity state.
- Existing enhanced verifier already uses an explicit read-only transaction and safe output.
- Zero write-test risk if read-only enforcement works correctly.

**Risks and limitations**
- Cannot test INSERT/UPDATE/rollback/FK/counter transactions or advisory-lock contention without violating production safety.
- Read-only safety depends on both code guard and database role privileges; production credentials must remain protected.
- Touches real production data and must never be used as a test lab.
- Existing verifier is hardcoded for `social_analytics`/`public`/production Page state and is an operational verifier, not a repository test harness.

**Cost:** Low because tooling already exists; limited to readiness/health validation.

## 5. Recommended Minimal Strategy

**Use a small hybrid, with clear boundaries — no permanent test infrastructure:**

1. **Default regression suite = Approach A (existing mocks), preserved unchanged.**
   - Continue running all existing mock/unit/integration tests as the normal safety net.
   - Do not replace or rewrite them with database tests.

2. **Write-path gate = one small disposable PostgreSQL smoke suite (Approach B, on demand only).**
   - Use a temporary isolated PostgreSQL 16 database/container created solely for a test run and destroyed afterward; never keep it permanently.
   - Run it only:
     - once before enabling automatic scheduled sync;
     - after changes to repositories, SQL, transactions, lock handling, or database schema.
   - Keep it to one concise test file (plus minimal disposable setup/cleanup helper) covering only the critical behaviors mocks cannot prove:
     1. Insert new Post + replay conflict idempotency.
     2. Changed update + no-op update with timestamp preservation.
     3. NULL preservation / invalid optional values via real `COALESCE` and casts.
     4. Cross-Page integrity mismatch + whole-batch rollback.
     5. Real transaction rollback on SQL/constraint failure and Sync Log counter-update failure (Posts and counters rolled back together).
     6. Real two-session advisory-lock contention, `already_running`, unlock, and safe client release.
     7. `resolveFacebookPage` success/not-found/inactive/invalid-record against the temp schema (if a tiny injectable-query seam is added; otherwise cover via minimal dedicated test path).
   - Fail closed if the connection is not explicitly configured for the temporary test database (reject `social_analytics`, require test-only env/config outside `server/.env`).

3. **Production check = read-only preflight only (Approach C).**
   - Before enabling scheduled sync, run the existing read-only verifier against production to confirm deployed schema, required constraints/indexes, privileges, active target Page, and absence of unexpected running/partial logs or checkpoints.
   - Repeat after production schema changes or deployment incidents.
   - Never use production for write-path integration tests.

This is the simplest safe strategy for 2 users: no permanent test server/database, no heavy framework, existing tests preserved, real PostgreSQL exercised only where mocks cannot protect the production write path.

## 6. Risks and Limitations

| Risk / Limitation | Impact | Mitigation |
|---|---|---|
| Temporary test DB accidentally points at `social_analytics` | **Critical** — production data mutation | Dedicated test env outside `server/.env`; assert target database name; allowlist temporary test DB; reject production DB; use test-only credentials/role with no production access where possible; never call default SyncService/pool config from test runner. |
| Test schema drifts from production | Medium–High — tests pass against wrong constraints | Keep minimal DDL aligned with the verified schema; rerun production read-only verifier before release; update temp schema when production schema changes. |
| No DDL/migration files in repo | Setup effort / drift | Document minimal schema in test fixture; keep small and explicit; avoid scope creep. |
| Temporary DB/container cleanup failure | Leftover resource or orphaned data | Use disposable lifecycle with guaranteed teardown; use unique run-scoped name and remove even on failures; do not use permanent volumes. |
| Mocks remain primary coverage | Residual edge-case risk | Accept for 2-user app; add targeted mock tests for pure logic, reserve temp PG suite for real SQL/transaction/lock risk. |
| Known DB-commit-before-checkpoint crash window | Replay/idempotency reliance | Existing idempotency tests and real-PG no-op/conflict tests cover protection; keep documented limitation and avoid changing without evidence. |
| Advisory lock tests use direct sessions, not process scheduler | Scheduler behavior risk | Add a pre-enable two-session lock contention smoke test; verify scheduler runs one instance/invocation pattern and reuses the same lock mechanism. |
| Production preflight relies on read-only code/role | Read-only breach if buggy | Keep explicit `BEGIN TRANSACTION READ ONLY`, verify `transaction_read_only=on`, prefer read-only DB role, never send write SQL. |
| Temporary DB version mismatch | Behavior drift | Use PostgreSQL 16.x matching production major version 16.16. |
| Package installation forbidden in audit | No packages added | Future phase should use existing `pg` dependency; no test framework dependency is required (Node built-in test runner). |

## 7. Exact Next Steps for Phase 5.6.3

Phase 5.6.3 should implement only the minimal verification gate; no production writes, no Meta calls, no permanent test infrastructure, and no scheduler enablement yet.

1. **Confirm authorization and choose one disposable mechanism.**
   - Preferred: an ephemeral local PostgreSQL 16 container started only for the test run and removed with `--rm` (no permanent server/volume).
   - Fallback if Docker is unavailable: a uniquely named temporary database/role on the existing PostgreSQL instance, created only for the run, verified to be non-production, and dropped in a `finally` cleanup.
   - Use test-only connection configuration; do not read/use `server/.env` credentials in the test runner.

2. **Add minimal disposable schema bootstrap for the temp DB.**
   - Create only the tables/constraints needed for ingestion verification: `facebook_pages`, `posts`, `sync_logs`, plus `post_analysis` (at least enough to assert non-modification) and any required foreign keys/unique/check constraints matching the verified `public` schema.
   - Mirror PostgreSQL 16 semantics; no production data and no production Page IDs required (synthetic fixtures only).

3. **Add one opt-in real-PostgreSQL test file and tiny lifecycle helper.**
   - Example path: `tests/phase-5-6-3-temp-postgres-smoke.test.mjs`.
   - Gate execution behind an explicit environment flag/test database name; assert `current_database()` is the temporary test DB and fail closed otherwise.
   - Use a tiny seam if needed to test `pageRepository.resolveFacebookPage` against the temp DB (for example optional injected query function/client with production default unchanged); avoid broad refactoring.
   - Required cases:
     - insert + replay conflict (no duplicate);
     - changed update + no-op timestamps;
     - NULL preservation and invalid optional values;
     - cross-Page integrity error + rollback of new row;
     - real SQL/constraint failure rollback;
     - counter-update failure rolls back Post writes and counters; successful path commits both;
     - two sessions: advisory lock contention, release, unlock failure safe client discard;
     - `resolveFacebookPage` success/not-found/inactive/invalid-record.
   - Mock Meta Graph client or call repositories directly; no Meta API, no Firestore, no production checkpoint access.
   - Guarantee temp DB/container teardown in `finally`/runner cleanup even on failure.

4. **Keep existing mock suite intact.**
   - Verify all existing tests and typecheck/lint still pass; do not change existing test semantics.
   - Add only minimal npm script/documentation if useful (for example an opt-in command that requires the temporary DB env); no new packages.

5. **Run the temporary PostgreSQL suite and record a Phase 5.6.3 report.**
   - Record pass/fail, safe SQL/result summary only, and explicit confirmation that the temporary DB/container was removed.
   - If any real-PG failure appears, fix repository/schema handling in a separately authorized implementation step and rerun; do not work around failures in mocks.

6. **Perform the final production read-only preflight before enabling scheduled sync (separate explicit action).**
   - Run the existing enhanced read-only verifier only (no writes), confirming schema/constraints/indexes/privileges, active target Page, target Post consistency, and no unexpected running/partial Sync Logs or stale checkpoints.
   - Confirm scheduler invocation mechanism will use the same advisory-lock-protected `SyncService` path and does not bypass it.
   - Enable automatic scheduled sync only after both the temp-PG suite and read-only production preflight pass.

## 8. Audit Safety Confirmation

- This phase was **read-only**: source files and tests were inspected only.
- No PostgreSQL connection or query was made in Phase 5.6.2.
- No `INSERT`, `UPDATE`, `DELETE`, `TRUNCATE`, `CREATE`, `ALTER`, `DROP`, or other database mutation was executed.
- No test database/server was created.
- No Facebook sync CLI was executed.
- No Meta Graph API or Firestore access occurred.
- No secrets were read, printed, or recorded.
- No source code, configuration, schema, environment file, or existing tests were modified.
- Only this report was created.

**Audit complete. Recommended strategy: keep mocks as default; add one on-demand disposable PostgreSQL smoke gate; use production only for read-only preflight.**
