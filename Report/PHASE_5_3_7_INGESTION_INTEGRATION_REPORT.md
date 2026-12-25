# Phase 5.3.7 — PostgreSQL Ingestion Integration Verification Report

**Date:** 2026-12-21
**Scope:** Integration-readiness audit of Phase 5.3.1–5.3.6 ingestion implementation
**Target Page:** `472557406152242` (internal UUID from verified schema report: `57f2fec7-83f3-41e4-ba6a-a59e02abe697`)
**Overall readiness:** **NOT READY for a controlled live test** — two critical issues were discovered and require review before any real synchronization.

> **Prohibited operations confirmation:** No real Meta API request, Firebase/Firestore call, legacy Sync Script run, or real PostgreSQL connection/query/write was performed. No schema, index, trigger, Frontend, public route, scheduler, dependency, or credential change was made. No live synchronization was started or authorized. All tests used mocked collaborators, an in-memory transactional database mock, and isolated temporary checkpoint directories.

## 1. Files Inspected

Source files reviewed directly:

- `server/src/sync/syncConfig.ts`
- `server/src/sync/pageRepository.ts`
- `server/src/sync/postMapper.ts`
- `server/src/sync/postRepository.ts`
- `server/src/sync/syncLogRepository.ts`
- `server/src/sync/checkpointStore.ts`
- `server/src/sync/syncService.ts`
- `server/src/meta/graphClient.ts`
- `server/src/db/pool.ts` (contract context only)
- `server/src/config/env.ts`, `server/.env.example`, `.env.example` (variable names/validation only; no secret file read)

Existing tests reviewed and executed:

- `tests/phase-5-3-1-ingestion-foundation.test.mjs`
- `tests/phase-5-3-2-meta-graph-client.test.mjs`
- `tests/phase-5-3-3-post-repository.test.mjs`
- `tests/phase-5-3-4-sync-log-repository.test.mjs`
- `tests/phase-5-3-5-checkpoint-store.test.mjs`
- `tests/phase-5-3-6-sync-service.test.mjs`

Contract/schema references cross-checked:

- `Report/PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md`
- `Report/PHASE_5_2_2_FINAL_INGESTION_CONTRACT.md`
- `Report/PHASE_5_1_META_API_READINESS_AUDIT.md`

Created deliverables:

- `tests/phase-5-3-7-ingestion-integration.test.mjs`
- `PHASE_5_3_7_INGESTION_INTEGRATION_REPORT.md`

No production source file was modified.

## 2. Integration Architecture Verified

The verified end-to-end flow is:

1. `loadSyncConfig` loads server-side configuration, validates the tracked external Page ID, `vN.N` Graph version format, token presence/format (without echoing it), bounded page/retry settings, and absolute checkpoint directory path.
2. `resolveFacebookPage` is designed to resolve the external Page ID with a parameterized read-only `public.facebook_pages` query and verify active status and UUID format.
3. `SyncService` acquires a session-level `pg_try_advisory_lock(bigint)` on a reserved `PoolClient`. The key is a signed 64-bit value derived from SHA-256 of the namespaced external Page ID.
4. Checkpoint is read before any Meta request. A matching running Sync Log can be resumed; otherwise a new `running` Sync Log is created.
5. `MetaGraphClient.fetchPage()` validates the continuation URL (or constructs the initial endpoint), attaches the token only as a Bearer header, fetches one page, and returns validated, credential-free next continuation URL.
6. `mapMetaPosts` validates/normalizes DTOs and deduplicates by `facebook_post_id` (latest occurrence wins).
7. Per page, `SyncService` opens one transaction on a separate `PoolClient` and passes that exact client to `PostRepository.persistPosts()` and `SyncLogRepository.incrementCounters()`.
8. `PostRepository` performs `INSERT ... ON CONFLICT (facebook_post_id) DO NOTHING`, then `UPDATE ... FROM (VALUES ...)` with `p.page_id = i.page_id` and `IS DISTINCT FROM` no-op detection, then verifies unresolved rows are same-Page no-ops.
9. Sync Log counters are incremented from actual persistence results in the same transaction, then committed.
10. Only after commit does the service write an atomic checkpoint (temp file + flush + rename) for a validated next continuation.
11. The service stops at `maxPages` (`partial` with continuation), on failures, or on pagination completion.
12. On clean pagination completion it deletes the checkpoint with a run-ID guard, finalizes the Sync Log (`success`/`partial`/`failed`), and releases the advisory lock in `finally`. Uncertain lock acquisition/release destroys the reserved session instead of returning it to the pool.

The integration suite exercises the real `SyncConfig`, `MetaGraphClient`, `mapMetaPosts`, `PostRepository`, `SyncLogRepository`, `CheckpointStore`, and `SyncService` modules together. Only external boundaries are mocked: the Meta `fetch` function, the PoolClient/SQL engine (with transactions, snapshots, locks, and session destruction), and Page resolution (because `pageRepository.ts` statically imports the production Pool/env module).

## 3. End-to-End Integration Test Results

Test file: `tests/phase-5-3-7-ingestion-integration.test.mjs`

The in-memory transactional mock:

- Implements `BEGIN`/`COMMIT`/`ROLLBACK` with per-session snapshots and rejects nested `BEGIN`.
- Implements session advisory locks with owner-session tracking; `release(error)` destroys the session and its session locks rather than returning it to the idle pool.
- Emulates the exact SQL shapes emitted by `PostRepository` and `SyncLogRepository`, including `ON CONFLICT DO NOTHING`, Page-guarded updates, `IS DISTINCT FROM` no-op behavior, integer bounds, running-only transitions, and success-with-zero-failures guard.
- Rejects any SQL referencing `post_analysis`, `categories`, `facebook_pages`, `created_at`, or `DELETE`/`TRUNCATE`/`ALTER`/`DROP`/`CREATE`.

Phase 5.3.7 test results:

```text
node --experimental-strip-types --test tests/phase-5-3-7-ingestion-integration.test.mjs

# tests 28
# pass 26
# fail 0
# skipped 0
# todo 2
```

The two `todo` tests are explicit failing reproductions of the critical issues in Section 12 (run-ownership checkpoint defect and redirect-following defect). Node's `todo` status means these assertions currently fail against the source; they are not considered passing verification of those invariants.

Coverage includes:

- Full two-page workflow: config load → Page resolution → advisory lock → log create → mocked Meta page → map/dedupe → persist → same-transaction counters → commit → checkpoint write → next page fetch → finalize `success` → checkpoint deletion → lock release.
- Deduplication, insert/update/no-op classification, invalid-row counting, timestamp preservation, and counter accuracy.
- Cross-Page Post integrity conflict with rollback and unchanged foreign row.
- Counter-update transaction failure rolling back Post writes and counters together.
- Corrupt JSON, wrong-Page, and wrong-Graph-version checkpoints quarantined before Meta access.
- Matching running-log checkpoint resume and run-ID-guarded deletion.
- Foreign/stale-run checkpoint ownership failure reproduction (TODO).
- Maximum page limit leaving sanitized checkpoint without extra fetch.
- Checkpoint write failure after commit → `partial` with committed work retained.
- Checkpoint delete failure → `partial` with checkpoint retained.
- Crash-window replay: Posts unchanged, timestamps unchanged, inserted/updated counters not incremented, `fetched_count` repeated.
- Concurrent same-Page run blocked with `already_running`; later runs can acquire after release.
- Uncertain lock acquire/unlock destroying reserved session.
- Config and Page failures stopping before lock/log/Meta.
- Initial and post-commit Meta failures with sanitized error codes.
- Invalid continuation host rejected before any request to that host.
- Redirect-following failure reproduction (TODO).
- Operational output/public result/checkpoint secret and Post-message non-leakage.

## 4. Critical Invariants Verification Matrix

| Invariant | Result | Evidence / Notes |
|---|---|---|
| No duplicate `facebook_post_id` | PASS | Unique mock + `ON CONFLICT (facebook_post_id)`; duplicate DTOs deduped |
| No cross-Page Post reassignment | PASS | `p.page_id = i.page_id`, unresolved mismatch raises `PAGE_INTEGRITY_ERROR`, page transaction rolls back |
| No `post_analysis` modification | PASS | Mock rejects SQL; seeded analysis rows unchanged; no delete/reinsert |
| No accidental Page or Category modification | PASS | Mock rejects SQL; seeded Page/Category rows unchanged |
| No Post deletion or reinsert | PASS | Only INSERT-on-conflict and UPDATE; existing internal Post UUID preserved |
| Post writes + Sync Log counters use same client | PASS | Integration event trace confirms same batch session between `BEGIN`/`COMMIT` |
| Failed transaction rolls back both | PASS | Counter-update failure restored both Posts and Sync Log counters |
| Counters reflect actual committed outcomes | PASS | Inserted/updated derive from `RETURNING`; failed/rolled-back not counted as inserted/updated |
| No nested transaction commands | PASS | Mock throws on nested `BEGIN`; one `BEGIN`/`COMMIT` or `BEGIN`/`ROLLBACK` per page |
| Checkpoint written only after commit | PASS | Event order `commit` → `checkpoint-write`; no write on rollback/failed transaction |
| Corrupt checkpoint stops safely | PASS | Quarantined; zero Meta fetches; log finalized `failed` with `CHECKPOINT_CORRUPTED_QUARANTINED` |
| Checkpoint Page/Graph version validation | PASS | Wrong Page/version quarantined before Meta |
| Checkpoint belongs to correct run | **FAIL (Critical)** | New run adopts and later deletes checkpoint owned by a different/terminal run (Section 12.2) |
| Completed run deletes only its own checkpoint | **FAIL (Critical)** | Matching running-log checkpoint is deleted correctly, but foreign/stale checkpoint is also deleted by the new run |
| Commit-before-checkpoint replay idempotent | PASS | Post timestamps unchanged; inserted/updated counters not repeated; `fetched_count` repeats as documented |
| Concurrent same-Page runs blocked | PASS | Second run returns `already_running`, no log/Meta fetch |
| Lock tied to reserved PostgreSQL session | PASS | Acquire and unlock use same session; mock rejects wrong-session unlock |
| Lock released on every safe exit path | PASS | Success, Meta failure, transaction failure, corrupt checkpoint, checkpoint failure all release |
| Uncertain lock release destroys session | PASS | Throw and `released:false` both destroy session and clear locks |
| No Token in logs/errors/checkpoint/public objects | PASS | Console capture empty; result/log/checkpoint checks pass |
| No raw Meta response body in logs | PASS | Error summaries store safe codes only; no console output |
| No Post messages in operational logs | PASS | Console empty; result/log error fields contain no Post message |
| Continuation URLs validated before requests | PASS | Host/path/protocol/token mismatch rejected before request |
| HTTP redirects cannot bypass URL validation | **FAIL (Critical)** | `fetch` options omit `redirect: 'error'`; default fetch follows redirects (Section 12.1) |
| `success` only when pagination completes without failures | PASS | Service + DB guard require completed pagination and zero failed rows/count |
| `partial` for committed/incomplete or recoverable failure | PASS | Max pages, Meta post-commit failure, row failures, checkpoint failures |
| `failed` when cannot proceed and no Posts committed | PASS | Initial Meta failure, corrupt checkpoint, rolled-back/conflict pages |
| No invalid status transitions | PASS | Running-only updates; terminal statuses guarded by repository SQL and service facts |

## 5. Database Integrity and PostgreSQL Readiness Review

Source-only review against the verified schema in `PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md` (no database connection opened):

- **`posts` columns:** INSERT/UPDATE use `page_id`, `facebook_post_id`, `message`, `created_time`, `post_type`, `permalink_url`, `media_url`, `like_count`, `share_count`, `comment_count`, `synced_at`, `updated_at`. No `created_at` is referenced. Column names and nullability align with verified schema.
- **`sync_logs` columns:** INSERT uses `page_id`, `status='running'`; reads/updates use `id`, `page_id`, `status`, `fetched_count`, `inserted_count`, `updated_count`, `failed_count`, `error_message`, `started_at`, `completed_at`. Verified schema has no checkpoint/cursor column and code does not assume one.
- **Conflict key:** `ON CONFLICT (facebook_post_id)` matches verified unique constraint `posts_facebook_post_id_key`.
- **Field mappings:** Meta `id` → `facebook_post_id`; resolved internal UUID → `page_id`; message/media/permalink optional values → NULL/preserve via `COALESCE`; `created_time` normalized to timezone-aware ISO; engagement counts nullable non-negative integers; `post_type` application allowlist (`text/photo/video/reels/link/shared/unknown`).
- **Integer limits:** Mapper and repositories enforce safe integer `0..2,147,483,647`; Sync Log increment SQL guards cumulative overflow with `$6::bigint - $n::integer`.
- **Timestamp contract:** `created_time` from Meta normalized UTC; `synced_at` and `updated_at` set to same run timestamp only on insert or changed update; unchanged posts retain timestamps because update predicate excludes metadata fields and uses `IS DISTINCT FROM`.
- **Transaction ownership:** `SyncService` owns page transaction; repositories accept caller client and issue no `BEGIN`/`COMMIT`/`ROLLBACK`. `PostRepository` only owns transactions when used standalone with its own pool client.
- **Table allowlist:** Runtime SQL targets only `public.posts` and `public.sync_logs`; no `post_analysis`, `categories`, or `facebook_pages` writes.
- **Parameterization:** All repository SQL uses positional parameters; no user/input values interpolated into SQL text.
- **`pageRepository.ts`:** Parameterized `SELECT id, external_page_id, is_active FROM public.facebook_pages WHERE external_page_id = $1 LIMIT 1;`, digits-only external ID check, UUID validation, active check, safe error codes. Source-reviewed only; existing/new tests inject a Page resolver because importing `pageRepository.ts` imports the production Pool/env module. Recommend adding an isolated unit test with an injectable client before enabling live operation.

## 6. Checkpoint and Recovery Verification

- `CheckpointStore` stores only format version, external Page ID, Graph version, run ID, page ordinal, sanitized continuation URL, and timestamp; rejects extra fields, invalid JSON/shape/version/Page/Graph version/run ID/ordinal/timestamp.
- Continuation validation requires HTTPS, exact `graph.facebook.com`, no port/userinfo/hash, exact `/{version}/{pageId}/published_posts` path, and rejects credential query keys/token values/bearer strings.
- Writes are atomic temp-file + file sync + rename, `0600`/`0700` where supported, symlink/traversal defenses, and corruption quarantine before replacement.
- In the normal matching-running-log flow, checkpoint is written after commit and deleted with the exact current run ID on clean completion.
- **Critical defect:** checkpoint run ownership is not enforced by `SyncService` when the checkpoint's `syncRunId` does not match a currently running log for the resolved Page (see Section 12.2).
- **Known crash-window limitation verified (not exactly-once):** If the database page transaction commits but checkpoint writing fails or the process stops before checkpoint replacement, replay of that page:
  - produces no duplicate `facebook_post_id`;
  - performs no UPDATE and preserves both `synced_at` and `updated_at`;
  - does not increment `inserted_count` or `updated_count` again;
  - **may increment `fetched_count` again** for the replayed page.
  No schema change was made to hide this limitation. No exactly-once claim is made. A related operational consideration: an abrupt crash before any checkpoint exists can leave the prior `running` Sync Log without a checkpoint link; the next run will create a new log from page 1 and leave the old log stale, which should be handled operationally.

## 7. Advisory Lock Verification

- Lock key is deterministic signed 64-bit SHA-256 prefix of namespaced external Page ID, passed as parameterized `bigint`.
- Lock is acquired on a reserved PoolClient and held for the entire run; no transaction is held open during Meta requests.
- `already_running` returns without creating a Sync Log, fetching Meta, or attempting unlock.
- Lock release occurs in `finally` on all safe exits, including early returns, Meta failures, transaction failures, corrupt checkpoint, and checkpoint failures.
- Acquire uncertainty (`lockAttempted && !lockResultKnown`) and unlock uncertainty (throw, empty/false result) call `release(error)` to destroy the session rather than returning it to the pool.
- Tests confirm concurrent same-Page runs cannot proceed and later runs can acquire after clean release.

## 8. Security Review

Passing findings:

- Token is read only from server-side `META_PAGE_ACCESS_TOKEN`; `VITE_META_PAGE_ACCESS_TOKEN` is explicitly rejected.
- Token is sent as `Authorization: Bearer ...` header; initial URL and persisted continuation URLs contain no `access_token`.
- Graph client strips same-token `access_token` from continuation URL and rejects mismatched supplied token.
- Graph client error message/type/trace ID redact configured token variants; service stores/returns safe error codes only.
- Sync Log error sanitizer removes supplied secrets, bearer strings, credential assignments, URLs, control characters, and bounds length to 1,000.
- Checkpoint files contain no token, message, payload, or response body; files are restricted and symlink-protected.
- Service logs nothing; repositories log nothing; returned public result contains only status/log ID/counters/safe error code.
- No raw Meta response bodies or Post messages were observed in logs, returned results, Sync Log summaries, or checkpoint files.

Failing finding:

- **HTTP redirect handling:** `MetaGraphClient.requestPage()` calls `fetchImpl(url, { method, headers, signal })` without `redirect: 'error'`. Default Fetch follows redirects. URL validation therefore applies only to the initial request URL; a redirect response can cause a request to an unvalidated target (and same-host path redirects can retain the Bearer header). This fails the explicit redirect invariant. See Section 12.1.

Additional review notes:

- `GraphClient.fetchPage()` validates host/protocol/port/path/token but does not reject every forbidden credential query key (`appsecret_proof`, `client_secret`, etc.) on direct continuation input; the service's checkpoint store rejects those keys before next fetch, but direct client callers are not fully covered.
- `Retry-After` is not honored despite the design contract mentioning it; retry uses bounded exponential backoff + jitter only. A 5xx response with non-JSON body fails at JSON parsing before the retryable-status check.
- No default request timeout exists; cancellation relies on the caller-provided `AbortSignal`.

## 9. Meta API Readiness Review (Source Only)

No real Meta API request was made. All findings are source-code review only.

| Area | Finding | Status |
|---|---|---|
| Endpoint construction | `https://graph.facebook.com/{graphApiVersion}/{externalPageId}/published_posts` with URLSearchParams `fields` and `limit` | Static implementation present |
| Graph API version configuration | Required env `META_GRAPH_API_VERSION`, regex `^v\d+\.\d+$`; default config examples/tests use `v27.0`; version validity not verified | **UNVERIFIED** |
| Required fields | Requests `id`, `message`, `created_time`, `permalink_url`, `full_picture`, `attachments{media_type,type,media,subattachments{media}}`, `shares`, `likes.limit(0).summary(true)`, `comments.limit(0).summary(true)` | Matches mapper/contract static intent; field availability **UNVERIFIED** |
| Pagination URL validation | Exact HTTPS host `graph.facebook.com`, no port/userinfo/hash, exact version/Page/`published_posts` path, same-token check, strips `access_token` | Verified by tests |
| Retry behavior | Retries network errors, HTTP 5xx, Meta codes `4/17/32/613`, and `is_transient===true`; bounded by `retryCount` (default 2) with exponential jitter; no `Retry-After`; malformed JSON/4xx non-transient not retried | Static behavior verified; real Meta throttle codes/headers **UNVERIFIED** |
| Token handling | Server-only env, Bearer header, never query string, token redaction in errors, checkpoint validation rejects token leakage | Source verified; actual token validity/type/scope/expiry **UNVERIFIED** |
| Redirect handling | **Missing `redirect: 'error'` / `response.redirected` rejection** | **FAIL (Critical)** |
| Error sanitization | `GraphClientError` carries HTTP status, Meta code/subcode/type, trace ID; message token-redacted and truncated; service records only safe error codes (`META_API_ERROR_<code>` etc.) | Verified source/tests; raw response body not logged |
| Token validity | No live check performed | **UNVERIFIED** |
| Meta permissions (`pages_read_engagement` etc.), Page task access | No live check performed | **UNVERIFIED** |
| App Review / App mode status | No live check performed | **UNVERIFIED** |
| Current Graph API version support | No live check performed | **UNVERIFIED** |

## 10. Known Limitations

1. **No exactly-once processing:** The local checkpoint is updated after the PostgreSQL page/counter transaction commits. A failure between commit and checkpoint replacement causes the committed page to be fetched/processed again on recovery. Posts are idempotent (`unchanged`, timestamps preserved), and inserted/updated counters are not repeated, but `fetched_count` can count that page again. This is inherent to the approved schema/checkpoint design without an atomic DB checkpoint marker; schema was not changed.
2. **Stale running log after abrupt crash before first checkpoint:** Noted operationally; no cleanup job exists in scope.
3. **No Retry-After/timeout** in graph client (design mention vs implementation).
4. **`server/.env.example` lacks the new Meta sync variable names** (`META_GRAPH_API_VERSION`, `META_PAGE_ACCESS_TOKEN`, `META_SYNC_PAGE_SIZE`, `META_SYNC_MAX_PAGES`, `META_SYNC_RETRY_COUNT`, `META_SYNC_CHECKPOINT_PATH`); operator must configure them manually. Non-secret template documentation gap, not fixed per restrictions.
5. **`pageRepository.ts` has no isolated unit test** in the current test suite because it imports the production Pool module at module load; integration uses a mocked resolver. Recommend an injectable client test before live use.
6. **Rollback failure client release:** `SyncService` rollback catch ignores rollback failure and later releases `batchClient` without an error, potentially returning a session in an uncertain transaction state to the pool. Recommend destroying the session on rollback failure.
7. **Sync Log `error_message` detail:** Service stores safe codes rather than `scope=page`/`scope=post` plus observed HTTP/Meta details mentioned in the design contract; safe and content-free, but less diagnostic.

## 11. Validation Results

Executed validation commands:

| Command | Result |
|---|---|
| `node --experimental-strip-types --test tests/phase-5-3-1-ingestion-foundation.test.mjs tests/phase-5-3-2-meta-graph-client.test.mjs tests/phase-5-3-3-post-repository.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-5-checkpoint-store.test.mjs tests/phase-5-3-6-sync-service.test.mjs tests/phase-5-3-7-ingestion-integration.test.mjs` | **Pass 130, fail 0, skipped 2, todo 2** (134 tests total). Skips are existing Windows symlink/POSIX mode limitations. The 2 TODO tests are critical failing reproductions for checkpoint run ownership and redirect following. |
| `npm run server:typecheck` | Passed |
| `npm run lint` | Passed |
| `npm run build` | Passed (existing Vite `__dirname` config-loader and >500 kB chunk-size warnings remain non-blocking) |
| `git diff --check` | Passed; existing Git LF/CRLF normalization warning for `src/services/apiClient.ts` only |

## 12. Critical Issues Requiring Review Before Any Live Test

### 12.1 Critical — Graph client follows HTTP redirects, bypassing URL validation

- **Location:** `server/src/meta/graphClient.ts`, `requestPage()` fetch options (lines ~223–230).
- **Finding:** `fetchImpl(url, { method: 'GET', headers: {...}, signal })` does not set `redirect: 'error'`, and responses with `response.redirected` are not rejected. Node/undici default is `redirect: 'follow'`. The legacy Firestore script explicitly rejected redirects; this implementation regressed that control.
- **Impact:** A redirect response from `graph.facebook.com` is followed to a target that did not pass host/path/`https` validation. Same-host redirects to a different path can retain the Bearer token; cross-host redirects still cause an unvalidated outbound request. This violates the explicit invariant "HTTP redirects cannot bypass URL validation."
- **Reproduction:** `tests/phase-5-3-7-ingestion-integration.test.mjs` — "CRITICAL: Graph client must disable HTTP redirect following..." (TODO; currently observes two fetch calls including `https://evil.example/redirect-target` and a committed Post). Existing Phase 5.3.2 tests did not cover redirect options.
- **Recommended remediation (not applied):** Pass `redirect: 'error'` on every fetch and/or reject `response.redirected`/3xx statuses; add a regression test asserting `init.redirect === 'error'` and no redirected request.

### 12.2 Critical — Checkpoint run ownership is not enforced; new run resumes and deletes another run's checkpoint

- **Location:** `server/src/sync/syncService.ts`, checkpoint/log selection (lines ~165–175, ~186–187) and completion cleanup (lines ~288–291).
- **Finding:** If a checkpoint exists but its `syncRunId` does not refer to a `running` Sync Log for the resolved internal Page (for example the referenced run is `partial` from a max-page stop, terminal, missing, or belongs to another Page mapping), the service creates a new running log, then still sets `checkpointOwnerRunId ??= checkpoint?.syncRunId`, uses the old checkpoint's continuation URL/page ordinal, and on successful completion calls `checkpointStore.delete(oldSyncRunId)`. Thus a new run adopts another run's pagination cursor and deletes that other run's checkpoint. The existing Phase 5.3.6 test titled "successful run deletes only its own checkpoint and not a foreign run checkpoint" actually asserts deletion of `saved.syncRunId` (the foreign ID) because the created log has a different ID.
- **Impact:** Violates "Checkpoint belongs to the correct Page, Graph version, and run" and "A completed run deletes only its own checkpoint." Can resume from a cursor not owned by the active run and remove a checkpoint that a different run/operator still needs. It also makes checkpoint ownership ambiguous after max-page `partial` runs.
- **Reproduction:** `tests/phase-5-3-7-ingestion-integration.test.mjs` — "CRITICAL: a new run must not adopt or delete a checkpoint owned by a different run" (TODO; currently fetches `after=foreign-cursor` and deletes the foreign run checkpoint).
- **Recommended remediation (not applied):** Define explicit resume policy for checkpoint/run mismatch (e.g., stop safely with a mismatch error, or atomically reassign a new checkpoint owned by the new run after an approved design decision). Never use or delete a checkpoint whose `syncRunId` is not the active run unless ownership is explicitly transferred under the approved contract. Correct the contradictory Phase 5.3.6 test.

## 13. Recommendations

1. Resolve Sections 12.1 and 12.2 and rerun all validation before considering a controlled live test. No broad production changes were made in this phase per the stop-for-review rule.
2. Add isolated unit tests for `pageRepository.ts` with an injectable query client.
3. Consider default fetch timeout/AbortSignal handling, `Retry-After` support, and retrying retryable 5xx responses even when the body is not JSON.
4. Reject all forbidden credential-bearing query parameters in graph-client continuation validation, not only mismatched `access_token`.
5. On `ROLLBACK` failure, destroy the `batchClient` session instead of returning it to the pool; apply the same rule in `PostRepository` standalone cleanup.
6. Document required Meta sync environment variable names in `server/.env.example` (names only, no values) and confirm checkpoint directory ACL/retention policy.
7. Keep the documented crash-window limitation and non-exactly-once behavior visible in operator runbooks; do not hide it with schema changes.

## 14. Final Status

- **Phase 5.3.1–5.3.6 components:** Integrate correctly across all tested happy paths, database integrity safeguards, transaction boundaries, advisory locks, status semantics, and security sanitization.
- **Blockers:** Two critical issues (redirect following and checkpoint run ownership) fail explicit invariants in the audit and are reproduced by TODO tests.
- **Controlled live test readiness:** **NOT READY / STOP FOR REVIEW.** Do not perform live synchronization until the critical issues are resolved and re-verified.

No real Meta API, Firebase, Firestore, or PostgreSQL operation was performed.
