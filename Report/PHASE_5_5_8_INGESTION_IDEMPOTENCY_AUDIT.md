# Phase 5.5.8 — Ingestion Behavior & Idempotency Audit

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Source-code audit and mock-based unit-test audit of PostgreSQL Post ingestion behavior, duplicate protection, idempotency, update semantics, NULL preservation, Page integrity, transaction safety, and counter accuracy.  
**Mode:** Read-only source inspection and mock-only tests. No Meta API, Sync command, PostgreSQL connection/write, Firestore access, or production checkpoint access was performed.

## 1. Overall Result

**Overall Result: PASS WITH WARNINGS**

All core persistence invariants are implemented correctly in source and pass the existing mock-based tests:

- Existing `facebook_post_id` values are not inserted twice.
- Unchanged Posts are not updated, and `synced_at` / `updated_at` remain unchanged.
- Changed Posts update only permitted source-owned fields and use one run timestamp.
- Incoming NULL or invalid optional values do not erase existing optional values.
- Cross-Page `facebook_post_id` conflicts are detected as `PAGE_INTEGRITY_ERROR` and rolled back.
- Post writes, counter updates, and Sync Log finalization use correct transaction boundaries.
- No DELETE/REINSERT and no `post_analysis` writes exist in the ingestion implementation.
- Normal-path counters match committed outcomes.

Warnings are limited to uncovered edge cases and explicitly prohibited live-database verification:

1. Real PostgreSQL execution of UPDATE/ROLLBACK and concurrent `ON CONFLICT` behavior was **not tested** in this phase; mocks verify SQL shape and emulate semantics.
2. Malformed duplicate rows that are **invalid** do not deduplicate `failedCount` by `facebook_post_id`; two occurrences of the same invalid ID yield `failedCount = 2` rather than 1. This edge is not covered by existing tests.
3. The known replay window after DB commit but before checkpoint replacement is idempotent for Posts and `inserted_count`/`updated_count`, but can increment `fetched_count` again.
4. `PostRepository` itself does not revalidate URL syntax; URL validation relies on the upstream mapper boundary.

### Area Status Summary

| Audit Area | Status | Notes |
|---|---|---|
| A. Duplicate Protection | **PASS** | Unique-key conflict handling and input dedupe verified in source/tests |
| B. No-op Update | **PASS** | `IS DISTINCT FROM` guard preserves row and timestamps; `updatedCount = 0` |
| C. Changed Update | **PASS** | Allowlisted fields only; both timestamps use run timestamp; `updatedCount` from `RETURNING` |
| D. NULL Preservation | **PASS** | Mapper normalizes invalid optionals to NULL; SQL `COALESCE` preserves stored values |
| E. Page Integrity | **PASS** | Page UUID mismatch rejected and whole transaction rolled back; `page_id` never updated |
| F. Transaction Safety | **PASS** | Posts + counters in same transaction; rollback verified; no DELETE/REINSERT or `post_analysis` SQL |
| G. Counter Accuracy | **PASS WITH WARNINGS** | Normal paths verified; malformed duplicate-invalid edge and replay `fetched_count` warning |
| Unit Test Execution | **PASS** | 104 tests passed, 0 failed across 5 mock-based test files |
| Real PostgreSQL Execution | **NOT COVERED** | Prohibited in this phase; mocks do not prove live SQL execution/concurrency |
| Malformed Duplicate Invalid IDs | **NOT COVERED / WARNING** | Source inspection confirms count-per-occurrence behavior |

## 2. Source Files Inspected

### Ingestion Runtime

- `server/src/sync/postRepository.ts` — normalization, input dedupe, batch transaction ownership, `INSERT ... ON CONFLICT`, `UPDATE ... FROM`, Page integrity enforcement, no-op classification.
- `server/src/sync/postMapper.ts` — Meta DTO validation, URL/count/time normalization, dedupe, post-type classification.
- `server/src/sync/syncService.ts` — lock, log lifecycle, page transaction, post persistence, counters, failure handling, checkpoint ordering.
- `server/src/sync/syncLogRepository.ts` — running log creation, guarded counter increments, error sanitization, terminal completion.
- `server/src/sync/checkpointStore.ts` — checkpoint validation, atomic write, ownership-aware deletion (reviewed for transaction/order context only).
- `server/src/sync/operatorCli.ts` — safe result summary and exit codes.
- `server/src/sync/runSync.ts` — CLI entry point.
- `server/src/sync/pageRepository.ts` — read-only Page resolution context.

### Contract / Prior Verification Context

- `Report/PHASE_5_2_2_FINAL_INGESTION_CONTRACT.md` — authoritative conflict/update/NULL/counter/analysis-protection contract.
- `Report/PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md` — verified unique constraint `posts_facebook_post_id_key`.
- `Report/PHASE_5_5_6_POSTGRESQL_POST_DATA_QUALITY_AUDIT.md` — confirmed Post schema constraints and live inserted data state.

### Test Files Inspected and Run

- `tests/phase-5-3-1-ingestion-foundation.test.mjs`
- `tests/phase-5-3-3-post-repository.test.mjs`
- `tests/phase-5-3-4-sync-log-repository.test.mjs`
- `tests/phase-5-3-6-sync-service.test.mjs`
- `tests/phase-5-3-7-ingestion-integration.test.mjs`

### Test Files Not Run

- `tests/phase-5-3-2-meta-graph-client.test.mjs` — Graph transport not part of persistence/idempotency scope.
- `tests/phase-5-3-5-checkpoint-store.test.mjs` — checkpoint store not part of this phase’s persistence focus.
- `tests/phase-5-3-8-security-remediation.test.mjs` — Graph redirect security remediation, outside scope.
- `tests/phase-5-4-*.test.mjs` — read-only verifier tests, outside scope.
- No test file was identified as connecting to a real PostgreSQL database. `phase-5-3-7` uses an in-memory mock database, mocked `fetchImpl`, and temporary checkpoint files under the OS temp directory.

## 3. Duplicate Protection — PASS

### Implementation Findings

- The verified schema has unique constraint `posts_facebook_post_id_key` on `posts(facebook_post_id)`.
- `PostRepository` inserts using `ON CONFLICT (facebook_post_id) DO NOTHING RETURNING facebook_post_id`.
- Inserted IDs are taken only from `RETURNING`, so conflicted existing IDs are not counted as inserts.
- `mapMetaPosts` deduplicates valid mapped rows by `facebook_post_id`, keeping the latest occurrence and reporting `duplicateCount`.
- `PostRepository.deduplicate` also deduplicates input by `facebook_post_id` before batching.
- Existing IDs proceed to update/no-op classification rather than reinsert.
- No DELETE/REINSERT path exists.

### Test Evidence

- Mapper duplicate test verifies one Post retained with latest occurrence and `duplicateCount = 1`.
- Repository duplicate test verifies one row persisted and `duplicateInputCount = 1`.
- Integration test sends duplicate Meta IDs and confirms one inserted row, latest content, and `inserted_count = 1`.
- Live Phase 5.5.5–5.5.7 data already showed two unique `facebook_post_id` rows and zero duplicates.

### Coverage Limit

- Real PostgreSQL concurrent conflict resolution was not executed in this phase. Correctness relies on the verified unique constraint and PostgreSQL `ON CONFLICT` semantics.

## 4. No-op Update — PASS

### Implementation Findings

`PostRepository` performs the existing-row update with:

- Effective incoming values via `COALESCE(i.field, p.field)` for optional fields.
- Change predicate using `IS DISTINCT FROM` across source-owned fields:
  - `message`, `created_time`, `post_type`, `permalink_url`, `media_url`, `like_count`, `share_count`, `comment_count`.
- `synced_at` and `updated_at` are **not** part of the change predicate.
- If no field differs, PostgreSQL updates zero rows; the row is then verified by `SELECT facebook_post_id, page_id` and counted as `unchanged`.
- Unchanged rows do not receive an UPDATE; `synced_at` and `updated_at` stay unchanged and `updatedCount` is 0.

### Test Evidence

- Repository test `leaves no-op Post and timestamps unchanged` verifies `unchangedCount = 1`, `updatedCount = 0`, and both timestamps unchanged.
- Integration test verifies existing unchanged Post keeps its original internal UUID, `synced_at`, and `updated_at`; log `updated_count` excludes no-op rows.
- SyncService test `replaying a database-committed page is a no-op and does not change Post timestamps` confirms replay behavior.
- Integration no-op/NULL-preservation test confirms stored message/media/count values remain and row is counted unchanged.

## 5. Changed Update — PASS

### Implementation Findings

- Changed existing Posts update only:
  - `message`, `created_time`, `post_type`, `permalink_url`, `media_url`, `like_count`, `share_count`, `comment_count`.
- `page_id`, `facebook_post_id`, `id`, `synced_at`, and `updated_at` are not user-controlled update targets from the incoming row.
- `page_id` is enforced only in the `WHERE` clause; it is never assigned in `SET`.
- Both `synced_at` and `updated_at` are set to the same `run_timestamp` parameter.
- `updatedCount` is derived from `RETURNING p.facebook_post_id`, so only actual changed updates count.
- The update SQL does not target `post_analysis`; normal UPDATE preserves the Post row and its internal UUID, so no cascade delete/reinsert occurs.

### Test Evidence

- Repository test `updates a changed Post and advances both timestamps` verifies changed message, `updatedCount = 1`, and both timestamps equal the run timestamp.
- Integration test changes one existing Post and confirms:
  - internal UUID preserved,
  - message updated,
  - `synced_at = updated_at` changed to run timestamp,
  - `updated_count = 1`,
  - seeded `post_analysis` row unchanged,
  - no SQL references prohibited tables/operations.
- Sync Log counter update and Post update share the same transaction client.

## 6. NULL Preservation — PASS

### Implementation Findings

- Mapper validates each optional field and maps missing/invalid values to `NULL` rather than empty string, zero, or fake URL:
  - `message`, `post_type`, `permalink_url`, `media_url`, engagement counts.
- Repository normalization repeats allowlist/range checks and converts invalid optional values to `NULL`.
- During update:
  - `COALESCE(i.message, p.message)` and equivalent expressions for `post_type`, URLs, and all three counts mean incoming `NULL` is treated as “no reliable update” and preserves the stored value.
  - A stored value can only change when incoming effective value is non-NULL and distinct.
- During insert, absent optional fields are stored as SQL `NULL` as required.
- There is no intentional clear-to-NULL path, matching the contract.

### Test Evidence

- Mapper tests cover invalid engagement values/time/URLs/message mapping to NULL and no fake URL synthesis.
- Repository test `preserves existing optional values when incoming fields are NULL` verifies message, media URL, and share count remain unchanged and row counts as unchanged.
- Repository test `normalizes invalid optional values to NULL and preserves stored values` verifies blank message, overflow count, and unsupported `post_type` do not overwrite existing values.
- Integration SQL assertions verify `COALESCE(i.message, p.message)` and read-only SQL checks against `created_at` absence.

### Caveat

- `PostRepository` does not itself revalidate URL syntax; it relies on `postMapper` for HTTPS/credential URL validation. Direct repository callers bypassing the mapper could supply a non-blank arbitrary URL string. This is a defense-in-depth gap outside the normal SyncService path.

## 7. Page Integrity — PASS

### Implementation Findings

- Update requires both `p.facebook_post_id = i.facebook_post_id` and `p.page_id = i.page_id`.
- A conflicting existing ID belonging to another Page therefore updates zero rows.
- Remaining unresolved IDs are re-read with `SELECT facebook_post_id, page_id`.
- If a stored row has a different `page_id`, repository throws `PostRepositoryError('PAGE_INTEGRITY_ERROR')`.
- `page_id` is never included in the UPDATE `SET` list, so reassignment is impossible.
- SyncService treats `PAGE_INTEGRITY_ERROR` as a hard failure, rolls back the page transaction, records the safe error code, and finalizes `failed` when no prior committed Post exists.

### Test Evidence

- Repository test `cross-Page facebook_post_id is an integrity error and rolls back the whole batch` verifies:
  - new row before conflict is rolled back,
  - `insertedCount = 0`, `failedCount = 2`,
  - error code `PAGE_INTEGRITY_ERROR`,
  - transaction log `BEGIN` → `ROLLBACK`.
- Integration test `cross-Page Post reassignment is rejected and rolls back the page transaction` verifies:
  - result `failed`, error `PAGE_INTEGRITY_ERROR`,
  - foreign Page Post unchanged (`page_id`, message, timestamps, UUID preserved),
  - foreign `post_analysis` untouched,
  - rollback occurred, no commit, no checkpoint write,
  - no prohibited SQL.

### Coverage Gap

- Not tested: a single repository input batch containing two rows with the same `facebook_post_id` but different `page_id` values. Input dedupe keyed only by `facebook_post_id` keeps the latest occurrence, which could mask the earlier conflicting Page value. This is not reachable through `SyncService`, because `mapMetaPosts` assigns one resolved `page.id` to every row in the run.

## 8. Transaction Safety — PASS

### Implementation Findings

- `SyncService` owns the per-Page transaction on a dedicated pool client:
  1. `BEGIN`
  2. persist Posts with that caller-owned transaction client
  3. increment Sync Log counters on the same client
  4. `COMMIT` only after both succeed
  5. `ROLLBACK` on any hard persistence or counter failure
- `PostRepository` detects caller-owned transactions and does not issue `BEGIN`, `COMMIT`, `ROLLBACK`, or `release` when given a transaction client.
- Standalone `PostRepository` usage owns a transaction per batch with rollback and bounded failure reporting.
- On rollback failure or uncertain transaction state, the batch client is released with an error so the pool destroys it rather than returning a dirty session.
- Counter failure after Post writes rolls back Post writes; failed candidate rows are reported as failed and are not counted as inserted/updated.
- Checkpoint is written only after PostgreSQL commit, never on rollback/failed page.
- SQL writes are limited to `public.posts` and `public.sync_logs`; source contains no `post_analysis` write path and no DELETE/REINSERT statements.

### Test Evidence

- Repository tests verify `BEGIN`/`COMMIT` on successful standalone batch, `BEGIN`/`ROLLBACK` on SQL or Page integrity failure, and caller-owned client receives no transaction/release commands.
- SyncService tests verify:
  - Post writes and counter updates receive the same `batch-client`,
  - counter failure rolls back Post writes,
  - failed rollback destroys client and does not affect advisory lock cleanup,
  - checkpoint write occurs only after commit.
- Integration test verifies:
  - per-Page transaction segments are only `BEGIN`/`COMMIT`,
  - Post SQL and counter SQL are on the same session inside the transaction,
  - forced counter-update failure yields `BEGIN`/`ROLLBACK`, zero persisted Post, `inserted_count = 0`, `updated_count = 0`, `failed_count = 1`,
  - seeded `post_analysis` and `categories` rows are untouched,
  - forbidden SQL detector finds no `post_analysis`, `DELETE`, `TRUNCATE`, `ALTER`, `DROP`, or `CREATE`.

### Known Crash-Window Limitation

- If the PostgreSQL page transaction commits but the process stops before checkpoint replacement, replay is idempotent for Post rows and does not repeat `inserted_count`/`updated_count`, but `fetched_count` may count the replayed page again. This is tested and documented as a known limitation; no exactly-once claim is made.

## 9. Counter Accuracy — PASS WITH WARNINGS

### Implementation Findings

- `fetched_count`: incremented by `mapped.posts.length`, which is the count of unique valid Post IDs after mapper dedupe/validation, matching the contract. Invalid rows are not included in fetched count.
- `inserted_count`: incremented by repository `insertedCount`, derived from `INSERT ... RETURNING`, matching actual inserts.
- `updated_count`: incremented by repository `updatedCount`, derived from `UPDATE ... RETURNING`, matching actual changed updates only.
- `failed_count`: incremented by `mapped.failedCount + pagePersistence.failedCount`; on hard rollback, SyncService increments failed counters outside the rolled-back transaction by valid mapped row count plus mapper failures so rolled-back rows are not counted as inserted/updated.
- Counters are updated with guarded `WHERE status = 'running'` and overflow checks; non-negative integer checks occur before SQL.
- `resultFromLog` returns log counters, and CLI only emits safe non-negative integer summary fields.

### Test Evidence

- Sync Log repository tests verify counter increments, rejection of negative/fractional/out-of-range deltas, overflow rejection, and running-only guarded updates.
- Repository tests verify insert/update/no-op counts, invalid-input failed count, batch rollback failed count, and `notAttemptedCount` for later batches.
- SyncService tests verify invalid row failures plus valid row commit, rollback counters, and result counters.
- Integration tests verify mixed scenario counters:
  - raw 3 valid unique + 1 invalid mapped to `fetched_count = 3`, `inserted_count = 1`, `updated_count = 1`, `failed_count = 1`,
  - counter failure rollback yields `fetched_count = 1`, `inserted_count = 0`, `updated_count = 0`, `failed_count = 1`.
- Phase 5.5.7 live result (`fetched=1`, `inserted=1`, `updated=0`, `failed=0`) matched the observed new row count.

### Warnings / Edge Cases

1. **Duplicate invalid Post rows:** `mapMetaPosts` counts each invalid occurrence in `failedCount` and does not deduplicate invalid IDs. A read-only in-memory probe with two identical invalid rows (`same id`, invalid `created_time`) returned `posts: 0`, `duplicateCount: 0`, `failedCount: 2`, `failures: 2`. The contract states validation failures count one per unique Post ID. Normal ingestion rarely repeats invalid IDs, but this is a contract edge gap and is **NOT COVERED** by tests.
2. **Replay fetched_count:** commit-before-checkpoint replay can double-count `fetched_count`, as documented in the known-limitation test. Inserted/updated counts and Post timestamps remain correct.
3. **Mixed valid+invalid same ID:** not tested; an invalid occurrence and valid occurrence sharing an ID could contribute both a failed count and a fetched/inserted count. This is part of the same malformed-duplicate edge.

## 10. Unit Test Execution and Results

**Command executed (once):**

```text
node --test tests/phase-5-3-1-ingestion-foundation.test.mjs tests/phase-5-3-3-post-repository.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-6-sync-service.test.mjs tests/phase-5-3-7-ingestion-integration.test.mjs
```

| Test File | Top-Level Tests | Result |
|---|---:|---|
| `phase-5-3-1-ingestion-foundation.test.mjs` | 13 | PASS |
| `phase-5-3-3-post-repository.test.mjs` | 11 | PASS |
| `phase-5-3-4-sync-log-repository.test.mjs` | 9 | PASS |
| `phase-5-3-6-sync-service.test.mjs` | 21 | PASS |
| `phase-5-3-7-ingestion-integration.test.mjs` | 22 | PASS |
| **Total top-level tests** | **76** | **PASS** |
| **Total including nested subtests** | **104** | **104 PASS / 0 FAIL / 0 SKIPPED** |

Test safety verification before execution:

- No test imports `pg` or the production database pool/config module.
- `phase-5-3-7` uses an in-memory mock database and mocked Graph `fetchImpl`.
- Temporary checkpoint directories used by tests are created under the OS temp directory and removed by test cleanup; the production checkpoint path was not referenced by tests.
- No test performs network access or real PostgreSQL writes.

Additional read-only source probe:

- An in-memory `mapMetaPosts` call for duplicate invalid IDs confirmed the Counter Accuracy warning in Section 9. No files, database, checkpoint, or environment state were modified.

## 11. Coverage Gaps

| Gap | Status | Impact |
|---|---|---|
| Real PostgreSQL execution of UPDATE/ROLLBACK SQL, unique conflict under concurrency | **NOT COVERED** | Prohibited in this phase; SQL is validated structurally by mocks and insert path was exercised in earlier live phases |
| Duplicate invalid `facebook_post_id` rows counted once per unique ID | **NOT COVERED / WARNING** | Source currently counts per invalid occurrence; contract edge mismatch |
| Mixed valid and invalid occurrences of same ID | **NOT COVERED** | Could count same ID in both fetched and failed semantics |
| Same-batch duplicate `facebook_post_id` with conflicting `page_id` values | **NOT COVERED** | Direct repository input dedupe keeps latest; not reachable via normal SyncService single-Page mapping |
| Repository-layer standalone URL validation | **NOT COVERED** | Relies on mapper; direct repository callers could bypass HTTPS validation |
| Replay after DB commit/before checkpoint replacement | **COVERED (known limitation)** | Idempotent Posts/timestamps/insert/update counters; `fetched_count` may repeat |
| Multi-batch page failure propagation under SyncService (>100 Posts/page) | **NOT DIRECTLY COVERED** | Repository batch failure tests and SyncService rollback tests exist separately, but no combined >100-row page test |
| Real PostgreSQL advisory lock process death/recovery | **NOT COVERED** | Mock lock tests cover acquire/unlock/failure behavior only |

## 12. Risks and Limitations

1. **No live database validation in this phase:** Mock clients emulate PostgreSQL behavior and inspect SQL patterns, but they cannot replace executing the UPDATE/ROLLBACK SQL against PostgreSQL. Earlier live runs successfully exercised insert and sync-log paths, not changed-update or forced-rollback paths.
2. **Malformed duplicate invalid rows:** Counters may overstate `failed_count` for duplicate invalid occurrences of one ID. This is unlikely with normal Meta paging but is a contract edge.
3. **Crash window:** Exactly-once ingestion is not claimed. Post data remains idempotent on replay, but `fetched_count` can overcount after commit-before-checkpoint interruption.
4. **Layered validation dependency:** URL and detailed Meta normalization correctness depends on `postMapper`; `PostRepository` protects counts/type/required fields but not URL grammar.
5. **Test mock assumptions:** Mocks check that UPDATE contains `IS DISTINCT FROM` and emulate change detection manually. Actual PostgreSQL `IS DISTINCT FROM` NULL/timestamp semantics are standard but not executed live here.
6. **No code changes made:** All findings are audit observations for future implementation work if the team chooses to close coverage gaps.

## 13. Recommendation for Next Phase

1. **No immediate fix is required for core duplicate protection, no-op updates, NULL preservation, Page integrity, or transaction atomicity.** The normal ingestion path satisfies the tested contract.
2. In a future authorized implementation phase, add unit tests and tighten `mapMetaPosts` failure counting so duplicate invalid occurrences of the same `facebook_post_id` contribute at most one `failed_count`, and define behavior for mixed valid/invalid occurrences of the same ID.
3. Optionally add defense-in-depth URL validation inside `PostRepository.normalizePost`, or document that ingestion inputs must always arrive through `postMapper`.
4. If operationally required, add a separately authorized PostgreSQL integration test for changed-update, forced rollback, and concurrent conflict behavior using an isolated test database. This was prohibited in Phase 5.5.8.
5. Preserve the documented crash-window limitation and avoid claiming exactly-once `fetched_count` semantics. If strict counter reconciliation is required, plan a separate design change rather than modifying ingestion during an audit.

## Safety Confirmation

- No Meta Graph API call was made.
- No `npm run server:sync-postgres` or any Facebook Sync command was run.
- Token Acquisition and Token Exchange were not called.
- No Firestore access or write occurred.
- No PostgreSQL connection, INSERT, UPDATE, DELETE, UPSERT, TRUNCATE, ALTER, or DROP occurred.
- No production checkpoint file was read, modified, renamed, deleted, or reset.
- `server/.env` and source/test files were not modified.
- Only `Report/PHASE_5_5_8_INGESTION_IDEMPOTENCY_AUDIT.md` was created.
- No Token, App Secret, DB Password, credential, or continuation URL was displayed.

**Audit complete. Stop condition met — no next phase was started.**
