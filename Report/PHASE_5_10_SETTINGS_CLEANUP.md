# Phase 5.10 — Settings Cleanup (PostgreSQL Architecture Alignment)

- **วันที่:** 2026-12-29
- **รูปแบบ:** Frontend cleanup + regression tests
- **สถานะ:** เสร็จสมบูรณ์ — **ไม่มีการเริ่ม Live Sync, ไม่เรียก Meta API, ไม่มีการเขียน/อ่าน PostgreSQL หรือ Firestore จริง**
- **Scheduler:** คงสถานะ `enabled = false` (ไม่ได้แก้ไข Scheduler)
- **Database / Backend API:** ไม่มีการเปลี่ยน Schema, ไม่แก้ `server/.env`, ไม่แก้ Manual Sync API หรือ SyncService

---

## 1. ผลการสำรวจ Dependency และ Reference ก่อนลบ

ตรวจสอบทุก reference ใน `src/`, `tests/`, `scripts/` และ `package.json` ก่อนดำเนินการ:

| UI เก่าในหน้า Settings | Reference ที่พบ | การตัดสินใจ |
|---|---|---|
| Firebase Cloud Firestore Status (Spark Plan) | `SettingsView.tsx` → `checkFirebaseUsageStatus`, `FirebaseUsageStatus`, `getPublicFirebaseConfig`, `hasFirebaseConfig` | ลบ UI + state/handler ใน `SettingsView` และลบ helper `checkFirebaseUsageStatus` / type `FirebaseUsageStatus` ที่ไม่มีผู้ใช้อื่น; คง `services/firebase.ts` และ `services/firestoreService.ts` ส่วนหลักไว้ |
| Firebase Cache Management | `SettingsView.tsx` → `clearFirestoreMemoryCache`, `getFirestoreCacheStats`, state `cacheEntries` | ลบ UI + state + `getFirestoreCacheStats`; **คง `clearFirestoreMemoryCache`** เพราะ `App.tsx` และ `firestoreService` ยังใช้ |
| Firebase Config & Vercel Environment Checklist | `SettingsView.tsx` → `getEnvStatusChecklist`, `getFirebaseConfigSource`, `getPublicFirebaseConfig`, `FirebaseConfigSource` | ลบ UI + helper `getEnvStatusChecklist`/`getFirebaseConfigSource` ที่ไม่มีผู้ใช้อื่น; **คง `getPublicFirebaseConfig` และ `hasFirebaseConfig`** เพราะ `App.tsx`, `Topbar.tsx`, `firestoreService` ใช้ |
| Meta Graph API / Spark Plan Settings (ฟอร์มเก่า) | `SettingsView.tsx` → `SystemSettings`, `onSaveSettings`; `App.tsx` → `DEFAULT_SETTINGS`, `settings` state, `handleSaveSettings`; `mockData.ts` → `INITIAL_SETTINGS` | ลบฟอร์ม, settings state/handler, type `SystemSettings` และ fixture `INITIAL_SETTINGS`; คงพฤติกรรม legacy Firestore fallback ใน `App.tsx` ด้วยค่าคงที่ `FIRESTORE_MEMORY_CACHE_ENABLED = true` (ค่า default เดิม) |
| Local AI (Ollama) Settings + Future Backend URL | `SettingsView.tsx` → ฟิลด์ `ollama*`, `futureBackendApiBaseUrl`; `apiClient.ts` → `FUTURE_BACKEND_ENDPOINTS` (ระบุ Ollama/Spark), `FutureBackendEndpointSpec` | ลบ UI, type/constant ที่ไม่มีผู้ใช้อื่น และลบ `FUTURE_BACKEND_ENDPOINTS`/`FutureBackendEndpointSpec` |
| Firestore Composite Indexes | `SettingsView.tsx` → `REQUIRED_COMPOSITE_INDEXES`, `CompositeIndexSpec` | ลบ UI และ type/constant ที่ไม่มีผู้ใช้อื่น |
| Firestore Collections Schema | `SettingsView.tsx` → `FIRESTORE_COLLECTION_SPEC` | ลบ UI และ constant |
| Optional Future Self-Hosted Backend Endpoints (Meta + Ollama) | อยู่ใน section Composite Indexes ของ `SettingsView.tsx` | ลบพร้อม section เดียวกัน |

**ข้อค้นพบสำคัญก่อนลบ:**

- `App.tsx` ยังมี legacy Firestore fallback path สำหรับหน้าจออื่น (Dashboard/Posts/Topics/Reports) และ Topbar ยังใช้ `hasFirebaseConfig` — **ไม่ได้ลบหรือปิด functionality เหล่านี้** เพื่อคง rollback และไม่ให้หน้าจออื่นพัง
- `firebase` dependency ใน `package.json`, `firebase-applet-config.json`, `services/firebase.ts` (config/db/error helper) และ `services/firestoreService.ts` (CRUD/cache/pagination) ยังถูกใช้งานจริงหรืออาจจำเป็นต่อ rollback → **คงไว้ทั้งหมด**
- ไม่มี test เดิมหรือ script ใดอ้างอิง `SettingsView`, `SystemSettings`, `FUTURE_BACKEND_ENDPOINTS`, `REQUIRED_COMPOSITE_INDEXES`, `checkFirebaseUsageStatus`, `getFirestoreCacheStats`, `INITIAL_SETTINGS`
- Manual Sync API ทั้ง 4 endpoints และ `ManualSyncPanel` ไม่มีส่วนใดเชื่อมกับ UI เก่าเหล่านี้

---

## 2. สิ่งที่เปลี่ยนแปลง

### 2.1 SettingsView ใหม่ (สะอาด)
`src/components/SettingsView.tsx` เหลือเพียง wrapper ที่แสดง `<ManualSyncPanel />`:
- ไม่มี state/handler ของ Firebase/Firestore/Spark/Ollama
- ไม่มี import จาก `services/firebase`, `services/firestoreService`, `types/firestore`, `types/analytics` หรือ `FUTURE_BACKEND_ENDPOINTS`
- ไม่มี props `settings`, `onSaveSettings`, `displayedPostsCount`, `lastSyncAt`, `isUsingLiveFirestore`

### 2.2 App.tsx
- ลบ `SystemSettings` import, `DEFAULT_SETTINGS`, `settings` state, `handleSaveSettings`, `latestSyncAt` useMemo
- ลบ `clearFirestoreMemoryCache` / `clearStatsMemoryCache` imports ที่ไม่ถูกใช้แล้ว (helper ยังอยู่ใน service ตามเดิม)
- เปลี่ยน `settings.enableMemoryCache` เป็นค่าคงที่ `FIRESTORE_MEMORY_CACHE_ENABLED = true` เพื่อรักษาพฤติกรรม legacy Firestore fallback เดิม
- เรนเดอร์ `<SettingsView />` โดยไม่ส่ง props เก่า
- **คง legacy Firestore fallback และ dependency ทั้งหมดของหน้าจออื่นไว้ครบ**

### 2.3 ลบ Frontend code ที่ไม่มีการใช้งานแล้ว
| ไฟล์ | สิ่งที่ลบ |
|---|---|
| `src/types/analytics.ts` | `SystemSettings` interface (เฉพาะฟอร์ม Settings เดิม) |
| `src/data/mockData.ts` | `SystemSettings` import และ `INITIAL_SETTINGS` (ไม่ได้ถูก import ที่ใดเลย) |
| `src/services/apiClient.ts` | `FutureBackendEndpointSpec`, `FUTURE_BACKEND_ENDPOINTS` (รายการ endpoint เก่า/Ollama) — **ไม่แตะ Manual Sync methods/endpoints** |
| `src/services/firebase.ts` | `FirebaseConfigSource`, `getFirebaseConfigSource`, `getEnvStatusChecklist` (ใช้เฉพาะ UI checklist เดิม) — **คง config/db/testing helper หลัก** |
| `src/services/firestoreService.ts` | `getFirestoreCacheStats`, `checkFirebaseUsageStatus` และ imports ที่เกี่ยวข้อง (`getCountFromServer`, `FirebaseUsageStatus`, `getPublicFirebaseConfig`, `hasFirebaseConfig`) — **คง CRUD/cache/pagination ทั้งหมด** |
| `src/types/firestore.ts` | `FirebaseUsageStatus`, `CompositeIndexSpec`, `REQUIRED_COMPOSITE_INDEXES` — **คง `FIRESTORE_COLLECTIONS` และ doc types ทั้งหมด** |

> หมายเหตุ: `src/App.tsx` ยังแสดง legacy Firestore status ใน Topbar/หน้าจออื่นได้ตามเดิม (ไม่ใช่หน้า Settings) ตามข้อกำหนดที่ห้ามลบ legacy integration ที่อาจจำเป็นต่อ rollback โดยไม่ตรวจสอบ

---

## 3. สิ่งที่เก็บรักษาไว้ (ยืนยัน)

| รายการ | สถานะ |
|---|---|
| ManualSyncPanel + ปุ่ม Sync Now / Pause / Cancel / Refresh | ✅ คงอยู่และถูก render ใน SettingsView |
| Manual Sync API 4 endpoints (`/status`, `/start`, `/pause`, `/cancel`) | ✅ ไม่แก้ไข; route ยัง mount ที่ `/api/v1/sync/manual` |
| `ManualSyncManager`, `SyncService`, `CheckpointStore`, `SyncLogRepository`, `PostRepository`, readiness check | ✅ ไม่แก้ไข |
| Meta Graph API ingestion ฝั่ง Backend (`graphClient`, `runSync`, `syncConfig`) | ✅ ไม่แก้ไข |
| PostgreSQL integration, `server/src/db/*`, Health Check, Database probe | ✅ ไม่แก้ไข |
| Sync Logs / ประวัติการ Sync | ✅ ไม่แก้ไข |
| Authentication / ความปลอดภัย (CORS, Origin validation ของ Manual Sync, no-store, sanitization, backend-only Meta token) | ✅ ไม่ลดระดับ; ไม่แก้ `server/src/routes/sync.routes.ts` |
| Firebase dependency (`firebase` ใน `package.json`), `firebase-applet-config.json`, `services/firebase.ts` core, `services/firestoreService.ts` core | ✅ คงไว้ทั้งหมด (ไม่ได้ลบ dependency หรือ legacy integration) |
| `server/.env` | ✅ ไม่ได้แก้ไข/ไม่ได้อ่านแสดงค่า secret |
| Scheduler | ✅ คง `enabled = false`; ไม่แก้ไฟล์ Scheduler |
| PostgreSQL data / `post_analysis` | ✅ ไม่มีการเข้าถึงหรือแก้ไข |
| Firestore project / ข้อมูลจริง | ✅ ไม่มีการลบ/แก้ไข/เรียกใช้งาน; ไม่มี Firestore reads/writes เพิ่ม |

---

## 4. ไฟล์ที่แก้ไข/เพิ่มใน Phase 5.10

### แก้ไข
- `src/components/SettingsView.tsx` — rewrite เหลือ `ManualSyncPanel` เท่านั้น (−617/+13 โดยประมาณ)
- `src/App.tsx` — ลบ legacy settings state/props/types; คง legacy Firestore fallback
- `src/types/analytics.ts` — ลบ `SystemSettings`
- `src/data/mockData.ts` — ลบ `INITIAL_SETTINGS` 및 import
- `src/services/apiClient.ts` — ลบ `FUTURE_BACKEND_ENDPOINTS` / `FutureBackendEndpointSpec`
- `src/services/firebase.ts` — ลบ checklist/config-source helpers ที่ไม่มีผู้ใช้
- `src/services/firestoreService.ts` — ลบ usage/cache-stats diagnostics ที่ไม่มีผู้ใช้
- `src/types/firestore.ts` — ลบ usage/composite-index types/constants ที่ไม่มีผู้ใช้

### เพิ่ม
- `tests/phase-5-10-settings-cleanup.test.mjs` — regression tests
- `Report/PHASE_5_10_SETTINGS_CLEANUP.md` — รายงานนี้

> ไฟล์จาก Phase 5.9 (`ManualSyncPanel.tsx`, `manualSyncManager.ts`, `sync.routes.ts`, `tests/phase-5-9-manual-sync.test.mjs`, `types/api.ts` manual sync types, `apiClient.ts` manual sync methods, `app.ts` route mount) ยังคงอยู่และทำงานตามเดิม; `vite.config.ts` modification (`allowedHosts`) เป็นของเดิมก่อน Phase 5.9/5.10

---

## 5. ผลการทดสอบ

### 5.1 New Phase 5.10 tests — `tests/phase-5-10-settings-cleanup.test.mjs`
**5 tests ผ่านทั้งหมด**

1. `SettingsView` เหลือเฉพาะ `ManualSyncPanel`, ไม่มี state/handler และไม่มีคำว่า Firebase/Firestore/Spark/Ollama/Composite/Collections ในไฟล์
2. `App` render `<SettingsView />` แบบไม่มี props เก่า, ไม่มี `SystemSettings`/`DEFAULT_SETTINGS`/`enableMemoryCache`/`latestSyncAt`/`handleSaveSettings`; ยังคง legacy Firestore fallback (`hasFirebaseConfig`, `fetchPostsWithCursor`, `getFirestoreDb`, `clearFirestoreMemoryCache`)
3. UI-only legacy exports ถูกลบจริง (`FUTURE_BACKEND_ENDPOINTS`, `checkFirebaseUsageStatus`, `getFirestoreCacheStats`, `REQUIRED_COMPOSITE_INDEXES`, `SystemSettings`, `INITIAL_SETTINGS` ฯลฯ) และ `FIRESTORE_COLLECTIONS` ยังอยู่
4. Manual Sync UI/API/Backend files intact: `ManualSyncPanel` มี Sync Now + เรียก API ครบ, `/sync/manual/*` 4 endpoints ยังอยู่ใน `sync.routes.ts` และ mount ใน `app.ts`, ไฟล์ `manualSyncManager`, `syncService`, `checkpointStore`, `syncReadinessCheck`, `postRepository`, `syncLogRepository` มีอยู่ครบ
5. `firebase` dependency และไฟล์ config/backend หลัก (`firebase-applet-config.json`, `server/src/config/env.ts`, `server/src/sync/syncConfig.ts`) ยังอยู่ ไม่ถูกลบ

### 5.2 Phase 5.9 Manual Sync regression
`node --import tsx --test tests/phase-5-10-settings-cleanup.test.mjs tests/phase-5-9-manual-sync.test.mjs`
→ **21 tests: 21 pass, 0 fail** (Phase 5.10 5 tests + Phase 5.9 16 tests)

### 5.3 Full regression (ยกเว้น `phase-5-6-3-temp-postgres-smoke.test.mjs` ที่ต้องตั้งค่า PG ชั่วคราวแบบ explicit)

```
# tests 387
# pass 385
# fail 0
# cancelled 0
# skipped 2 (มีอยู่เดิม)
# todo 0
```

### 5.4 Typecheck / Lint / Build

| คำสั่ง | ผล |
|---|---|
| `npm run lint` (`tsc --noEmit`) | ✅ ผ่าน ไม่มี error |
| `npm run server:typecheck` | ✅ ผ่าน ไม่มี error |
| `npm run build` | ✅ ผ่าน — bundle เล็กลงจาก `1,646.42 kB` → `1,615.36 kB` (gzip `486.88 kB` → `480.22 kB`), CSS `37.44 kB` → `36.96 kB`; ยังมี warning เดิมเรื่อง chunk > 500 kB และ Vite `__dirname` |

---

## 6. ข้อจำกัด / บันทึกเพิ่มเติม

- หน้า Settings ปัจจุบันมีเฉพาะ **Manual Facebook Sync Management (Sync Now)** ซึ่งเป็น control ที่ใช้งานจริงบน PostgreSQL architecture
- `App.tsx` ยังมี legacy Firestore fallback path และ Topbar ยังแสดงสถานะ Firestore สำหรับหน้าจออื่น — คงไว้เพื่อไม่ทำลาย functionality/rollback ตามข้อกำหนด; หากต้องการย้ายหน้าจออื่นไปใช้ PostgreSQL API ทั้งหมดและปลด legacy Firestore ภายหลัง ควรทำเป็น Phase แยกพร้อมตรวจ reference ใหม่ทั้งหมด
- ไม่มีการเพิ่มส่วนควบคุม PostgreSQL/Meta API ใหม่ใน Phase นี้ — SettingsView ถูกทำความสะอาดให้พร้อมต่อยอดเป็น System Control Center ในอนาคต
- **ไม่มีการเริ่ม Live Sync** และไม่มีการเรียก Meta API หรือเชื่อมต่อฐานข้อมูลจริงใน Phase นี้
