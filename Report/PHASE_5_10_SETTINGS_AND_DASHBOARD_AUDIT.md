# Phase 5.10 — Settings Cleanup + Dashboard Architecture Audit

- **วันที่:** 2026-12-29
- **ขอบเขต:** Settings Cleanup (รอบแรก) + ลบ Firebase/Firestore status indicator + Dashboard cutover ไปใช้ PostgreSQL Backend API
- **สถานะ:** เสร็จสมบูรณ์สำหรับ Dashboard และ Settings — **ไม่มีการเรียก Meta API, ไม่เริ่ม Live Sync, ไม่เปิด Scheduler, ไม่ Seed, ไม่แก้/ลบข้อมูล PostgreSQL หรือ `post_analysis`, ไม่ลบ Firebase Project/ข้อมูล Firestore จริง, ไม่แก้ Database Schema, ไม่แก้/อ่าน secret จาก `server/.env`**
- **Scheduler:** คงสถานะ `enabled = false`
- **Manual Sync:** `/api/v1/sync/manual/*`, `ManualSyncManager`, `SyncService`, `CheckpointStore` และ `ManualSyncPanel` คงเดิมทั้งหมด

---

## 1. UI ที่ลบ / เปลี่ยน

### 1.1 Settings Cleanup (รอบแรกของ Phase 5.10)
ลบ UI เก่าทั้งหมดออกจาก `SettingsView.tsx` เหลือเฉพาะ `<ManualSyncPanel />`:

| UI เก่าที่ลบ | รายละเอียด |
|---|---|
| Firebase Cloud Firestore Status | แสดงสถานะ Firestore/Spark Plan — ลบ UI, state, handler และ helper ที่ไม่มีผู้ใช้อื่น |
| Firebase Cache Management | ลบ UI/state และ `getFirestoreCacheStats`; คง `clearFirestoreMemoryCache` ไว้เพื่อ legacy service |
| Meta Graph API / Spark Plan Settings | ลบฟอร์ม `SystemSettings`, `DEFAULT_SETTINGS`, `settings` state, `handleSaveSettings` |
| Local AI (Ollama) Settings | ลบฟิลด์ Ollama และ `FUTURE_BACKEND_ENDPOINTS` |
| Firestore Composite Indexes | ลบ `REQUIRED_COMPOSITE_INDEXES`, `CompositeIndexSpec` และ UI ที่เกี่ยวข้อง |
| Firestore Collections Schema | ลบ `FIRESTORE_COLLECTION_SPEC` และ UI ที่เกี่ยวข้อง |
| Future Backend Endpoints (Meta/Ollama) | ลบพร้อมส่วน Composite Indexes |

รายละเอียดรอบแรกอยู่ใน `Report/PHASE_5_10_SETTINGS_CLEANUP.md`

### 1.2 ลบ “Cloud Firestore (Live)” และ Firebase/Firestore status indicator
- **Topbar.tsx**
  - ลบ import `hasFirebaseConfig` และตัวแปร/พารามิเตอร์ `isUsingLiveFirestore`, `isPostsLoading`, `postsError`
  - ลบปุ่ม/Badge “Cloud Firestore (Live)”, “Firestore โหลดไม่สำเร็จ”, “กำลังโหลด Firestore”, “Firestore ยังไม่พร้อม”, “ยังไม่ได้ตั้งค่า Firestore” ทั้งหมด
  - เปลี่ยนเป็น indicator ที่สะท้อนสถานะจริงของ **PostgreSQL Backend API** (`data-backend-api-status`): `PostgreSQL API พร้อมใช้งาน` / `กำลังโหลด Backend API` / `Backend API โหลดไม่สำเร็จ` / `PostgreSQL Backend API`
  - เปลี่ยนหัวข้อ Settings จาก “ตั้งค่าระบบและ Firebase BaaS / จัดการ Cloud Firestore (Spark Plan)...” เป็น “ตั้งค่าระบบ / จัดการ Manual Facebook Sync และตรวจสอบสถานะระบบหลังบ้าน”
- **Sidebar.tsx**
  - เปลี่ยนข้อความ “ข้อมูลจาก Firestore” → “ข้อมูลจาก PostgreSQL Backend API”
- **DashboardView.tsx**
  - ลบข้อความ “จาก Firestore”, “Daily/Monthly Stats จาก Firestore”, “Firestore Spark Plan / ประหยัด Reads”, “ใน Firestore” ทุกตำแหน่ง
  - เปลี่ยน Loading/Error/Empty state และคำอธิบายกราฟทั้งหมดให้ระบุ PostgreSQL Backend API
  - ลบ placeholder “peak time” ที่เคยเป็น array ว่างถาวร และใช้ `workloadStats` จาก API จริง
- **App.tsx**
  - ลบ state `isUsingLiveFirestore` และค่า `data-source-mode="firebase_firestore"`
  - เปลี่ยน `data-source-mode` เป็น `postgresql_api` เมื่อมีข้อมูลจาก Backend API และ `unavailable` เมื่อยังไม่มี
  - legacy Firestore loader ถูกจำกัดให้ทำงานเฉพาะหน้า Topics/Reports เท่านั้น — การเปิด Dashboard/Posts/Settings ไม่ trigger Firestore reads

### 1.3 UI ที่ยืนยันว่าไม่ถูกลบ
- Manual Sync Management ในหน้า Settings (`ManualSyncPanel`) ยังอยู่ครบ
- `ManualSyncPanel` และ API `/api/v1/sync/manual/status|start|pause|cancel` ไม่ถูกแก้ไข
- Health Check / PostgreSQL Backend wiring เดิมไม่ถูกแก้ไข

---

## 2. ไฟล์ที่แก้

### 2.1 Phase 5.10 — Settings Cleanup (รอบแรก)
| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `src/components/SettingsView.tsx` | Rewrite เหลือ `<ManualSyncPanel />` เท่านั้น (−617/+13 โดยประมาณ) |
| `src/App.tsx` | ลบ legacy settings state/props/types (`settings`, `DEFAULT_SETTINGS`, `handleSaveSettings`, `latestSyncAt`) |
| `src/types/analytics.ts` | ลบ `SystemSettings` |
| `src/data/mockData.ts` | ลบ `INITIAL_SETTINGS` และ import ที่เกี่ยวข้อง |
| `src/services/apiClient.ts` | ลบ `FUTURE_BACKEND_ENDPOINTS` / `FutureBackendEndpointSpec`; ไม่แตะ Manual Sync methods |
| `src/services/firebase.ts` | ลบ `getEnvStatusChecklist`, `getFirebaseConfigSource`, `FirebaseConfigSource`; คง config/db/error helper หลัก |
| `src/services/firestoreService.ts` | ลบ `getFirestoreCacheStats`, `checkFirebaseUsageStatus`; คง CRUD/cache/pagination |
| `src/types/firestore.ts` | ลบ `FirebaseUsageStatus`, `CompositeIndexSpec`, `REQUIRED_COMPOSITE_INDEXES`; คง `FIRESTORE_COLLECTIONS` และ doc types |

### 2.2 Phase 5.10 — Dashboard/UI alignment (รอบนี้)
| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `src/components/DashboardView.tsx` | Rewrite ให้รับ `DashboardApiViewModel` (`data`, `isLoading`, `error`, `onRetry`) และใช้ข้อมูลจาก PostgreSQL Dashboard API ทุก metric/กราฟ; ลบ legacy props (`posts`, `dailyStats`, `monthlyStats`), `statsAggregationService` import และข้อความ Firestore/Spark |
| `src/components/Topbar.tsx` | ลบ Firebase/Firestore status; เพิ่ม `BackendApiStatus` indicator ของ PostgreSQL Backend API; เปลี่ยน subtitle Settings |
| `src/components/Sidebar.tsx` | เปลี่ยน data-source context เป็น PostgreSQL Backend API |
| `src/App.tsx` | ส่ง `dashboardApiData`/loading/error/retry ให้ `DashboardView`; เพิ่ม `backendApiStatus` และ `dataSourceMode`; ลบ `isUsingLiveFirestore`/`firebase_firestore`; จำกัด legacy Firestore loader ให้เฉพาะ `topics`/`reports` |
| `tests/phase-5-10-dashboard-audit.test.mjs` | เพิ่ม regression tests 7 กรณีสำหรับ Part 1/3/4/5 |
| `Report/PHASE_5_10_SETTINGS_AND_DASHBOARD_AUDIT.md` | รายงานฉบับรวมนี้ |

### 2.3 ไฟล์ที่ไม่ได้แก้ (ยืนยัน)
- `server/src/routes/dashboard.routes.ts` — ใช้สัญญา PostgreSQL เดิมทั้งหมด ไม่แก้ Backend
- `server/src/routes/posts.routes.ts`, `topics.routes.ts`, `reports.routes.ts`, `categories.routes.ts`, `health.routes.ts`
- `server/src/sync/*`, `server/src/routes/sync.routes.ts`, `server/src/routes/manual sync` (Phase 5.9)
- `server/src/db/*`, Database Schema, `post_analysis`
- `src/services/dashboardApiMapper.ts`, `topicsApiMapper.ts`, `reportsApiMapper.ts` — mapper เดิมใช้ต่อได้
- `src/services/firebase.ts` core, `src/services/firestoreService.ts` core, `firebase-applet-config.json`, dependency `firebase`

> หมายเหตุ: `server/src/app.ts`, `server/src/routes/sync.routes.ts`, `server/src/sync/manualSyncManager.ts`, `src/components/ManualSyncPanel.tsx` และ `src/types/api.ts` มีการเปลี่ยนแปลงจาก Phase 5.9 (Manual Sync Management) มาก่อนแล้ว ไม่ได้แก้เพิ่มในรอบ Dashboard นี้

---

## 3. Dashboard เดิมใช้ Data Source อะไร

ก่อน Phase 5.10 รอบนี้ Dashboard **ยังใช้ Firestore เป็นแหล่งข้อมูลที่แสดงผลจริง** แม้ว่าจะมี Dashboard API state เตรียมไว้แล้วจาก Phase 4.4.1:

| ส่วน | Data Source เดิม |
|---|---|
| KPI จำนวนโพสต์ / วันนี้ / สัปดาห์นี้ / เฉลี่ยต่อวัน | Firestore `daily_stats` (`fetchDailyStatsRange`) + การคำนวณใน `DashboardView.tsx` |
| ตัวกรองวันที่ | `dashboardFilters` → query Firestore `fetchDailyStatsRange`/`fetchMonthlyStatsRange` ตาม `defaultStatsRange()` ปีล่าสุด |
| Post Type Breakdown | `postTypeSummary` จาก Firestore `daily_stats` รายวัน |
| Bar Chart ตาม Granularity | Firestore `daily_stats` แล้วจัดกลุ่ม daily/weekly/monthly/yearly ใน Browser |
| Monthly Trend Line | Firestore `monthly_stats` (`fetchMonthlyStatsRange`) |
| Category Pie | Firestore `daily_stats` `categorySummary` |
| Peak Posting Hours | **ไม่มีข้อมูลจริง** — โค้ดเดิมคืน `slots: []`, `peakLabel: '-'`, `peakCount: 0` ตลอด |
| Like / Comment / Share / Engagement | **ไม่มีบน Dashboard** ทั้งก่อนและหลัง |
| Loading / Error / Empty | อิง `isStatsLoading`, `statsError` จาก Firestore เท่านั้น |

ข้อสังเกตสำคัญ:
- `App.tsx` เรียก `getDashboard()` เก็บใน `dashboardApiData` แล้ว แต่ **ไม่เคยส่งให้ `DashboardView`** — เป็นข้อมูลคู่ขนานที่ไม่ได้แสดง
- `App.tsx` ยังเรียก Firestore loader ทุกครั้งที่ mount แม้เปิดหน้า Dashboard (ทำให้เกิด Firestore reads โดยไม่จำเป็น)
- DashboardView แสดง error/empty message ว่า “จาก Firestore” และบังคับว่าต้องมีทั้ง `dailyStats` และ `monthlyStats` จึงแสดง Dashboard (ทำให้กรณีมีข้อมูลเพียงชุดเดียวถูก block)
- Topbar แสดง “Cloud Firestore (Live)” และ Sidebar แสดง “ข้อมูลจาก Firestore”
- ไม่มี Mock Data ถูก import เข้า Dashboard หรือ `src/` (ตรวจแล้ว; `mockData.ts` ถูกอ่านเฉพาะ `scripts/audit-mock-posts.js`)

---

## 4. Dashboard ใหม่ใช้ Data Source อะไร

Dashboard ใหม่ใช้ **PostgreSQL Backend API** เป็น Source of Truth เพียงแหล่งเดียว:

```
App.loadDashboardFromApi(startDate, endDate)
  → GET /api/v1/dashboard?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD
  → server/src/routes/dashboard.routes.ts
      (SELECT จาก public.v_post_workload, public.posts,
       LEFT JOIN public.post_analysis, public.categories,
       public.facebook_pages — read-only)
  → response { overview, dailyStats, monthlyStats,
               postTypeBreakdown, categoryBreakdown, workloadStats,
               meta: { startDate, endDate, timeZone: 'Asia/Bangkok' } }
  → mapDashboardApiToViewModel(response)
  → DashboardApiViewModel
  → DashboardView(data, isLoading, error, onRetry)
```

### Data Flow / Request Control
- เรียก Dashboard API เมื่อ:
  1. เปิดหน้า Dashboard (`activeMenu === 'dashboard'`)
  2. เปลี่ยน `startDate` หรือ `endDate`
- เปลี่ยน `postType` / `granularity` **ไม่เรียก API ซ้ำ** — คำนวณฝั่ง client จาก `dailyStats`/`monthlyStats`/`postTypeBreakdown` ที่ API ส่งมา
- `AbortController` + request sequence (`beginLatestRequest`, `isLatestRequest`) กัน response เก่าทับข้อมูลใหม่ และยกเลิก request เมื่อออกจากหน้า Dashboard
- Cache ในหน่วยความจำตาม key `startDate:endDate` สูงสุด 12 entries; Retry (`retryDashboardApi`) ข้าม cache และส่ง GET ใหม่
- `mapDashboardApiToViewModel()` ตรวจ date format, timezone `Asia/Bangkok`, จำนวนเต็มไม่ติดลบ, post type ที่รองรับ และไม่คำนวณ aggregate ใหม่ทับค่าจาก Backend
- `DashboardView` ไม่เรียก `fetch`/`getDashboard()` เอง — ไม่มี request ซ้ำซ้อน

### Loading / Error / Empty / Success
`DashboardView` แสดง state ผ่าน `data-dashboard-view-state` และ `role="status"` / `role="alert"`:
- **loading** — “กำลังโหลดข้อมูล Dashboard จาก PostgreSQL Backend API...”
- **error** — แสดง error จาก API พร้อมปุ่ม Retry
- **idle** — ยังไม่ได้โหลดข้อมูล
- **empty** — API ตอบสำเร็จแต่ไม่มีโพสต์ในช่วงวันที่ (`overview.totalPosts === 0`, `dailyStats=[]`, `monthlyStats=[]`)
- **success** — แสดง KPI, การจำแนกวัน/เวลา, Post Type, กราฟรายช่วงเวลา, Monthly Trend, Category Pie, Peak Posting Hours
- Filter toolbar แสดงแหล่งข้อมูล `PostgreSQL Backend API (/api/v1/dashboard)` และช่วงข้อมูล/จำนวนวัน/เดือนจาก response meta

### App-level Data Source Mode
- `data-source-mode="postgresql_api"` เมื่อมีข้อมูล API (dashboard/topics/reports/posts)
- `data-source-mode="unavailable"` เมื่อยังไม่มีข้อมูล
- ไม่มี `firebase_firestore` หรือ `isUsingLiveFirestore` อีก
- legacy Firestore loader ถูก gating: `if (activeMenu !== 'topics' && activeMenu !== 'reports') return;`
  → เปิด Dashboard/Posts/Settings ไม่ทำให้เกิด Firestore reads

---

## 5. Metric ที่เชื่อม PostgreSQL สำเร็จ

| Metric / กราฟ | แหล่งข้อมูลจาก Dashboard API | สถานะ |
|---|---|---|
| จำนวนโพสต์ในช่วงวันที่ | `overview.totalPosts` (หรือผลรวม `postTypeSummary` จาก `dailyStats` เมื่อกรองประเภทโพสต์) | ✅ เชื่อมแล้ว |
| จำนวนโพสต์วันนี้ | `overview.todayPosts` (คำนวณจาก `recent_posts` ฝั่ง Backend) | ✅ เชื่อมแล้ว (รวมทุกประเภทโพสต์) |
| จำนวนโพสต์ 7 วันล่าสุด | `overview.weekPosts` | ✅ เชื่อมแล้ว (รวมทุกประเภทโพสต์) |
| ค่าเฉลี่ยโพสต์ต่อวัน | `overview.spanDays` + total ที่กรองแล้ว คำนวณใน UI (หรือ `averagePostsPerDay` จาก API) | ✅ เชื่อมแล้ว |
| ระยะวัน / ช่วงวันที่ / timezone | `overview.spanDays`, `meta.startDate/endDate/timeZone` | ✅ เชื่อมแล้ว |
| โพสต์นอกเวลาราชการ | `overview.outsideOfficePosts` | ✅ เชื่อมแล้ว |
| โพสต์วันหยุดสุดสัปดาห์ | `overview.weekendPosts` | ✅ เชื่อมแล้ว |
| โพสต์วันหยุดนักขัตฤกษ์ | `overview.holidayPosts` | ✅ เชื่อมแล้ว |
| โพสต์วันทำงานปกติ | `overview.normalWorkdayPosts` | ✅ เชื่อมแล้ว |
| Daily stats series | `dailyStats[]` (`date`, `totalPosts`, `postTypeSummary`, `categorySummary`, workload counters) | ✅ เชื่อมแล้ว |
| Monthly stats series | `monthlyStats[]` (`month`, `totalPosts`, `postTypeSummary`, `categorySummary`, workload counters) | ✅ เชื่อมแล้ว |
| Post Type breakdown + สัดส่วน % | `postTypeBreakdown[]` + `POST_TYPE_META` | ✅ เชื่อมแล้ว |
| กราฟจำนวนโพสต์รายวัน/สัปดาห์/เดือน/ปี | `dailyStats[]` (จัดกลุ่มใน UI) | ✅ เชื่อมแล้ว |
| กราฟแนวโน้ม monthly | `monthlyStats[]` | ✅ เชื่อมแล้ว |
| Pie Chart สัดส่วนหมวดหมู่ | `categoryBreakdown[]` (เฉพาะโหมด “ทุกประเภทโพสต์”) | ✅ เชื่อมแล้ว |
| ช่วงเวลาที่โพสต์มากที่สุด (Peak Posting Hours) | `workloadStats[]` 6 ช่วงเวลา (06-09, 09-12, 12-15, 15-18, 18-21, 21-06) | ✅ เชื่อมแล้ว |
| Loading / Error / Empty / Success + Retry | API state ใน `App.tsx` → `DashboardView` | ✅ เชื่อมแล้ว |
| Cache / Abort / Request race | cache ตาม date range + `AbortController` + sequence | ✅ คงอยู่ |

---

## 6. Metric ที่ยังไม่มี Backend/API รองรับ

> ไม่มีการสร้างข้อมูลจำลองหรือ hardcode แทน metric เหล่านี้; Dashboard ไม่แสดงค่าที่ไม่มีข้อมูลจริง

| Metric / ความสามารถ | สถานะ Backend ปัจจุบัน | แนวทางปัจจุบัน |
|---|---|---|
| Like / Comment / Share รวมหรือเฉลี่ย | Dashboard API (`/api/v1/dashboard`) **ไม่มี field เหล่านี้** (Posts API มีรายโพสต์ แต่ไม่ใช่ dashboard aggregate; ห้ามดึง Posts API มาคำนวณปนกัน) | ไม่แสดงบน Dashboard; ต้องเพิ่ม Backend aggregate ก่อน |
| Engagement rate / Engagement summary | **ไม่มี** | ไม่แสดง / ไม่คำนวณจำลอง |
| กรอง `postType` ฝั่ง Server | API รับเฉพาะ `startDate`, `endDate` | กรองฝั่ง client จาก `dailyStats`/`monthlyStats` `postTypeSummary`; `todayPosts`/`weekPosts`, `overview` workday counters, และ `categoryBreakdown` ยังเป็นภาพรวมทุกประเภท (UI แจ้งข้อจำกัดหมวดหมู่เมื่อเลือกประเภทโพสต์) |
| กรองหลายเพจ / `pageId` | Backend ใช้ `env.trackedFacebookPageId` เพจเดียว (Route resolve page เดียว) | UI ไม่มีตัวเลือกเพจ; `DashboardFilterState.pageId = 'all'` เท่านั้น |
| `granularity` ฝั่ง Server (daily/weekly/monthly/yearly) | API ไม่รับ parameter นี้ | จัดกลุ่มจาก `dailyStats` ฝั่ง client |
| Category breakdown แยกตาม `postType` | API ไม่มี parameter/filter นี้ | ซ่อน Pie Chart เมื่อเลือกประเภทโพสต์ และแสดงข้อความแจ้ง |
| Cache TTL / invalidation หลัง Manual Sync | Cache เป็น in-memory ฝั่ง client ตาม date range ไม่มี TTL/version key | ยังต้อง refresh/เปลี่ยน filter หรือกด Retry; เป็นงานปรับปรุงถัดไป |
| ข้อมูลเชิงลึกรายโพสต์บน Dashboard | Dashboard API เป็น aggregate เท่านั้น | ใช้หน้า Posts (Posts API) แยกต่างหาก |

---

## 7. Mock/Firestore References ที่พบ

### 7.1 Mock Data
- `src/data/mockData.ts` ยังมี fixture (`INITIAL_POSTS`, `MOCK_TODAY_DATE`, mock pages/reports ฯลฯ) แต่ **ไม่ถูก import จากไฟล์ใดใน `src/`** — ตรวจด้วย recursive scan ใน test ใหม่; มีเพียง `scripts/audit-mock-posts.js` ที่อ่านไฟล์นี้
- `INITIAL_SETTINGS` ถูกลบแล้วในรอบ Settings Cleanup
- Dashboard ใหม่ไม่มีการอ้าง `mockData` และไม่มีการ hardcode ตัวเลขทดแทน API

### 7.2 Legacy Firestore ที่ยังคงอยู่ (ตั้งใจคงไว้เพื่อ rollback / หน้าจอที่ยังไม่ migrate)
| ตำแหน่ง | สถานะ |
|---|---|
| `src/services/firebase.ts` (`hasFirebaseConfig`, `getFirestoreDb`, etc.) | คงไว้ — ยังถูกใช้โดย legacy service และ Topics/Reports loader |
| `src/services/firestoreService.ts` (`fetchPostsWithCursor`, `fetchDailyStatsRange`, `fetchMonthlyStatsRange`, `fetchPostAnalyses`, `fetchFacebookPages`, cache/CRUD) | คงไว้ — `App.tsx` ยังใช้เฉพาะหน้า Topics/Reports |
| `src/types/firestore.ts` (`FIRESTORE_COLLECTIONS`, doc types) | คงไว้ |
| dependency `firebase` ใน `package.json`, `firebase-applet-config.json` | คงไว้ (ไม่ได้ลบ dependency โดยไม่ตรวจ rollback) |
| `src/App.tsx` legacy loader/error strings (`hasFirebaseConfig`, `fetchPostsWithCursor`, “ยังไม่ได้ตั้งค่า Firebase...”) | คงไว้แต่ **gated ให้ทำงานเฉพาะ `activeMenu === 'topics' \|\| 'reports'`**; Dashboard/Posts/Settings ไม่ trigger |
| `src/components/TopicsView.tsx` | ยังใช้ legacy Firestore data และมีข้อความ “Firestore” ใน loading/error/empty/คำอธิบายตาราง — **ไม่ใช่ Dashboard/Settings**; ต้อง migrate หน้า Topics ใน Phase ถัดไป |
| `src/components/ReportsView.tsx` | ยังใช้ legacy Firestore stats/posts และมีข้อความ “Stats จาก Firestore” — ต้อง migrate หน้า Reports ใน Phase ถัดไป |
| `src/services/postAnalyzer.ts` | ยังมีคอมเมนต์/helper ที่กล่าวถึง Ollama (`buildOllamaPromptPayload`) — ไม่เกี่ยวกับ UI/Settings และไม่ได้เรียกใช้บน Dashboard |
| `src/services/statsAggregationService.ts` | ยังมีคอมเมนต์ Firestore Spark Plan และ helper legacy; `DashboardView` ไม่ import แล้ว |

### 7.3 สิ่งที่ตรวจแล้วไม่พบ
- ไม่พบข้อความ `Cloud Firestore (Live)` ใน `src/` ทั้งหมด
- ไม่พบ `firebase_firestore` ใน `src/` ทั้งหมด
- ไม่พบคำว่า Firebase/Firestore/Spark/Ollama ใน `Topbar.tsx`, `Sidebar.tsx`, `DashboardView.tsx`, `SettingsView.tsx`
- ไม่พบ `mockData` ถูก import ใน `src/`
- ไม่พบการเรียก Meta API / Firestore / PostgreSQL จาก test ใหม่ (static + isolated tests เท่านั้น)

---

## 8. ผลทดสอบ

### 8.1 Phase 5.10 Dashboard Audit tests — `tests/phase-5-10-dashboard-audit.test.mjs`
**7 tests ผ่านทั้งหมด**
1. ไม่มี `Cloud Firestore (Live)` หรือ `firebase_firestore` เหลือใน `src/` ทั้งหมด
2. Topbar/Sidebar แสดง PostgreSQL Backend API และไม่มี Firebase/Firestore/Spark/Ollama
3. `DashboardView` รับ `DashboardApiViewModel` ใช้ API fields ครบ (`overview`, `dailyStats`, `monthlyStats`, `postTypeBreakdown`, `categoryBreakdown`, `workloadStats`) แยก loading/error/idle/empty/success และไม่เรียก API เอง
4. `App.tsx` ส่ง `dashboardApiData`/loading/error/retry ให้ `DashboardView`; ไม่มี legacy Firestore dashboard props; legacy Firestore loader ถูก gating เฉพาะ Topics/Reports
5. `dashboardApiMapper` + `dashboard.routes.ts` ยังเป็น PostgreSQL contract และ route เป็น read-only (ไม่มี INSERT/UPDATE/DELETE)
6. ไม่มีไฟล์ใน `src/` import `mockData`; fixture mock ถูกแยกออกจากแอป
7. มีไฟล์รายงาน `Report/PHASE_5_10_SETTINGS_AND_DASHBOARD_AUDIT.md`

### 8.2 Phase 5.10 Settings Cleanup + Phase 5.9 Manual Sync
```
node --import tsx --test tests/phase-5-10-dashboard-audit.test.mjs \
  tests/phase-5-10-settings-cleanup.test.mjs \
  tests/phase-5-9-manual-sync.test.mjs
```
→ **28 tests: 28 pass, 0 fail** (Dashboard Audit 7 + Settings Cleanup 5 + Manual Sync 16)

### 8.3 Full Regression (ยกเว้น `phase-5-6-3-temp-postgres-smoke.test.mjs` ที่ต้องตั้งค่าฐานข้อมูลชั่วคราวแบบ explicit และห้ามรันใน Phase นี้)
```
# tests 394
# suites 0
# pass 392
# fail 0
# cancelled 0
# skipped 2 (มีอยู่เดิม)
```
รันด้วย Node v22.23.5 / `node --import tsx --test` โดยไม่ตั้ง `PHASE_5_6_3_TEST_PG_ENABLED` — ไม่มีการเชื่อมต่อ PostgreSQL, Firestore หรือ Meta API ระหว่างการทดสอบ

### 8.4 Typecheck / Lint / Build
| คำสั่ง | ผล |
|---|---|
| `npm run lint` (`tsc --noEmit`) | ✅ ผ่าน ไม่มี error |
| `npm run server:typecheck` | ✅ ผ่าน ไม่มี error |
| `npm run build` | ✅ ผ่าน — `dist/assets/index-DbRmGCv9.js` 1,616.00 kB (gzip 480.23 kB), CSS 36.96 kB (gzip 7.44 kB); warning เดิมเรื่อง chunk > 500 kB และ Vite `__dirname` |

### 8.5 การยืนยันขอบเขต
- ✅ “Cloud Firestore (Live)” หายจาก UI ทุกตำแหน่ง (Topbar/Sidebar/App/Dashboard/Settings)
- ✅ Settings แสดงเฉพาะ Manual Sync Management (`ManualSyncPanel`)
- ✅ Dashboard ทุก metric/กราฟใช้ PostgreSQL Backend API (`GET /api/v1/dashboard`)
- ✅ มี Loading / Error / Empty / Success แยกกัน
- ✅ ไม่มี Mock Data ปะปนใน Dashboard หรือ UI
- ✅ ไม่มีการเรียก Meta API, Live Sync, Seed, Scheduler, หรือแก้ข้อมูล PostgreSQL/Firestore ระหว่างพัฒนาและทดสอบ

---

## 9. ปัญหาที่ยังต้องแก้

1. **Topics และ Reports ยังใช้ legacy Firestore data** — `TopicsView.tsx`, `ReportsView.tsx` และ legacy loader ใน `App.tsx` ยังแสดงข้อความ “Firestore” และต้อง migrate ไปใช้ `/api/v1/topics` และ `/api/v1/reports` (mapper เตรียมไว้แล้วจาก Phase 4.4.2/4.4.3) ใน Phase แยก
2. **ยังไม่ได้ปลด legacy Firestore dependency** — `firebase`, `firebase-applet-config.json`, `services/firebase.ts`, `services/firestoreService.ts`, `types/firestore.ts` ต้องคงไว้จนกว่า Topics/Reports จะ migrate เสร็จและตรวจ rollback ครบ
3. **Dashboard API ยังไม่มี Like/Comment/Share/Engagement aggregate** — ต้องเพิ่ม Backend endpoint/SQL aggregate ก่อนจึงจะแสดงบน Dashboard ได้; ห้ามคำนวณจาก Posts API บางส่วนหรือ Mock
4. **ตัวกรอง `postType` เป็น client-side เท่านั้น** — `todayPosts`, `weekPosts`, overview วัน/เวลา และ `categoryBreakdown` ยังเป็นภาพรวมทุกประเภท; หากต้องการให้กรองได้ครบทุกกราฟต้องเพิ่ม query parameter/aggregate ฝั่ง Backend
5. **Backend รองรับเพจเดียว (`trackedFacebookPageId`)** — ยังไม่มี multi-page selector/filter; `DashboardFilterState.pageId` เป็น `'all'` เท่านั้น
6. **Cache ของ Dashboard ไม่มี TTL / ไม่ invalidate หลัง Manual Sync** — หลัง sync ข้อมูลใหม่อาจต้องเปลี่ยน date filter หรือกด Retry; ควรเพิ่ม cache version/TTL หรือ invalidate เมื่อ sync สำเร็จในอนาคต
7. **Legacy files/helper ที่ยังไม่ได้ลบ** — `src/data/mockData.ts` (ไม่ถูก import แต่ยังมี fixture), `buildOllamaPromptPayload` ใน `postAnalyzer.ts`, คอมเมนต์ Firestore/Spark ใน `statsAggregationService.ts` ควรตรวจ reference และลบใน Phase cleanup แยก
8. **Reports/Topics UI ยังมีข้อความ “Firestore”** — อยู่นอกขอบเขต Dashboard/Settings ของ Phase นี้ แต่ควรแก้พร้อมการ migrate หน้าจอเหล่านั้น
9. **ไม่มีการทดสอบ UI แบบ mount/HTTP จริงกับ Backend** — test ใหม่เป็น static/isolated tests ตามข้อห้ามในการเรียก Meta API/PostgreSQL/Firestore จริง; การทดสอบ populated response ต้องรอ Phase ที่อนุญาตให้ทดสอบกับข้อมูลจริงหรือ fixture แยก
