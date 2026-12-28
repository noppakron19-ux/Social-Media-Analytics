# Phase 5.8.1 — Automatic Scheduled Sync Design & Safety Audit

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Phase type:** Static audit and design only  
**Implementation status:** No source, configuration, database, checkpoint, or scheduler changes made  
**Production status used as context only:** Phase 5.7.15 verified local readiness (`resumable-local`; `runningLogs = 0`, `partialLogs = 2`, `failedLogs = 1`; checkpoint valid and matching the latest partial; `externalValidation = "not-checked"`)

> No Sync, Meta API call, Firestore access, production PostgreSQL connection, `server/.env` read, production checkpoint access, scheduler activation, or production data change occurred in this phase.

## 1. Executive Summary

### Recommendation

Implement the automatic sync as an **explicitly opt-in, in-process scheduler inside the existing Node.js backend process**, reusing the existing `SyncService` unchanged.

The scheduler should be a thin lifecycle and policy layer:

1. **Configuration is opt-in and fail-closed.**
   - Default `SYNC_SCHEDULER_ENABLED=false`.
   - A configurable 5-field cron expression and IANA timezone, defaulting to a daily schedule in `Asia/Bangkok`.
   - Invalid/missing scheduler or sync configuration prevents the scheduler from arming; it does not crash the read-only API process.

2. **Startup readiness is mandatory.**
   - Before any timer is armed, run a read-only readiness probe using the shared Sync Readiness Service (`readSyncLogSnapshot`, non-mutating `inspectCheckpointSnapshot`, `evaluateSyncReadiness`).
   - Only `status = "verified"` with `state = "clear"` or `state = "resumable-local"` and zero blockers may arm the scheduler.
   - `review-required`, `not-checked`, configuration errors, or readiness probe failures leave the scheduler disabled. The HTTP API may still run; scheduled sync does not.

3. **Every scheduled tick rechecks readiness before running.**
   - This prevents a previously ready process from starting a Meta sync after the state became blocked by a manual run, a running log, a malformed partial log, or an invalid checkpoint.
   - The readiness probe is read-only and does not call the full verifier, because the verifier performs additional schema checks and calls `pool.end()`.

4. **Reuse existing ingestion without duplication.**
   - Each due tick invokes `SyncService.run(signal)` from the existing service.
   - `SyncService` keeps ownership of advisory locking, Sync Log lifecycle, checkpoint writes/deletion, Meta pagination, Postgres batch transactions, and bounded Graph API retries.
   - No new sync logic is added to the scheduler.

5. **Two independent overlap guards.**
   - In-process single-flight guard prevents two scheduled callbacks from running concurrently.
   - Existing PostgreSQL session advisory lock (`pg_try_advisory_lock`) prevents overlap across processes, including a manual `npm run server:sync-postgres` CLI run.
   - `already_running` is an informational skip, not an error and not retried.

6. **No immediate run and no catch-up.**
   - Enabling or restarting the process never triggers an immediate Meta sync.
   - The first run is the next future cron occurrence.
   - Missed runs while the process was stopped/suspended are not replayed. A stale/late timer callback beyond a small tolerance is skipped and the next occurrence is armed.

7. **Safe failure handling.**
   - Existing Meta transport retries remain bounded inside the Graph client.
   - The scheduler never retries a failed run immediately.
   - `partial` runs with continuation progress are normal and resume on the next scheduled occurrence.
   - Consecutive terminal failures trip an in-memory pause requiring operator review/restart.

8. **Graceful shutdown.**
   - Stop accepting new ticks → abort the active sync signal → close the HTTP listener → wait for the active sync to settle (bounded) → only then `pool.end()`.
   - If the grace deadline expires, exit non-zero rather than reporting clean shutdown. A remaining `running` Sync Log will make the next startup readiness check `review-required` rather than silently continuing.

9. **No public trigger endpoint.**
   - No route is added to `app.ts` or any router.
   - Manual operations remain through the existing local CLI `npm run server:sync-postgres`.
   - No scheduler status/trigger endpoint is exposed in Phase 5.8.2.

### Why this fits the current system

- The backend already owns the production PostgreSQL pool and has a single `server:start` entry point.
- `SyncService` is already dependency-injectable, accepts an `AbortSignal`, returns sanitized results, and protects concurrent reads/writes with a page-scoped Postgres advisory lock.
- The shared readiness components already distinguish local resumability, and the non-mutating checkpoint inspector prevents readiness checks from quarantining or rewriting files.
- The current deployment is a single local Windows backend process; an in-process scheduler removes the manual CLI step without adding a second service unit or new HTTP surface.

An optional dedicated worker process can reuse the same scheduler module later if operational isolation is needed. It is not required for Phase 5.8.2 and is not recommended as the first implementation.

---

## 2. Current Architecture Audit

### 2.1 Existing `SyncService`

**File:** `server/src/sync/syncService.ts`

Audited behavior:

- `SyncService.run(signal?: AbortSignal)` loads and validates sync configuration, resolves the configured active Facebook Page, and checks the resolved external Page ID against configuration.
- **Advisory lock:** acquires a session-level PostgreSQL advisory lock using:
  - Key material: `social-media-analytics:facebook-page:<externalPageId>`
  - SHA-256 digest, first signed 64-bit integer (`readBigInt64BE(0)`).
  - Non-blocking `SELECT pg_try_advisory_lock($1::bigint) AS acquired;`.
  - Released in `finally` with `SELECT pg_advisory_unlock($1::bigint) AS released;`.
  - If unlock fails or its result is uncertain, the session client is destroyed via `release(error)` so the lock does not remain attached to a pooled session.
- **Concurrency result:** if the lock is not acquired, returns `{ status: "already_running", ... }` without reading a checkpoint or touching Meta.
- **Checkpoint ownership:**
  - Reads the checkpoint through `CheckpointStore.read()`.
  - Validates Page ID, Graph API version, and UUID run ID.
  - A matching `running` prior log can be adopted.
  - A matching `partial` prior log causes creation of a new `running` log and an atomic checkpoint ownership transfer to the new run ID before Meta access.
  - Unexpected ownership blocks the run before any Meta call.
- **Ingestion:**
  - One dedicated lock client is held for the run.
  - Each page fetch uses `GraphClient.fetchPage(continuationUrl, signal)`.
  - Each page persists posts and updates counters inside its own PostgreSQL transaction (`BEGIN`, repository work, `COMMIT`, with rollback/discard on uncertainty).
  - After a committed page with continuation, checkpoint is written atomically (validated, temp file, flush, rename, permissions best-effort).
  - At pagination completion with no failures, checkpoint is deleted only when its `syncRunId` matches the active run.
  - Final log status is `success`, `partial`, or `failed`; result contains only safe status, IDs/counters, and safe `errorCode`.
- **Failure handling in service:** catch block attempts to record/complete the log with safe status and error code, then returns a safe result; lock/unlock cleanup still runs in `finally`.

**Implication:** the scheduler must call this service rather than reproduce any lock, log, checkpoint, or ingestion step.

### 2.2 Existing CLI and operator output

**Files:** `server/src/sync/runSync.ts`, `server/src/sync/operatorCli.ts`, `package.json`

- `npm run server:sync-postgres` → `tsx server/src/sync/runSync.ts` → `runOperatorSyncCli()`.
- CLI creates the default sync service, invokes `run()`, emits a strict JSON summary with safe counters/status/error code, and closes the pool in `finally`.
- CLI exit codes:
  - `0`: `success`
  - `2`: `partial`
  - `3`: `already_running`
  - `1`: `failed` or unexpected/cleanup failure
- CLI does **not** run startup readiness checks, because readiness was historically handled by the separate verifier. The scheduler will add readiness gating around the shared service.
- The CLI directly closes the global pool, so it cannot be called as a library by the scheduler. The scheduler must invoke `SyncService` directly and leave pool ownership to the backend process.

**Recommendation:** keep CLI behavior, script, output contract, and exit codes unchanged.

### 2.3 Existing checkpoint mechanism

**Files:** `server/src/sync/checkpointStore.ts`, `server/src/sync/checkpointInspection.ts`

- `CheckpointStore`:
  - Fixed checkpoint filename inside a configured absolute directory.
  - Rejects relative paths, traversal, filesystem root, symlink/non-directory ancestors.
  - Validates exact schema, format version, Page ID, Graph API version, UUID run ID, positive ordinal, timestamp, and Graph URL host/path/credentials restrictions.
  - Writes atomically with a temporary file and rename; restricts permissions where supported.
  - **Important mutation detail:** `CheckpointStore.read()` can quarantine a corrupt/symlink/non-regular checkpoint by renaming it, and throws `CorruptedCheckpointError`. `write()` and `delete()` also invoke `read()`.
- `checkpointInspection.ts` added in Phase 5.7.14:
  - Uses `lstat` along the ancestor chain and `O_RDONLY | O_NOFOLLOW` where supported, with file `stat` verification.
  - Reuses pure `validateCheckpoint()` but never calls `CheckpointStore.read/write/delete/quarantine`.
  - Returns only safe status, boolean validation flags, fixed reason codes, and a validated run ID. Never exposes URL, cursor, token, or raw file content.
  - Never renames, deletes, creates, writes, or chmods any path.

**Implication:** readiness gating must use `inspectCheckpointSnapshot()`, never `CheckpointStore.read()`. Only after a verified readiness result may the scheduler invoke `SyncService`, which legitimately uses `CheckpointStore` during an actual sync run. A race where corruption appears after the readiness check and before `SyncService` reads the checkpoint remains governed by existing `CheckpointStore` behavior; the scheduler must not add any additional checkpoint mutation.

### 2.4 Existing Sync Readiness Service and verifier coupling

**Files:** `server/src/sync/syncReadiness.ts`, `server/src/sync/syncLogSnapshot.ts`, `server/src/sync/checkpointInspection.ts`, `server/src/db/verify-db.ts`

- `evaluateSyncReadiness()` is pure and side-effect free.
- Result contract:
  - `status`: `verified` or `incomplete`
  - `state`: `clear`, `resumable-local`, `review-required`, or `not-checked`
  - counts: `runningLogs`, `partialLogs`, `failedLogs`
  - `latestPartialLogId`, structured safe checkpoint flags, `externalValidation: "not-checked"`, and fixed safe blocker codes.
- `readSyncLogSnapshot(client, internalPageId)` executes two `SELECT` statements only on the caller-provided client:
  - Global `running` count plus target-Page `failed` count.
  - `partial` rows with deterministic ordering by `completed_at DESC NULLS LAST, started_at DESC, id DESC`.
  - Never selects `error_message`; never owns transaction/client lifecycle; no writes.
- Verifier integration:
  - Uses the same client inside `BEGIN TRANSACTION READ ONLY`.
  - Runs readiness snapshot SELECTs only after schema and target-Page readiness checks.
  - Uses the non-mutating checkpoint inspector.
  - `runReadOnlyVerification()` always performs full schema/privilege/integrity verification and calls `pool.end()` in `finally`.
  - It is a one-shot CLI verifier, **not a reusable runtime probe**.

**Critical audit finding:** the scheduler must not call `runReadOnlyVerification()`. A small shared runtime readiness runner is needed that composes the existing snapshot reader, checkpoint inspector, and evaluator inside its own read-only transaction and does **not** call `pool.end()`.

### 2.5 Backend lifecycle audit

**Files:** `server/src/index.ts`, `server/src/app.ts`, `server/src/db/pool.ts`, `server/src/config/env.ts`

- `index.ts` starts Express on `127.0.0.1` and handles `SIGINT`/`SIGTERM`.
- Current shutdown only stops the HTTP server and calls `pool.end()` in the server-close callback. It has no scheduler stop, in-flight sync abort, or sync-drain wait.
- `app.ts` exposes only read API routers; there is no Sync/scheduler endpoint.
- `env.ts` loads `server/.env` through `dotenv` and validates API/DB settings; it does not require Meta/sync variables for the read API. Scheduler configuration must remain optional/separate so the API can still start when scheduler is disabled.
- `createDefaultSyncService()` imports the shared pool lazily. The scheduler can reuse one service instance backed by the same process pool.
- There is no cron/scheduler dependency in `package.json` today.

### 2.6 Audit findings and required handling

| # | Finding | Impact | Required handling in Phase 5.8.2 |
|---|---|---|---|
| 1 | `SyncService` already provides correct advisory lock, log, checkpoint, transaction, and Meta handling | Avoids duplicated ingestion and new correctness risks | Reuse `SyncService.run()`; do not copy ingestion logic |
| 2 | Advisory lock is session-scoped and non-blocking | Safe across scheduler and manual CLI; one run wins, other gets `already_running` | Keep lock usage unchanged; treat `already_running` as non-failure skip |
| 3 | In-process async timer callbacks need an explicit single-flight guard | Prevents overlapping callbacks even before DB lock attempt | Add scheduler-level `inFlight` state set before any async work |
| 4 | `CheckpointStore.read()` can quarantine corrupted files | Running it during readiness would mutate checkpoint state | Readiness must use `inspectCheckpointSnapshot()` only |
| 5 | `runReadOnlyVerification()` closes the pool and does full schema checks | Cannot be reused inside a long-running backend | Add a read-only runtime readiness probe using existing shared components; never call it from scheduler |
| 6 | Current `index.ts` shutdown does not coordinate sync | `pool.end()` could run while sync holds clients; abrupt stop could leave a `running` log | Stop/abort scheduler, wait for active run, then close server/pool; fail non-zero on timeout |
| 7 | Manual CLI and scheduler both call `SyncService` | Overlap is possible by design | Existing advisory lock remains the cross-process guard; scheduler must not bypass it or run ad hoc SQL |
| 8 | `SyncService` has no built-in scheduler-level timeout | A hung network call could block future ticks and shutdown | Pass a per-run `AbortSignal` with bounded timeout; keep single-flight until run settles |
| 9 | Graph client backoff sleep is not abort-aware | Shutdown can be delayed by at most the bounded backoff window (maximum 2 s per attempt) | Document; choose shutdown grace longer than max in-flight backoff and DB work |
| 10 | No public trigger route exists | Prevents unauthenticated remote Sync execution | Keep `app.ts` and routes unchanged; scheduler lifecycle is process/env controlled only |
| 11 | Scheduler runs only when backend process runs | Windows host can sleep or process can stop | Recommend a Windows service manager for always-on deployment; no automatic catch-up runs |

---

## 3. Architecture Recommendation

### 3.1 Selected option: in-process scheduler

```text
server/src/index.ts
  ├─ Express app (existing HTTP read API; unchanged)
  ├─ shared pg pool (existing)
  └─ SyncScheduler (new, opt-in)
        ├─ SchedulerConfig (env validation)
        ├─ Cron adapter (single timer; timezone-aware; no catch-up)
        ├─ Runtime readiness probe (read-only transaction + shared readiness components)
        └─ SyncService.run(signal) (existing service; unchanged)
                 ├─ Postgres advisory lock (existing)
                 ├─ CheckpointStore (existing)
                 ├─ Meta Graph client (existing)
                 └─ Post/Log repositories (existing)
```

**Responsibilities:**

- **`SyncScheduler`**
  - Lifecycle: `start()`, `stop({ abort })`, `isRunning`/state.
  - Startup readiness gate; timer arming only after verified readiness.
  - Single-flight tick lock; optional per-run timeout; consecutive failure policy.
  - Safe event logging through injected writer.
  - No direct Meta, checkpoint, Sync Log, or Post repository logic.
- **`runSyncReadinessCheck()`**
  - Opens one client, begins `BEGIN TRANSACTION READ ONLY`, resolves active target Page, runs `readSyncLogSnapshot()`, runs `inspectCheckpointSnapshot()`, calls `evaluateSyncReadiness()`, rolls back and releases.
  - Never calls `pool.end()`, never writes, never modifies checkpoints, never calls Meta.
- **Existing `SyncService`**
  - Remains the sole ingestion path and transaction/advisory-lock owner.

### 3.2 Alternatives considered

| Option | Advantages | Drawbacks | Decision |
|---|---|---|---|
| **A. In-process scheduler in existing backend** | No new process/service; reuses existing pool and startup; simple Windows operation; graceful shutdown can coordinate HTTP, sync, and pool in one place | Scheduler stops when API process stops; API process must be run as a service for always-on automation | **Recommended** |
| B. Dedicated scheduler worker process | Isolation from API restarts and CPU load; independent service lifecycle | Requires a second always-on process service; needs separate pool management; duplicate lifecycle/shutdown coordination; more Windows deployment work | Keep module reusable for later, not first implementation |
| C. Windows Task Scheduler runs CLI per tick | Very simple OS scheduling; advisory lock prevents overlap | No startup readiness check today; no shared service abort/drain; process-per-run overhead; easy misconfiguration; harder central logging/state | Not recommended |
| D. Public admin endpoint triggers sync | Easy remote trigger | New attack surface, auth/CSRF/rate-limit requirements; explicitly outside this phase | Forbidden for Phase 5.8.2 |

### 3.3 Multi-instance behavior

- Correctness under multiple backend/scheduler instances is already enforced by the existing per-Page PostgreSQL advisory lock: at most one sync executes; other attempts return `already_running` and skip.
- The in-process guard prevents duplicate timer work within one process.
- If the deployment later scales to multiple API instances, each instance would still attempt the scheduled tick, but only one would run the sync. A future leader election is optional optimization, not required for current single-host Windows deployment and not part of Phase 5.8.2.

---

## 4. Scheduler Configuration

Use a dedicated validated config module rather than adding scheduler fields to the general API env object. Read values inside the scheduler startup path after the existing `dotenv` load. Never log values; log only fixed error codes.

| Variable | Default | Validation | Purpose |
|---|---|---|---|
| `SYNC_SCHEDULER_ENABLED` | `false` | Accepts only `true`/`false` (case-insensitive). Default off. | Explicit opt-in activation. Disabled means no timer, no readiness check, no SyncService creation |
| `SYNC_SCHEDULE_CRON` | `0 2 * * *` (daily 02:00) | Strict 5-field cron, no seconds field; reject invalid expressions with fixed error code | Schedule definition in configured timezone |
| `SYNC_SCHEDULE_TIMEZONE` | `Asia/Bangkok` | Valid IANA timezone verified through `Intl.DateTimeFormat`; reject invalid names | Timezone-independent schedule; avoids dependence on Windows local timezone |
| `SYNC_RUN_TIMEOUT_MS` | `300000` (5 min) | Safe integer 60000–3600000 | Per-run abort timeout passed to `SyncService.run(signal)` |
| `SYNC_SCHEDULER_MAX_CONSECUTIVE_FAILURES` | `3` | Safe integer 1–10 | Pause scheduler after consecutive terminal run failures |
| `SYNC_SCHEDULER_SHUTDOWN_GRACE_MS` | `30000` | Safe integer 5000–120000 | Maximum wait for active sync during graceful shutdown |

**Notes:**

- Existing sync variables (`TRACKED_FACEBOOK_PAGE_ID`, Meta credentials, page size/max pages/retry count, checkpoint path) remain owned by `loadSyncConfig()` and are required only when the scheduler is enabled or when the CLI runs.
- If scheduler is enabled but `loadSyncConfig()` fails, scheduler does not arm; the API remains available. Log only a fixed safe code such as `SCHEDULER_CONFIGURATION_INVALID`.
- No `SYNC_SCHEDULER_RUN_ON_START` option. Startup never performs an immediate sync.
- Update `server/.env.example` in Phase 5.8.2 with safe placeholders/comments only. Do not modify or read production `server/.env` during implementation validation unless a later authorized activation phase explicitly permits it.
- Production activation remains a separate operator action after Phase 5.8.2 validation. Implementation must not default-enable scheduling.

### Schedule semantics

- **Timezone:** Evaluate cron in the configured IANA timezone. Default `Asia/Bangkok` has no DST, giving predictable local time.
- **Default time:** Daily at 02:00 Asia/Bangkok is a conservative starting point. It is configurable for a different cadence (for example every six hours) without code changes.
- **No immediate execution:** Arming a schedule waits for the next future occurrence only.
- **No missed-run backfill:** If the process was down or suspended, missed occurrences are skipped. On resume, the scheduler should skip a timer callback that is later than a small stale-tick tolerance (for example 60 seconds) and arm the next future occurrence.
- **Cron library:** Use a small, pinned, maintained Node cron library with explicit IANA timezone support (recommend `node-cron` or equivalent after 5.8.2 dependency review), isolated behind a tiny `CronTimer` adapter so scheduler tests do not depend on real timers. The adapter must expose stop/cancel and next-run behavior.
- **No interval polling:** Do not use `setInterval` or manual midnight math. Use the library's timezone-aware cron calculation and the adapter abstraction.

---

## 5. Startup Readiness and Per-Run Readiness Gating

### 5.1 Shared runtime readiness probe

Create a small read-only runtime probe (suggested `server/src/sync/syncReadinessCheck.ts`) that composes the Phase 5.7.14 components:

1. Resolve the configured active target Page inside the same read-only transaction (or via a validated repository/client query).
   - Must be active.
   - Resolved external Page ID must match `TARGET_FACEBOOK_PAGE_ID` / sync config.
   - Use resolved internal UUID as the target internal ID for log filtering.
2. If target Page/schema/columns are unavailable, fail closed to `not-checked` with fixed blockers (`READINESS_CONFIGURATION_UNAVAILABLE` or `SYNC_LOGS_UNAVAILABLE`). Never infer ready.
3. Call `readSyncLogSnapshot(client, internalPageId)` on the same transaction client.
4. Call `inspectCheckpointSnapshot(syncConfig)` (non-mutating filesystem read).
5. Call `evaluateSyncReadiness({ target, expectedGraphApiVersion, syncLogs, checkpoint })`.
6. In `finally`, `ROLLBACK` and `release()` the client. **Never call `pool.end()`.**
7. No Meta/network/Firestore access, no SQL writes, no checkpoint writes/quarantine, no SyncService invocation.

The probe returns the safe readiness result plus safe fixed failure codes on unexpected failures. It must not return raw SQL error text, file paths, checkpoint content, token, or continuation data.

### 5.2 Allow/deny gate

The scheduler may proceed only when all are true:

- Readiness result exists and no unexpected probe failure occurred.
- `readiness.status === "verified"`.
- `readiness.state === "clear"` or `readiness.state === "resumable-local"`.
- `readiness.blockers.length === 0`.
- `checkpoint` validation flags are consistent with that verified state (already guaranteed by evaluator; do not override evaluator).
- `externalValidation === "not-checked"` is expected and allowed for local scheduling. The first real Meta request validates the token/cursor externally; Meta failures remain handled by `SyncService`.

Any of the following leaves the scheduler blocked:

- `review-required` (running log, malformed partial, missing/invalid/mismatched checkpoint, orphan checkpoint, etc.)
- `not-checked` (unavailable config/log snapshot/checkpoint inspection)
- `clear`/`resumable-local` with any unexpected blocker
- Readiness probe exception/timeout
- Invalid scheduler configuration or sync configuration

### 5.3 Startup sequence

In `server/src/index.ts` after HTTP listener setup (or in a startup promise that does not block API availability):

1. If scheduler disabled → do nothing; no timer, no SyncService construction, no extra DB query.
2. Load scheduler config. On invalid config → log safe code, leave scheduler unarmed.
3. Load sync config via `loadSyncConfig()`. On failure → log safe code, leave scheduler unarmed.
4. Run readiness probe once. On any non-verified result/failure → log safe summary (`state`, fixed blockers, counts only), leave scheduler unarmed. **Do not arm a timer that will later start after a failed startup gate.**
5. On verified `clear` or `resumable-local` → create/arm the cron timer for the next future occurrence.
6. No retry loop for failed startup readiness. Operator remediation and process restart trigger the gate again.

The API can continue serving read endpoints even when the scheduler is disabled or startup readiness fails. Scheduler failure must not expose credentials/raw errors and must not crash the API unnecessarily.

### 5.4 Per-tick sequence

Before each scheduled run:

1. Check scheduler is not stopped.
2. Acquire in-process single-flight guard; if already in flight, log `SCHEDULER_TICK_SKIPPED_IN_FLIGHT` and return.
3. Re-run the read-only readiness probe (fresh snapshot).
4. If not verified/clear/resumable-local → log safe readiness summary and return without Meta/DB writes.
5. Create per-run `AbortController` and timeout timer.
6. Call the existing `SyncService.run(signal)`.
7. Clear timeout; classify safe result; reset single-flight in `finally`.
8. Persist failure counter only in memory.

The readiness check itself can race with a manual CLI run; the existing advisory lock inside `SyncService` is the final concurrency gate.

---

## 6. Execution, Overlap Prevention, and Timeout

### 6.1 Layers

| Layer | Scope | Behavior |
|---|---|---|
| Scheduler `starting/stopping` state | Process | Reject ticks while starting/stopping; ignore callbacks after stop |
| In-process single-flight flag | One Node process | Prevents a second timer callback from starting before prior async run settles |
| Existing Postgres advisory lock | All processes/instances | `SyncService` acquires `pg_try_advisory_lock`; loser returns `already_running` without Meta access |
| Per-run AbortController + timeout | One run | Aborts Meta network fetch via `SyncService.run(signal)` when timeout/shutdown occurs |

No new lock table, advisory key, schema change, or distributed lease is needed.

### 6.2 Reuse contract

- Scheduler receives an injected service factory or already-created `SyncService` exposing `run(signal?: AbortSignal): Promise<SyncServiceResult>`.
- In production, use one lazily created `createDefaultSyncService()` instance bound to the shared process pool; call `run` once per accepted tick.
- Do not copy `SyncService` internals or create a second Graph/Postgres/checkpoint stack.
- Manual CLI remains independent and unchanged. If CLI and scheduler collide, one gets the advisory lock and the other returns `already_running` (CLI exit code `3`; scheduler informational skip).

### 6.3 Per-run timeout

- `SyncService` already passes `signal` to `GraphClient.fetchPage`, which passes it to `fetch`.
- Scheduler creates one controller per run, starts a timer for `SYNC_RUN_TIMEOUT_MS`, calls `service.run(controller.signal)`, and clears it in `finally`.
- On timeout, abort is cooperative. Any current DB page/batch/checkpoint step finishes; subsequent fetch aborts and the service finalizes its log/checkpoint/lock cleanup.
- Backoff `sleep` inside the Graph client is not abort-aware; max backoff is capped at 2 seconds, so timeout/abort latency is bounded by current DB work plus at most one backoff window.
- Single-flight remains set until `run()` settles, even after abort, preventing overlap. If a promise never settles, no new sync starts; shutdown grace timeout behavior applies.

---

## 7. Failure and Retry Policy

### 7.1 Principles

- **No scheduler-level immediate retry.** One tick produces at most one `SyncService.run()`.
- **Bounded Meta network retries remain inside existing GraphClient** (`META_SYNC_RETRY_COUNT`, range 0–5, only network errors, 5xx, and throttling codes 4/17/32/613, exponential backoff capped at 2 seconds). No change to retry semantics.
- **No automatic state repair.** Scheduler never modifies Sync Logs, checkpoint, or partial state to make readiness pass.
- **Safe summary only.** Log status, safe error code, counts, readiness state/blockers, and fixed event names. Never log raw exceptions, Meta messages, tokens, URLs, cabinet/cursor values, or `error_message`.

### 7.2 Result handling matrix

| Condition | Scheduler action | Failure counter | Immediate retry |
|---|---|---|---|
| Startup readiness not verified/clear/resumable-local | Scheduler stays unarmed; API continues | N/A (never starts) | No |
| Tick readiness not verified | Skip run; no Meta | No (unless repeated? no; keep armed, next schedule rechecks) | No |
| Readiness probe throws/timeout | Treat as `not-checked` for this tick; skip run | No additional Meta failure count; log safe fixed code | No |
| `success` | Log safe summary | Reset to 0 | No |
| `partial` without `errorCode` (normal max-page continuation) | Log safe summary; leave checkpoint for next scheduled resume | Reset to 0 | No |
| `partial` with `errorCode` | Log safe summary with safe code | Increment | No |
| `failed` with safe `errorCode` | Log safe summary | Increment | No |
| `failed` with missing/unsafe error code | Normalize to `SYNC_OPERATION_FAILED` in log | Increment | No |
| Per-run timeout/abort | Service finalizes its own status; log safe timeout/abort event | Increment | No |
| Unexpected service throw | Catch; log fixed `SYNC_OPERATION_FAILED` (or safe validated code) | Increment | No |
| `already_running` | Log informational skip | Unchanged | No |
| Consecutive failures reach threshold (default 3) | Log `SCHEDULER_PAUSED_CONSECUTIVE_FAILURES`; clear timer/stop arming | Hold paused | Requires process restart/manual remediation |
| Graceful shutdown/timeout | Stop and follow shutdown sequence | N/A | No |

### 7.3 Notes

- A clean `partial` due to `META_SYNC_MAX_PAGES` is expected; scheduled continuation will resume from the checkpoint on the next occurrence. It is not treated as an error or immediate retry.
- `failed` runs remain failed until an operator or a later scheduled run changes state through normal `SyncService` behavior; no deletion/rewriting is performed.
- Failure threshold state is in memory only; no database/schema changes. Restart resets the counter, but startup readiness gating still applies.
- While paused, manual `npm run server:sync-postgres` remains available for controlled operator remediation.
- `RUNNING_SYNC_LOG` or `CHECKPOINT_UNREADABLE`/`CHECKPOINT_INVALID` blocks the run through readiness; there is no automatic quarantine/deletion/sync attempt.

---

## 8. Graceful Shutdown Behavior

**Current gap:** `server/src/index.ts` stops HTTP and calls `pool.end()` without awareness of an active sync. Phase 5.8.2 must coordinate lifecycle.

Recommended shutdown order on `SIGINT`/`SIGTERM` (idempotent; optionally handle Windows `SIGBREAK`):

1. Set `isClosing = true`; log fixed shutdown event.
2. Call `scheduler.stop({ abort: true })`:
   - mark stopped so no new timer callback can start;
   - cancel timer/clear next occurrence;
   - abort active run's `AbortController`;
   - return/await a promise that settles when the active run settles.
3. Call `server.close()` to stop accepting HTTP connections; await listener close callback.
4. Await both scheduler drain and server close, bounded by `SYNC_SCHEDULER_SHUTDOWN_GRACE_MS`.
5. Only after the active sync has settled (or deadline handling completes), call `pool.end()` once.
6. Set exit code `0` for clean shutdown; set `1` for pool close failure, scheduler drain failure, or timeout. Do not claim success when sync cleanup is incomplete.

**Timeout behavior:**

- If grace deadline expires while sync is still active:
  - log safe fixed `SCHEDULER_SHUTDOWN_TIMEOUT` (no raw error/stack);
  - set non-zero exit path;
  - do not call `SyncService`-parallel cleanup or delete checkpoint/logs;
  - force process termination after logging if necessary to guarantee shutdown. Closing the process terminates its Postgres sessions, releasing session-level advisory locks and rolling back any open transaction. It may leave a `running` Sync Log, which the next startup readiness gate correctly reports as `review-required` (`RUNNING_SYNC_LOG`) rather than auto-resuming.
- If no active sync and no HTTP work, shutdown completes promptly; scheduler timer must not keep event loop alive.
- Do not call `pool.end()` before `SyncService.run()` settles in the normal path; this mirrors the Phase 5.4.2 operator CLI cleanup guarantee.

**Windows considerations:**

- `SIGINT` from console Ctrl+C; `SIGTERM` from service managers/wrappers. Handle both idempotently.
- Configure the Windows service wrapper to allow the configured grace period before forced kill.
- On crash/forced kill, do not auto-repair logs; readiness gating blocks next scheduled start until reviewed.

---

## 9. Security Considerations

1. **No public trigger/status endpoint.**
   - Keep `app.ts` and all route modules unchanged.
   - Sync remains reachable only from local process startup schedule or local CLI/OS-level credentials.
   - Any future admin endpoint is out of scope and would require explicit authentication/authorization/CSRF/rate-limit design.

2. **Secrets never logged.**
   - Scheduler logger must use a whitelist of safe fields (event name, status, state, fixed blocker codes, counts, safe `errorCode`, fixed pause/shutdown codes).
   - Do not log `loadSyncConfig()` error messages if they could contain values; map to fixed codes.
   - Never log raw Meta errors, HTTP URLs, continuation/cursor values, checkpoint raw content, `server/.env`, DB credentials, tokens, or `sync_logs.error_message`.
   - Safe error code regex `^[A-Z0-9_]{1,80}$`; anything else becomes `SYNC_OPERATION_FAILED` in scheduler logs.

3. **Explicit opt-in.**
   - Scheduler off by default; enabling requires operator edit of non-public server env and process restart.
   - No auto-enable on import or startup except via explicit `SYNC_SCHEDULER_ENABLED=true`.
   - Implementation phase must not enable it in production env.

4. **Read-only readiness.**
   - Runtime probe uses `BEGIN TRANSACTION READ ONLY`, SELECT-only snapshot reader, and non-mutating checkpoint inspector.
   - It never calls `pool.end()`, `CheckpointStore.read/write/delete/quarantine`, or Meta.
   - Only `SyncService` performs legitimate writes, and only after verified readiness and advisory lock acquisition.

5. **Filesystem and Windows ACLs.**
   - Checkpoint directory should be readable/writable only by the service account and administrators; on Windows, POSIX mode bits are not authoritative.
   - Synchronization code continues to reject symlinks/non-regular checkpoint files and traversal paths.
   - Scheduler setup/readiness does not create/rename/chmod checkpoint paths.

6. **Database least privilege (hardening note).**
   - Phase 5.7.15 observed the current role has broad privileges (`admin`). Sync needs only the existing required SELECT/INSERT/UPDATE operations. A dedicated least-privilege runtime DB role is recommended as a separate operational hardening task; no schema/role change is part of Phase 5.8.2.

7. **Supply chain.**
   - Pin the chosen cron library version in `package.json` and commit updated `package-lock.json`; review its dependency tree before use.
   - Avoid dynamic code execution or shelling out for scheduling.

8. **Bounded behavior.**
   - One run per tick, bounded max pages/retry count from existing config, per-run timeout, and pause after consecutive failures limit repeated Meta calls and resource retention.

---

## 10. Windows Deployment Considerations

- **Always-on requirement:** an in-process scheduler runs only while `npm run server:start` (or the service wrapper) is alive. For unattended automation, deploy the backend as a Windows Service using NSSM/WinSW or an equivalent process supervisor.
- **Single service instance:** use the service manager to run one process; advisory lock still protects against accidental overlap with manual CLI or a second instance.
- **Working directory / Node path:** configure the wrapper with project root as working directory and use the project's Node/tsx path. `dotenv` loads `server/.env` relative to server modules, so secrets stay outside the project tree if desired and are not printed by the scheduler.
- **Service account permissions:** read/execute repository and Node runtime, read `server/.env`, read/write checkpoint directory, network access to PostgreSQL and `graph.facebook.com`. Restrict checkpoint directory ACLs to that account and administrators.
- **Log capture:** direct stdout/stderr to service-manager logs with rotation. Scheduler emits sanitized JSON event lines only; never enable shell echo/debug flags that print env.
- **Timezone:** set `SYNC_SCHEDULE_TIMEZONE=Asia/Bangkok`; do not rely on Windows system timezone. Cron calculation uses the IANA zone in Node/ICU.
- **Sleep/hibernate:** schedule only while host is awake; do not backfill missed runs. A stale callback after resume should be skipped and next occurrence armed.
- **Shutdown method:** configure service wrapper for graceful console/CTRL handling and grace period at least `SYNC_SCHEDULER_SHUTDOWN_GRACE_MS`, then forced termination if needed. Expect fail-closed readiness on any remaining `running` log after forced stop.
- **No automatic service installation/activation in Phase 5.8.2.** Document operator steps in the implementation report only; actual production activation requires separate authorization.

---

## 11. Test Strategy for Phase 5.8.2

All tests must use mocks, temporary directories, and fake clocks/timers. No production database, `server/.env`, production checkpoint, Meta API, Firestore, or network calls.

### 11.1 Configuration tests

- Disabled by default: no timer/service creation.
- Valid `Asia/Bangkok` cron and defaults accepted.
- Invalid cron, invalid timezone, out-of-range timeout/threshold/grace, invalid boolean rejected with safe fixed code and no raw values.
- Missing/invalid sync config while scheduler enabled leaves scheduler unarmed; API startup path does not throw.
- No secret/token/path values included in config error events.

### 11.2 Readiness probe tests

- Uses one client + `BEGIN TRANSACTION READ ONLY` + SELECT-only snapshot + non-mutating checkpoint inspection + `ROLLBACK`/release; never `pool.end()`.
- Verified `clear` and `resumable-local` accepted.
- `review-required` and `not-checked` rejected with reasons; no SyncService call.
- Target missing/inactive, missing columns, query failure, checkpoint unreadable/invalid => fail closed.
- No SQL writes, no `error_message` selection, no checkpoint mutation, no Meta fetch.
- Reuses `evaluateSyncReadiness` result exactly; does not override blockers.

### 11.3 Scheduler lifecycle tests

- `start()` arms only after verified readiness; failed startup readiness never creates/arms a timer.
- First run occurs only at the next scheduled occurrence; no immediate run on start.
- Fake cron adapter with `Asia/Bangkok` verifies expected next time independent of process timezone.
- Tick with incomplete readiness skips `SyncService` and emits safe event.
- Valid tick invokes reused `SyncService.run(AbortSignal)` exactly once and logs only safe fields.
- Single-flight: tick arriving while previous run pending is skipped; no duplicate call.
- Stale/missed tick beyond tolerance is skipped; next future occurrence is armed; no backfill across downtime.

### 11.4 Overlap and CLI compatibility tests

- Scheduler receives `already_running` from mocked service and treats it as skip, no retry, no failure streak increment.
- Existing advisory lock tests remain passing (no change to `SyncService` lock SQL or release semantics).
- Existing `operatorCli` and package script tests remain passing; CLI still emits sanitized JSON and exit codes `0/1/2/3`.

### 11.5 Failure/retry tests

- `success` resets failure count.
- Clean `partial` (continuation) resets count and waits for next schedule.
- `partial`/`failed` with errorCode and thrown errors increment count; no immediate retry.
- Reach threshold => timer stopped; subsequent ticks do not run until restart/explicit test reinit.
- Safe normalization of unsafe error values; no raw messages/stack/token/cursor/url in log output.
- Per-run timeout aborts signal, clears timer on settle, and counts failure; no overlapping run while promise pending.

### 11.6 Shutdown tests

- `stop({abort:true})` prevents new ticks, clears timer, aborts active signal.
- Active `run()` awaited before `pool.end()` (order assertion).
- HTTP close and scheduler drain both awaited; pool close once.
- Idempotent repeated signals.
- Timeout path sets failure exit and logs fixed code; no checkpoint/log deletion or repair.
- Existing API graceful shutdown tests updated/added with mocked server/pool/scheduler; no real DB.

### 11.7 Static/security tests

- `app.ts` and routes do not reference scheduler/SyncService; no new sync endpoint.
- Package script `server:sync-postgres` still maps to `runSync.ts`; CLI behavior preserved.
- Scheduler modules never import Meta/Graph client/Firestore directly; only `SyncService` dependency calls it.
- No write/DDL/quarantine calls in runtime readiness probe.
- No secrets markers in emitted scheduler logs.

### 11.8 Validation commands for Phase 5.8.2

- Focused scheduler tests: `node --import tsx --test tests/phase-5-8-2-sync-scheduler.test.mjs`
- Relevant regression suites: Phase 5.4.2 operator CLI, Phase 5.3.5 checkpoint, Phase 5.3.6 sync service, Phase 5.3.7 ingestion integration, Phase 5.4.6.1/5.4.8.3 verifier, Phase 5.7.14 readiness.
- `npm run server:typecheck`
- `npm run lint`
- `npm run build`
- `git diff --check`

No production verifier/Sync command should be run as part of Phase 5.8.2 tests.

---

## 12. Files Requiring Modification in Phase 5.8.2

### New files

| File | Responsibility |
|---|---|
| `server/src/sync/schedulerConfig.ts` | Pure load/validate scheduler env; fixed safe error codes; no secret logging |
| `server/src/sync/syncReadinessCheck.ts` | Runtime read-only readiness probe composing existing snapshot reader, non-mutating inspector, evaluator; no `pool.end()` |
| `server/src/sync/syncScheduler.ts` | Timer adapter, lifecycle, startup/per-tick gate, single-flight, timeout, failure policy, safe logger, reuse of `SyncService` |
| `tests/phase-5-8-2-sync-scheduler.test.mjs` | Focused tests described above |
| `Report/PHASE_5_8_2_*.md` | Implementation and validation report |

Optional small internal helper split (for example `schedulerPolicy.ts` for pure classification functions or `safeSchedulerLog.ts`) is acceptable if it keeps `syncScheduler.ts` testable and small. Do not split ingestion logic.

### Modified files

| File | Change |
|---|---|
| `server/src/index.ts` | Construct scheduler lazily; start after API listener only when enabled; safe startup errors; coordinate stop/abort/drain with HTTP and pool shutdown; keep signal handling idempotent |
| `package.json` / `package-lock.json` | Add pinned timezone-aware cron dependency if selected; no new sync script needed for in-process scheduler |
| `server/.env.example` | Document scheduler variables/defaults with safe non-secret placeholders only |

### Explicitly unchanged files

- `server/src/sync/syncService.ts` — reuse as-is; no duplicated ingestion.
- `server/src/sync/syncLogRepository.ts`
- `server/src/sync/postRepository.ts`, `postMapper.ts`, `pageRepository.ts`
- `server/src/sync/checkpointStore.ts`, `checkpointInspection.ts`
- `server/src/sync/syncReadiness.ts`, `syncLogSnapshot.ts`
- `server/src/sync/operatorCli.ts`, `runSync.ts`
- `server/src/meta/graphClient.ts`
- `server/src/db/pool.ts`, `verify-db.ts`, schema files
- `server/src/app.ts` and all route modules (no public endpoint)
- Frontend code/UI/monitoring (Phase 5.8.2 does not add monitoring UI)

---

## 13. Clear Implementation Plan for Phase 5.8.2

1. **Add and pin cron dependency**
   - Choose and pin a maintained timezone-aware cron library; update lockfile; verify no unwanted transitive scripts.
   - Wrap it behind a minimal `CronTimer` interface (schedule, stop, next run/stale tick metadata) so tests use a fake timer.

2. **Implement `schedulerConfig.ts`**
   - Validate opt-in flag, 5-field cron expression, IANA timezone (`Asia/Bangkok` default), run timeout, failure threshold, and shutdown grace.
   - Return fixed safe error codes only; never include raw env values.
   - Unit tests for all boundaries and disabled default.

3. **Implement `syncReadinessCheck.ts`**
   - Use shared read-only components and one read-only transaction on a caller-provided pool.
   - Fail closed on missing target Page/columns/query/checkpoint issues.
   - Never `pool.end()`, never mutate checkpoint/logs, never call Meta.
   - Tests assert SQL read-only/transaction cleanup and no mutation/network.

4. **Implement `syncScheduler.ts`**
   - Inject dependencies: config loader, readiness probe, service factory/instance, timer adapter, clock, safe writeLine, shutdown grace.
   - Implement startup gate (no timer on incomplete), no immediate run, stale tick skip, single-flight guard, per-tick readiness recheck, per-run abort timeout, result classification/failure threshold pause, safe logging.
   - Do not import or call Meta directly; only call `SyncService.run(signal)`.

5. **Integrate lifecycle in `server/src/index.ts`**
   - Lazy-load scheduler only when enabled; start asynchronously without crashing API if config/readiness fails.
   - Refactor shutdown to idempotently stop scheduler, abort/drain active run, close HTTP listener, then `pool.end()` once; handle grace timeout and non-zero exit.
   - Ensure process can exit cleanly when scheduler disabled (existing behavior preserved).
   - No changes to `app.ts` or routes.

6. **Add focused tests and static safety checks**
   - Cover configuration, startup/per-tick gate, reuse, single-flight/overlap, timeout, failure/retry/pause, cleanup order, no catch-up, no network/secrets, no public endpoint.
   - Re-run all relevant existing regression tests (operator CLI, sync service, checkpoint, ingestion, readiness, verifier).

7. **Validate**
   - `node --import tsx --test tests/phase-5-8-2-sync-scheduler.test.mjs`
   - Combined relevant existing suites.
   - `npm run server:typecheck`, `npm run lint`, `npm run build`, `git diff --check`.
   - Fix regressions before reporting.

8. **Write Phase 5.8.2 report**
   - Document files changed, exact test/validation results, safe event/exit contracts, shutdown behavior, configuration defaults, and confirmation that scheduler remains disabled unless explicitly enabled.
   - Do not execute Sync, Meta, Firestore, production DB, checkpoint, scheduler activation, or production verifier.

### Phase 5.8.2 acceptance criteria

- Scheduler is off by default and no timer/service is created when disabled.
- Enabled scheduler refuses to arm when startup readiness is incomplete/unavailable/invalid.
- Every accepted tick rechecks shared readiness before calling existing `SyncService`.
- No duplicated ingestion/checkpoint/log/Meta logic.
- No overlapping scheduled runs; cross-process advisory lock remains effective.
- Manual CLI behavior and exit codes unchanged; no public endpoint added.
- No immediate startup run and no missed-run catch-up.
- Failures are bounded, safe, logged without secrets, and pause after configured consecutive failures.
- Graceful shutdown aborts/drains active run before closing pool; timeout fails closed.
- All focused/relevant tests, typecheck, lint, build, and diff checks pass without production access.

---

## 14. Safety Confirmation for Phase 5.8.1

- Audit/design only; only this report was created.
- No source code, tests, `package.json`, environment files, or database schema were modified.
- No `npm run server:sync-postgres`, `npm run server:verify-db`, scheduler, probe, or other runtime command was executed.
- No production PostgreSQL connection or query occurred.
- No `server/.env` file was read.
- No production checkpoint was read, listed, quarantined, renamed, or modified.
- No Meta Graph API, Firestore, Sync execution, scheduler activation, or frontend change occurred.
- Phase 5.9 was not started.
