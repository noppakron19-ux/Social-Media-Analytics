# Phase 5.3.3 — PostgreSQL Post Repository Report

## Files Created

- `server/src/sync/postRepository.ts` — normalized Post persistence using the shared PostgreSQL pool via a lazy factory or injected pool interface.
- `tests/phase-5-3-3-post-repository.test.mjs` — isolated tests using a mocked database client.
- This report.

No existing file, Frontend, schema, index, or database data was modified.

## SQL and Persistence Strategy

`PostRepository.persistPosts()` validates required identifiers and timestamps, normalizes invalid optional fields to `NULL`, deduplicates `facebook_post_id` inputs (latest occurrence wins), and processes at most 100 unique valid Posts per batch.

Each batch uses one transaction and parameterized SQL only:

1. `INSERT ... ON CONFLICT (facebook_post_id) DO NOTHING RETURNING facebook_post_id` inserts new records. `id` is left to the database default. `synced_at` and `updated_at` receive the same supplied run timestamp.
2. Remaining IDs are updated using parameterized `UPDATE ... FROM (VALUES ...)`. Optional values use `COALESCE(incoming, existing)` so missing/invalid optional inputs preserve stored values. `IS DISTINCT FROM` checks the effective source-owned fields; timestamps are assigned only when at least one field changed.
3. Remaining unresolved IDs are selected by Facebook Post ID. Matching Page UUIDs are counted unchanged; a different Page UUID is an integrity error. Missing rows after conflict handling are treated as a batch persistence failure.

On any SQL or Page-integrity failure, the current transaction rolls back. Previously committed batches remain committed; the failed batch's unique rows are counted failed, and later unattempted rows are reported separately. No Post message is included in error output. Duplicate input count is reported separately from persisted-row counts.

The only table referenced for writes is `public.posts`. The repository does not touch `post_analysis`, `categories`, or `facebook_pages`.

## Test Results

Command:

```text
node --experimental-strip-types --test tests/phase-5-3-3-post-repository.test.mjs
```

Result: **10 passed, 0 failed**. Tests cover insertion, changed update, no-op timestamps, preservation of NULL/invalid optional values, input deduplication, cross-Page integrity rollback, SQL failure rollback, counts, and bounded batch failure behavior.

Tests use an in-memory mocked client only. No PostgreSQL connection was opened.

## Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite config and bundle-size warnings remain non-blocking.
- `git diff --check` — passed; Git reported an existing line-ending normalization warning for `src/services/apiClient.ts`.

## Prohibited Operations Confirmation

- No real PostgreSQL connection or write was performed.
- No Meta API request, Firebase/Firestore call, legacy Sync execution, or public POST route was created.
- No schema/index changes, Frontend changes, dependency installation, Page mutation, or `post_analysis`/`categories` writes were made.
- No message content or credentials were logged.

**Phase status:** Repository implementation and mocked tests are complete. Phase 5.3.4 has not started.
