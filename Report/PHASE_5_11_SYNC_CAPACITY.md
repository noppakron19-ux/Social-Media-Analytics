# Phase 5.11 — Increase Manual Sync Batch Capacity

- **วันที่:** 2026-12-29
- **ขอบเขต:** เพิ่มความจุ Manual Facebook Sync ต่อการกด **Sync Now** หนึ่งครั้ง จาก `maxBatches = 20` เป็นค่าเริ่มต้น `100` โดยมี hard upper bound `100` และคงความปลอดภัย/ความถี่การเรียก Meta API เดิมทั้งหมด
- **สถานะ:** เสร็จสมบูรณ์
- **ไม่ได้ดำเนินการ:** ไม่เรียก Meta API จริง, ไม่เริ่ม Live Sync, ไม่เปิด Scheduler (คง `enabled = false`), ไม่ Seed, ไม่แก้/ลบข้อมูล PostgreSQL หรือ `post_analysis`, ไม่แก้ Database Schema, ไม่อ่าน/แสดง secret จาก `server/.env`, ไม่แก้ `SyncService`, `CheckpointStore`, `sync.routes.ts`, `syncConfig.ts` หรือ Meta API configuration

---

## 1. สรุปการเปลี่ยนแปลง

| รายการ | ก่อน | หลัง |
|---|---|---|
| `maxBatches` default | 20 | **100** |
| hard upper bound `maxBatches` | 100 | **100** (เท่าเดิม, export เป็น `MANUAL_SYNC_MAX_BATCHES_LIMIT`) |
| `batchDelayMs` | 1,500 ms | **1,500 ms** (คงเดิม) |
| `maxPages` ต่อ Batch | ตาม `SyncConfig.maxPages` (default 5) | **ตาม `SyncConfig.maxPages` เดิม (default 5)** |
| `pageSize` | 50 | **50** (ไม่เปลี่ยน) |
| Meta API configuration / retry / token | เดิม | **ไม่แก้ไข** |
| Checkpoint | เดิม (resume ได้) | **ใช้รูปแบบและ flow เดิมทั้งหมด — resume จาก Checkpoint เดิมต่อได้ทันที** |
| Advisory lock | `pg_try_advisory_lock` / `pg_advisory_unlock` ใน `SyncService` | **คงเดิมทุก Batch** |
| ความถี่การเรียก Meta API | maxPages 5 ต่อ Batch + delay 1,500 ms | **เท่าเดิม** — เพิ่มเพียงจำนวน Batch สูงสุดต่อการกด Sync Now |

> หมายเหตุ: 100 batches × 5 pages × 50 posts = สูงสุดประมาณ 25,000 โพสต์ต่อการกด Sync Now หนึ่งครั้ง (เดิม 20 batches ≈ 5,000 โพสต์) โดยแต่ละ Batch ยังพัก 1,500 ms และเรียก Meta ตามลำดับเดิม

---

## 2. ไฟล์ที่แก้ไข / เพิ่ม

| ไฟล์ | การเปลี่ยนแปลง |
|---|---|
| `server/src/sync/manualSyncManager.ts` | เพิ่ม `export const MANUAL_SYNC_MAX_BATCHES_LIMIT = 100`; เปลี่ยน `MANUAL_SYNC_DEFAULTS.maxBatches` เป็น `MANUAL_SYNC_MAX_BATCHES_LIMIT` (100); ใช้ค่าคงที่นี้เป็น upper bound ของ `boundedInteger` (ค่าเกิน 100 หรือต่ำกว่า 1 ยัง throw `INVALID_MANUAL_SYNC_MAX_BATCHES`) — ไม่แก้ logic loop, checkpoint, pause/cancel, readiness, counter aggregation |
| `src/components/ManualSyncPanel.tsx` | เพิ่มแถบความคืบหน้า **`Batch x/maxBatches`** และ **`Posts ที่ดึงได้ (Fetched)`** พร้อม progress bar (`role="progressbar"`); เปลี่ยนการ์ด Batch เป็น `Batch x/maxBatches`; แสดงสถานะ **Paused — ครบ Batch สูงสุด (กด Sync Now เพื่อ Resume)** และกล่องคำแนะนำ Resume เมื่อ `stopReason === 'BATCH_LIMIT_REACHED'`; ค่าทั้งหมดมาจาก `job` จาก Backend API ไม่มี hardcode 20/100 ใน UI |
| `tests/phase-5-11-sync-capacity.test.mjs` | เพิ่ม regression tests 11 รายการ (7 test groups รวม subtests) ครอบคลุม default/cap, 100-batch stopping, multi-batch fake Graph, checkpoint resume, pause/cancel, readiness/error stop, UI progress |
| `Report/PHASE_5_11_SYNC_CAPACITY.md` | รายงานฉบับนี้ |

### ไฟล์ที่ไม่ได้แก้ (ยืนยัน)
- `server/src/sync/syncConfig.ts` — `SYNC_DEFAULTS = { pageSize: 50, maxPages: 5, retryCount: 2 }` คงเดิม
- `server/src/sync/syncService.ts` — loop `config.maxPages`, checkpoint ownership/transfer, advisory lock, log/counters คงเดิม
- `server/src/sync/checkpointStore.ts`, `server/src/sync/syncReadinessCheck.ts`, `server/src/sync/postRepository.ts`, `server/src/sync/syncLogRepository.ts`
- `server/src/routes/sync.routes.ts`, `server/src/app.ts`, `src/services/apiClient.ts`, `src/types/api.ts` (DTO มี `maxBatches`/`batchesCompleted`/`fetchedCount` อยู่แล้ว)
- `server/src/config/env.ts`, `server/src/scheduler/*` (Scheduler ยัง disabled)
- `server/.env` (ไม่ได้อ่าน/แก้)

---

## 3. พฤติกรรมตามข้อกำหนด

| ข้อกำหนด | การดำเนินการ / หลักฐาน |
|---|---|
| 1. default `maxBatches` 20 → 100 | `MANUAL_SYNC_DEFAULTS.maxBatches = MANUAL_SYNC_MAX_BATCHES_LIMIT = 100`; job snapshot รายงาน `maxBatches: 100` |
| 2. hard upper bound ≤ 100 | `MANUAL_SYNC_MAX_BATCHES_LIMIT = 100`; `maxBatches: 101` / `0` ถูก reject ด้วย `INVALID_MANUAL_SYNC_MAX_BATCHES`; `maxBatches: 100` ผ่าน |
| 3. คง `maxPages` ต่อ Batch ตาม Sync Config เดิม | `job.maxPagesPerBatch = config.maxPages` (default 5) ไม่เปลี่ยน `syncConfig.ts` |
| 4. คง `batchDelayMs = 1500` | `MANUAL_SYNC_DEFAULTS.batchDelayMs = 1_500`; หน่วง 1,500 ms ระหว่าง Batch (99 ครั้งต่อ 100-batch job) |
| 5. Sync ต่อจาก Checkpoint เดิม | `SyncService` อ่าน `CheckpointStore.read()` ต่อ Batch และโอน ownership ไป running log ใหม่อย่างเดิม; test ยืนยันการ Resume ต่อจาก `cursor-100` โดยไม่เริ่มจาก `null` |
| 6. หยุดเมื่อไม่มี continuation + สำเร็จ | `SyncService` คืน `success` + ลบ Checkpoint → Manager finish `completed` (`COMPLETED`) |
| 7. หยุดทันทีเมื่อ error หรือ readiness ไม่ผ่าน | Manager ตรวจ readiness ก่อนทุก Batch; `partial` ที่มี `errorCode`, `failed`, `already_running`, thrown error → finish `failed` ทันที; readiness blocker → `READINESS_BLOCKED` ก่อนเรียก SyncService |
| 8. ป้องกัน Sync ซ้อน + รักษา advisory lock | `ManualSyncManager.active` กัน start ซ้อน (`ALREADY_RUNNING` / HTTP 409); `SyncService` ยังใช้ `pg_try_advisory_lock` / `pg_advisory_unlock` ต่อ Batch (test นับ lock acquire/release = จำนวน Batch) |
| 9. แสดงความคืบหน้า Batch x/100 + Posts ที่ดึงได้ | `ManualSyncPanel` แสดง `Batch {batchesCompleted}/{maxBatches}` + progress bar และ `Posts ที่ดึงได้ (Fetched)` = `job.fetchedCount`; ค่า `100` มาจาก `job.maxBatches` ของ Backend ไม่ hardcode |
| 10. ครบ 100 batches แต่ยังมี continuation → Paused + Resume ได้ | Manager finish `status: 'paused'`, `stopReason: 'BATCH_LIMIT_REACHED'`, `errorCode: null`; UI แสดงป้าย Paused + banner แนะนำกด Sync Now; ปุ่ม Sync Now ทำงานได้เมื่อไม่ได้ running; กดแล้วเริ่ม job ใหม่และ resume จาก Checkpoint เดิม |

**การรวม counters ระหว่าง Batch:** `applyResult` ยังสะสม `batchesCompleted`, `pagesFetched`, `fetchedCount`, `insertedCount`, `updatedCount`, `failedCount` จากทุก Batch ของ job เดิม (test ยืนยัน 100 Batch → `fetchedCount = 400`, `insertedCount = 300`, `updatedCount = 100`) และ `lastSyncLogId` / `lastBatchStatus` อัปเดตตาม Batch ล่าสุด

**Pause / Cancel:** ยังทำงานเหมือนเดิม — Pause รอให้ Batch ปัจจุบันจบแล้วหยุดเป็น `paused` (`PAUSE_REQUESTED`) โดยไม่ลบ Checkpoint; Cancel abort signal ของ Batch ที่กำลังทำงานแล้วจบเป็น `cancelled` (`CANCEL_REQUESTED`)

---

## 4. รายละเอียดเทสต์ (`tests/phase-5-11-sync-capacity.test.mjs`)

ใช้ Fake Graph Client / Fake Sync Service / Fake PostgreSQL client ในหน่วยความจำเท่านั้น — **ไม่มีการเชื่อมต่อ Meta API, PostgreSQL หรือ Firestore จริง**

1. **defaults & hard cap** — ตรวจ `MANUAL_SYNC_DEFAULTS.maxBatches === 100`, `batchDelayMs === 1500`, `MANUAL_SYNC_MAX_BATCHES_LIMIT === 100`, `SYNC_DEFAULTS.maxPages === 5`, `pageSize === 50`; job snapshot รายงาน `maxBatches: 100`, `maxPagesPerBatch: 5`, `batchDelayMs: 1500`; reject `101` และ `0`, accept `100`
2. **หยุดที่ 100 batches** — Fake service คืน `partial` ต่อเนื่อง: หยุดที่ `batchesCompleted = 100`, `status = paused`, `stopReason = BATCH_LIMIT_REACHED`, ผลลัพธ์ที่ 101 ไม่ถูกเรียก, delay 99 ครั้ง = 1,500 ms, counters รวมถูกต้อง
3. **หลาย Batch ด้วย Fake Graph Client** — 7 pages, `maxPages = 2` → 4 batches, `pagesFetched = 7`, counters ตรง, log statuses `['partial','partial','partial','success']`, advisory lock acquire/release = 4, delay 3 ครั้ง = 1,500 ms
4. **หยุดที่ 100 batches + Resume จาก Checkpoint** — Fake Graph 105 pages, `maxPages = 1`: job แรกหยุด `paused` ที่ 100 batches, `checkpoint.pageOrdinal = 101`, `continuation = ...after=cursor-100`, posts 100; กด Sync Now อีกครั้ง → 5 batches, `completed`, `insertedCount = 5`, posts 105, checkpoint ถูกลบ, fetch ครั้งที่ 101 ใช้ `cursor-100` (ไม่เริ่มจาก `null`), lock acquire/release = 105
5. **Pause / Cancel ที่ความจุ 100** — Pause หยุดหลัง Batch ปัจจุบัน (`paused`, `PAUSE_REQUESTED`, batch 1) แล้ว resume job ใหม่จบ `completed`; Cancel abort signal และจบ `cancelled` (`CANCEL_REQUESTED`)
6. **Error / Readiness** — readiness blocker ที่ Batch 2 หยุดก่อนเรียก SyncService (`failed`, `READINESS_BLOCKED`); `partial` ที่มี `errorCode` หยุดทันที (`failed`, `SYNC_PARTIAL_WITH_ERROR`) ไม่รอครบ 100
7. **UI static test** — `ManualSyncPanel.tsx` แสดง `Batch {batchesCompleted}/{maxBatches}`, `Posts ที่ดึงได้`, `BATCH_LIMIT_REACHED` + คำแนะนำ Sync Now Resume, ไม่มี hardcode `20`/`100`; `manualSyncManager.ts` มี `MANUAL_SYNC_MAX_BATCHES_LIMIT = 100` และไม่มี `maxBatches: 20`

---

## 5. ผลการทดสอบ

### 5.1 Targeted tests
```
node --import tsx --test tests/phase-5-11-sync-capacity.test.mjs \
  tests/phase-5-9-manual-sync.test.mjs \
  tests/phase-5-10-settings-cleanup.test.mjs \
  tests/phase-5-10-dashboard-audit.test.mjs
```
→ **39 tests: 39 pass, 0 fail** (Phase 5.11 ใหม่ 11 + Manual Sync 16 + Settings Cleanup 5 + Dashboard Audit 7)

### 5.2 Full Regression (ยกเว้น `phase-5-6-3-temp-postgres-smoke.test.mjs` ที่ห้ามรัน)
```
# tests 405
# pass 403
# fail 0
# cancelled 0
# skipped 2 (มีอยู่เดิม)
```
(ก่อนหน้า 394 tests → เพิ่ม Phase 5.11 อีก 11 เป็น 405 tests)

### 5.3 Typecheck / Lint / Build
| คำสั่ง | ผล |
|---|---|
| `npm run lint` (`tsc --noEmit`) | ✅ ผ่าน ไม่มี error |
| `npm run server:typecheck` | ✅ ผ่าน ไม่มี error |
| `npm run build` | ✅ ผ่าน — `dist/assets/index-CzdepqYA.js` 1,617.93 kB (gzip 480.56 kB), CSS 37.21 kB (gzip 7.46 kB); warning เดิมเรื่อง chunk > 500 kB และ Vite `__dirname` |

---

## 6. หมายเหตุการใช้งาน / ข้อควรระวัง

- **Checkpoint เดิม:** หลัง deploy ไม่ต้อง reset Checkpoint หรือทำ migration ใด ๆ — การกด Sync Now ครั้งถัดไปจะอ่าน Checkpoint เดิม (`pageOrdinal` ถัดไป) และทำงานต่อจาก Batch เดิมทันที
- **สถานะ Paused เมื่อครบ 100 Batch:** job snapshot จะเป็น `paused` / `BATCH_LIMIT_REACHED`; UI แสดง banner “ครบ 100 Batch แล้วแต่ยังมี continuation ... กด Sync Now เพื่อ Resume” และปุ่ม Sync Now ใช้งานได้ (ปุ่มจะ disabled เฉพาะขณะ `running` หรือกำลังส่งคำสั่ง)
- **Job snapshot ไม่คงอยู่ข้าม restart ของ Backend:** `lastJob` อยู่ใน memory ของ process ตามดีไซน์เดิม; Checkpoint และ Sync Log ยังคงอยู่ใน PostgreSQL/ไฟล์ตามเดิม
- **Sync Log ต่อ Batch:** `SyncService` ยังสร้าง/โอน running log ต่อ Batch ตามพฤติกรรมเดิม; counters ที่แสดงบนการ์ดเป็นยอดสะสมของ job ปัจจุบัน (เมื่อ Resume job ใหม่ counters ของ job ใหม่เริ่มจาก 0 แต่ยอดรวมระยะยาวดูได้จาก Sync Log / ฐานข้อมูล)
- **ไม่ได้เพิ่มความถี่ Meta API:** `maxPages` (5), `pageSize` (50), `batchDelayMs` (1,500 ms), retry และการตรวจ readiness ก่อนทุก Batch คงเดิมทุกค่า
- **Rollback:** หากต้องการกลับเป็น 20 batches สามารถแก้ `MANUAL_SYNC_DEFAULTS.maxBatches` กลับเป็น `20` ได้โดยไม่กระทบ Checkpoint (upper bound 100 คงอยู่)
