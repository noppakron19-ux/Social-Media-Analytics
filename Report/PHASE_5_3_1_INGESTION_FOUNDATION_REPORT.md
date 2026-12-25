# Phase 5.3.1 — PostgreSQL Ingestion Foundation Report

## 1. Files Created or Modified

- `server/src/sync/syncConfig.ts` — server-side ingestion configuration validation.
- `server/src/sync/pageRepository.ts` — tracked Facebook Page resolver using the existing PostgreSQL pool.
- `server/src/sync/postMapper.ts` — pure Meta DTO to PostgreSQL input mapper and batch deduplication.
- `tests/phase-5-3-1-ingestion-foundation.test.mjs` — isolated unit tests using local fixtures and Node's built-in test runner.

No dependency, Frontend, database schema, or database data was changed. This report is the Phase deliverable.

## 2. Configuration Design

`loadSyncConfig()` validates configuration without making network or database calls. It accepts only the tracked Page ID `472557406152242`, requires a Graph API version in `vN.N` format, checks that a server-only `META_PAGE_ACCESS_TOKEN` is present without exposing it, and rejects `VITE_META_PAGE_ACCESS_TOKEN`.

| Environment variable | Behavior |
| --- | --- |
| `TRACKED_FACEBOOK_PAGE_ID` | Required; must equal the one tracked Page ID. |
| `META_GRAPH_API_VERSION` | Required; format checked as `vN.N`. This does not verify that Meta currently supports the version. |
| `META_PAGE_ACCESS_TOKEN` | Required and server-only; presence/format checked, value is never logged. |
| `META_SYNC_PAGE_SIZE` | Optional; default `50`, accepted range `1–100`. |
| `META_SYNC_MAX_PAGES` | Optional; default `5`, accepted range `1–100`. |
| `META_SYNC_RETRY_COUNT` | Optional; default `2`, accepted range `0–5`. |
| `META_SYNC_CHECKPOINT_PATH` | Required absolute local path; no checkpoint file is read or written in this phase. |

Configuration validation has no side effects. The token remains part of the server-side config return type for later orchestration; callers must not log or expose that object.

## 3. Page Resolver

`resolveFacebookPage(externalPageId)` validates the external ID, then uses the existing PostgreSQL pool with one parameterized read:

```sql
SELECT id, external_page_id, is_active
FROM public.facebook_pages
WHERE external_page_id = $1
LIMIT 1;
```

It returns the internal UUID and external ID only when the record exists, is active, and has a valid UUID. It reports distinct coded errors for invalid ID, missing Page, inactive Page, and malformed record. The resolver does not insert or update a Page. It was typechecked but not executed against PostgreSQL in this phase.

## 4. Post Mapping

`mapMetaPost()` maps to the confirmed `public.posts` ingestion fields only:

| Meta DTO | PostgreSQL input | Policy |
| --- | --- | --- |
| `id` | `facebook_post_id` | Required string; trimmed, non-empty, maximum 150 characters. |
| resolved internal Page UUID | `page_id` | Required UUID. |
| `message` | `message` | Non-empty string or `NULL`. |
| `created_time` | `created_time` | Required valid timestamp with timezone; normalized to ISO UTC. |
| attachments/message evidence | `post_type` | `text`, `photo`, `video`, `reels`, `link`, `shared`, `unknown`, or `NULL` when evidence is absent. |
| `permalink_url` | `permalink_url` | Valid HTTPS URL or `NULL`. |
| `full_picture`, then attachment/subattachment image | `media_url` | First valid HTTPS image URL or `NULL`; no fabricated URL. |
| `likes.summary.total_count` | `like_count` | Safe integer from 0 through 2,147,483,647 or `NULL`. |
| `shares.count` | `share_count` | Safe integer from 0 through 2,147,483,647 or `NULL`. |
| `comments.summary.total_count` | `comment_count` | Safe integer from 0 through 2,147,483,647 or `NULL`. |

No `created_at` field is produced because it is absent from the verified `posts` schema. Missing or invalid optional values remain `NULL`; they are not changed to zero or a placeholder URL. Database upsert/update policy is not implemented here.

`mapMetaPosts()` deduplicates valid posts by Facebook Post ID and keeps the latest occurrence, matching the prior Map behavior documented in the contract. It returns counts and index/error-code-only failures without copying post contents into failure details.

## 5. Unit Test Results

Command:

```text
node --experimental-strip-types --test tests/phase-5-3-1-ingestion-foundation.test.mjs
```

Result: **13 passed, 0 failed**. Tests cover valid mapping, missing/invalid required fields, timezone-aware dates, invalid UUID, null and overflow engagement values, optional fields and URLs, post-type classification, duplicate IDs, and configuration defaults/overrides/token-variable guard.

Tests use fixtures and Node's built-in runner. They do not import the Page Repository or call PostgreSQL, Meta, Firebase, Firestore, or any external service.

## 6. Security and Isolation Review

- The new files do not import Firebase Admin, Firestore, or the legacy Sync Script.
- The mapper is a pure transformation with no network or database access.
- The Page Repository performs a parameterized `SELECT` only.
- Configuration rejects a Vite-prefixed token variable and does not log token values.
- No public POST route, sync runner, checkpoint writer, database write, or Meta request was added.
- No Frontend data source was changed.

## 7. Validation Results

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite config/chunk-size warnings remain non-blocking.
- Unit tests — passed, 13/13.
- `git diff --check` — passed; Git reported an existing line-ending normalization warning for `src/services/apiClient.ts`, unrelated to these files.

## 8. Remaining Blockers

- No Meta API request or token validity check was performed; version support and permissions remain unverified.
- Page resolution was not run against the live PostgreSQL database; only the query and type contract were checked.
- This phase does not fetch posts, persist posts, write sync logs, implement checkpoint/resume, retries, or prevent overlapping runs. Those remain for later approved phases.
- No claim is made that Facebook sync or PostgreSQL ingestion has been tested end to end.

**Phase status:** Foundation and isolated mapping tests are ready for review. Stop here; Phase 5.3.2 has not started.
