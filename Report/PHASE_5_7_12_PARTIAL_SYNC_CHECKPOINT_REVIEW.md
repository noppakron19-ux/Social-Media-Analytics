# Phase 5.7.12 — Partial Sync Log & Checkpoint Review (Read-only)

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Strictly read-only investigation of the two `partial` Sync Logs and the current checkpoint's consistency with the latest controlled ingestion run.  
**Overall recommendation:** **PASS** — both partial logs are explained by the known controlled runs; the checkpoint is valid, credential-free, and fully consistent with the latest partial log; no running or unexplained partial logs exist. The checkpoint is safe to resume only under a future, separately authorized Facebook Sync (no Sync was run in this phase).

## 1. Executive Summary

- **Partial logs:** Both reported `partial` Sync Logs match the two known historical successful controlled run IDs, belong to the target Page UUID, are closed with `completed_at`, have no error message, and each recorded exactly 1 fetched / 1 inserted / 0 updated / 0 failed row (2 posts inserted in total across the two runs).
- **No unexplained logs:** `running_count = 0` and `partial_count = 2`; the two known partial logs account for all partial rows. No running or unexplained partial log remains.
- **Checkpoint location:** `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint\.facebook-sync-checkpoint.json`
- **Checkpoint validation:** File exists as a regular non-symlink file (1,349 bytes); exact 7-key schema; format version `1`; target Page ID matches; Graph API version matches configured value; `syncRunId` equals the latest partial Sync Log ID; `pageOrdinal = 3` matches historical progress; `updatedAt` is valid and aligns with file `mtime` and the latest log completion; continuation URL is present and passes all path/host/query/credential checks.
- **No secrets in checkpoint:** Forbidden query keys = 0; configured token leak = false; Bearer pattern = false; URL userinfo = false; no token, credential, or secret was found. Continuation URL and cursor values are **not** reproduced in this report.
- **Ownership/ACL:** File and directory owner is the current Windows user; ACLs contain only inherited Allow rules for the current user, SYSTEM, and Administrators (3 rules total, 0 Deny, 0 other principals). No permissions were changed.
- **Checkpoint read side effect finding:** `CheckpointStore.read()` is read-only for a valid file, but on invalid/corrupt/symlink content it **renames/quarantines** the file. Therefore this review did **not** call `CheckpointStore.read()`; it performed direct read-only validation without triggering any quarantine or write.

## 2. Static Inspection

Files inspected statically:

- `server/src/sync/checkpointStore.ts`
- `server/src/sync/syncLogRepository.ts`
- `server/src/sync/syncService.ts`
- `server/src/config/env.ts`
- Supporting: `server/src/sync/syncConfig.ts` (checkpoint path configuration)

### 2.1 Exact Checkpoint File Location and Storage Rules

- `META_SYNC_CHECKPOINT_PATH` provides an absolute directory path; `loadSyncConfig()` rejects relative paths (`server/src/sync/syncConfig.ts`, lines 71–74).
- The checkpoint file name is the fixed constant `CHECKPOINT_FILE_NAME = '.facebook-sync-checkpoint.json'` (`checkpointStore.ts`, line 8).
- Resolved location from the current configured environment (derived without printing environment secrets):

  `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint\.facebook-sync-checkpoint.json`

- `CheckpointStore` constructor validates that the directory is absolute, normalized, not a filesystem root, and contains no `..` traversal (`checkpointStore.ts`, lines 57–71, 151–156). `read()` further checks each directory path segment with `lstat` and rejects symlinks/non-directories (`assertDirectoryExistsSafely`, lines 239–255).
- Writes use a unique temporary file in the same directory opened with exclusive create (`wx`) and mode `0o600`, flush with `sync()`, atomic `rename`, best-effort directory sync, and best-effort `chmod 0600` (`checkpointStore.ts`, lines 196–220, 293–313).

### 2.2 Checkpoint Schema and Validation Rules

`SyncCheckpoint` schema (`checkpointStore.ts`, lines 26–34) and `validateCheckpoint` (lines 111–143) require:

| Field | Rule |
|---|---|
| Exact key set | Exactly 7 keys: `formatVersion`, `pageId`, `graphApiVersion`, `syncRunId`, `pageOrdinal`, `continuationUrl`, `updatedAt` (no extra or missing keys) |
| `formatVersion` | Must equal `CHECKPOINT_FORMAT_VERSION` (`1`) |
| `pageId` | Must equal configured `config.pageId` (external Page ID) |
| `graphApiVersion` | Must equal configured `config.graphApiVersion` |
| `syncRunId` | String matching UUID pattern (`[1-8]` version nibble, `[89ab]` variant nibble) |
| `pageOrdinal` | Safe integer ≥ 1 |
| `updatedAt` | String matching ISO-8601 timezone-aware timestamp pattern and `Date.parse` finite |
| `continuationUrl` | Non-empty string ≤ 8,192 characters; valid URL; `https:`; hostname `graph.facebook.com`; empty port, username, password, hash; path exactly `/<graphApiVersion>/<pageId>/published_posts`; no forbidden query parameter names (`access_token`, `authorization`, `client_secret`, `appsecret_proof`, `password`, `secret`, `api_key`, `key`, `oauth_token`, `signature`, normalized for punctuation/case); query values must not contain the configured Page access token (raw or URL-encoded) or a `Bearer ` pattern |

### 2.3 Checkpoint Run ID → Sync Log ID Mapping; Partial Creation and Resume

- **Mapping:** `checkpoint.syncRunId` is a UUID expected to equal a `public.sync_logs.id`. `SyncService` looks up that log by ID and requires its `page_id` to equal the resolved internal Page UUID (`syncService.ts`, lines 169–209, 177–188).
- **Resume from `running` log:** If the referenced log still exists with status `running` and matching `page_id`, the service reuses that log ID and `checkpointOwnerRunId` (lines 178–184).
- **Resume from `partial` log:** If the referenced log has status `partial` and matching `page_id`, the service creates a **new** `running` Sync Log (`adoptedLog`), atomically rewrites the checkpoint with `syncRunId = adoptedLog.id` and a new `updatedAt`, and only then continues pagination using the checkpoint continuation URL (lines 185–205). The old `partial` log stays `partial` as history; counters cannot be incremented on it because `SyncLogRepository.incrementCounters` requires `status = 'running'` (`syncLogRepository.ts`, lines 136–150).
- **Unverified ownership:** If the referenced log is missing, belongs to another Page, or has any other status (e.g. `failed`/`success`), the service flags `CHECKPOINT_RUN_OWNERSHIP_UNVERIFIED` / `CHECKPOINT_CONFIG_OR_RUN_MISMATCH` and the resulting run fails (lines 169–175, 206–216).
- **Partial creation:** During a run, whenever `nextContinuationUrl` exists, the service writes the checkpoint with `syncRunId: logId`, `pageOrdinal: pageOrdinal + 1`, and the new continuation URL (`syncService.ts`, lines 310–323), then increments `pageOrdinal` (line 331). If pagination is not completed (`hasMorePages`), or if recoverable failures/failed rows occur with committed posts, the final status becomes `partial` (`syncService.ts`, lines 341–365).
- **Status transitions:** `SyncLogRepository.complete` updates only a `running` log, sets `completed_at = now()`, and enforces completion facts: `success` requires `failedRows = 0` and `hasMorePages = false`; `partial` without more pages requires committed posts > 0 and recoverable failures > 0; `failed` requires committed posts = 0 (`syncLogRepository.ts`, lines 174–213). Logs already closed as `partial` are not reopened or mutated by normal resume logic.
- **When checkpoint is absent:** `read()` returns `null`, and a new Sync Log starts with `pageOrdinal` default `1` and no continuation URL (`syncService.ts`, lines 227–228).

### 2.4 Side Effects of Reading the Checkpoint

- For a **valid regular file**, `CheckpointStore.read()` performs only read-only operations: directory `lstat`s, file `lstat`, open with `O_RDONLY | O_NOFOLLOW`, `stat`, read, JSON parse/validate, and close (`checkpointStore.ts`, lines 158–194, 239–255).
- However, `read()` is **not side-effect-free in failure cases**:
  - If the file is a symlink or not a regular file (line 168–171), or opening/reading/parsing/validation yields a `CheckpointStoreError`, `SyntaxError`, or `ELOOP` (lines 182–187), it calls `quarantine()` (lines 284–291), renaming the file to `.facebook-sync-checkpoint.corrupt.<timestamp>.<uuid>.json` before throwing `CorruptedCheckpointError`.
  - Non-missing directory/file `lstat` failures or non-classified read errors return errors such as `CHECKPOINT_DIRECTORY_UNSAFE` / `CHECKPOINT_READ_FAILED` without quarantine, but permission/ownership assumptions still apply.
- Because of this possible quarantine side effect, the inspection in Section 4 used direct read-only filesystem/JSON/URL validation instead of calling `CheckpointStore.read()`. No checkpoint file was renamed or modified.

## 3. Read-Only PostgreSQL Inspection

### 3.1 Safety Measures and SQL

- Executed through normal Windows PowerShell from the project root using the existing PostgreSQL pool configuration (no `.env` values printed).
- Every SQL statement was statically checked to be `SELECT`-only before connecting; no INSERT/UPDATE/DELETE/DDL/other write statements were issued.
- Transaction sequence on one checked-out client:
  1. `BEGIN TRANSACTION READ ONLY`
  2. Guard query:
     ```sql
     SELECT current_setting('transaction_read_only') AS transaction_read_only,
            current_database() AS current_database;
     ```
     Confirmed `transaction_read_only = 'on'` and `current_database() = 'social_analytics'` **before** any further query.
  3. Targeted SELECT for only the two known IDs (bound as `$1::uuid`, `$2::uuid`) from `public.sync_logs` returning `id, page_id, status, fetched_count, inserted_count, updated_count, failed_count, started_at, completed_at`, and a server-side `CASE` classification of `error_message` (`absent` / `safe_code_only` / `redacted_non_code_or_long`) without returning the raw message text.
  4. Aggregate SELECT of `running` and `partial` counts across `public.sync_logs` only (no unrelated records returned).
  5. `ROLLBACK`, client release, pool shutdown.
- Cleanup completed without error; the tool returned normal result JSON (`status: ok`) with no rollback/release/shutdown error codes.
- The historical failed Meta-authentication log was **not** queried, per the "inspect only the two partial Sync Logs" scope.

### 3.2 Findings for the Two Partial Sync Logs

| Sync Log ID | Known historical run | Status | Page ID matches target UUID | Counters (fetched / inserted / updated / failed) | `started_at` (UTC) | `completed_at` (UTC) | Safe error classification |
|---|---|---|---|---|---|---|---|
| `1d7d5240-8147-4ddb-87a1-005250186dd3` | First successful controlled ingestion | `partial` | Yes | `1 / 1 / 0 / 0` | `2026-12-28T01:58:49.125Z` | `2026-12-28T01:58:50.252Z` | `absent` (no error message; `error_message IS NULL`) |
| `e69bf6b4-c349-4ada-87a2-f2b47142e9e1` | Controlled continuation | `partial` | Yes | `1 / 1 / 0 / 0` | `2026-12-28T02:14:53.425Z` | `2026-12-28T02:14:54.582Z` | `absent` (no error message; `error_message IS NULL`) |

Both rows belong to target internal Page UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697`, have non-null `completed_at`, and contain no error message.

### 3.3 Comparison with Known History and Unexplained-Log Check

- Returned IDs exactly match the two known historical successful controlled run IDs provided in the task; no extra ID is present.
- Each run inserted exactly 1 post (`inserted_count = 1`), totaling 2 inserted posts across the two runs, consistent with the known historical ingestion.
- The chronological order matches history: first controlled ingestion (`01:58:49Z–01:58:50Z`) then controlled continuation (`02:14:53Z–02:14:54Z`).
- Aggregate sync-log status counts:
  - `running_count = 0`
  - `partial_count = 2`
- **Conclusion:** Both partial logs are expected controlled-test runs; there are **no running logs** and **no unexplained partial logs**.

## 4. Checkpoint Inspection

### 4.1 File Existence, Location, and Integrity

| Property | Result |
|---|---|
| Path | `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint\.facebook-sync-checkpoint.json` |
| Directory chain safety | Safe: directory constructor accepted; all path segments are non-symlink directories |
| File exists | Yes |
| File type | Regular file; not a symbolic link |
| Size | 1,349 bytes |
| Link count | 1 |
| SHA-256 | `dd28b168a58b1c143a3cda1494e65426f7157ffacd7e9088c5e8f36632439889` |
| File `mtime` (UTC) | `2026-12-28T02:14:54.574Z` |
| JSON parse | Valid JSON object |

Direct inspection opened the file with read-only access (no quarantine path executed) and did not modify its contents, timestamps, permissions, or ownership.

### 4.2 Schema and Field Validation

| Check | Result |
|---|---|
| Exact 7-key schema | **Valid** — exact key set present, unexpected keys = 0 |
| `formatVersion` | **Valid** — `1` |
| `pageId` | **Valid** — matches target external Page ID `472557406152242` and configured Page ID |
| `graphApiVersion` | **Valid** — matches configured Graph API version format/reference |
| `syncRunId` | **Valid UUID** — `e69bf6b4-c349-4ada-87a2-f2b47142e9e1` |
| `syncRunId` matches latest partial log | **Yes** — equals the controlled continuation Sync Log ID `e69bf6b4-c349-4ada-87a2-f2b47142e9e1`; does not equal the earlier partial log ID `1d7d5240-8147-4ddb-87a1-005250186dd3` |
| `pageOrdinal` | **Valid** — `3`, matching the historical progress state |
| `updatedAt` | **Valid** — `2026-12-28T02:14:54.566Z`; valid timestamp; aligns with file `mtime` (`02:14:54.574Z`) and latest log `completed_at` (`02:14:54.582Z`) |
| Continuation state | **Present and valid** — continuation URL present, valid Graph host/path/API version/Page ID, 3 query parameters, cursor-like parameter present (values not shown) |
| Overall schema validation | **Passed** |

### 4.3 Credential/Secret Absence

| Check | Result |
|---|---|
| Forbidden query keys in continuation URL | 0 |
| Configured Page access token leak (raw or URL-encoded) in file/URL | No |
| `Bearer` pattern in file/URL | No |
| URL username/password present | No |
| Unexpected top-level keys | 0 |
| Credential checks overall | **Clean** — no token, credential, or secret present |

Per restrictions, the continuation URL, query parameter values, and cursor values are not reproduced in this report.

### 4.4 Ownership/ACL and Integrity Assessment

Read-only ACL inspection (no permission changes) of both the checkpoint file and its directory produced identical summaries:

| Property | File | Directory |
|---|---|---|
| ACL readable | Yes | Yes |
| Owner category | Current Windows user | Current Windows user |
| Access rules | 3 Allow, 0 Deny | 3 Allow, 0 Deny |
| Inherited vs explicit rules | 3 inherited, 0 explicit | 3 inherited, 0 explicit |
| Principal categories | 1 current user, 1 SYSTEM, 1 Administrators, 0 other principals | 1 current user, 1 SYSTEM, 1 Administrators, 0 other principals |
| Inheritance protected | No (inheritance in effect) | No (inheritance in effect) |

- Integrity evidence: regular non-symlink file, single hard link, readable, parseable valid JSON, exact schema, valid continuation URL, SHA-256 recorded above. No file modification occurred.
- The ACLs rely on inherited user-profile directory permissions rather than an explicitly protected ACL; only current user/SYSTEM/Administrators are present, with no other principals.

## 5. Consistency Assessment

### 5.1 Are Both Partial Logs Expected Controlled-Test Runs?

**Yes.** Both match the known successful controlled run IDs, belong to the target Page, have `partial` status with clean counters (one inserted post each), have completion timestamps, and have no error message. No other partial or running logs exist.

### 5.2 Does the Latest Partial Log Match the Checkpoint?

**Yes.**
- Latest partial log ID: `e69bf6b4-c349-4ada-87a2-f2b47142e9e1` (completed `02:14:54.582Z`).
- Checkpoint `syncRunId`: `e69bf6b4-c349-4ada-87a2-f2b47142e9e1` (updatedAt `02:14:54.566Z`, file mtime `02:14:54.574Z`).
- Checkpoint `pageOrdinal = 3` matches historical progress.
- The checkpoint write timestamp falls just before the latest log's `completed_at`, consistent with the checkpoint being written during the continuation run before the log was finalized as `partial`.
- The checkpoint's continuation URL is present and valid (cursor state exists), and its Page/version fields match the target configuration.

### 5.3 Is the Checkpoint Safe to Resume?

**Yes, from a consistency and local validation perspective — subject to a future separately authorized Sync run.**

- The checkpoint schema is valid, the Page/version match, the continuation URL is well-formed and credential-free, and `syncRunId` points to the latest `partial` log for the target Page.
- `SyncService` when next authorized would:
  1. Resolve the target Page and acquire the advisory lock.
  2. Read and validate the checkpoint.
  3. Find the referenced prior log is `partial` and belongs to the target Page.
  4. Create a new `running` Sync Log and atomically rewrite the checkpoint with the new log's ID, then resume from the continuation URL.
  5. Finalize the new log after continuation, leaving the older partial logs as history.
- There are no running logs that would block or conflict, and no unexplained partial log.
- **This phase did not execute any Sync, Meta API call, checkpoint write, or Sync Log update.** Actual continuation success depends on external conditions (e.g., token validity and cursor freshness) that cannot be verified under the no-Meta-API restriction.

### 5.4 Remaining Risks and Limitations

1. **Historical partial logs remain by design.** The two partial logs were not modified. Because `verify-db.ts` reports `syncState` as `incomplete` when any `partial` logs exist, the earlier Phase 5.7.11 preflight will remain `INCOMPLETE` (`partialLogs: 2`) unless the historical partial-log state is separately addressed per operational policy. This review does not authorize modifying logs.
2. **Continuation URL freshness is unverified externally.** Local validation confirms URL format, host/path, cursor-like parameters, and absence of credentials, but not whether Meta still accepts the cursor. That requires a live Meta call/Sync, which was prohibited here and requires separate authorization.
3. **Checkpoint `read()` can quarantine invalid files.** Future sync code reading a corrupted/symlinked/invalid checkpoint will rename it to a `.corrupt.*` quarantine file before throwing. The file is valid today, so a normal read would not quarantine it; any future inspection should remain aware of this behavior.
4. **Windows ACL relies on inheritance.** The file and directory inherit ACLs from the user profile (current user, SYSTEM, Administrators only). No other principals and no Deny rules are present; this is reasonable for a single-user profile but not an explicitly protected custom ACL.
5. **Partial logs' completion is historical.** Both logs recorded successful page-level commits with continuation remaining; they are closed, so resuming will create a new log rather than mutate them. No unexplained remains.

## 6. Overall Recommendation

**PASS**

The two partial Sync Logs are fully explained by the known controlled ingestion and continuation runs, match the known historical IDs, and are the only partial logs present; no running logs exist. The checkpoint is valid, intact, credential-free, points to the latest partial Sync Log, carries `pageOrdinal = 3` and a valid continuation state, and is consistent with historical progress. Subject to a future separately authorized Sync execution, the checkpoint is safe to resume, with the remaining risks noted in Section 5.4 (notably historical partial logs keeping `verify-db` syncState `incomplete`, and external cursor/token validity not tested here).

## 7. Safety Confirmation

- Strictly read-only PostgreSQL access: all SQL statements were `SELECT` only; `BEGIN TRANSACTION READ ONLY` was used; `transaction_read_only = on` was confirmed before further queries; transaction ended with `ROLLBACK`, followed by client release and pool shutdown.
- No database writes, DDL, Sync Log modifications, or unrelated log records.
- No Meta API requests and no Facebook Sync execution.
- No checkpoint modification, reset, advance, quarantine, or permission change.
- `server/.env` was not displayed or modified; no tokens, credentials, connection strings, raw continuation URLs, cursor values, or full error messages were exposed.
- No Scheduler enablement or execution.
- Phase 5.8 was not started.
- Only this report was added to the repository: `Report/PHASE_5_7_12_PARTIAL_SYNC_CHECKPOINT_REVIEW.md` (temporary inspection scripts outside the repository were removed).
