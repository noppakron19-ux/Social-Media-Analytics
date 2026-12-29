# Phase 5.12 — Content Intelligence (Topics Migration & UI Redesign)

- **วันที่:** 2026-12-29
- **ขอบเขต:** ย้ายหน้า “วิเคราะห์หัวข้อ” (`TopicsView`) จาก legacy Firestore ไปใช้ PostgreSQL Backend API (`GET /api/v1/topics`) และ redesign เป็นหน้า **Content Intelligence** สำหรับวิเคราะห์เนื้อหาและรูปแบบการสื่อสารของ Facebook Page อบต.ท่าตูม
- **ข้อจำกัดที่ยึดถือ:** ไม่เชื่อมต่อ/แก้ไขฐานข้อมูลจริง, ไม่แตะ `post_analysis` (INSERT/UPDATE/DELETE), ไม่เรียก Meta API, ไม่เปิด Live Sync/Scheduler, ไม่ Seed, ไม่แก้ `server/.env`, ไม่เพิ่ม Firestore reads/writes, ไม่เปลี่ยน Schema, ไม่ใช้ Mock Data

---

## 1. Data Source เดิม / ใหม่

| ด้าน | เดิม (Legacy) | ใหม่ (Phase 5.12) |
|---|---|---|
| หน้า Topics | `TopicsView` รับ `posts`, `pages`, `categories` จาก Firestore loader ใน `App.tsx` + static taxonomy `cat-1`…`cat-10` | `TopicsView` รับ `TopicsApiViewModel` จาก `GET /api/v1/topics` (PostgreSQL) เท่านั้น |
| โหลดข้อมูล | `fetchPostsWithCursor` + `fetchPostAnalyses` (Firestore) เมื่อเปิด `topics` | `getTopics()` ผ่าน `apiClient` เมื่อเปิด `topics` (มี AbortController, request sequence, cache key รวม `page`/`limit`, Retry) |
| แหล่งตัวเลข | คำนวณฝั่ง client จากโพสต์สูงสุด 50 รายการที่โหลดมา | SQL aggregate ฝั่ง PostgreSQL จาก `posts`, `post_analysis`, `categories` ทั้งขอบเขตข้อมูล (ไม่โหลดตารางทั้งหมดเข้า Node) |
| สถานะการวิเคราะห์ | เดาจาก `analysis` map ของ Firestore | `post_analysis.analysis_status` จริง; โพสต์ที่ไม่มีแถว `post_analysis` นับเป็น `pending` |
| รายการโพสต์ | แสดงตารางสรุปหมวดหมู่จาก Firestore | Content Analysis Table แบบแบ่งหน้าจาก API (`page`, `limit`) สูงสุด 50 รายการ/หน้า (ค่าเริ่มต้น 10) |
| รายงานสรุป (`ReportsView`) | Firestore | คง legacy Firestore ไว้ตามเดิม (นอกขอบเขต Phase นี้) — loader ถูก gate เฉพาะ `activeMenu === 'reports'` |

## 2. Firestore References ที่นำออกจาก Topics

- ลบ props legacy ของ `TopicsView`: `posts`, `pages`, `categories`, `isAnalysisLoading`, `analysisError`, `onRetryAnalyses`, `isPostsLoading`, `postsError`, `onRetryPosts`
- ลบ import/helper ที่ใช้เฉพาะ Topics ใน `App.tsx`: `retryPostAnalyses`, `retryCurrentPosts`, `CATEGORY_TAXONOMY`/`categories` constant และ state `isAnalysisLoading`, `analysisError`, `isPostsLoading`, `postsError` ที่ใช้เฉพาะ Topics
- เปลี่ยน legacy Firestore loader effect ใน `App.tsx` จาก `if (activeMenu !== 'topics' && activeMenu !== 'reports') return;` เป็น `if (activeMenu !== 'reports') return;` — เปิดหน้า Topics แล้วไม่เรียก Firestore
- ลบข้อความ “Firestore” ทั้งหมดออกจาก `TopicsView.tsx` (loading/error/empty/ตาราง/คำอธิบาย) และเปลี่ยนข้อความเมนู/หัวข้อเป็น “วิเคราะห์เนื้อหา” / “Content Intelligence”
- ยังคง `src/services/firebase.ts`, `src/services/firestoreService.ts`, `hasFirebaseConfig`, `fetchPostsWithCursor` และ Firebase dependency ไว้สำหรับ Reports และ rollback ตามข้อกำหนด regression เดิม

## 3. API และ SQL ที่ใช้

### Endpoint
`GET /api/v1/topics`

Query parameters:
- `startDate`, `endDate` (เดิม): `YYYY-MM-DD` ตาม `Asia/Bangkok` แบบ half-open
- `categoryId` (เดิม): PostgreSQL UUID ของ categories ที่ active
- `page` (ใหม่): จำนวนเต็ม ≥ 1 สูงสุด 1,000,000 ค่าเริ่มต้น 1
- `limit` (ใหม่): จำนวนเต็ม 1–50 ค่าเริ่มต้น 10 (`TOPICS_DEFAULT_PAGE_LIMIT`, `TOPICS_MAX_PAGE_LIMIT`)

Response fields เดิมยังคงอยู่ทั้งหมดเพื่อ backward compatibility: `totalPosts`, `analyzedPosts`, `categorySummary`, `keywordsSummary`, `analysisStatus`, `monthlyTrend`, `meta` (เพิ่ม `page`, `limit`)

Response fields ใหม่:
- `overview`: `{ totalPosts, analyzedPosts, pendingPosts, failedPosts, categoriesFound }`
- `dailyTrend`: `[{ date, totalPosts, analyzedPosts }]`
- `contentMonthlyTrend`: `[{ month, totalPosts, analyzedPosts }]`
- `contentPosts`: `{ items: [{ id, postId, messageExcerpt, messageLength, createdTime, postType, permalinkUrl, categoryId, categoryName, analysisStatus, analyzed }], pagination: { page, limit, totalItems, totalPages, hasNextPage, hasPreviousPage } }`
- `meta`: เพิ่ม `page`, `limit` (พร้อม `startDate`, `endDate`, `categoryId`, `timeZone: 'Asia/Bangkok'`)

### SQL (ไฟล์ `server/src/routes/topics.routes.ts`, formatter `server/src/routes/topicsPayload.ts`)
- ใช้ single aggregate SQL statement + page lookup (`facebook_pages`) รวม 2 queries ต่อ request; ไม่มี N+1 และไม่โหลดตาราง `posts` ทั้งหมดเข้า Node
- `scoped_posts` (MATERIALIZED): `FROM public.posts p JOIN public.facebook_pages fp ON fp.id = p.page_id LEFT JOIN public.post_analysis pa ON pa.post_id = p.id LEFT JOIN public.categories c ON c.id = pa.category_id` โดยกรอง `p.page_id = $1::uuid`, ช่วงวันที่ `$2`/`$3`, หมวดหมู่ `$4`
- Category aggregation: `category_totals` นับโพสต์ต่อ `pa.category_id` (เฉพาะ category active ผ่าน `CASE WHEN c.is_active`), `category_summary` รวม active categories ทั้งหมด + กลุ่ม `ยังไม่จัดหมวด` เมื่อมีโพสต์ไม่มีหมวด/ไม่มี analysis, เรียง `post_count DESC, name ASC`, คำนวณ `percentage = count / totalPosts * 100` (ทศนิยม 1 ตำแหน่ง) จาก total posts ในขอบเขตจริง
- Analysis status: `analysis_totals` ใช้ `COALESCE(analysis_status, 'pending') = 'pending'`, `analysis_status = 'completed'` เป็น analyzed, `analysis_status = 'failed'` แยกต่างหาก
- `categories_found`: `count(DISTINCT active_category_id)` จาก `scoped_posts`
- Trends: `daily_trend` และ `content_monthly_trend` group จาก `scoped_posts` ตาม `Asia/Bangkok` พร้อม `count(*) FILTER (WHERE analysis_status = 'completed')`
- Content posts: `paged_posts` ใช้ `ORDER BY created_time DESC, id DESC LIMIT $5::integer OFFSET $6::integer`; `messageExcerpt` ตัดด้วย `left(COALESCE(message,''), 240)` และส่ง `messageLength` แยก; `createdTime` เป็น UTC ISO; `analysisStatus` = `COALESCE(pa.analysis_status, 'pending')`; `analyzed` = `COALESCE(pa.analysis_status = 'completed', false)`
- Keyword Insights: ใช้ `post_analysis.keywords` ของ completed posts เท่านั้น (ตรวจ `jsonb_typeof` เป็น array, เฉพาะ string, trim/lower, `DISTINCT (post, keyword)`, top 20) — ไม่สร้าง keyword จำลอง
- Parameterized query ทุกค่า (`$1`…`$6`), ไม่มี string interpolation ใน SQL; route/formatter ไม่มี `INSERT/UPDATE/DELETE`
- Query `content_posts`, `daily_trend`, `content_monthly_trend` ใช้ index เดิม (`idx_posts_page_created`) และไม่เพิ่ม schema/index

## 4. Metrics ที่เชื่อม PostgreSQL สำเร็จ

- **Content Overview KPI:** จำนวนโพสต์ทั้งหมด (`posts`), โพสต์ที่วิเคราะห์แล้ว (`analysis_status = 'completed'`), โพสต์ที่รอวิเคราะห์ (`pending` หรือไม่มีแถว `post_analysis`), จำนวนหมวดหมู่ที่พบ (`count(DISTINCT active_category_id)`) — ทั้งหมดมาจาก SQL aggregate จริง
- **Topic Distribution:** ชื่อหมวดหมู่ + จำนวนโพสต์ + % จาก `categorySummary` เรียงมาก→น้อย (frontend sort ซ้ำแบบ deterministic)
- **Top Categories / Category aggregation:** หมวดหมู่จาก `categories` ผ่าน `post_analysis.category_id`, แสดง Top 5 และระบุชัดว่าไม่ใช่หัวข้อจาก AI
- **Content Trend:** รายวันและรายเดือน (จำนวนโพสต์ทั้งหมด + วิเคราะห์แล้ว) จาก `dailyTrend` / `contentMonthlyTrend`
- **Content Analysis Table:** วันที่เผยแพร่, ข้อความย่อ, หมวดหมู่, สถานะ `Analyzed` / `Pending Analysis`, ลิงก์ `permalinkUrl` (ปุ่มดูรายละเอียดโพสต์), แบ่งหน้าด้วย `page`/`limit` และ pagination จาก API
- **AI-Derived Topics:** แสดงเป็น unavailable/empty state อย่างตรงไปตรงมา เนื่องจาก schema `post_analysis` ไม่มีฟิลด์หัวข้อจาก AI (มีเพียง `summary`, `keywords`, `category_id`, `analysis_status`) จึงไม่นำ Category หรือ Keyword ไปติดป้ายเป็น AI Topic
- **Keyword Insights:** แสดงเมื่อ `keywordsSummary` มีข้อมูลจริง; เมื่อไม่มีจะแสดง Empty State “ยังไม่มีข้อมูลวิเคราะห์เนื้อหา”

## 5. Metrics ที่ยังรอ Analysis Pipeline

- `post_analysis` ปัจจุบัน (ตามข้อมูลก่อนหน้า) มี 0 records → `analyzedPosts = 0`, `pendingPosts = totalPosts`, `keywordsSummary = []`, `topKeywords` ว่าง, `AI-Derived Topics` ว่าง
- หน้า UI แสดงสถานะจริงตามข้อมูล (Analyzed / Pending Analysis, Empty State) โดยไม่สร้างข้อมูลวิเคราะห์ปลอม
- ยังไม่พัฒนา AI Analysis Pipeline, ไม่มี AI-derived topic field ใน schema, และยังไม่มีข้อมูลสำหรับตรวจสอบ keyword normalization/aggregation กับข้อมูลจริงที่มีอยู่ (จะตรวจสอบได้เมื่อ pipeline สร้าง `post_analysis` จริงในอนาคต)

## 6. รายการไฟล์ที่เปลี่ยน

| ไฟล์ | รายละเอียด |
|---|---|
| `server/src/routes/topics.routes.ts` | เพิ่ม `page`/`limit` validation, SQL aggregates (`overview`, `daily_trend`, `content_monthly_trend`, `paged_posts`, `content_posts`, `categories_found`), เรียก `formatTopicsResponse` |
| `server/src/routes/topicsPayload.ts` (ใหม่) | Pure response formatter/validator: parse counts, percentages, trends, content posts, pagination, meta |
| `src/types/api.ts` | เพิ่ม DTO `TopicsOverviewDto`, `TopicsDailyTrendDto`, `TopicsMonthTrendDto`, `TopicsContentPostDto`, `TopicsContentPaginationDto` และขยาย `TopicsApiData`/`TopicsQueryParams`/meta |
| `src/services/topicsApiMapper.ts` | ขยาย `TopicsApiViewModel` + validation ของ overview, trends, content posts, pagination, `aiTopics: null`; คง logic เดิม |
| `src/components/TopicsView.tsx` | Rewrite เป็น Content Intelligence UI ครบ A–F (Overview KPI, Topic Distribution, Top Topics แยก Category/AI-Derived, Keyword Insights + Empty State, Content Trend รายวัน/รายเดือน, Content Analysis Table แบบแบ่งหน้า) + loading/error/idle/empty/success/retry |
| `src/App.tsx` | Topics ใช้ `topicsApiData`/`isTopicsApiLoading`/`topicsApiError`/`retryTopicsApi` + `handleTopicsPageChange`; cache key รวม page/limit; ลบ state/loader/helper ที่ใช้เฉพาะ Topics; legacy Firestore loader เหลือเฉพาะ Reports |
| `src/components/Sidebar.tsx` | เปลี่ยนเมนู “วิเคราะห์หัวข้อ” → “วิเคราะห์เนื้อหา” |
| `src/components/Topbar.tsx` | เปลี่ยนหัวข้อ Topics → “Content Intelligence” และ subtitle ตามข้อกำหนด |
| `tests/phase-5-10-dashboard-audit.test.mjs` | ปรับ assertion การ gate legacy loader เป็นเฉพาะ Reports |
| `tests/phase-5-12-content-intelligence.test.mjs` (ใหม่) | Tests Phase 5.12 (static + mapper + payload formatter) |
| `Report/PHASE_5_12_CONTENT_INTELLIGENCE.md` | รายงานนี้ |

ไม่ได้แก้: `server/.env`, schema/migrations, `server/src/sync/*`, `server/src/scheduler/*`, `post_analysis`, `ReportsView.tsx`, Manual Sync, Firebase config/service files

## 7. ผลทดสอบ

- `npm run lint` — ผ่าน
- `npm run server:typecheck` — ผ่าน
- `npm run build` — ผ่าน
- `node --import tsx --test tests/phase-5-12-content-intelligence.test.mjs` — ผ่าน (8/8)
- Regression: `tests/phase-5-10-dashboard-audit.test.mjs`, `tests/phase-5-10-settings-cleanup.test.mjs`, `tests/phase-5-9-manual-sync.test.mjs`, `tests/phase-5-11-sync-capacity.test.mjs` — ผ่านทั้งหมด
- Full regression (ยกเว้น `phase-5-6-3-temp-postgres-smoke.test.mjs`): **413 tests, 411 pass, 2 skipped, 0 fail** (เพิ่ม 8 tests จาก Phase 5.12; baseline เดิม 405 tests)
- `git diff --check` — ผ่าน

### สิ่งที่ทดสอบใน Phase 5.12
- Topics API route ใช้ PostgreSQL, parameterized query, single aggregate query, ไม่มี N+1, ไม่มี write, ไม่มี Firestore/Meta/Scheduler
- `formatTopicsResponse` ตรวจ aggregation percentage/overview/status/trends/pagination/empty data และ reject invalid aggregate
- `mapTopicsApiToViewModel` ตรวจ mapping ครบทุก field, nullable values, pagination, validation error
- `App.tsx` ไม่มี Firestore loader/state/props สำหรับ Topics, legacy loader gate เฉพาะ Reports, cache key แยกหน้า
- `TopicsView` มี state loading/error/idle/empty/success, Retry, Overview KPI, Topic Distribution, Top Categories vs AI-Derived Topics, Keyword Insights empty state “ยังไม่มีข้อมูลวิเคราะห์เนื้อหา”, Content Trend รายวัน/รายเดือน, Content Analysis Table + Pagination
- ไม่มี mock data import ใน `src` และไม่มี Firestore reference ใน Topics view/mapper

## 8. ปัญหาที่ยังค้าง

- ยังไม่ได้ทดสอบกับ PostgreSQL จริง/HTTP จริงใน Phase นี้ (ตามข้อห้ามไม่แตะฐานข้อมูลจริง) — SQL ใหม่ควรตรวจสอบกับฐานข้อมูล staging/test ที่ไม่ใช่ production ก่อน deployed จริง
- `post_analysis` ยังไม่มีข้อมูลจริง ทำให้ Keyword Insights, Top Keywords, AI-Derived Topics และ Analyzed counts แสดงเป็น 0/empty ตามจริง จนกว่า AI Analysis Pipeline จะทำงาน
- `AI-Derived Topics` ยังไม่มีแหล่งข้อมูลใน schema (`post_analysis` ไม่มี topic field) — ต้องออกแบบเพิ่มเติมใน Phase Analysis Pipeline/Schema ในอนาคต
- หน้า `ReportsView` ยังใช้ legacy Firestore อยู่ นอกขอบเขต Phase 5.12
- การเปลี่ยนหน้า Content Analysis Table เรียก `GET /api/v1/topics` ใหม่ทั้งชุด (aggregate ซ้ำ) — เหมาะกับข้อมูลหลายพันโพสต์ในระดับหนึ่ง แต่หากข้อมูลโตมากอาจแยก endpoint สำหรับ paginated posts โดยเฉพาะในอนาคต
- ยังไม่มี date/category filter UI บนหน้า Content Intelligence (backend รองรับ `startDate`, `endDate`, `categoryId` แล้ว)
