# Phase 3.2.3 — Dashboard Read API

## Dashboard UI and Frontend mapping

Inspected `src/components/DashboardView.tsx`, `src/App.tsx`, `src/services/statsAggregationService.ts`, and `src/types/analytics.ts`.

| Dashboard need | Existing UI behavior / model | PostgreSQL source and API mapping |
|---|---|---|
| Selected range total and average | `kpiMetrics` totals `DailyStat` rows in the chosen range and divides by inclusive `spanDays`. | SQL counts page-scoped workload rows for the selected Bangkok calendar dates; the API returns `overview.totalPosts`, `averagePostsPerDay`, and `spanDays`. |
| Today and recent week KPIs | Calculated from the loaded daily summaries independently of the user’s narrower date filter. | A small Page-scoped recent-period aggregate returns `todayPosts` and `weekPosts` (today and the preceding six days in Bangkok). |
| Daily chart / post-type series | Uses `DailyStat.date`, `totalPosts`, and `postTypeSummary`; chart groups daily values into daily, weekly, monthly, or yearly buckets in the UI. | Page-scoped SQL aggregation over `v_post_workload`, grouped by `local_post_date`; only dates with Posts are returned. |
| Monthly trend | Uses complete `MonthlyStat.month` buckets selected by month range. | SQL groups Page-scoped workload by the first day/month key, returning full months for the selected start/end month, matching `queryMonthlyStatsRange`. |
| Post-type breakdown | Dashboard iterates the static UI taxonomy to display counts. | SQL groups `posts.post_type` values that exist in the selected range. No absent type rows are fabricated; missing keys can be treated as zero by the UI. |
| Category breakdown | Pie chart reads `DailyStat.categorySummary` when applicable. Category names/colors come from the existing taxonomy. | SQL groups `post_analysis.category_id → categories.name`; missing analysis/category rows are represented as `ยังไม่จัดหมวด` in the response only. No Category is inserted. |
| Workload and peak-time slots | Dashboard’s current `peakTimeStats` intentionally returns an empty `slots` array. | `workloadStats` is prepared by SQL from `v_post_workload.local_created_time`; current actual result is empty because Posts is empty. |

The UI’s current `DailyStat` / `MonthlyStat` types use an external Page ID and static Category labels. The API returns the configured external Page ID in each series point. Database Category UUIDs remain available in the Categories API; this Dashboard response uses Category names for chart summaries.

## PostgreSQL verification

Read-only catalog and data queries were used; there were no writes.

- `posts`: **0 rows**.
- `post_analysis`: **0 rows**.
- `holidays`: **0 rows**.
- `v_post_workload`: **0 rows**.
- `v_daily_post_stats`: **0 rows**.
- `v_monthly_post_stats`: **0 rows**.
- Configured Facebook Page was found and active.

Relevant schema and relationships verified:

- `posts.page_id` references `facebook_pages.id`.
- `post_analysis.post_id` references `posts.id` and is unique, so its left join cannot multiply Post rows.
- `post_analysis.category_id` references `categories.id`.
- `holidays.holiday_date` has a unique index, so the holiday join in the workload view yields at most one row per Post.
- `post_analysis.analysis_status` has a check constraint allowing `pending`, `completed`, and `failed`.

### View definitions verified from PostgreSQL

- `v_post_workload` emits one row per Post with `local_created_time` and `local_post_date` in `Asia/Bangkok`, `is_outside_office_hours` for before 08:30 or at/after 16:30, `is_weekend`, and `is_holiday` from `holidays`.
- `v_daily_post_stats` groups `v_post_workload` by `local_post_date`; it counts total, outside-office, weekend, holiday, and normal-workday Posts. Normal workday excludes all three overlapping conditions.
- `v_monthly_post_stats` sums `v_daily_post_stats` by the first date of each month.

Neither `v_daily_post_stats` nor `v_monthly_post_stats` exposes Page ID. To enforce the API’s tracked-Page restriction, the endpoint uses `v_post_workload` joined back to `posts.id`, filters by the resolved `posts.page_id`, and aggregates its existing classification flags. It does not use the global daily/monthly views because filtering their already-aggregated rows to one Page would be incorrect. Monthly results are then grouped from the Page-scoped data by Bangkok local month.

Relevant indexes confirmed:

- `idx_posts_page_created (page_id, created_time DESC, id DESC)` supports the Page/time range scan.
- `idx_posts_created_time (created_time DESC)` and `idx_posts_type (post_type)` are also present.
- `post_analysis_post_id_key` and `holidays_holiday_date_key` support unique joins.
- No new index was created. There is no index required for this endpoint’s search because Dashboard has no text-search control.

An initial read-only count attempt referenced `daily_stats` and `monthly_stats` tables, which do not exist in the verified PostgreSQL schema. It returned PostgreSQL `42P01`; the query was corrected to count the actual tables/views. No data or schema changed.

## Endpoint and query behavior

`GET /api/v1/dashboard`

- Accepts `startDate` and `endDate` as valid `YYYY-MM-DD` values.
- Defaults to one year before the current Bangkok date through the current Bangkok date, matching the Frontend default range.
- Rejects unknown query parameters, invalid calendar dates, repeated date parameters, and `startDate > endDate` with HTTP 400.
- Uses the external ID from `TRACKED_FACEBOOK_PAGE_ID`, resolves it via `facebook_pages.external_page_id`, then uses the resulting internal UUID only as a parameterized query value.
- Returns 404 when the configured Page is missing and 409 when it is inactive, matching the Posts API behavior.
- Uses `[startDate, endDate + 1 day)` bounds in `Asia/Bangkok` for timestamps.
- Executes one aggregate SQL statement after the Page lookup. It uses SQL aggregation and does not load Posts into Node.js.
- Serializes PostgreSQL aggregate counts as text inside SQL, then converts them to JSON numbers only after checking the JavaScript safe-integer range. A count too large for safe JSON-number representation causes a generic 503 rather than silent precision loss.
- Does not use Mock Data, Firestore, Meta, writes, or `COUNT(*)` page-count queries.

## Actual HTTP response

The local API was started and called over HTTP against PostgreSQL. With no Posts in the database, the actual default response was:

```json
{
  "success": true,
  "data": {
    "overview": {
      "totalPosts": 0,
      "outsideOfficePosts": 0,
      "weekendPosts": 0,
      "holidayPosts": 0,
      "normalWorkdayPosts": 0,
      "todayPosts": 0,
      "weekPosts": 0,
      "averagePostsPerDay": 0,
      "spanDays": 366
    },
    "dailyStats": [],
    "monthlyStats": [],
    "postTypeBreakdown": [],
    "categoryBreakdown": [],
    "workloadStats": []
  },
  "meta": {
    "startDate": "2025-12-18",
    "endDate": "2026-12-18",
    "timeZone": "Asia/Bangkok"
  }
}
```

## HTTP test results

- Default range: HTTP 200; all Overview counts zero and all series/breakdowns empty.
- Explicit range `2026-10-01` through `2026-10-31`: HTTP 200; returned matching range metadata.
- Invalid date `2026-02-30`: HTTP 400.
- Reversed range: HTTP 400.
- Database Page resolution and Active check succeeded.
- No database writes were issued. The API server was stopped after tests.

Because there are no Posts, category joins, daily/monthly populated rows, overlap behavior on real Posts, Page isolation with Post records, and non-empty workload slots could not be verified against actual data. No test data was seeded.

## Files changed

- Added `server/src/routes/dashboard.routes.ts`.
- Modified `server/src/app.ts` to mount `/api/v1/dashboard`.
- Added `PHASE_3_2_3_DASHBOARD_API.md`.
- No Frontend, Schema, or Index files were changed.

## Validation

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `npm run build` — passed. Existing Vite configuration and large-chunk warnings remain.
- `git diff --check` — passed.

Phase 3.2.3 is complete. No Phase 3.2.4 work was started.
