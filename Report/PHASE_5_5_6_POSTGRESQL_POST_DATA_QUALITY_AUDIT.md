# Phase 5.5.6 — PostgreSQL Post Data Quality Audit (READ-ONLY)

**Date:** 2026-12-28  
**Project root:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Read-only audit of the Post persisted by Phase 5.5.5, its Sync Log, related counts, and continuation checkpoint.

## 1. Overall Result

**Overall Result: PASS**

No data-contract violation, Sync Log inconsistency, `post_analysis` integrity issue, or checkpoint metadata problem was found.

- Required Post fields are populated.
- Optional NULL value (`share_count`) is permitted by the ingestion contract.
- URL fields are structurally valid when present.
- Count fields are valid integers in range.
- Sync Log counters and timestamps are consistent with the persisted Post.
- `post_analysis` remains untouched and empty.
- No `running` Sync Log or advisory lock remains.
- Checkpoint metadata matches the target Page, configured Graph API version, and the `partial` Sync Log.

External comparison against Meta Graph API data was **not tested** because Meta API calls are prohibited in this phase.

## 2. Database Connection and Read-Only Verification

| Check | Result |
|---|---|
| Database | `social_analytics` |
| Schema | `public` |
| Connection method | Dedicated PostgreSQL client used only for this audit |
| Transaction mode | `BEGIN TRANSACTION READ ONLY` |
| `transaction_read_only` inside transaction | `on` |
| Statements executed | SELECT queries only against catalog/data relations |
| Transaction completion | `ROLLBACK` completed |
| Connection closed | Yes |
| Database credentials displayed | No |
| Audit writes | None |

The checkpoint was inspected separately using read-only file operations (`lstat`, directory traversal check, and `readFile` parse). No write, rename, delete, or checkpoint update was performed.

## 3. Post Data Quality — Field by Field

Target lookup key: `facebook_post_id = '472557406152242_1491698886463615'`  
Post UUID: `924166d1-b5a0-41df-b3a4-27d2fb7f888c`

| Field | Persisted Value / Observation | Contract Check | Result |
|---|---|---|---|
| `id` | `924166d1-b5a0-41df-b3a4-27d2fb7f888c` | UUID; matches expected target Post UUID | **PASS** |
| `page_id` | `57f2fec7-83f3-41e4-ba6a-a59e02abe697` | UUID; matches target Page internal UUID | **PASS** |
| `facebook_post_id` | `472557406152242_1491698886463615` | NOT NULL; non-blank; length ≤ 150; exactly one row matches | **PASS** |
| `message` | NOT NULL string; 1,044 characters; Thai text with line breaks and emoji; non-blank (preview: `วันศุกร์ ที่ 25 ธันวาคม 2569`) | Optional `text NULL`; NULL allowed. When present, valid non-blank text is acceptable | **PASS** |
| `created_time` | `2026-12-25T08:47:28.000Z` | NOT NULL; valid timezone-aware timestamp; not after ingestion timestamps | **PASS** |
| `post_type` | `photo` | NULL or one of `text`, `photo`, `video`, `reels`, `link`, `shared`, `unknown` | **PASS** |
| `permalink_url` | Present; valid HTTPS URL at `www.facebook.com`; path `/1480564900910347/posts/1491698886463615`; no userinfo/query/fragment | Optional `text NULL`; when present, valid HTTPS URL without embedded credentials | **PASS** |
| `media_url` | Present; valid HTTPS URL at `scontent.fbkk21-1.fna.fbcdn.net`; image path `/v/t39.30808-6/982504282_1491698266463677_2744389676501423461_n.jpg`; 14 query parameters (values intentionally omitted); no userinfo/fragment; no credential-like query keys detected | Optional `text NULL`; when present, valid HTTPS URL without embedded credentials | **PASS** |
| `like_count` | `36` | NULL or integer `0..2147483647` | **PASS** |
| `comment_count` | `0` | NULL or integer `0..2147483647` | **PASS** |
| `share_count` | `NULL` | NULL is explicitly allowed by the contract when Meta provides no usable count; not treated as an error | **PASS** |
| `synced_at` | `2026-12-28T01:58:50.220Z` | NOT NULL; valid timestamp; equals `updated_at` for the insert run; not before `created_time`; within Sync Log run window | **PASS** |
| `updated_at` | `2026-12-28T01:58:50.220Z` | NOT NULL; valid timestamp; equals `synced_at` for this insert; not before `synced_at` | **PASS** |

### Required-Field Check

`facebook_post_id`, `page_id`, and `created_time` (plus `id`, `synced_at`, `updated_at`) are all non-NULL.

### Catalog Contract Check

- `id`: `uuid NOT NULL`
- `page_id`: `uuid NOT NULL`
- `facebook_post_id`: `varchar(150) NOT NULL` with `UNIQUE`
- `message`: `text NULL`
- `created_time`: `timestamptz NOT NULL`
- `post_type`: `varchar(50) NULL`
- `permalink_url`: `text NULL`
- `media_url`: `text NULL`
- `like_count`, `comment_count`, `share_count`: `integer NULL` with `>= 0` checks
- `synced_at`: `timestamptz NOT NULL`
- `updated_at`: `timestamptz NOT NULL`
- Foreign key `page_id → facebook_pages(id)` present

### Structural URL and Null Handling Notes

- Neither URL was generated from an obviously synthetic template: `permalink_url` is a Facebook post path and `media_url` is a Facebook CDN image path. The media CDN URL contains signed-style query parameters; those parameter values were intentionally omitted from this report. No guarantee of future CDN URL availability can be made without a network request.
- `share_count = NULL` is contract-compliant and must not be treated as a data-quality failure.
- Field values were not compared with live Meta data because Meta API calls are prohibited in this phase.

## 4. Sync Log Consistency

Target Sync Log ID: `1d7d5240-8147-4ddb-87a1-005250186dd3`

| Field | Value |
|---|---|
| `id` | `1d7d5240-8147-4ddb-87a1-005250186dd3` |
| `page_id` | `57f2fec7-83f3-41e4-ba6a-a59e02abe697` |
| `status` | `partial` |
| `fetched_count` | `1` |
| `inserted_count` | `1` |
| `updated_count` | `0` |
| `failed_count` | `0` |
| `error_message` | `NULL` |
| `started_at` | `2026-12-28T01:58:49.125Z` |
| `completed_at` | `2026-12-28T01:58:50.252Z` |

### Consistency Checks

| Check | Result |
|---|---|
| Sync Log Page matches Post `page_id` and target internal UUID | **PASS** |
| Status is `partial` | **PASS** |
| Counters are non-negative integers | **PASS** |
| `fetched_count = 1` | **PASS** |
| `inserted_count = 1` matches the single persisted Post | **PASS** |
| `updated_count = 0` | **PASS** |
| `failed_count = 0` | **PASS** |
| `error_message` is `NULL` (no runtime error; partial status is due to configured max-pages stop with continuation) | **PASS** |
| `started_at <= completed_at` | **PASS** |
| Post `synced_at` falls within `[started_at, completed_at]` | **PASS** |
| All Sync Log statuses: `failed: 1` (historical Phase 5.5.4), `partial: 1` (current run) | **PASS** |
| Running Sync Logs | `0` |
| Advisory locks in `pg_locks` | `0` |

The historical `failed` Sync Log from Phase 5.5.4 (`META_API_ERROR_190`) remains unchanged and is not associated with the current Post.

## 5. `post_analysis` Integrity

Read-only counts were taken before and after the Post/Sync Log checks inside the same read-only transaction:

| Metric | Before | After | Change |
|---|---:|---:|---:|
| Total `post_analysis` rows | `0` | `0` | `0` |
| Rows for target Post | `0` | `0` | `0` |
| Rows for target Page Posts | `0` | `0` | `0` |
| Max `post_analysis.updated_at` | `NULL` | `NULL` | None |

**Result: PASS** — no `post_analysis` rows exist, no analysis write occurred, and no deletion is possible from this audit transaction (`READ ONLY` + `ROLLBACK`).

## 6. Checkpoint Integrity

Checkpoint path: `C:\Users\thato\AppData\Local\SocialAnalytics\checkpoint\.facebook-sync-checkpoint.json`

| Check | Result |
|---|---|
| Checkpoint directory exists | **Yes** |
| Path has symlink component | **No** |
| Checkpoint file exists and is regular non-symlink file | **Yes** |
| File readable and JSON parseable | **Yes** |
| Exact expected metadata keys present | **Yes** |
| `formatVersion` | `1` |
| Stored `pageId` | `472557406152242` — matches configured target Page ID |
| Stored `graphApiVersion` | `v27.0` — matches configured Graph API version |
| Stored `syncRunId` | `1d7d5240-8147-4ddb-87a1-005250186dd3` — matches current Sync Log |
| `pageOrdinal` | `2` (valid integer ≥ 1) |
| `updatedAt` | `2026-12-28T01:58:50.241Z` (after Post `synced_at`, before Sync Log `completed_at`) |
| Continuation state present | **Yes** |
| Continuation URL valid for expected target (private validation) | **Yes** — HTTPS, host `graph.facebook.com`, standard port, exact expected version/Page/`published_posts` path, no userinfo/fragment, no forbidden credential query keys |
| Continuation URL displayed | **No** |
| Checkpoint modified by this audit | **No** |

The checkpoint remains ready for a future continuation run, but **no sync was started**.

## 7. Passed / Failed / Not Tested

### Passed

- PostgreSQL read-only transaction verified with `transaction_read_only = on` and rolled back.
- Target Post lookup by `facebook_post_id` returned exactly one row.
- Target Post `id`, `page_id`, and `facebook_post_id` values match expected identifiers.
- Required fields are non-NULL.
- Optional NULL fields are contract-compliant.
- URLs are valid HTTPS URLs without userinfo/credentials when present.
- Counts are valid integers in range or allowed NULL.
- `post_type` is in the supported set.
- `created_time`, `synced_at`, and `updated_at` are valid and coherent.
- Sync Log fields and counters match the persisted Post and run timestamps.
- `post_analysis` count is zero and unchanged during the audit.
- No running Sync Log and no advisory lock remain.
- Page Post count is exactly 1.
- Checkpoint metadata, run linkage, and continuation state are valid.

### Failed

- None.

### Not Tested (By Design / Prohibited)

- Exact equality of persisted `message`, `permalink_url`, `media_url`, counts, `created_time`, or `post_type` against live Meta Graph API data.
- Live reachability/HTTP status of `permalink_url` and `media_url`.
- Long-term validity/expiry of the Meta CDN signed query parameters in `media_url`.
- Future checkpoint resume behavior or continuation page content.
- AI content analysis or `post_analysis` generation.

## 8. Recommendations for Next Phase

1. **Do not run Sync in this phase.** The checkpoint is valid and ready, but continuation requires separate explicit operator authorization.
2. Keep the checkpoint and current `partial` Sync Log intact; do not delete or rewrite either as part of an audit.
3. Treat `share_count = NULL` as contract-compliant. A future ingestion update can populate it if Meta later returns a usable count.
4. Preserve a warning in downstream UI/service usage that Meta CDN media URLs can expire. Do not assume the signed media URL is permanent.
5. If external data verification is required later, define a separate authorized read-only comparison phase with explicit Meta API approval, minimal fields, and no credential display. No such call is authorized here.
6. No source code, environment, or configuration change is recommended based on this audit.

## 9. Safety Confirmation

- No Meta Graph API call was made.
- No `npm run server:sync-postgres` or ingestion service was run.
- No INSERT, UPDATE, DELETE, UPSERT, TRUNCATE, ALTER, DROP, or other database write was performed.
- All database access used a single `BEGIN TRANSACTION READ ONLY` transaction with SELECT statements and `ROLLBACK`.
- No Firestore access or write occurred.
- The checkpoint was read only; it was not modified, renamed, or deleted.
- No source code or environment configuration was modified.
- No Token, App Secret, DB Password, credential, or continuation URL was displayed in this report.
- Only the required report file was created.

**Audit complete. Stop condition met — no continuation sync performed.**
