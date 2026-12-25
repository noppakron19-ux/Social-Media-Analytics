# Phase 5.3.5 — Checkpoint Store Report

## Files Created

- `server/src/sync/checkpointStore.ts` — secure local checkpoint read/write/delete and validation.
- `tests/phase-5-3-5-checkpoint-store.test.mjs` — filesystem tests using temporary local directories.
- This report.

No existing configuration, Frontend, database schema, or data files were modified. The existing `META_SYNC_CHECKPOINT_PATH` setting is interpreted as the configured absolute checkpoint directory; the store uses a fixed filename inside it.

## Checkpoint Format

Format version 1 stores exactly:

- `formatVersion`
- `pageId`
- `graphApiVersion`
- `syncRunId`
- `pageOrdinal`
- `continuationUrl`
- `updatedAt`

It rejects extra fields, unsupported versions, invalid run IDs/ordinals/timestamps, and Page or Graph API version mismatches. It stores no token, authorization header, post payload, message, engagement values, response body, or database credentials.

## Security and Filesystem Behavior

- Only the configured absolute directory and fixed checkpoint filename are used. Traversal segments and filesystem roots are rejected.
- Every existing directory component is checked with `lstat`; symlink directories are rejected. The checkpoint itself is `lstat`-checked and opened with `O_NOFOLLOW` where the operating system supports it.
- Continuation URLs must use HTTPS, exact `graph.facebook.com` host, the configured version and Page ID, and the `published_posts` endpoint. User info, fragments, unexpected ports, credential query parameters, bearer strings, and the configured token in query values are rejected.
- Error codes do not include local paths or checkpoint content. Checkpoint contents and continuation URLs are never logged or returned in errors.
- Directories are created/restricted to mode `0700` and files to `0600` where supported. Windows ACLs remain authoritative where POSIX mode bits are unavailable.

## Atomic Write Strategy

Writes create a unique temporary file in the same directory with exclusive creation and restrictive permissions, write JSON, flush and close it, then rename it atomically over the checkpoint. Directory flush is attempted where supported. Temporary files are cleaned up after a failed write/rename.

Before replacement, `write()` reads and validates any existing checkpoint. A corrupt checkpoint is quarantined and raises a recoverable error; it is not silently overwritten.

## Corruption Handling and Resume Safety

- Missing file/directory returns `null`.
- Valid metadata returns the validated checkpoint.
- Invalid JSON, shape, version, Page, API version, or continuation URL is renamed to a unique `.corrupt.*.json` sibling and raises `CorruptedCheckpointError` (`CHECKPOINT_CORRUPTED_QUARANTINED`).
- A caller must handle that recoverable error explicitly; the store does not restart pagination from page 1.
- `delete(syncRunId?)` is explicit and can verify the run ID before removing the checkpoint. No automatic deletion or HTTP request occurs.

## Unit Test Results

Command:

```text
node --experimental-strip-types --test tests/phase-5-3-5-checkpoint-store.test.mjs
```

Result: **14 passed, 0 failed, 2 skipped**. Coverage includes missing/read/write, atomic replacement, corruption quarantine and overwrite prevention, version/Page/API mismatch, invalid and credential-bearing URLs, rename-failure temp cleanup, path traversal, permissions, symlink handling, and run-ID-guarded deletion. Symlink creation and POSIX permission assertions were skipped on Windows because those platform capabilities/mode bits are not available as authoritative checks there.

## Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite config and bundle-size warnings remain non-blocking.
- `git diff --check` — passed; Git reported an existing line-ending normalization warning for `src/services/apiClient.ts`.

## Prohibited Operations Confirmation

No Meta API, Firebase/Firestore, PostgreSQL, or legacy Sync Script was invoked. No database operation, schema/index change, Frontend change, public route, Sync Service, or advisory lock was added. Only temporary local test files were created and removed by the tests. Phase 5.3.6 has not started.
