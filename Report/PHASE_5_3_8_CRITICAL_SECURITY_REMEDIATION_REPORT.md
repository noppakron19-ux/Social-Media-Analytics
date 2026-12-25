# Phase 5.3.8 — Critical Security Remediation Report

## Root Causes

1. **Redirect protection:** `fetch()` used its default redirect policy, so a server redirect could trigger a request to a URL that had not passed the Graph endpoint validation.
2. **Checkpoint ownership:** Sync Service retained a checkpoint run ID even when no matching running Sync Log was found, then could create a new log and continue from the foreign checkpoint. The same retained owner ID could later be used to delete that checkpoint.
3. **Rollback connection safety:** Batch rollback errors were swallowed, after which the PoolClient was returned to the pool normally even though its transaction state could be unknown.

## Files Changed

- `server/src/meta/graphClient.ts`
- `server/src/sync/syncService.ts`
- `tests/phase-5-3-6-sync-service.test.mjs`
- `tests/phase-5-3-7-ingestion-integration.test.mjs`
- Created `tests/phase-5-3-8-security-remediation.test.mjs`
- Created this report.

No schema, Frontend, configuration, dependency, Firebase, or unrelated implementation changes were made.

## Exact Remediation

### Redirect Protection

Graph requests now set `redirect: 'manual'`. A 3xx response is rejected immediately with a static, sanitized error; its `Location` and body are never returned or logged, and the redirect target is never fetched. Redirect responses are not retried. Existing retry handling for network, 5xx, and recognized throttling errors remains unchanged.

### Checkpoint Ownership

Before any Meta request, Sync Service rechecks the checkpoint Page ID and Graph API version against the current configuration, validates the run ID shape, and retrieves that exact Sync Log. Resume is allowed only when the row ID equals `checkpoint.syncRunId`, the row is `running`, and its internal Page UUID matches the resolved Page.

If ownership cannot be verified, the service records a safe failure on a new log, makes no Meta request, and leaves the checkpoint untouched. Checkpoint owner state is assigned only after matching ownership is established or after this service writes a checkpoint for its own log. Deletion additionally requires owner ID to equal the active log ID and passes that exact ID to the checkpoint store.

The former `checkpointOwnerRunId ??= checkpoint?.syncRunId` fallback was removed. The previously TODO Phase 5.3.7 tests for foreign checkpoint ownership and redirects are now active regression tests. A foreign checkpoint cannot be resumed, inherited by the new log, or deleted.

### Rollback Connection Safety

The batch transaction records whether `BEGIN` was attempted and whether it completed. On failure, a successful rollback leaves the client releasable normally. If rollback fails, or `BEGIN`/transaction state is uncertain, the service calls `release(error)` so the pool destroys that client. The release happens once in `finally`; the original safe persistence error classification is retained. Advisory-lock cleanup remains on its separate session client.

## Regression Test Results

All Phase 5.3.1–5.3.8 tests were run with mocked services/local temporary files:

```text
node --experimental-strip-types --test tests/phase-5-3-1-ingestion-foundation.test.mjs tests/phase-5-3-2-meta-graph-client.test.mjs tests/phase-5-3-3-post-repository.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-5-checkpoint-store.test.mjs tests/phase-5-3-6-sync-service.test.mjs tests/phase-5-3-7-ingestion-integration.test.mjs tests/phase-5-3-8-security-remediation.test.mjs
```

Result: **135 passed, 0 failed, 2 skipped, 0 TODO**. The two skips are Windows limitations for symlink creation and authoritative POSIX permission-bit tests.

Regression coverage confirms redirect blocking/no unexpected-host request/token redaction; foreign checkpoint refusal and preservation; valid matching running-log resume; normal release after successful rollback; destruction after failed/uncertain rollback; and independent advisory-lock cleanup.

## Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite configuration and bundle-size warnings remain non-blocking.
- `git diff --check` — passed; Git reported an existing line-ending normalization warning for `src/services/apiClient.ts`.

## Remaining Limitation

The Phase 5.3.6 flow writes a continuation checkpoint when the page limit is reached, then finalizes that run's Sync Log as `partial`. This remediation intentionally permits resume only when the checkpoint references a matching `running` log. Therefore, a checkpoint whose owning log has already become `partial` is preserved and refused; it cannot be resumed automatically under the new ownership rule. Changing this would require a separate decision about checkpoint lineage versus terminal Sync Log status. No broader lifecycle redesign was made here.

## Prohibited Operations Confirmation

No real Meta API request, Firebase/Firestore call, PostgreSQL connection/write, legacy Sync Script, schema change, or live synchronization was performed. Tests used mocked fetch/database collaborators only. Phase 5.3.9 has not started.
