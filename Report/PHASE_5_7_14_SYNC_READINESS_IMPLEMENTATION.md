# Phase 5.7.14 — Sync Readiness Service Implementation

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Phase type:** Source and test implementation  
**Selected design:** **Option 2 — shared read-only Sync Readiness Service** from Phase 5.7.13  
**Production execution:** **None** (no production verifier, Sync, database query, checkpoint access, or Meta call)

## 1. Executive Summary

Implemented the approved shared read-only Sync Readiness Service and integrated it into `verify-db.ts`:

- A pure readiness evaluator with no database, filesystem, network, or environment side effects.
- A caller-client-only, SELECT-only Sync Log snapshot reader that never selects `error_message`, begins/ends transactions, releases clients, or modifies Sync Logs.
- A non-mutating checkpoint inspector that reuses the shared pure validation rules without calling `CheckpointStore.read()`, `write()`, `delete()`, or `quarantine()`, and without renaming, deleting, creating, chmodding, or writing any file.
- Verifier integration preserving one client, one existing `BEGIN TRANSACTION READ ONLY` transaction, the existing rollback/release/pool shutdown path, sanitized output, and exit codes `0`/`2`/`1`.
- Focused mock/temp-directory tests covering all 21 Phase 5.7.13 scenarios plus cleanup/failure-path checks.

Under the implemented policy, the Phase 5.7.12-known shape of two completed partial logs with no running log and a checkpoint whose `syncRunId` matches the latest completed partial would classify as `state = "resumable-local"`, `status = "verified"`, `partialLogs = 2`, and `externalValidation = "not-checked"`. Production state was not re-read or verified in this phase.

## 2. Implemented Components

### 2.1 Pure Readiness Evaluator

**File:** `server/src/sync/syncReadiness.ts` (new)

Exports:

- `evaluateSyncReadiness(input)`: pure policy evaluation.
- `createUnavailableSyncLogSnapshot()` and `createNotCheckedCheckpointSnapshot()`: fail-closed default snapshot factories.
- Safe result/snapshot TypeScript types.

The evaluator accepts only sanitized snapshot inputs (target Page identities, expected Graph API version, Sync Log snapshot, checkpoint snapshot) and returns:

- `status`: `verified` or `incomplete`
- `state`: `clear`, `resumable-local`, `review-required`, or `not-checked`
- `runningLogs`, `partialLogs`, `failedLogs`
- `latestPartialLogId` (only from validated UUID entries; never raw rows or error text)
- `checkpoint` with `status`, `matchesLatestPartial`, and boolean validation flags:
  `schemaValid`, `formatVersionMatches`, `pageMatches`, `graphApiVersionMatches`, `syncRunIdValid`, `pageOrdinalValid`, `continuationValid`, `credentialsAbsent`, plus a fixed safe `reasonCode`
- `externalValidation: "not-checked"`
- `blockers`: deduplicated fixed safe codes only.

Implemented blocker codes:

- `READINESS_CONFIGURATION_UNAVAILABLE`
- `SYNC_LOGS_UNAVAILABLE`
- `SYNC_LOGS_MALFORMED`
- `RUNNING_SYNC_LOG`
- `MALFORMED_PARTIAL_LOG`
- `PARTIAL_WITHOUT_CHECKPOINT`
- `PARTIAL_WITHOUT_COMPLETED_LOG`
- `CHECKPOINT_NOT_CHECKED`
- `CHECKPOINT_UNREADABLE`
- `CHECKPOINT_INVALID`
- `CHECKPOINT_PAGE_MISMATCH`
- `CHECKPOINT_GRAPH_VERSION_MISMATCH`
- `ORPHAN_CHECKPOINT`
- `CHECKPOINT_LATEST_PARTIAL_MISMATCH`

Implemented policy outcomes:

| Condition | `state` | `status` |
|---|---|---|
| No running/partial logs and no checkpoint (historical failed logs allowed as informational) | `clear` | `verified` |
| Latest completed target-Page partial matches a fully valid target-Page/API checkpoint; no running/anomalous logs | `resumable-local` | `verified` |
| Running log, malformed partial, missing/invalid/unreadable/mismatched checkpoint, partial without checkpoint, orphan checkpoint, or mismatch to older/missing/failed/success log | `review-required` | `incomplete` |
| Unknown/unavailable/malformed config, Sync Log snapshot, or unchecked checkpoint | `not-checked` | `incomplete` |

Completed partial ordering is deterministic: `completedAt DESC`, then `startedAt DESC`, then `id DESC`. Only the latest completed target-Page partial must match the checkpoint; older completed partials remain non-blocking history. UUID matching is case-insensitive, and emitted IDs are lower-cased validated UUIDs.

### 2.2 Read-only Sync Log Snapshot

**File:** `server/src/sync/syncLogSnapshot.ts` (new)

- Accepts a caller-provided query client; runs exactly two `SELECT` statements on that client.
- Never begins, commits, rolls back, releases, closes, or owns a transaction/pool.
- Never selects `error_message`, continuation data, tokens, or raw error content; never mutates Sync Logs.
- Query 1: global `running` count (fail closed for any writer) and target-Page `failed` count using `$1::uuid`.
- Query 2: reads `id, page_id, status, fetched_count, inserted_count, updated_count, failed_count, started_at, completed_at` for partial rows with deterministic SQL ordering. Target-Page records are the only ones emitted as completed partials.
- Detects malformed partial records (missing/null completion timestamp, negative/invalid counters, invalid UUIDs/timestamps, non-partial record shapes) separately from malformed snapshot/result shapes (non-numeric counts, unexpected statuses, null rows, non-array results).
- Does not lowercase/normalize stored statuses; only exact `partial` rows are accepted as partials.

### 2.3 Non-mutating Checkpoint Inspection

**File:** `server/src/sync/checkpointInspection.ts` (new)

- Validates configured absolute directory safety, rejecting traversal/root paths and symlinks/non-directories along the directory chain.
- Rejects non-regular checkpoint paths and symlinks; reads only with `O_RDONLY | O_NOFOLLOW` where supported, verifies the opened handle is a regular file, and closes it in `finally`.
- Parses JSON and reuses the extracted pure `validateCheckpoint()` rules for exact schema, format version `1`, target Page ID, expected Graph API version, UUID run ID, positive ordinal, timestamp, Graph URL host/path, and credential/token/Bearer restrictions.
- Returns only status, boolean validation flags, fixed safe reason codes, and a validated UUID run ID. Never returns the continuation URL, cursor/query value, token, raw file content, or raw exception text.
- Never calls `CheckpointStore.read()`, `write()`, `delete()`, or `quarantine()`. Never renames, deletes, creates, writes, or chmods any file or directory.
- Missing checkpoint file/directory returns `status = "absent"` (not an error, not a quarantine). Invalid content returns `invalid`; I/O/permission errors return `unreadable`.

**File:** `server/src/sync/checkpointStore.ts` (minimal change)

- Exported the existing pure `validateCheckpoint()` function with a clarifying comment. No existing validation rule or `CheckpointStore` behavior was changed.

### 2.4 Verifier Integration

**File:** `server/src/db/verify-db.ts`

- Added optional `VerificationReadinessOptions` (`expectedGraphApiVersion`, `inspectCheckpoint()`), keeping the existing `runReadOnlyVerification(pool, trackedPageId, writeLine)` call shape compatible.
- Replaced the old aggregate sync-state gate with the shared `readSyncLogSnapshot()` + `inspectCheckpoint()` + `evaluateSyncReadiness()` pipeline.
- Readiness snapshot queries run **only** when:
  - readiness options were provided,
  - the configured/tracked Page check and target Page row are fully verified (target external ID, target internal UUID, active),
  - all required Sync Log readiness columns exist.
- Otherwise the evaluator receives unavailable/not-checked snapshots and fails closed (`not-checked` / `incomplete`), never verified.
- All readiness SELECTs run on the same existing client inside the existing `BEGIN TRANSACTION READ ONLY` transaction. The existing `ROLLBACK`, `client.release()`, and `pool.end()` cleanup path and sanitized `failed` stage/error-code output are unchanged.
- `main()` loads `loadSyncConfig()` and passes the configured Graph API version and a non-mutating `inspectCheckpointSnapshot()` closure. Configuration/startup failure remains the existing sanitized configuration failure path (exit `1`).
- Result shape keeps `runningLogs`, `partialLogs`, `state`, and `status`, and adds `failedLogs`, `latestPartialLogId`, `checkpoint`, `externalValidation`, and `blockers`. `partialLogs` remains visible for historical transparency.

## 3. Focused Tests

**File:** `tests/phase-5-7-14-sync-readiness.test.mjs` (new)

Uses only synthetic IDs/credentials, mock query clients, and temporary directories. No production database, `.env`, checkpoint, Meta client, or network access is used.

**File:** `tests/phase-5-4-8-3-enhanced-read-only-verifier.test.mjs` (updated)

- Updated the existing mock verifier harness for the two new SELECT snapshot statements.
- Passed an explicit synthetic absent checkpoint and Graph API version through the new optional readiness options.
- Preserved the existing assertion that historical running/partial data requires review.

### Scenario coverage (Phase 5.7.13 matrix)

| # | Scenario | Focused coverage |
|---|---|---|
| 1 | No running/partial logs, no checkpoint | Verifier `clear` / `verified` / exit `0` test |
| 2 | One completed partial with matching checkpoint | Verifier and evaluator `resumable-local` / `verified` / exit `0`; `externalValidation = not-checked` |
| 3 | Multiple partials, latest referenced | Evaluator/verifier ordering test, two-partial `resumable-local`, older partial non-blocking and latest ID reported |
| 4 | Partial with no checkpoint | Verifier blocker `PARTIAL_WITHOUT_CHECKPOINT`, exit `2` |
| 5 | Checkpoint references missing log | Verifier/evaluator mismatch blocker |
| 6 | Checkpoint references failed log | Verifier/evaluator mismatch blocker, no failed log mutation |
| 7 | Checkpoint references success log | Verifier/evaluator mismatch blocker |
| 8 | Checkpoint Page mismatch | Inspector `CHECKPOINT_PAGE_MISMATCH` flag/reason and verifier blocker |
| 9 | Checkpoint API version mismatch | Inspector `CHECKPOINT_GRAPH_VERSION_MISMATCH` flag/reason and verifier blocker |
| 10 | Corrupt checkpoint / non-regular / symlink | Corrupt JSON unchanged, no quarantine/temp file, `CheckpointStore` methods patched to fail if called; directory-path rejection; symlink/junction rejection |
| 11 | Running log exists | Verifier/evaluator `RUNNING_SYNC_LOG`, `review-required` even with matching checkpoint |
| 12 | Failed historical log only | `clear` / `verified` / exit `0`, failed count informational, no `error_message` selected |
| 13 | Checkpoint points to older partial | Verifier/evaluator mismatch blocker |
| 14 | Orphan checkpoint with no partial | Verifier/evaluator `ORPHAN_CHECKPOINT` |
| 15 | Partial with null completion timestamp | Snapshot malformed-partial detection and verifier `MALFORMED_PARTIAL_LOG` |
| 16 | Credential-bearing checkpoint | Inspector credential rejection; verifier output contains no fake token/cursor/URL |
| 17 | Malformed sync-state result | Non-numeric count and unexpected-status tests => `not-checked` / `SYNC_LOGS_MALFORMED` |
| 18 | Read-only SQL and transaction guard | Assertions on one client, single `BEGIN TRANSACTION READ ONLY`, single `ROLLBACK`, SELECT-only new SQL, no write keywords, release/pool-end unchanged |
| 19 | No checkpoint side effects | Before/after directory listing, size, mtime, SHA-256 for valid and corrupt checkpoints; no file created/renamed/chmodded |
| 20 | Missing sync columns or target Page unavailable | Verifier `syncState` `not-checked` / `incomplete`, exit `2`, no readiness snapshot query |
| 21 | Existing failure path remains safe | Injected query and rollback/release/pool-end failures => exit `1`, sanitized fixed stage/error codes, cleanup still runs once each |

Additional assertions: `globalThis.fetch` is stubbed/observed during the two-partial verifier test with zero calls; all checkpoint inspection snapshots are scanned for absence of URL/host/cursor/token markers; snapshot SQL is checked for absence of `error_message` and write/transaction-control keywords.

## 4. Validation Results

All commands were run locally in the repository root using mocks/temp directories only.

| Validation | Command | Result |
|---|---|---|
| Focused readiness tests | `node --import tsx --test tests/phase-5-7-14-sync-readiness.test.mjs` | **PASS** — 62 tests, 62 pass, 0 fail, 0 skipped, exit `0` |
| Focused + relevant existing tests | `node --import tsx --test tests/phase-5-7-14-sync-readiness.test.mjs tests/phase-5-4-6-1-read-only-verifier.test.mjs tests/phase-5-4-8-3-enhanced-read-only-verifier.test.mjs tests/phase-5-3-4-sync-log-repository.test.mjs tests/phase-5-3-5-checkpoint-store.test.mjs tests/phase-5-3-6-sync-service.test.mjs tests/phase-5-3-7-ingestion-integration.test.mjs tests/phase-5-3-8-security-remediation.test.mjs` | **PASS** — 189 tests, 187 pass, 0 fail, 2 pre-existing Windows/POSIX skips in checkpoint-store tests, exit `0` |
| Server TypeScript check | `npm run server:typecheck` | **PASS** — exit `0` |
| Project TypeScript lint | `npm run lint` | **PASS** — exit `0` |
| Production client build | `npm run build` | **PASS** — exit `0`; Vite emitted its existing non-failing `configLoader` `__dirname` warning and chunk-size warning |
| Whitespace/conflict check | `git diff --check` | **PASS** — exit `0`; only Git LF/CRLF informational warnings |

## 5. Worktree and Safety Confirmation

- Phase 5.7.14 added:
  - `server/src/sync/syncReadiness.ts`
  - `server/src/sync/syncLogSnapshot.ts`
  - `server/src/sync/checkpointInspection.ts`
  - `tests/phase-5-7-14-sync-readiness.test.mjs`
  - `Report/PHASE_5_7_14_SYNC_READINESS_IMPLEMENTATION.md`
- Phase 5.7.14 modified only:
  - `server/src/db/verify-db.ts`
  - `server/src/sync/checkpointStore.ts` (pure validator export)
  - `tests/phase-5-4-8-3-enhanced-read-only-verifier.test.mjs`
- Pre-existing unrelated uncommitted worktree changes and reports were preserved untouched.
- No production PostgreSQL connection or SQL execution occurred.
- No production checkpoint was read, inspected, renamed, quarantined, or modified.
- `server/.env` was not opened or displayed.
- No Meta Graph API, Firestore, Facebook Sync, scheduler, monitoring UI, or Phase 5.8 work occurred.
- `npm run server:verify-db` and all Sync entry points were **not** executed in this phase.
