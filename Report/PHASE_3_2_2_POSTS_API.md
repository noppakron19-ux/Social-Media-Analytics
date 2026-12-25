# Phase 3.2.2 — Posts Read API

## Scope and database audit

Implemented `GET /api/v1/posts` as a read-only PostgreSQL API. No Firebase, Firestore, Meta API, AI analysis, seed, or database writes were used.

Read-only queries against the configured PostgreSQL database confirmed:

- `public.posts`: **0 rows**.
- `public.post_analysis`: **0 rows**.
- Tracked Facebook Page `472557406152242`: found and active.
- Joined Post sample: no rows, because `posts` is empty.
- Page UUID is resolved at request time by `facebook_pages.external_page_id`; no internal Page UUID is hardcoded.

The Phase 2.1 report was not present in the current Workspace, so its precise error status contract could not be checked. This API uses HTTP 404 `PAGE_NOT_FOUND` and HTTP 409 `PAGE_INACTIVE`; database failures return 503. This convention is called out for review.

## Schema and indexes verified

| Table | Relevant columns and nullability verified in PostgreSQL |
|---|---|
| `posts` | `id uuid NOT NULL DEFAULT gen_random_uuid()`, `page_id uuid NOT NULL`, `facebook_post_id varchar NOT NULL`, `message text NULL`, `created_time timestamptz NOT NULL`, `post_type varchar NULL`, `permalink_url text NULL`, `media_url text NULL`, `like_count/comment_count/share_count integer NULL`, `updated_at timestamptz NOT NULL` |
| `post_analysis` | `post_id uuid NOT NULL`, `category_id uuid NULL`, `summary text NULL`, `keywords jsonb NOT NULL DEFAULT []`, `analysis_status varchar NOT NULL DEFAULT 'pending'`; unique constraint on `post_id`; FKs to Posts and Categories |
| `categories` | `id uuid NOT NULL DEFAULT gen_random_uuid()`, `name varchar NOT NULL`, `is_active boolean NOT NULL DEFAULT true`; unique constraint on `name` |
| `facebook_pages` | `id uuid NOT NULL DEFAULT gen_random_uuid()`, `external_page_id varchar NOT NULL`, `name varchar NOT NULL`, `is_active boolean NOT NULL DEFAULT true`; unique constraint on `external_page_id` |

Relevant indexes present:

- Posts: `idx_posts_page_created (page_id, created_time DESC, id DESC)`, `idx_posts_created_time (created_time DESC)`, `idx_posts_type (post_type)`, unique `posts_facebook_post_id_key`, primary key `posts_pkey`.
- Analysis: `idx_analysis_category (category_id)`, `idx_analysis_status (analysis_status)`, unique `post_analysis_post_id_key`, primary key `post_analysis_pkey`.
- Categories and Pages: unique indexes on their names/external IDs and primary keys.
- No message/summary/keywords text-search index was found. No index or schema was added.

The database check constraint allows `analysis_status` values `pending`, `completed`, and `failed`. The Frontend type also includes `processing`; that value cannot currently be stored under the observed constraint. No post rows existed to verify actual post type values or analysis output.

## API contract

`GET /api/v1/posts`

Supported query parameters:

- `limit`: integer 1–50, default 50.
- `cursor`: opaque base64url cursor bound to the active filter set; malformed or mismatched cursors return 400.
- `search`: up to 200 characters; searches Facebook Post ID, message, analysis summary, keyword JSON text, and Page name in SQL.
- `categoryId`: PostgreSQL Category UUID.
- `postType`: `text`, `photo`, `video`, `reels`, `link`, `shared`, or `unknown`.
- `startDate`, `endDate`: valid `YYYY-MM-DD`; the range is inclusive by local calendar date using a half-open interval in `Asia/Bangkok`.

Unknown parameters and invalid values return HTTP 400. Values are parameterized; SQL clauses are selected from fixed fragments. Posts are joined to Pages, with left joins to `post_analysis` and `categories`. The route filters to the configured active Page and only selects fields needed by the response.

Pagination orders by `created_time DESC, id DESC`, fetches `limit + 1`, does not use OFFSET or `COUNT(*)`, and preserves timestamp microseconds in the cursor. `mediaCount` is 0 when `media_url` is null/empty and 1 otherwise. `analyzed` is true only when `analysis_status` is `completed`; absent analysis maps to `pending`/false. Nullable database values remain JSON `null`. `keywords` is returned as an array of strings; a non-array JSONB value is mapped to an empty array to preserve the API/UI array contract.

Example query:

```text
GET /api/v1/posts?limit=50&categoryId=<category-uuid>&postType=photo&startDate=2026-12-01&endDate=2026-12-18
```

## Actual HTTP response

The local server was started and called over HTTP with the real database. Since Posts is empty, the real response is an empty result; no sample post was fabricated:

```json
{
  "success": true,
  "data": [],
  "pagination": {
    "limit": 50,
    "hasNextPage": false,
    "nextCursor": null
  }
}
```

## Test results

- Default request: HTTP 200, empty `data`, limit 50, no next page.
- Combined search, category, post type, and Bangkok date filters: HTTP 200; SQL executed and returned the expected empty result.
- A structurally valid cursor: HTTP 200; cursor/keyset SQL executed and returned empty data.
- Invalid Category UUID, invalid date, unsupported post type, and malformed cursor: HTTP 400.
- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed; existing Vite config and large-chunk warnings remain.
- `git diff --check` — passed.
- No database writes were performed. The API server was stopped after HTTP tests.

## Limits and review items

- Page-to-page continuity, no duplicates/skips across actual records, actual nullable-field mapping, actual category/analysis joins, and real search matches cannot be verified until Posts exist. No seed data was added.
- Text search uses `ILIKE '%term%'` and has no supporting text index; it can scan the Page's matching Posts. This phase intentionally creates no index. Reassess with real workload before requesting a trigram/full-text index.
- Existing Posts UI offers `newest`, `oldest`, `likes`, `shares`, and `comments` sorts, while this API intentionally fixes its order to `created_time DESC, id DESC` for keyset stability and the existing Page/time index. Metric sorting and oldest-first cursor behavior need an explicit API/UI decision; adding metric sorts may need indexes and NULL-aware cursor keys. No frontend changes were made.
- The UI `Post` type has several non-null fields (`message`, `permalinkUrl`, `categoryId`, `category`, `aiSummary`) that PostgreSQL permits to be null. The API preserves null as requested; frontend nullability must be reconciled when integrating the API in a later phase.
- Frontend taxonomy uses static `cat-1`… IDs, while this API's `categoryId` is the PostgreSQL UUID. Future integration must map filter choices to those UUIDs.
- `server/.env.example` now documents `TRACKED_FACEBOOK_PAGE_ID=472557406152242`; the ignored local `server/.env` was configured with that supplied Page ID. Database credentials were not displayed or changed.

## Files changed

- Added `server/src/routes/posts.routes.ts`.
- Modified `server/src/app.ts`, `server/src/config/env.ts`, `server/src/db/verify-db.ts`, and `server/.env.example`.
- Added this report.
- Added `TRACKED_FACEBOOK_PAGE_ID` to the ignored local `server/.env` so the local API can resolve the configured Page. This file is not tracked by Git.

No work from Phase 3.2.3 was started.
