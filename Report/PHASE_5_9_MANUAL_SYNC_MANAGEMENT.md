# Phase 5.9 — Manual Facebook Sync Management (Sync Now)

- **วันที่:** 2026-12-29
- **รูปแบบ:** พัฒนา Manual Sync API + Frontend (Sync Now) + Unit/Integration Tests
- **สถานะ:** พัฒนาและทดสอบเสร็จสมบูรณ์ — **ยังไม่ได้เริ่ม Live Sync และไม่ได้เรียก Meta API จริง**
- **Scheduler:** คงสถานะ `enabled = false` (ไม่ได้แก้ไข Scheduler)
- **Database Schema:** **ไม่มีการเปลี่ยนแปลง** (ใช้ `sync_logs`, `posts`, `checkpoint` เดิมทั้งหมด)

---

## 1. Architecture ที่มีอยู่ก่อนพัฒนา (ผลจากการสำรวจโค้ดจริง)

| ส่วน | สรุป |
|---|---|
| Backend | Express ที่ `127.0.0.1:3001` (`server/src/app.ts`, `index.ts`) |
| Frontend | Vite dev server พอร์ต `3000` พร้อม proxy `/api/v1` → `http://127.0.0.1:3001` (`vite.config.ts`) |
| Authentication | แอปยังไม่มีระบบ Authentication (SettingsView ระบุว่ายังไม่ได้เปิดใช้) |
| CORS เดิม | อนุญาตเฉพาะ `GET, OPTIONS` และ origin ใน `env.corsOrigins` |
| SyncService | `server/src/sync/syncService.ts` — `run(signal)` ใช้ advisory lock ต่อ page, จัดการ checkpoint, sync log, จำกัด `config.maxPages` ต่อ run, คืน `{ status: 'success' | 'partial' | 'failed' | 'already_running', syncLogId, pagesFetched, fetchedCount, insertedCount, updatedCount, failedCount, errorCode? }` |
| Checkpoint | `CheckpointStore` เขียน/อ่าน/ลบ checkpoint ตาม `syncRunId`; `success` จะลบ checkpoint, `partial` จะเก็บ continuation ไว้ |
| Readiness | `runSyncReadinessCheck(pool, config)` เป็น read-only gate; ผ่านเมื่อ `status='verified'`, `state` เป็น `clear` หรือ `resumable-local`, `blockers=[]` |
| Sync Logs | `sync_logs` เก็บสถานะ `running / partial / failed / success` และตัวเลข counters |
| Scheduler | default `enabled=false`; เปิดเฉพาะเมื่อ config เปิด |

**ข้อสรุปการออกแบบ:**

- ไม่ต้องเพิ่ม Database Schema ใหม่ — ใช้ `sync_logs`, `posts`, `checkpoint` เดิมผ่าน `SyncService` โดยตรง
- Backend ต้องเพิ่ม Manual Sync API 4 endpoint และตัวจัดการงาน (`ManualSyncManager`) ที่เรียก `SyncService.run()` เป็น Batch ต่อเนื่อง
- Frontend ต้องเพิ่ม API client (POST), types และหน้า UI ใน Settings
- ต้องคง `SyncService` เป็นเจ้าของ Checkpoint แต่ผู้เดียว — ตัวจัดการใหม่ห้ามเขียน/ลบ/reset Checkpoint เอง

---

## 2. Manual Sync API ที่เพิ่มใหม่

Base path: `/api/v1/sync/manual`

| Method | Path | หน้าที่ | Response สำเร็จ |
|---|---|---|---|
| `GET` | `/status` | ตรวจสถานะ/ความคืบหน้าของงานปัจจุบันหรืองานล่าสุด | `200` `{ success:true, data:{ status, job } }` (ถ้ายังไม่เคยเริ่ม: `status='idle'`, `job=null`) |
| `POST` | `/start` | เริ่มงาน Sync Now (background batches) | `202` `{ success:true, data:{ status:'running', job } }` |
| `POST` | `/pause` | ขอหยุดอย่างปลอดภัยหลังจบ Batch ปัจจุบัน | `200` `{ success:true, data:{ status, job } }` |
| `POST` | `/cancel` | ขอยกเลิกและ abort Batch ที่กำลังทำงาน | `200` `{ success:true, data:{ status, job } }` |

**Error envelope (เหมือน route เดิม):** `{ success:false, error:{ code, message } }`

| HTTP | Code | สาเหตุ |
|---|---|---|
| `400` | `INVALID_REQUEST` | ส่ง body/parameter เกินมา (endpoint ไม่รับ parameter — target Page, token, limits ถูกกำหนดฝั่ง Server เท่านั้น) |
| `403` | `ORIGIN_NOT_ALLOWED` | POST จาก Origin ที่ไม่อนุญาต |
| `409` | `SYNC_ALREADY_RUNNING` | กด Sync Now ซ้อนขณะมีงานทำงานอยู่ |
| `409` | `NO_ACTIVE_SYNC` | เรียก pause/cancel ขณะไม่มีงานทำงาน |
| `500` | `SYNC_START_FAILED` / `SYNC_PAUSE_FAILED` / `SYNC_CANCEL_FAILED` | ข้อผิดพลาดภายใน (ไม่เปิดเผยรายละเอียด) |

**ความปลอดภัยของ API:**

- ทุก response ตั้ง `Cache-Control: no-store`
- `job` snapshot ประกอบด้วยเฉพาะค่าที่ sanitize แล้ว: UUID, สถานะ, ตัวเลข, timestamps, `errorCode`/`stopReason`/`blockers` ที่ผ่าน pattern `^[A-Z0-9_]{1,80}$` เท่านั้น — **ไม่มี Meta Token, ไม่มี Graph URL, ไม่มี error message ดิบจาก upstream**
- รับเฉพาะ request ที่มี body ว่าง (object ว่างหรือไม่มี body) — ป้องกันการส่ง Page ID / token / limit ปลอมจาก client
- Mutation (POST) ตรวจ Origin:
  - ไม่มี `Origin` (local client เช่น curl/script บนเครื่อง) → อนุญาต
  - Origin อยู่ใน `env.corsOrigins` → อนุญาต
  - โหมด غیر production: อนุญาตเฉพาะ loopback (`localhost`, `127.0.0.1`, `::1`) บน `http/https` และไม่มี credentials ใน URL
  - production: อนุญาตเฉพาะ `env.corsOrigins` เท่านั้น
- `GET /status` เป็น read-only และไม่คืนข้อมูลลับ จึงไม่บังคับ Origin (แต่ยังอยู่ใต้ CORS policy เดิมของแอป)

---

## 3. กลไก Batch Runner (`server/src/sync/manualSyncManager.ts`)

`ManualSyncManager` ทำงานเป็น background job ภายใน Backend process เดียว โดยมีคุณสมบัติดังนี้:

| หัวข้อ | รายละเอียด |
|---|---|
| ค่าเริ่มต้น | `maxBatches = 20`, `batchDelayMs = 1_500` ms (มี upper bound: 100 batches, 60,000 ms) |
| ขอบเขตต่อ Batch | ใช้ `config.maxPages` ของ `SyncService` เดิม (ปัจจุบัน `maxPages=5`) — ทุก Batch จึงดึงไม่เกิน 5 หน้า |
| Readiness ก่อนทุก Batch | เรียก `runSyncReadinessCheck` ก่อนเริ่ม Batch แรกและ Batch ถัดไปทุกครั้ง; ถ้าไม่ผ่าน → `failed` (`READINESS_<blocker>`), ไม่เรียก `SyncService` |
| ลูปการทำงาน | `partial` (ไม่มี error) → พัก `batchDelayMs` → ตรวจ readiness → Batch ถัดไป; `success` → `completed`; `failed` → `failed`; `already_running` → `failed` (`SYNC_ALREADY_RUNNING`); `partial` ที่มี `errorCode` → `failed` ทันที; ครบ `maxBatches` แล้วยัง `partial` → `paused` (`BATCH_LIMIT_REACHED`) |
| ป้องกันงานซ้อน (process เดียว) | `start()` ตรวจ `active` แบบ synchronous ก่อนสร้าง job — คำขอที่สองได้ `409 SYNC_ALREADY_RUNNING`; กันได้แม้ยิงพร้อมกัน |
| ป้องกันข้าม process | `SyncService` ยังใช้ PostgreSQL advisory lock ต่อ Page — process/CLI อื่นรันพร้อมกันจะได้ `already_running` และ Manager จบงานเป็น `failed` |
| ป้องกันลูปไม่สิ้นสุด | จำกัด `maxBatches` ต่อ job + แต่ละ Batch จำกัด `maxPages` + หยุดทันทีเมื่อ `success`/error/ไม่ผ่าน readiness |
| Checkpoint | Manager **ไม่เขียน/ไม่ลบ/ไม่ reset** Checkpoint เลย — `SyncService`/`CheckpointStore` เป็นเจ้าของแต่ผู้เดียว; `pause`, `cancel`, `failed` จึงทิ้ง Checkpoint เดิมไว้ให้ resume ต่อได้ |
| Pause | ตั้ง `pauseRequested=true`; รอ Batch ปัจจุบันจบก่อน แล้วจบงานเป็น `paused` (`PAUSE_REQUESTED`) โดยไม่เริ่ม Batch ถัดไป |
| Cancel | ตั้ง `cancelRequested=true` และ `AbortController.abort()` เพื่อยกเลิก Batch ที่กำลังทำงาน; จบงานเป็น `cancelled` (`CANCEL_REQUESTED`) โดยไม่รายงานเป็น error |
| Error handling | ข้อยกเว้นทั้งหมดถูกแปลงเป็นรหัสปลอดภัย (`SYNC_CONFIGURATION_INVALID`, `SYNC_SERVICE_CREATION_FAILED`, `READINESS_CHECK_FAILED`, `SYNC_OPERATION_FAILED`, `SYNC_INVALID_RESULT`) — ข้อความ exception ดิบไม่ถูกส่งออก |
| Config | โหลดจาก `loadSyncConfig()` ฝั่ง Server เท่านั้น (อ่าน `server/.env`) — token ไม่เคยออกจาก Backend |
| Service | ใช้ `createDefaultSyncService()` ตัวเดิมของ `SyncService` (ไม่สร้าง pipeline ใหม่) |

**สถานะงาน:** `idle` (ยังไม่เคยเริ่ม / หลัง Backend restart), `running`, `paused`, `completed`, `failed`, `cancelled`

**ข้อจำกัดที่ทราบ:** snapshot งานเก็บใน memory ของ Backend process — หาก Backend restart ระหว่าง/หลังทำงาน `GET /status` จะกลับเป็น `idle` แต่ `sync_logs` และ Checkpoint ที่ persist ไว้ยังอยู่ครบ และการกด Sync Now ครั้งถัดไปจะ resume จาก Checkpoint เดิมอย่างปลอดภัย (ไม่ reset)

---

## 4. Frontend (Settings → Sync Management)

เพิ่ม component `src/components/ManualSyncPanel.tsx` และแสดงใน `src/components/SettingsView.tsx` ด้านบนสุด:

- **ปุ่ม:** `Sync Now`, `Pause`, `Cancel`, `รีเฟรชสถานะ`
- **สถานะที่แสดง:** `Idle`, `Running`, `Paused`, `Completed`, `Failed`, `Cancelled` พร้อมข้อความอธิบายภาษาไทย
- **ตัวเลข/ความคืบหน้า:** Posts เพิ่ม (Inserted), อัปเดต (Updated), ล้มเหลว (Failed), Fetched, Batch ที่ทำเสร็จ `x / maxBatches`, Pages ที่ดึง, Max pages ต่อ Batch, เวลาเริ่ม, เวลาสิ้นสุด, เวลาอัปเดตล่าสุด
- **รายละเอียดงาน:** Job ID, Sync Log ล่าสุด, Batch ล่าสุด, Stop reason, Error code, Blockers
- **Polling:** ขณะ `running` ดึง `/status` ทุก 2 วินาที; เมื่อ mount/Refresh หน้าจอจะดึงสถานะทันทีเพื่อกลับมาตรวจสอบงานเดิมได้
- **สถานะคำขอ:** ระหว่างส่งคำสั่งปุ่มจะ disabled กันกดซ้ำ; แสดงข้อความ error ภาษาไทยตาม error code จาก Backend (เช่น `SYNC_ALREADY_RUNNING` → "มีงาน Sync กำลังทำงานอยู่แล้ว")
- **ไม่มีการเก็บ/แสดง Meta Token** ใน Frontend
- **API client:** เพิ่ม `post()` helper และ `getManualSyncStatus`, `startManualSync`, `pauseManualSync`, `cancelManualSync` ใน `src/services/apiClient.ts`; เพิ่ม types ใน `src/types/api.ts`
- Frontend dev เรียกผ่าน Vite proxy (`/api/v1` → `127.0.0.1:3001`) จึงเป็น same-origin กับหน้าเว็บ

---

## 5. ไฟล์ที่สร้าง/แก้ไข

### สร้างใหม่
| ไฟล์ | รายละเอียด |
|---|---|
| `server/src/sync/manualSyncManager.ts` | Batch runner + job state + sanitization + default wiring เข้ากับ `SyncService`/readiness/PG pool |
| `server/src/routes/sync.routes.ts` | Manual Sync Router (status/start/pause/cancel), validation, no-store, origin policy |
| `src/components/ManualSyncPanel.tsx` | UI Sync Now ในหน้า Settings |
| `tests/phase-5-9-manual-sync.test.mjs` | Unit + Integration tests (fake service + real `SyncService` กับ fake Graph/pool/checkpoint + HTTP route test) |
| `Report/PHASE_5_9_MANUAL_SYNC_MANAGEMENT.md` | รายงานนี้ |

### แก้ไข
| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `server/src/app.ts` | เพิ่ม `POST` ใน CORS allowed methods (คง allowed headers เดิม) และ mount `/api/v1/sync/manual` พร้อม origin policy |
| `src/types/api.ts` | เพิ่ม types ของ Manual Sync job/status |
| `src/services/apiClient.ts` | เพิ่ม `post()` helper และ manual sync methods/exports |
| `src/components/SettingsView.tsx` | แสดง `ManualSyncPanel` |

> หมายเหตุ: `vite.config.ts` มีการแก้ไข `allowedHosts` ค้างอยู่ก่อน Phase 5.9 (ไม่ได้แก้เพิ่มในเฟสนี้) และมีไฟล์รายงาน/`BACKEND_DEPLOYMENT_AUDIT.md` ที่ยัง untracked อยู่ก่อนแล้ว

**ไม่มีการแก้ไข:** `server/src/index.ts`, Scheduler (`syncScheduler.ts`, `schedulerConfig.ts`), `SyncService`/`CheckpointStore`/`SyncLogRepository`/`PostRepository`, `graphClient.ts`, `post_analysis`, legacy Firestore sync, `.env.example`, package.json

---

## 6. ผลการทดสอบ

### 6.1 Phase 5.9 tests — `node --import tsx --test tests/phase-5-9-manual-sync.test.mjs`

**ผล: 16 tests ผ่านทั้งหมด (16 pass / 0 fail)**

ครอบคลุม:
1. รันหลาย Batch ต่อเนื่องจน `completed` และรวม counters ถูกต้อง (ตรวจ readiness + delay ระหว่าง batch ทุกครั้ง)
2. `pause` รอ Batch ปัจจุบันจบ → `paused`; `start()` ใหม่แล้ว resume ต่อได้ (jobId ใหม่, ทำงานต่อจาก Batch ถัดไป)
3. `cancel` abort signal ของ Batch ที่กำลังทำงาน → `cancelled`, ไม่มี delay ต่อ
4. กัน start ซ้อน (`ALREADY_RUNNING`) ระหว่างงานทำงาน, หลังจบแล้ว start ใหม่ได้
5. Readiness blocker → `failed` (`READINESS_BLOCKED`) ก่อนเรียก `SyncService` (0 run)
6. `partial` ที่มี `errorCode` → `failed` ทันที ไม่รันต่อ
7. `maxBatches` ถึงขีดจำกัด → `paused` (`BATCH_LIMIT_REACHED`) กันลูปไม่สิ้นสุด
8. กรณี `failed`, `already_running`, exception, config ผิด → `failed` อย่างปลอดภัย และไม่หลุด secret/ข้อความ exception
9. **Integration (real `SyncService` + fake Graph client/pool/checkpoint/sync logs, ไม่มี network):** resume จาก Checkpoint เดิมต่อเนื่อง 3 Batch จน `success` โดย fetch หน้าแรกครั้งเดียว (`null`) แล้วตามด้วย continuation URL เดิมจาก checkpoint; ตรวจ log statuses `partial, partial, success`, checkpoint ถูกลบเมื่อ success, token ไม่ปรากฏใน snapshot
10. **Integration pause + resume:** pause หลัง Batch แรก → Checkpoint (`pageOrdinal=2`) ยังอยู่, log เป็น `partial`; start ใหม่ resume จาก continuation เดิมจน success และ posts ครบ 3
11. นโยบาย Origin: dev อนุญาต loopback, production อนุญาตเฉพาะ configured origin, ปฏิเสธ origin แปลกปลอม/credentials ใน URL
12. **HTTP route integration (Express จริงบน `127.0.0.1` พอร์ตสุ่ม):** `GET /status` idle → `POST /start` 202 → `409` เมื่อ start ซ้อน → `403 ORIGIN_NOT_ALLOWED` → `POST /pause` 200 → `POST /cancel` 200 → `cancelled` → `409 NO_ACTIVE_SYNC` เมื่อไม่มีงาน → body ผิดรูปแบบ `400` → start ใหม่จน `completed`; ตรวจว่า response ไม่มี token/Graph URL

### 6.2 Regression — tests อื่นทั้งหมด (ยกเว้น `phase-5-6-3-temp-postgres-smoke.test.mjs` ที่ต้องตั้งค่า PG ชั่วคราวแบบ explicit)

```
# tests 382
# pass 380
# fail 0
# cancelled 0
# skipped 2 (มีอยู่เดิม)
# todo 0
```

รวมไฟล์สำคัญ: `phase-5-8-2-sync-scheduler.test.mjs`, `phase-5-3-6-sync-service.test.mjs`, `phase-5-7-14-sync-readiness.test.mjs` — ผ่านทั้งหมด (135 tests ใน 4 ไฟล์รวม Phase 5.9)

### 6.3 Typecheck / Lint / Build

| คำสั่ง | ผล |
|---|---|
| `npm run server:typecheck` | ผ่าน (ไม่มี error) |
| `npm run lint` (`tsc --noEmit`) | ผ่าน (ไม่มี error) |
| `npm run build` | ผ่าน — `dist/index.html`, CSS 37.44 kB, JS 1,646.42 kB (มี warning เรื่อง chunk > 500 kB และ Vite `__dirname` warning ที่มีอยู่เดิม) |

---

## 7. การยืนยันข้อจำกัดและความปลอดภัย

| ข้อกำหนด | สถานะ |
|---|---|
| ไม่เปิด Scheduler | ✅ ไม่ได้แก้ `index.ts`/Scheduler; `enabled=false` คงเดิม |
| ไม่เรียก Meta API ระหว่างพัฒนา/ทดสอบ | ✅ ทุกเทสต์ใช้ fake Graph client/service; ไม่มีการรัน `server:probe-meta-readonly` หรือ `server:sync-postgres` |
| ไม่เริ่ม Live Sync | ✅ ไม่มีการกด Sync Now กับ Backend จริง/ไม่มีการรัน background server กับ DB จริง |
| ไม่ Seed/แก้ไขข้อมูลจริง | ✅ ไม่มีการเชื่อมต่อ PostgreSQL จริงในเฟสนี้ |
| ไม่เพิ่ม Firestore reads/writes | ✅ |
| ไม่แก้/ลบ `post_analysis` | ✅ |
| ไม่เปลี่ยน Schema | ✅ ใช้ตารางเดิม |
| ไม่แก้ legacy Firestore Sync | ✅ |
| Meta Token อยู่ใน Backend เท่านั้น | ✅ โหลดผ่าน `loadSyncConfig()` ฝั่ง Server; snapshot/response/UI ไม่มี token |
| ไม่แสดง Secret ใน Log/Response | ✅ error ถูกแปลงเป็นรหัส; test ตรวจว่า response/exception ไม่มี token หรือ Graph URL |
| Validation + กันเรียกซ้ำ | ✅ body ต้องว่าง, single active job guard, `SyncService` advisory lock, `AbortController` |
| Authentication | ⚠️ แอปยังไม่มีระบบ Authentication — บรรเทาด้วย Backend ผูก `127.0.0.1`, ตรวจ Origin ของ POST, backend-only config; บันทึกเป็นข้อจำกัดที่ต้องพิจารณาเมื่อเพิ่ม Auth |

---

## 8. สรุปและขั้นต่อไป

- Phase 5.9 พร้อมใช้งาน: ผู้ใช้สามารถกด **Sync Now** ในหน้า Settings เพื่อให้ Backend ดึง Facebook Posts ต่อเนื่องจาก Checkpoint เดิมเป็น Batch โดยดูสถานะ/ความคืบหน้า/ปุ่ม Pause/Cancel ได้จากหน้าเว็บ และ Refresh หน้าเพื่อกลับมาดูสถานะงานได้
- **ยังไม่มีการเริ่ม Live Sync** — ต้องได้รับอนุญาตแยกต่างหากก่อนกด Sync Now กับ Backend/DB จริงหรือเรียก Meta API
- เมื่อได้รับอนุญาต: เริ่ม Backend (`npm run server:dev` หรือวิธีที่ใช้อยู่) และเปิด Frontend แล้วกด Sync Now หนึ่งครั้ง; คาดว่าจะทำงานต่อจาก Checkpoint ล่าสุด (ordinal 18, posts 17) และหยุดเองเมื่อครบ continuation หรือ `maxBatches`
