# Phase 3.2.4 — Topics Read API

## Topics UI and Model review

Inspected `src/components/TopicsView.tsx`, `src/types/analytics.ts`, and `src/config/categoryTaxonomy.ts`.
ฟ
- `TopicsView` currently consumes the Posts page data (at most the current loaded page) and retains posts marked analyzed.
- It displays every configured Category with count, percentage, average Likes, and up to three keywords for that Category.
- Its monthly trend is based on months containing analyzed posts and the five highest-count Categories.
- It has no date or Category filter and no separate topic-detail/post list.
- It creates its Thai narrative in the Frontend from current data; the API does not call or generate AI.
- Static taxonomy IDs are `cat-1`…`cat-10`; the API instead returns real PostgreSQL UUIDs and Category names.

The API includes all matching Posts in `categorySummary`, including Posts without an analysis/category in the response-only `ยังไม่จัดหมวด` group. This follows the explicit API requirement to account for unanalyzed/unclassified Posts. `analyzedPosts` and `analysisStatus` distinguish completed analysis from all Posts. This is broader than the current UI’s analyzed-only calculation; no Frontend was changed. The current UI has no default date range, so omitting `startDate` and `endDate` means all available history; response metadata uses `null` for both dates to show that no date bound was applied.

## Read-only PostgreSQL audit

The actual database was queried with `SELECT` only:

- `public.posts`: **0 rows**.
- `public.post_analysis`: **0 rows**.
- `public.categories`: **10 rows, all 10 active**.
- Tracked Page `472557406152242`: found and active.
- No post analysis statuses or keyword JSON types exist to inspect because `post_analysis` is empty.

Relevant schema and constraints verified:

- `posts.page_id` references `facebook_pages.id`.
- `post_analysis.post_id` references `posts.id` and has a unique constraint, preventing join multiplication.
- `post_analysis.category_id` references `categories.id`.
- `post_analysis.analysis_status` is constrained to `pending`, `completed`, and `failed`; the API does not produce `processing`.
- `post_analysis.keywords` is JSONB and NOT NULL with default `[]`.
- `categories` exposes `id`, `name`, `description`, and `is_active`; descriptions may be NULL.

Existing relevant indexes:

- `idx_posts_page_created (page_id, created_time DESC, id DESC)` supports the page-scoped and date-bounded Post scan.
- `post_analysis_post_id_key` supports the one-to-one analysis join; `idx_analysis_category` supports Category lookups.
- `categories_pkey` supports Category UUID joins; `categories_name_key` enforces unique names.
- `facebook_pages_external_page_id_key` resolves the configured external Page ID.
- There is no JSONB keyword index. The endpoint aggregates rather than searches keywords, so it safely checks JSON type and unnests only keywords in the selected Page/date/category scope. No new index was added.

## Endpoint and aggregation contract

`GET /api/v1/topics`

Supported query parameters:

- `startDate`: optional valid `YYYY-MM-DD` lower bound.
- `endDate`: optional valid `YYYY-MM-DD` inclusive end date.
- `categoryId`: optional PostgreSQL UUID.

Unknown parameters, repeated values, invalid calendar dates, reversed date ranges, and malformed UUIDs return HTTP 400. Timestamp bounds use a half-open interval in `Asia/Bangkok`. With no dates, the API queries all available history, matching the unbounded Topics UI. The Page external ID comes from `TRACKED_FACEBOOK_PAGE_ID`, is resolved through `facebook_pages.external_page_id`, and the resulting internal UUID is passed as a query parameter. Missing/inactive Page responses match Posts/Dashboard: 404/409. Database errors return 503 without SQL, credentials, or stack traces.

The route performs a Page lookup and one aggregate SQL statement; it does not load individual Posts into Node.js, issue N+1 queries, or write data.

- `categorySummary`: all active Categories are included, including zero counts. Posts with no analysis/category or an inactive Category are grouped under `ยังไม่จัดหมวด` only when such Posts actually exist. A supplied Category UUID filters to that active Category. Percentages use all matching Posts as the denominator. `avgLikes` is NULL when no Likes values are available. `topKeywords` contains up to three real, completed-analysis keywords per Category.
- `keywordsSummary`: top 20 stored keywords from completed analyses; JSONB is processed only when its type is an array and only string elements are used. Values are trimmed, lowercased for normalization, empty terms are ignored, and a `DISTINCT (post, keyword)` set ensures a repeated term in one Post counts once.
- `analysisStatus`: totals for pending, completed, and failed. A Post without a `post_analysis` row counts as pending; no Analysis records are created.
- `monthlyTrend`: months with completed analyzed Posts only, with counts for the five highest completed-Post Categories. Month keys use `Asia/Bangkok`.
- Aggregate counts are serialized as text in PostgreSQL and converted to JSON numbers only after checking the safe integer range.

## Actual HTTP response

The local server was started and the endpoint was requested over HTTP against PostgreSQL. The actual default result was:

```json
{
  "success": true,
  "data": {
    "totalPosts": 0,
    "analyzedPosts": 0,
    "categorySummary": [
      {
        "id": "012f1834-b4c6-4d6b-ab31-a348e4674a23",
        "name": "การก่อสร้างและโครงสร้างพื้นฐาน",
        "description": null,
        "count": 0,
        "percentage": 0,
        "avgLikes": null,
        "topKeywords": []
      }
    ],
    "keywordsSummary": [],
    "analysisStatus": {
      "pending": 0,
      "completed": 0,
      "failed": 0
    },
    "monthlyTrend": []
  },
  "meta": {
    "startDate": null,
    "endDate": null,
    "categoryId": null,
    "timeZone": "Asia/Bangkok"
  }
}
```

The HTTP response contained all 10 active Categories; the example shows one actual row to keep the report compact. No Category name, UUID, keyword, or Post was fabricated.

## HTTP tests

- Default request: HTTP 200, total/analyzed Posts 0, all 10 active Categories count 0, keywords/trend empty, statuses zero.
- Valid date range and active Category UUID: HTTP 200; Category filter returned the single selected Category.
- Invalid UUID: HTTP 400.
- Invalid calendar date: HTTP 400.
- Reversed date range: HTTP 400.
- Unsupported query parameter: HTTP 400.
- No database writes were made. Server was stopped after testing.

Because Posts and `post_analysis` are empty, live keyword-array normalization, deduplication across real Posts, non-zero analysis status mapping, category assignment, and monthly trends have not been verified with populated data. No seed or test rows were added.

## Performance and limitations

- Page/time/category predicates run in PostgreSQL. Date filters can use the existing `(page_id, created_time DESC, id DESC)` index.
- Unique `post_analysis.post_id` ensures no duplicate Post counts in joins.
- Keyword processing remains within SQL and is restricted to completed analyses in the selected scope; no raw Posts are transferred to Node.js.
- With no supplied dates, all historical Posts for the tracked Page are aggregated. This matches the UI’s lack of date filters; if long-term history grows substantially, callers can request bounded dates.
- The current Topics UI scopes its displayed categories to analyzed Posts from the loaded page, while this API’s category counts account for all matching Posts and includes unclassified Posts as requested. The distinction is represented by `analyzedPosts` and `analysisStatus` and should be considered during future Frontend integration.
- Description is nullable in PostgreSQL, so the API preserves `null`; the existing Frontend `Category.description` type is non-null string and should be reconciled when integrating.

## Files changed

- Added `server/src/routes/topics.routes.ts`.
- Modified `server/src/app.ts` to mount `/api/v1/topics`.
- Added `PHASE_3_2_4_TOPICS_API.md`.
- No Frontend, database, schema, or index files were changed.

## Validation

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed; existing Vite configuration and large-chunk warnings remain.
- `git diff --check` — passed.

Phase 3.2.4 is complete. No Phase 3.2.5 work was started.
