# Phase 4.2 — Frontend API Service Layer Report

## Scope

Implemented only the frontend API service layer, API DTOs, and local/deployment URL configuration needed by that layer. The app UI and `App.tsx` data flow remain unchanged. No Backend route or PostgreSQL schema was changed. No Firebase/Firestore, Meta API, or live Backend request was made during implementation or tests.

## Files Created / Modified

- `src/services/apiClient.ts` — replaced the legacy future client with typed GET methods for the current Express API. Kept the `FUTURE_BACKEND_ENDPOINTS` export for the existing Settings screen, clearly documented as future workflows rather than implemented read routes.
- `src/types/api.ts` — API DTOs and request/query types separate from UI models, including PostgreSQL UUID string IDs and nullable fields.
- `vite.config.ts` — added a development proxy from `/api/v1` to the local Backend at `127.0.0.1:3001`.
- `.env.example` — clarified `VITE_BACKEND_API_URL` as an optional Backend origin for deployed Frontend builds; blank uses the local Vite proxy.
- `PHASE_4_2_API_SERVICE_LAYER_REPORT.md` — this report.

No Dependencies or package files were changed.

## API Client

Exported functions:

- `getHealth(options?)`
- `getCategories(options?)`
- `getPosts(params?, options?)`
- `getDashboard(params?, options?)`
- `getTopics(params?, options?)`
- `getReports(params?, options?)`

All functions are GET-only in this phase. They use the shared `createApiClient()` implementation and return the success envelope, retaining endpoint-specific `pagination` and `meta` fields. `AbortSignal` is supported through the optional request options. The client sends only `Accept: application/json`; it does not attach Firebase ID tokens, Database Credentials, or other secrets.

### Error Handling

`ApiClientError.kind` distinguishes:

- `configuration` — missing/invalid Backend URL or URL containing embedded credentials/query/fragment
- `network` — fetch could not reach the Backend
- `http` — non-2xx status, with safe server error `code`, `message`, and HTTP status when available
- `response` — invalid JSON or success body without `{ success: true, data }`
- `aborted` — cancelled request

The common envelope is checked at runtime. DTO field compatibility is checked by TypeScript; the client does not add a full runtime schema-validation dependency.

## DTOs and Backend Contracts

Types are in `src/types/api.ts` and reflect the checked-in `server/src/routes/` source:

| Endpoint | Query Type | Response DTO | Contract notes |
| --- | --- | --- | --- |
| `GET /api/v1/health` | none | `ApiSuccessEnvelope<HealthApiData>` | `{ api: 'ok', database: 'connected' }`; error envelope is `{ success:false, error:{code,message} }` |
| `GET /api/v1/categories` | none | `CategoriesApiResponse` | Active rows only; `id` is PostgreSQL UUID string, `name`, `isActive` |
| `GET /api/v1/posts` | `PostsQueryParams` | `PostsApiResponse` | Limit 1–50; optional opaque cursor, search, UUID category, post type, date filters; page payload plus `{limit,hasNextPage,nextCursor}` |
| `GET /api/v1/dashboard` | optional `startDate`, `endDate` | `DashboardApiResponse` | Overview, daily/monthly series, type/category breakdowns, workload slots; metadata includes `Asia/Bangkok` range |
| `GET /api/v1/topics` | `TopicsQueryParams` | `TopicsApiResponse` | Optional date range and category UUID; category, keywords, analysis status and monthly trend aggregates |
| `GET /api/v1/reports` | `ReportsQueryParams` | `ReportsApiResponse` | Daily/weekly/monthly Preview, Bangkok date range, nullable previous-month percentage, max 50 preview posts; metadata explicitly says no saved snapshot/history |

Post API DTO IDs are Facebook external post IDs (`id` and `postId`); `pageId` is the external Facebook Page ID. Category IDs are PostgreSQL UUID strings. Nullable database fields remain nullable in DTOs, including post message/type/media/permalink/category/summary and engagement values. Timestamps remain strings as returned by the API; the client does not parse or convert UTC timestamps. The Post cursor is an opaque string and is only serialized/passed through.

Query values are serialized through `URLSearchParams`; `null` and `undefined` are omitted, while values such as spaces, Thai text, and cursor punctuation are URL-encoded.

## Base URL and Local Development

- If `VITE_BACKEND_API_URL` is set, it is treated as the Backend origin or API root. The client appends `/api/v1` unless that suffix is already present.
- If it is blank in Vite Development, the client uses relative `/api/v1` and `vite.config.ts` proxies the request to the existing local Backend port `3001`.
- For a deployed Frontend build, set `VITE_BACKEND_API_URL` to the Backend origin/API root. The client fails with a configuration error if it is missing, instead of silently requesting a wrong host.
- Do not put credentials, tokens, query parameters, or secrets in this URL. For direct cross-origin production requests, the Backend deployment must allow the actual Frontend origin through its CORS configuration.

## Test Results

- `npm run lint` — passed; the repository script runs `tsc --noEmit`.
- Direct ESLint invocation on the changed TypeScript/config files — no lint errors, but ESLint reported all files ignored because `eslint.config.mjs` supplies no matching TypeScript configuration. Therefore ESLint rules were not actually applied to these files; no ESLint dependency/config changes were made as they are outside this phase’s API-layer scope.
- `npm run build` — passed. Vite displayed existing warnings about `__dirname` in `vite.config.ts` and a bundle chunk larger than 500 kB.
- `git diff --check` — passed.
- Isolated in-memory fetch tests — passed for all six endpoint paths and success envelopes, query serialization/encoding, opaque cursor preservation, no Authorization header, HTTP error mapping, invalid response envelope, network error mapping, and AbortSignal cancellation.
- No live API/database test was performed, as permitted by the task. The in-memory fetch tests did not connect to external services.

## Confirmed Unchanged Behavior and Limitations

- `src/App.tsx`, all page components, `src/services/firebase.ts`, and `src/services/firestoreService.ts` were not changed. Existing UI reads remain on Firestore and API methods are not yet called by the pages.
- No additional Firestore Reads/Writes, Firebase calls, Mock Data, Sync, or PostgreSQL writes were performed.
- Existing legacy future workflow entries remain visible through the Settings import for compatibility; they are not implemented by the six GET methods.
- TypeScript provides compile-time DTO checking. Runtime validation checks the common response envelope, not every nested DTO field.
- ESLint currently does not lint TypeScript files under the project configuration; addressing that would require a separate lint configuration decision.

Phase 4.2 is complete. No Phase 4.3 work was started.
