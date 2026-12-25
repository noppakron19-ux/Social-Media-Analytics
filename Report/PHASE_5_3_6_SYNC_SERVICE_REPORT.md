# Phase 5.3.6 — PostgreSQL Facebook Sync Service Report

## Files Created or Modified

- Created `server/src/sync/syncService.ts` — dependency-injected orchestration and lazy default wiring; no route or scheduler.
- Created `tests/phase-5-3-6-sync-service.test.mjs` — mocked collaborators for service behavior.
- Modified `server/src/meta/graphClient.ts` — added `fetchPage()` to retrieve exactly one validated page and return a validated, credential-free continuation URL for checkpointing.
- Modified `server/src/sync/postRepository.ts` — added an optional caller-owned transaction client; when provided, the repository does not begin, commit, roll back, or release it.
- Modified `server/src/sync/syncLogRepository.ts` — permits `partial` when pagination is unfinished, including when a page has no new Post rows, as required by the max-page rule.
- Modified `tests/phase-5-3-3-post-repository.test.mjs` — verifies the caller-owned client behavior.
- Modified `tests/phase-5-3-4-sync-log-repository.test.mjs` and `PHASE_5_3_4_SYNC_LOG_REPOSITORY_REPORT.md` — cover/document the unfinished-pagination status rule.

No dependencies, Frontend, schema, index, or trigger files were changed.

## Integration Architecture

The service loads validated configuration, resolves the configured Page, and acquires a non-blocking PostgreSQL session advisory lock. It then reads the checkpoint, reuses its still-running Sync Log when available, or creates a new running log. For each page it calls the Graph Client's one-page method, maps and deduplicates DTOs, and persists the mapped page.

After each committed page, it writes the next continuation checkpoint. It stops at the configured page limit and reports `partial` when another page remains. It deletes a loaded checkpoint only after pagination finishes without row/recoverable failures, passing the exact checkpoint run ID to the store's guarded delete.

The default service is constructible from existing modules but is not exposed through HTTP or scheduled automatically.

## Advisory Lock Strategy

The lock key is a stable signed 64-bit value derived from SHA-256 of a namespaced tracked external Page ID. The service runs `pg_try_advisory_lock($1::bigint)` on a reserved PoolClient and keeps that same PostgreSQL session until cleanup. If unavailable, it returns `already_running` and does not create a Sync Log or attempt unlock.

The lock session holds no transaction during Meta requests. A separate PoolClient is acquired only after a page response is received, for the page's short database transaction. The lock is released in `finally`. If acquiring or releasing the lock has an uncertain result, the session is destroyed instead of returned to the pool, because session advisory locks can survive pool release.

## Transaction Ownership and Counters

For each fetched page, the service begins a transaction on one PoolClient, passes that exact client to Post Repository and Sync Log Repository, updates counters from the persistence result, and commits. Both repositories leave transaction boundaries to the service when a caller client is supplied. A hard persistence/counter failure causes rollback; the failed batch is then reflected in the Sync Log after rollback, since no Post writes from that transaction survived.

`fetched_count` is incremented from mapped unique valid posts; `inserted_count` and `updated_count` come from actual `RETURNING` results; `failed_count` includes mapper and persistence failures. No attempted insert is counted as inserted.

## Checkpoint Ordering and Recovery

- A checkpoint is read before any Meta request. Corrupt checkpoints stop the run and are not treated as an empty state.
- Continuations are passed through `GraphClient.fetchPage()`, which applies Graph endpoint validation before request construction.
- A next checkpoint is written only after the page's Post and counter transaction commits.
- Checkpoint write failure retains committed counters and finalizes `partial` when the scope is incomplete and status semantics permit it.
- A checkpoint is deleted only after the last page completed without row/recoverable failures. Cleanup failure leaves the run partial/failed rather than claiming success.
- Replaying a page after a process interruption is safe for Post data: the repository's `IS DISTINCT FROM` no-op path does not rewrite timestamps. The implementation does not claim exactly-once processing. Because there is no per-page commit marker in the verified schema/checkpoint format, `fetched_count` can count a page again if a process stops after the database commit but before checkpoint replacement. Inserted/updated effects remain idempotent; exact unique fetched counters across that crash window remain a known limitation.

## Status and Failure Handling

Only `running`, `success`, `partial`, and `failed` are used. Initial config/Page/lock/Meta failures return a safe failure code; Page errors before lock acquisition have no Sync Log because an internal active Page UUID is unavailable. Initial Meta failure with no committed Posts becomes `failed`; failures after committed Posts become `partial`. Row validation failures are counted without logging post content. Maximum page limits and checkpoint failures preserve continuation where possible and do not claim success.

The Graph Client owns retries; the service does not retry a whole run. Error summaries use safe codes and never include tokens, raw URLs, response bodies, or Post messages.

## Unit Test Results

The required tests for Phases 5.3.1–5.3.6 were run together:

```text
node --experimental-strip-types --test tests/phase-5-3-1-ingestion-foundation.test.mjs tests/phase-5-3-2-meta-graph-client.test.mjs tests/phase-5-3-3-post-repository.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-5-checkpoint-store.test.mjs tests/phase-5-3-6-sync-service.test.mjs
```

Result: **104 passed, 0 failed, 2 skipped**. The skips are the existing Windows limitations for symlink creation and authoritative POSIX permission-bit testing.

Coverage includes full and multi-page runs, resume, corrupt checkpoint stop, lock contention/release uncertainty, Meta failure timing, invalid posts, batch rollback, shared transaction-client identity, checkpoint ordering/write/cleanup failure, max page limit, result counters, and replay no-op behavior.

## Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite config and bundle-size warnings remain non-blocking.
- `git diff --check` — passed; Git reported an existing line-ending normalization warning for `src/services/apiClient.ts`.

## Deviations and Remaining Limits

- `GraphClient.fetchPage()` was added because the existing `fetchPosts()` returned all pages at once and could not support committing and checkpointing each page safely.
- `PostRepository.persistPosts()` gained an injected-client parameter so the service can meet the shared-transaction requirement without nested transactions.
- `partial` now permits unfinished pagination even with zero inserted/updated Posts, matching the explicit max-page requirement. No new status was introduced.
- Exact-once processing is not claimed. Post upserts are idempotent, but fetched counters can repeat a page after interruption in the DB-commit/checkpoint-write gap, as documented above.

## Prohibited Operations Confirmation

All tests used mocked collaborators. No real Meta API, Firebase, Firestore, PostgreSQL connection/write, legacy Sync Script, public POST route, scheduler, or recurring Sync was run or created. No schema/index/trigger changes were made. Phase 5.3.7 has not started.
