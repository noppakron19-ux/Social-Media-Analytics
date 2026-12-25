# Phase 5.5.2 — Controlled Live Facebook Ingestion Trial

**Date:** 2026-12-25  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Authorized command:** `npm run server:sync-postgres`  
**Execution count:** 1 (one authorized attempt only; no retry)

## 1. Overall Result

**Result: FAILED**  
**Ingestion readiness: BLOCKED**  
**Exit code:** `1`

The single authorized sync attempt failed before any Meta Graph API request and before any data write, due to checkpoint-directory path validation on Windows. No Post was fetched or saved. No Sync Log or checkpoint was created.

## 2. Pre-Execution Checks

All pre-execution checks passed before invoking the sync command:

| Check | Result |
|---|---|
| Correct project root | **PASS** |
| `META_SYNC_PAGE_SIZE` effective value `1` | **PASS** |
| `META_SYNC_MAX_PAGES` effective value `1` | **PASS** |
| `META_SYNC_RETRY_COUNT` effective value `0` | **PASS** |
| `META_GRAPH_API_VERSION` effective value `v27.0` | **PASS** |
| `TRACKED_FACEBOOK_PAGE_ID` effective value `472557406152242` | **PASS** |
| `META_PAGE_ACCESS_TOKEN` present and non-blank | **PASS** (value not displayed) |
| `VITE_META_PAGE_ACCESS_TOKEN` absent/blank | **PASS** |
| No process-environment override for the controlled sync settings | **PASS** |
| Target Page exists in PostgreSQL with expected UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697` and `is_active = true` | **PASS** |
| PostgreSQL reachable with a read-only transaction | **PASS** |
| Existing Sync Logs | **0** |
| Existing running/partial Sync Logs | **0** |
| Advisory locks currently held | **0** |
| Checkpoint file/directory conflict | **None** — no checkpoint directory or file existed |
| Checkpoint path absolute and without `..` | **PASS** |

The preflight checked absolute-path and traversal rules but did not detect that the configured checkpoint path uses forward-slash separators on Windows, which the runtime `CheckpointStore` constructor rejects as non-normalized.

## 3. Command Output and Exit Code

Command executed once:

```text
npm run server:sync-postgres
```

Safe CLI output:

```json
{"status":"failed","pagesFetched":0,"fetchedCount":0,"insertedCount":0,"updatedCount":0,"failedCount":0,"errorCode":"INVALID_CHECKPOINT_DIRECTORY"}
```

Exit code:

```text
1
```

No token, password, secret, connection string, or raw error detail was printed.

## 4. Required Trial Result Fields

| Report item | Result |
|---|---|
| **1. Meta API result** | **NOT CALLED** — execution failed before the Graph client was created. No HTTP request, authentication attempt, or post fetch occurred. |
| **2. Fetched count** | `0` |
| **3. Inserted count** | `0` |
| **4. Updated count** | `0` |
| **5. Failed count** | `0` (CLI counter; overall run failed with `INVALID_CHECKPOINT_DIRECTORY` before fetching) |
| **6. Sync Log status** | **No Sync Log row was created.** PostgreSQL `sync_logs` row count remained `0`. CLI result status was `failed`. |
| **7. Checkpoint status** | **Not created / not modified.** Configured checkpoint directory and `.facebook-sync-checkpoint.json` still do not exist. Failure occurred during `CheckpointStore` construction before `read()` or `write()`. |
| **8. Database persistence verification** | **No Post persisted.** Read-only verification found total `posts = 0`, target Page `posts = 0`, `post_analysis = 0`, `sync_logs = 0`, active Sync Logs `= 0`, advisory locks `= 0`. Target Page row remains present, UUID-matched, and active. |
| **9. `post_analysis` unchanged confirmation** | **Confirmed not modified.** `post_analysis` total rows = `0`, rows for target Page = `0`; no batch transaction or ingestion write path was reached. |
| **10. Errors and limitations** | Native checkpoint path validation rejected the configured path on Windows; details below. |

## 5. Error Diagnosis

### Observed error

- Fault stage: checkpoint store construction / checkpoint directory path validation
- Safe error code: `INVALID_CHECKPOINT_DIRECTORY`
- Sync CLI status: `failed`
- Exit code: `1`
- Database integrity error: **No**
- Meta API authentication failure: **Not reached; no Meta request made**
- Lock conflict: **No** — no run lock remained held after cleanup (final advisory lock count `0`)

### Root cause

The configured `META_SYNC_CHECKPOINT_PATH` value:

- is present and absolute,
- does not contain `..` traversal,
- uses forward-slash (`/`) separators and no backslashes,
- is not equal to `path.resolve(...)` or `path.normalize(...)` on Windows.

In `server/src/sync/checkpointStore.ts`, `assertDirectoryPath()` throws `INVALID_CHECKPOINT_DIRECTORY` when the configured directory is not already normalized:

```ts
if (resolved !== directory && path.normalize(directory) !== directory) {
  throw new CheckpointStoreError('INVALID_CHECKPOINT_DIRECTORY');
}
```

On Windows, a forward-slash absolute path fails this strict check because `path.resolve()`/`path.normalize()` normalize separators to backslashes while the original string retains forward slashes.

### Actual execution order

From the current implementation and observed result:

1. Configuration loaded and validated.
2. Target Page resolved from PostgreSQL.
3. Advisory lock attempted and acquired.
4. `createCheckpointStore(config)` constructed `CheckpointStore`.
5. Constructor path validation threw `INVALID_CHECKPOINT_DIRECTORY`.
6. `finally` block released the advisory lock and client.
7. `runOperatorSyncCli` closed the pool and emitted the safe failure summary.

Because the exception occurred before `GraphClient` creation and before `createRunningLog`, no Meta API call, no Sync Log insert, no batch transaction, no Post upsert, and no checkpoint write occurred.

## 6. Post-Run Read-Only Database Verification

Verification used a separate PostgreSQL connection with `BEGIN TRANSACTION READ ONLY`, only SELECT queries, and `ROLLBACK`.

| Verification item | Result |
|---|---|
| PostgreSQL connection | **OK** |
| Target Page found | **Yes** |
| Target Page UUID matches expected | **Yes** |
| Target Page active | **Yes** |
| Total `sync_logs` rows | `0` |
| Sync Log status counts | `[]` (none) |
| `running`/`partial` Sync Logs | `0` |
| Total `posts` rows | `0` |
| Posts for target Page | `0` |
| Total `post_analysis` rows | `0` |
| `post_analysis` rows for target Page | `0` |
| Advisory locks currently granted | `0` |
| Checkpoint directory exists | **No** |
| Checkpoint file exists | **No** |

No Post was persisted by this trial because no Post was fetched or inserted.

## 7. Recommended Next Action (Not Performed)

1. Operator should decide the proper fix with separate authorization:
   - normalize the configured Windows checkpoint path in `server/.env` to use backslashes, **or**
   - adjust the checkpoint path validator to accept canonical paths on Windows.
2. Do **not** rerun the sync until the path handling is approved and corrected.
3. Do not modify schema, data, `.env`, or source code without explicit approval.
4. After correction, request fresh authorization and rerun `npm run server:sync-postgres` exactly once.

No change was made to `.env`, source code, checkpoint state, schema, or database data during this phase.

## 8. Safety Confirmation

- `npm run server:sync-postgres` was executed **exactly once**; no retry was attempted.
- No legacy Firestore sync was called.
- No Firebase/Firestore write occurred.
- Meta Graph API was **not called** because execution failed before Graph client creation; no token was transmitted by this run.
- No PostgreSQL write occurred in this phase; no INSERT, UPDATE, DELETE, TRUNCATE, ALTER, DROP, seed, or schema change was executed.
- No `post_analysis` write occurred.
- No checkpoint file or directory was created, modified, or deleted.
- `server/.env` and source code were **not modified**.
- No Access Token, Password, Secret, connection string, or raw error detail was displayed or included in this report.
- No second Sync, increased Post count, or next phase was started.

**Stop condition met. Await operator review and explicit authorization before any corrective action or retry.**
