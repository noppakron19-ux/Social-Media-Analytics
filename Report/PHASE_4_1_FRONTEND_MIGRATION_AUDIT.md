# Phase 4.1 — Frontend Migration Audit & Integration Plan

**Scope:** Read-only Source Code audit. No Firebase, Firestore, Meta API, or PostgreSQL connection was made. No source code or package configuration was changed. This report describes contracts from the checked-in route implementations; it does not claim a live API or database test in this phase.

## 1. Frontend Architecture

- Entry point: `src/main.tsx` mounts the React app. Vite/TypeScript configuration is in `vite.config.ts` and `tsconfig.json`.
- `src/App.tsx` is the application shell and state owner. It switches pages with `activeMenu` state and conditional rendering; there is no React Router.
- Navigation in `src/components/Sidebar.tsx` has Dashboard, Posts, Topics, Reports, and Settings. There is no Pages management screen in the current navigation, and no `PagesView.tsx` file.
- Presentational pages receive data and callbacks through props. Most data state, page loading, Firestore calls, post mapping, and retries live in `App.tsx`.
- TypeScript UI models are in `src/types/analytics.ts`; Firestore DTOs and collection names are in `src/types/firestore.ts`.
- `src/config/categoryTaxonomy.ts` is static taxonomy/presentation configuration. Its `cat-1`…`cat-10` IDs are not PostgreSQL UUIDs.
- `src/services/firestoreService.ts` is the active Firestore data layer. `src/services/apiClient.ts` is a separate, currently unused future-backend adapter/specification.
- State is React `useState`, `useMemo`, refs, and props. There is no global state library or persistence layer for Settings.

## 2. Firebase / Firestore Usage Inventory

| File | Function | Firebase service | Operation | Used by |
| --- | --- | --- | --- | --- |
| `src/services/firebase.ts` | `getFirebaseApp`, `getFirestoreDb` | Firebase Web App, Firestore | Initialize/configure client; no read/write by initialization itself | `firestoreService`, `App`, `Topbar`, `SettingsView` |
| `src/services/firebase.ts` | `testFirestoreConnection` | Firestore | One `getDocFromServer(test/connection)` read if explicitly called | No caller found in `src`; prepared utility only |
| `src/services/firestoreService.ts` | `fetchPostsWithCursor` | Firestore | Read; query at most 51 docs for a page of 50; cursor continuation may read cursor doc | `App.tsx` on initial load, retry, next/previous page |
| `src/services/firestoreService.ts` | `fetchPostAnalyses` | Firestore | Read only IDs from current Posts page in batches of at most 30 IDs | `App.tsx` after Posts load and analysis retry |
| `src/services/firestoreService.ts` | `fetchFacebookPages` | Firestore | Read one tracked page | `App.tsx` supporting data load |
| `src/services/firestoreService.ts` | `fetchDailyStatsRange` | Firestore | Read daily summary docs for tracked page/date range, limit 366 | `App.tsx` dashboard/report load and retry |
| `src/services/firestoreService.ts` | `fetchMonthlyStatsRange` | Firestore | Read monthly summary docs for tracked page/month range, limit 36 | `App.tsx` dashboard/report load and retry |
| `src/services/firestoreService.ts` | `checkFirebaseUsageStatus` | Firestore | Count Aggregation on posts/pages/analysis/daily/monthly and read latest sync log (limit 1) | `SettingsView` only when user clicks “ตรวจสอบสถานะอีกครั้ง” |
| `src/services/firestoreService.ts` | `fetchCategories` | Firestore | Read up to 100 category docs | No UI caller found; current app uses static taxonomy |
| `src/services/firestoreService.ts` | `fetchSyncLogs` | Firestore | Read latest logs, bounded to 1–50 | No UI caller found |
| `src/services/firestoreService.ts` | `upsertFacebookPage` | Firestore | `setDoc(..., merge:true)` write | No UI caller found |
| `src/services/firestoreService.ts` | `deleteFacebookPageFromFirestore` | Firestore | `deleteDoc` | No UI caller found |
| `src/services/firestoreService.ts` | `recordSyncLogToFirestore` | Firestore | `addDoc` create | No UI caller found |
| `src/services/firestoreService.ts` | `upsertPostsBatchDeduplicated` | Firestore | Read existing IDs, then batch `set` writes | No UI caller found; utility only |
| `src/services/firestoreService.ts` | `upsertPostAnalysisBatch` | Firestore | Batch writes analysis and post status | No UI caller found; utility only |
| `src/services/firestoreService.ts` | `upsertStatsBatch` | Firestore | Batch writes daily/monthly stats | No UI caller found; utility only |
| `src/services/firestoreService.ts` | `fetchPendingAnalysisPosts` | Firestore | Bounded read where `analyzed=false` | No UI caller found |
| `src/components/SettingsView.tsx` | Clear cache action | In-memory cache | Local memory clear; no Firestore operation | Settings button |
| `scripts/firebase-admin.js` | `getAdminFirestore` | Firebase Admin | Initializes privileged Admin Firestore client; initialization alone is not a document operation | Local scripts only |
| `scripts/sync-facebook.js` | Firestore preflight and `upsertPosts` | Firebase Admin Firestore | Read existing post docs with `getAll`, then batch upsert to `posts` | Manually run local `npm run sync:facebook`; not called by React |
| `scripts/audit-mock-posts.js` | prepared candidate inspection function | Firebase Admin Firestore | Function contains document-reference reads, but CLI rejects all modes except `--dry-run`; dry-run reports candidates without connecting | Manually invoked audit script; current CLI does not call Firestore |

Other findings:

- No `onSnapshot` use was found. Current browser reads are one-time reads.
- No Firebase Authentication SDK, sign-in flow, or `request.auth` integration was found in the frontend. `firebase.ts` describes the mode as unauthenticated.
- No Firebase Storage SDK, upload, or binary-media storage operation was found; media is represented as URL fields.
- Frontend Firestore writes exist in service utilities, but no React component currently calls those write functions. Settings save changes only in-memory React state.
- `src/services/firebase.ts` can read public Firebase Web SDK configuration from `VITE_FIREBASE_*` or `firebase-applet-config.json`; it does not contain Admin credentials.

## 3. Page-by-Page Data Flow

| Page | Component and current source | Filters, sorting, pagination | Loading / empty / error | Write actions |
| --- | --- | --- | --- | --- |
| Dashboard | `DashboardView.tsx`; props from `App.tsx`: Firestore daily/monthly stats and current Firestore Posts page. KPI/charts are calculated in the browser and `statsAggregationService.ts`. | Date range, post type, granularity; page state currently defaults to `all`. Charts group preaggregated stats in browser. Some post-based calculations operate only on loaded Posts (max 50). | Stats loading/error and retry are provided. Empty chart/stat collections resolve to zero/empty charts; selected Page-specific branch may show zero values. | Filter/reset controls and navigation to Posts; no DB writes. |
| Posts | `PostsView.tsx`; Firestore Posts page and analyses mapped in `App.tsx` from `FirestorePostDoc` + `FirestorePostAnalysisDoc` to `Post`. | Search, type/category/date filters, and sort (newest, oldest, likes, shares) are client-side over the currently fetched page. Server cursor pagination fetches up to 50 at a time, descending by created time. | Explicit Firestore loading, error/retry, empty state; no Mock fallback in current `App.tsx`. | Opens detail/permalink and changes local view state; no database write action. |
| Topics | `TopicsView.tsx`; scans the current Posts page, then selects `post.analyzed`, categories, keywords, engagement, and month values in browser. | No dedicated server pagination/filter control in the page; aggregate is limited to current loaded Posts page (50). | Posts and analysis loading/error/retry states; empty analysis message. | No DB writes. |
| Reports | `ReportsView.tsx`; combines current Firestore Posts page with Firestore daily/monthly stats. Computes totals, categories, peak day, average, previous month and Thai narrative locally. | Daily, weekly, monthly date windows; posts list filters current page client-side. | Stats loading/error/retry; empty report and post table states. `reportsHistory` is explicitly `[]`. | Excel and HTML are generated locally via `exportService.ts`; PDF uses browser print. No report snapshot/history write. |
| Settings | `SettingsView.tsx`; Firebase config checklist and manually requested usage check. Form values originate in App defaults and component state. | No data filter/pagination. | Usage status is empty until manually checked, then shows available/error state. | “Save” only calls `App.handleSaveSettings` and keeps values in memory; Clear Cache clears in-memory caches; Usage check reads Firestore. No persistent DB write. |
| Pages | No current Pages page/component or navigation item. Page information is read from Firestore into App and used for labels/Settings; one tracked page is filtered by ID. | No page switch/CRUD flow in current navigation. | Page read failure leaves page list empty and logs a warning. | Firestore page write/delete helpers exist but no UI caller was found. |

Current startup data flow is:

```text
App mount
  ├─ fetchPostsWithCursor (up to 50) ──> fetchPostAnalyses(for those IDs) ──> map to Post ──> Posts / Topics / Reports / Dashboard props
  └─ fetchFacebookPages + fetchDailyStatsRange + fetchMonthlyStatsRange ──> App state ──> Dashboard / Reports / Settings
```

These are independent Firestore calls, not API calls. `INITIAL_POSTS` and other `INITIAL_*` constants remain in `src/data/mockData.ts`, but `rg` found no imports/usages from the current `src` application; there is no active Mock fallback in the present App code. `CATEGORY_TAXONOMY` is still imported and rendered, but it is static taxonomy/presentation configuration, not evidence that the displayed Posts/Dashboard numbers are Mock Data.

## 4. Existing API Client Review

`src/services/apiClient.ts` is not currently a client for the implemented Express API:

- It reads optional `VITE_BACKEND_API_URL`, but no current page calls `createFutureBackendClient` or makes API requests.
- Its endpoint catalog uses legacy paths such as `/api/health`, `/api/sync/{pageId}`, `/api/analysis/pending`, and `/api/maintenance/retention-cleanup`; current server routes are `/api/v1/...` and provide read endpoints.
- Its health type expects `{ ok, ollamaReady, metaConfigured }`; the actual health route returns `{ success, data: { api, database } }`.
- It has no methods/types for categories, posts, dashboard, topics, or reports.
- It casts `res.json()` directly to a generic type with no runtime validation. Errors include status/statusText only.
- It can optionally attach a Firebase ID token, but the app has no Firebase Auth implementation and the current Express routes have no token verification middleware.
- The `FutureBackendConfig` and endpoint descriptions still describe Firestore writes/Ollama workflows, not the current PostgreSQL read API.

Environment names found in examples/source: `VITE_BACKEND_API_URL`, public Firebase Web config names (`VITE_FIREBASE_API_KEY`, `VITE_FIREBASE_AUTH_DOMAIN`, `VITE_FIREBASE_PROJECT_ID`, `VITE_FIREBASE_APP_ID`, `VITE_FIREBASE_DATABASE_ID`), server-side `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE`, `TRACKED_FACEBOOK_PAGE_ID`; and local script Meta/Firebase Admin configuration. This report does not display environment values.

## 5. Backend API Contract Mapping

These are source-level contracts from `server/src/routes/*`; they were not requested or called as live HTTP in this audit.

| Frontend Feature | Current Data Source | New API | Required Mapping | Potential Issue |
| --- | --- | --- | --- | --- |
| Categories / taxonomy | `CATEGORY_TAXONOMY` static `cat-1`… IDs | `GET /api/v1/categories` returns `{ success, data: [{ id: UUID, name, isActive }] }` | Use PostgreSQL UUID as `categoryId`; map `name` to presentation label. Add `description`/`color` only from explicit UI config/default presentation, not pretend they came from DB. | Static IDs will not match category UUID filters. API omits description and color; DB description is nullable. |
| Posts list | Firestore page + separate Firestore post_analysis lookup | `GET /api/v1/posts?limit&cursor&search&categoryId&postType&startDate&endDate` returns `{ success, data: Post[], pagination: { limit, hasNextPage, nextCursor } }` | Convert response DTO to `Post`; retain opaque `nextCursor`; use UUID category IDs; map NULL text/type/category safely. | UI filters/sorts only the loaded page and offers oldest/likes/shares sort; API cursor order is created-time descending only and does not currently accept sort. Server filters are available but UI does not use them. |
| Dashboard | Firestore daily/monthly stats + current Posts page, then browser calculations | `GET /api/v1/dashboard?startDate&endDate` returns `overview`, `dailyStats`, `monthlyStats`, post type/category/workload breakdown and metadata | Use summary arrays for charts and KPIs; transform month/date and label fields; map category names to UI taxonomy for colors. | API is for the single tracked Page. UI currently has `pageId='all'` semantics and computes some filtered breakdowns using only 50 Posts; requests should avoid redoing server aggregates in browser. |
| Topics | Current 50 Posts + analyses, browser-derived categories/keywords/trends | `GET /api/v1/topics?startDate&endDate&categoryId` returns totals, categorySummary, keywordsSummary, analysisStatus, monthlyTrend | Replace Post scanning with API aggregates; map category UUID/name and nullable average likes; translate analysis counts/status. | UI currently expects `Category[]` and Posts; API is an aggregate DTO. Existing PG posts and analysis are empty per prior verified phase; this audit did not query DB. |
| Reports preview/export | Firestore daily/monthly stats + current Posts page; report history `[]` | `GET /api/v1/reports?reportType&startDate&endDate` returns `data.preview` + metadata (`previewOnly`, `snapshotSaved:false`, `historyIncluded:false`) | Use Preview totals/daily/monthly/category/workload and latest posts. Convert date/time/nullable fields before passing to existing export payload. | No report-history records are exposed; Preview API returns max 50 posts. Frontend export expects `Post` including `mediaCount` and `pages`; route’s preview DTO has no `mediaCount`, and API does not save snapshots. |
| Connection status | Settings manually reads Firestore counts; API client unused | `GET /api/v1/health` returns `{ success, data: { api: 'ok', database: 'connected' } }` or generic DB error | Replace Firebase status view with backend health and, if needed, a separate database metrics contract. | It does not return Meta or Ollama status; legacy client expects a different response. |

### Model and Contract Differences

- **Category UUID vs static IDs:** `src/config/categoryTaxonomy.ts` maps labels to string IDs like `cat-1`; Categories API and `posts.category_id` use PostgreSQL UUIDs. All filters, category joins, and Topic mapping must use UUIDs. UI color/labels are separate display metadata.
- **Post nullability:** UI `Post` requires `permalinkUrl`, `categoryId`, `category`, `aiSummary`, `postType`, `mediaCount`; DB/API may provide nullable permalink/category/summary/post type. UI model allows nullable engagement counts but some Topics calculations only include numeric values. Preserve `null` in transport types, then apply deliberate display fallbacks at one adapter boundary.
- **Post media:** PostgreSQL has `media_url`, not a `media_count` column. Posts API currently derives `mediaCount` as 0 or 1 from URL presence; it is not an attachment count. Reports API preview does not include `mediaCount`.
- **IDs:** Post API `id` and `postId` are Facebook external post ID; pagination cursor internally includes created timestamp and PostgreSQL UUID. Category API `id` is category UUID. Page response `pageId` is external Facebook ID, while SQL uses internal UUID.
- **Dates:** Post API serializes timestamps as UTC ISO-like strings; date filters and aggregate Views use `Asia/Bangkok`. UI date formatting often slices or parses strings locally. Use explicit timezone-aware DTOs and avoid client-local range interpretation.
- **Pagination/sorting:** Firestore cursor is a document ID and Firestore query sort can ascend/descend. PostgreSQL Posts cursor is an opaque encoded cursor tied to filters; order is fixed newest-first (`created_time DESC, id DESC`). `PostsView` locally sorts one fetched page by newest/oldest/likes/shares; that is not global sorting and will diverge across pages.
- **Keywords and analysis:** PG `post_analysis.keywords` is JSONB; `analysis_status` is nullable only through absent joined row (route emits `pending`), and `analyzed` is derived from `completed`. The Topics API aggregates keywords. The Post API normalizes absent status to `pending`; the Reports Preview includes nullable analysis fields. `Post` expects `keywords: string[]`, `analyzed: boolean`, and a required `AIAnalysisStatus`.
- **Empty data:** Existing APIs return empty arrays/zero aggregate values on empty collections; UI should preserve explicit empty states, not reintroduce `INITIAL_*` fallback. No live API contract is consumed by UI yet.

## 6. Firebase Data Dependencies / PostgreSQL Gaps

| Data | PostgreSQL/source state visible in code | API currently available | Classification / next need |
| --- | --- | --- | --- |
| Facebook Page external ID, name, active state | `facebook_pages` has `external_page_id`, `name`, `is_active`; Posts/Dashboard/Topics/Reports resolve tracked Page by external ID | Page info appears in some responses, but no Page list/detail endpoint | Core fields exist; add a small read endpoint only if Settings requires displaying Page status. |
| Page URL | Present in Firestore/UI model; not present in verified PostgreSQL page columns | No | No PostgreSQL backing found; decide whether to add later or remove from migrated display. |
| Followers count | UI model has `followersCount`; PostgreSQL schema/API has no field | No | No data source in current PostgreSQL contract; do not fabricate. |
| Last sync status/time | Firestore page/sync logs are current source; PG has `sync_logs`, `posts.synced_at`, but no Page `lastSyncAt` and no route | No sync-log API | Implement Postgres sync process and read API if Settings needs this value. Current `scripts/sync-facebook.js` writes Firestore, not PostgreSQL. |
| Posts, current engagement | PostgreSQL `posts` has nullable like/comment/share counts and media URL | Posts, Dashboard, Topics, Reports read APIs | Schema/API coverage exists; no history of engagement from a point-in-time API unless snapshots are populated. |
| Historical post metrics | `post_metric_snapshots` table is part of the planned schema, but no backend route/UI data flow references it | No | Add aggregation/retention and read contract only if historical engagement charts are required. |
| Categories | PostgreSQL `categories`; API filters active categories | Categories API | Data/API present; UUID adapter required; static taxonomy presently drives UI. |
| Analysis / keywords | `post_analysis` table and JSONB keyword data | Topics and Posts APIs | Read APIs exist; analysis creation/provider is not part of this phase and there is no AI enabled flow in current React UI. |
| Daily/monthly stats | PostgreSQL Views; Dashboard API calculates Page-scoped data; Reports API generates preview aggregates | Dashboard and Reports APIs | Read coverage exists. Current React still consumes Firestore summary DTOs. Global daily/monthly Views lack a page key, so use existing page-scoped route logic rather than treating them as Page filtered. |
| Report snapshots/history | PostgreSQL `reports` schema exists; current Reports API is explicitly Preview-only; current UI history is `[]` | No report-history endpoint | No saved history is exposed or created. Keep empty until a separately approved save/history phase. |
| Settings | Current React Settings state is in-memory; Firebase cache/config controls are frontend-specific | No Settings API or table contract | Retain nonpersistent UI configuration locally or decide what belongs in backend; cache controls must be replaced after Firestore retirement. |
| Holidays | PostgreSQL table is consumed by `v_post_workload` | Indirectly surfaced in Dashboard/Reports workload aggregates | No separate CRUD API needed for existing read pages. |

## 7. Dependency Removal Assessment

From root `package.json` and source imports:

- `firebase` is still needed by `src/services/firebase.ts`, `src/services/firestoreService.ts`, `App.tsx`, `Topbar.tsx`, and `SettingsView.tsx`. It cannot be removed before those live imports are migrated or retired.
- `@firebase/eslint-plugin-security-rules` is a root devDependency and is referenced by lint configuration; preserve until that configuration is reviewed.
- `firebase-admin` is isolated under `scripts/package.json` and used by local sync tooling. It is separate from the browser dependency and may remain if an approved Firestore utility is retained; it is not an Express server dependency.
- Root `express`, `pg`, `tsx`, and their types are used by `server/`; `xlsx` by report export; `react`, `react-dom`, `vite`, `typescript`, `recharts`, and `lucide-react` are used by the UI/build.
- `@firebase/database-types` override in `scripts/package.json` relates to that script dependency tree; no change is proposed.

No package was removed or modified in this audit.

## 8. Security Findings

- No PostgreSQL Pool, database password, or connection string is imported into `src/` or browser code. Pool configuration is in `server/src/db/pool.ts` and server-only `PG*` environment names.
- No `VITE_*` Meta token, service-account key, or database password variable is defined in the checked-in `.env.example`. Firebase Web SDK config is public client configuration, not an Admin credential. The real values of config files/env files are not included here.
- Meta Page token and Admin service account are configured for the local `scripts/` utility outside the React app; script README says keep the service account outside the repository.
- Existing Express routes have no authentication middleware. CORS is not authentication. `server/src/index.ts` currently binds to `127.0.0.1`, which limits it to local use; exposing/deploying it publicly requires authentication and transport/security controls first.
- Frontend has no completed authentication. `apiClient.ts` can send an optional Firebase ID token, but there is no token acquisition in UI and no verification in Express.
- `firestore.rules` comments say authentication is disabled; explicit collection rules do not require `request.auth` for all allowed reads/writes. Keep this Firebase access separate from PostgreSQL API security decisions; do not open rules further during migration.
- API URL is not itself a secret. The database credentials must stay in `server/.env`/server environment and never be prefixed `VITE_`.

## 9. Migration Roadmap

### Phase 4.2 — API Service Layer

**Scope:** add typed `/api/v1` request helpers and DTOs, error mapping, query serialization, cancellation/timeouts, and base URL handling without changing page behavior yet.

**Likely files:** `src/services/apiClient.ts`, new `src/types/api.ts` (or equivalent), `.env.example`, optionally `vite.config.ts` for a local proxy if chosen. Keep Firebase code and UI unchanged in this phase.

**Decisions:** relative same-origin URL vs `VITE_BACKEND_API_URL`; CORS/proxy configuration; auth model before any nonlocal deployment.

### Phase 4.3 — Categories & Posts Integration

**Scope:** migrate category and Posts reads first; preserve 50-row page size, search/filter semantics, detail modal, sort controls, and explicit loading/empty/error states. Convert UUIDs and nullables at a single DTO-to-UI boundary.

**Likely files:** `src/App.tsx`, `src/services/apiClient.ts`/new API service, `src/types/analytics.ts`, `src/config/categoryTaxonomy.ts` or a dedicated mapper, `src/components/PostsView.tsx`, and only the relevant parts of `SettingsView.tsx` if needed for status display.

**Risks to resolve:** current API only sorts newest-first; UI offers oldest/likes/shares and filters locally over each page. Decide whether to extend server sort support or clearly retain per-page-only sort. Validate filter values against UUID category IDs.

### Phase 4.4 — Dashboard, Topics & Reports Integration

**Scope:** consume aggregate APIs instead of loading/recomputing Firestore stats or Topics from only 50 Posts. Preserve existing charts, KPI, report date controls, empty states, and browser Export. Keep report history empty; do not create snapshots.

**Likely files:** `src/App.tsx`, `src/components/DashboardView.tsx`, `src/components/TopicsView.tsx`, `src/components/ReportsView.tsx`, `src/services/statsAggregationService.ts` (replace or retire only after references are removed), and API DTO/mapping files.

**Risks to resolve:** category display labels vs UUIDs; dashboard granularity and post-type transformations; report API's 50-post export detail limit; keep aggregates as the full-range counts and mark the exported post list as partial.

### Phase 4.5 — Cutover, Verification & Rollback

**Precondition:** PostgreSQL contains verified real data and an approved sync pipeline writes to PostgreSQL. The current `scripts/sync-facebook.js` writes to Firestore, and source audit/previous verified state indicated PostgreSQL Posts were empty; do not cut over based on API availability alone.

**Scope:** staged comparison between Firebase and PostgreSQL responses, verify totals/page isolation/date boundaries/nullables, switch frontend source, monitor errors, retain a documented rollback switch, then retire browser Firestore reads. Remove Firebase packages only after no imports remain; preserve Admin tooling only if separately needed. Review Firestore Rules/data retention after the cutover separately.

**Likely files:** `src/App.tsx`, Firebase services/types, `src/components/Topbar.tsx`, `src/components/SettingsView.tsx`, `src/types/firestore.ts`, `src/services/firestoreService.ts`, `.env.example`, root `package.json`/lockfile only after usage search; possibly `firestore.rules` only in an explicitly approved later cleanup. Backend/sync files may also need a separate PostgreSQL ingestion phase before this cutover.

## 10. Risks and Recommendations

1. **Do not cut over Posts yet:** the current local Facebook sync script writes to Firestore only; PostgreSQL read APIs can return empty results even while Firestore has posts.
2. **Define API DTOs distinct from UI models:** preserve SQL nulls, UUID IDs, and UTC instants; convert them once at the service boundary.
3. **Resolve category IDs first:** static `cat-*` IDs will not match category UUIDs in API filters or post records.
4. **Choose global sort semantics:** client-side sorting one cursor page is not equivalent to server sorting the entire result set.
5. **Move Topics to aggregate API output:** the current page calculates summaries from only 50 loaded Posts, while the API can aggregate across the whole Page/range.
6. **Replace Firebase-specific Settings deliberately:** usage counts/cache and sync status currently describe Firestore. PostgreSQL health alone does not provide usage counts, followers, or last sync status.
7. **Leave report history explicit:** PostgreSQL `reports` exists but is empty in the previously verified state; current API and UI correctly expose no saved history.
8. **Require backend authentication before public deployment:** CORS and a hidden URL do not protect read APIs.
9. **Maintain a rollback path:** keep Firestore code until PostgreSQL data coverage and API parity are checked, then remove dependencies in a separate cleanup step.

## 11. Audit Conclusion

The project has a functioning separation in source between the React app, Firestore services, local Firebase Admin scripts, and an Express/PostgreSQL read API. However, the frontend is still Firestore-backed and does not call the Express API; API response DTOs differ from UI models; PostgreSQL UUID categories, nullability, sorting, and Page-scoped reporting require explicit mapping. The current Facebook sync script targets Firestore, and the verified PostgreSQL dataset was empty for Posts in Phase 3.2.5. Therefore, the project is **ready to begin Phase 4.2 (typed API service layer)**, but **not ready for a full frontend cutover** until PostgreSQL ingestion and the category/sort mappings are resolved.

No Phase 4.2 code changes were started.
