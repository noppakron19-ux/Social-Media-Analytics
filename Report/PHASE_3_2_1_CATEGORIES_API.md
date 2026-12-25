# Phase 3.2.1 — Categories Read API

## Implementation

Added `GET /api/v1/categories` using the existing PostgreSQL connection pool. The route reads only `public.categories`, filters with `is_active = true`, orders by `name ASC`, and maps PostgreSQL `is_active` to the API field `isActive`. It contains no mock fallback and performs no writes. Database failures return HTTP 503 with a generic error response; database details and credentials are not exposed.

## Files

- `server/src/routes/categories.routes.ts` — New read-only Categories route.
- `server/src/app.ts` — Mounts the route at `/api/v1/categories`.
- `PHASE_3_2_1_CATEGORIES_API.md` — This report.

No Frontend, Firebase, Firestore, Meta, or database schema files were changed.

## HTTP test result

Started the local Express server and made an HTTP `GET http://127.0.0.1:3001/api/v1/categories` against the configured PostgreSQL database.

- HTTP status: `200`
- `success`: `true`
- Returned categories: `10`
- Names matched `src/config/categoryTaxonomy.ts`: yes
- IDs valid UUIDs: yes
- `isActive` true for every row: yes
- Names sorted ascending: yes
- Mock data used: no
- Database writes performed by this API: none

## Actual response

```json
{
  "success": true,
  "data": [
    {
      "id": "012f1834-b4c6-4d6b-ab31-a348e4674a23",
      "name": "การก่อสร้างและโครงสร้างพื้นฐาน",
      "isActive": true
    },
    {
      "id": "a8f02b80-06e7-48be-b37a-ecd2bb643e1c",
      "name": "การช่วยเหลือประชาชน",
      "isActive": true
    },
    {
      "id": "37f64d9c-1bc1-4605-a20e-72db36442460",
      "name": "การประชุม",
      "isActive": true
    },
    {
      "id": "083c4ab7-f3bb-47cf-8602-3a024ddd6aad",
      "name": "การศึกษา",
      "isActive": true
    },
    {
      "id": "e98c029f-1420-48c6-b9ee-669894b695b6",
      "name": "กิจกรรมและโครงการ",
      "isActive": true
    },
    {
      "id": "51173b4d-a100-41bf-9c25-1ddb282b0872",
      "name": "ข่าวประชาสัมพันธ์",
      "isActive": true
    },
    {
      "id": "7ba4c309-2dd8-4f77-8a23-bbed24001b70",
      "name": "ข่าวสารราชการ",
      "isActive": true
    },
    {
      "id": "c27c673f-9619-4a5e-8021-1fa1984c3797",
      "name": "ประกาศแจ้งเตือน",
      "isActive": true
    },
    {
      "id": "e526ba77-2479-413f-8e84-914445b22b42",
      "name": "สาธารณสุข",
      "isActive": true
    },
    {
      "id": "d99bb3b8-e4ef-4bcd-9554-5349509e53b8",
      "name": "อื่น ๆ",
      "isActive": true
    }
  ]
}
```

## Validation

- `npm run server:typecheck` — passed.
- `npm run lint` — passed.
- `git diff --check` — passed.
- Runtime HTTP request against PostgreSQL — passed as described above.

Phase 3.2.1 is complete. No Phase 3.2.2 work was started.
