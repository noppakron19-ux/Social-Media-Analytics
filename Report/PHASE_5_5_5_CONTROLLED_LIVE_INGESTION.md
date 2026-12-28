# Phase 5.5.5 — Controlled Live Facebook Ingestion Trial

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Authorized command:** `npm run server:sync-postgres`  
**Execution count:** 1 (one authorized run only; no retry performed)

## 1. Overall Result

**Result: PARTIAL — ingestion succeeded for the first fetched page and stopped at the configured limit.**  
**Sync status:** `partial`  
**Application exit code:** `2` (`partial` mapping in `operatorCli.ts`)  
**No Meta error:** no `errorCode` emitted

The single authorized sync run passed all pre-flight checks, fetched 1 page from the target Facebook Page, and persisted **1 new Post** with **0 updates** and **0 failures**. Because `META_SYNC_PAGE_SIZE=1` and `META_SYNC_MAX_PAGES=1`, the sync stopped after that one page while Meta indicated additional pages were available. The implementation saved a continuation checkpoint and completed the Sync Log as `partial`.

No retry was attempted. No second sync was run.

> Note on exit code display: the execution wrapper labels any non-zero exit generically as `Exit code: 1`. The application code maps `partial` to exit code `2`, and `npm run` exit-code propagation for code `2` was verified separately without re-running Sync.

## 2. Pre-Flight Checks

All pre-flight checks passed before the single sync execution.

| Check | Result |
|---|---|
| Read-only PostgreSQL verifier (`npm run server:verify-db`) | **PASS — status `verified`** |
| Database / schema | `social_analytics` / `public` verified |
| Target Page row | Found exactly 1 row |
| External Page ID | `472557406152242` — matches configured target |
| Target Page internal UUID | `57f2fec7-83f3-41e4-ba6a-a59e02abe697` — matches expected |
| Target Page active | **Yes (`is_active = true`)** |
| `META_PAGE_ACCESS_TOKEN` present and non-blank | **PASS** (value not displayed) |
| Token source in audit process | **PASS** — no `META_PAGE_ACCESS_TOKEN` in `process.env` before dotenv; effective token equals the value loaded from `server/.env` |
| `server/.env` target token occurrences | Exactly `1`, non-blank |
| `VITE_META_PAGE_ACCESS_TOKEN` absent/blank | **PASS** (absent from `process.env` and `server/.env`) |
| `TRACKED_FACEBOOK_PAGE_ID` effective value | `472557406152242` — matches target and digits only |
| `META_GRAPH_API_VERSION` effective value | `v27.0` |
| `META_SYNC_PAGE_SIZE` effective value | `1` — exact |
| `META_SYNC_MAX_PAGES` effective value | `1` — exact |
| `META_SYNC_RETRY_COUNT` effective value | `0` — exact |
| Process-environment override of sync settings | **None** — all checked sync keys absent from `process.env` before dotenv load |
| Checkpoint path | `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint` |
| Checkpoint path validation | Absolute, resolve/normalize equal, `CheckpointStore` config accepted, no symlink component |
| Checkpoint before run | Directory absent, checkpoint file absent |
| Running Sync Logs before run | `0` |
| Partial Sync Logs before run | `0` |
| Advisory locks held before run | `0` (none in `pg_locks`) |
| Other sessions using the app pool identifier | `0` |
| Baseline `posts` | `0` total / `0` for target Page |
| Baseline `post_analysis` | `0` total / `0` for target Page |
| Existing `sync_logs` before run | `1 failed` row from Phase 5.5.4 (`META_API_ERROR_190`); no running/partial rows |

## 3. Command Output and Exit Code

Command executed exactly once:

```text
npm run server:sync-postgres
```

Safe CLI output:

```json
{"status":"partial","pagesFetched":1,"fetchedCount":1,"insertedCount":1,"updatedCount":0,"failedCount":0}
```

Application exit code:

```text
2
```

No Access Token, App Secret, database password, connection string, or raw external error detail was printed.

## 4. Trial Result Fields

| Item | Result |
|---|---|
| **Sync status** | `partial` |
| **Pages fetched** | `1` |
| **Fetched count** | `1` |
| **Inserted count** | `1` |
| **Updated count** | `0` |
| **Failed count** | `0` |
| **Actual persisted Post changes** | **1 Post inserted, 0 Posts updated, 0 Posts deleted/reinserted** |
| **`post_analysis` changes** | **None** — remained 0 rows |
| **Error code** | None emitted; run stopped at the configured max-pages/page-size limit |
| **Sync Log status** | 1 new `partial` row created; previous failed row preserved; `running` rows: `0` |
| **Checkpoint status** | Created for continuation by the existing sync implementation |
| **Advisory lock after run** | Released — `0` advisory locks held |
| **Remaining limitation** | More pages are available, so sync is incomplete by design under `maxPages=1`; no next-page sync was attempted |

## 5. New Sync Log Detail

Read-only PostgreSQL verification after the run found the new row:

| Field | Value |
|---|---|
| Sync Log ID | `1d7d5240-8147-4ddb-87a1-005250186dd3` |
| Page ID | `57f2fec7-83f3-41e4-ba6a-a59e02abe697` (target Page internal UUID) |
| Status | `partial` |
| `fetched_count` | `1` |
| `inserted_count` | `1` |
| `updated_count` | `0` |
| `failed_count` | `0` |
| `error_message` | `null` |
| `started_at` (UTC) | `2026-12-28T01:58:49.125Z` |
| `completed_at` (UTC) | `2026-12-28T01:58:50.252Z` |

Existing historical row retained:

| Field | Value |
|---|---|
| Sync Log ID | `f672ca02-4d8a-4fc2-a58a-d6ebdd80bdcb` |
| Status | `failed` |
| Recorded error | `META_API_ERROR_190` |
| Counters | `fetched=0`, `inserted=0`, `updated=0`, `failed=0` |

## 6. Post and `post_analysis` Verification (Before vs After)

| Item | Before sync | After sync | Change |
|---|---:|---:|---|
| Total `posts` | 0 | 1 | **+1 inserted** |
| Posts for target Page | 0 | 1 | **+1 inserted** |
| `posts` updated | — | 0 | 0 |
| Max `posts.synced_at` | `null` | `2026-12-28T01:58:50.220Z` | Set for new Post |
| Max `posts.updated_at` | `null` | `2026-12-28T01:58:50.220Z` | Set for new Post |
| Total `post_analysis` | 0 | 0 | None |
| `post_analysis` for target Page | 0 | 0 | None |
| Max `post_analysis.created_at` / `updated_at` | `null` / `null` | `null` / `null` | None |
| Total `sync_logs` | 1 (`failed`) | 2 (`failed: 1`, `partial: 1`) | +1 `partial` audit row |
| `sync_logs` status `running` | 0 | 0 | None |
| Advisory locks held | 0 | 0 | None |
| Other app pool sessions | 0 | 0 | None |
| Checkpoint directory exists | No | Yes | Created by sync |
| Checkpoint file exists | No | Yes | Created for continuation |

Persisted Post (safe metadata only):

| Field | Value |
|---|---|
| Post ID | `924166d1-b5a0-41df-b3a4-27d2fb7f888c` |
| `facebook_post_id` | `472557406152242_1491698886463615` |
| `created_time` | `2026-12-25T08:47:28.000Z` |
| `post_type` | `photo` |
| `synced_at` | `2026-12-28T01:58:50.220Z` |
| `updated_at` | `2026-12-28T01:58:50.220Z` |

## 7. Checkpoint Verification After Run

Read-only file inspection found a valid continuation checkpoint with no credential-bearing query parameters:

| Field | Value |
|---|---|
| Path | `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint\.facebook-sync-checkpoint.json` |
| Symlink component on path | No |
| Regular file | Yes |
| Format version | `1` |
| Page ID | `472557406152242` |
| Graph API version | `v27.0` |
| Sync Run ID | `1d7d5240-8147-4ddb-87a1-005250186dd3` — matches the new `partial` Sync Log |
| Page ordinal | `2` |
| Updated at (UTC) | `2026-12-28T01:58:50.241Z` |
| Continuation URL present | Yes; URL not displayed |
| Continuation URL credential query params | None detected |

## 8. Interpretation and Limitations

1. The trial successfully authenticated to Meta, fetched the first page of target Page posts, persisted 1 Post, and left `post_analysis` untouched.
2. `status = partial` is the expected result of the authorized limits: the Graph response exposed a next page, but the run was restricted to `pageSize=1` and `maxPages=1`. The existing sync implementation recorded continuation state instead of continuing.
3. The successful insert confirms the current `META_PAGE_ACCESS_TOKEN` can authenticate for read access to the target Page; earlier `META_API_ERROR_190` did not recur.
4. Only 1 Post was fetched and inserted. No update path was exercised (`updated_count=0`), and no failure path was exercised during ingestion (`failed_count=0`).
5. No further page was fetched and no continuation sync was started. The checkpoint remains on disk for a future explicitly authorized run.
6. No AI Analysis was triggered; `post_analysis` remains empty.

## 9. Stop Condition and Safety Confirmation

- `npm run server:sync-postgres` was executed **exactly once**; no retry and no second sync were performed.
- No config value was edited; `server/.env`, `.env`, and source code were not modified.
- Only Page `472557406152242` was processed.
- No legacy Firestore sync, AI Analysis, Firestore, or PostgreSQL modification beyond the authorized sync command occurred.
- No Post was deleted or reinserted; the single Post came from the authorized sync insert. `post_analysis` was not modified.
- All post-run checks used `BEGIN TRANSACTION READ ONLY` with SELECT queries followed by `ROLLBACK`.
- No Access Token, App Secret, database password, connection string, token-bearing URL, or raw provider response was displayed or written to this report.
- The trial is stopped after one run. No next sync is authorized by this report.

**Stop condition met. Await explicit operator authorization before any continuation sync or token/config change.**
