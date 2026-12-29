# Phase 5.8.3 — Full Historical Facebook Sync Readiness Audit

- **วันที่ตรวจ:** 2026-12-29
- **รูปแบบ:** READ-ONLY audit (ไม่มีการแก้ไขไฟล์หรือข้อมูลระหว่างการตรวจ)
- **ขอบเขต:** PostgreSQL, `SyncService`, `CheckpointStore`, Sync configuration, Sync Logs/Checkpoint ล่าสุด, Meta Graph API configuration readiness, ความต่อเนื่องของ Full Historical Sync และความเสี่ยงก่อนเริ่มจริง
- **ผลสรุป:** **NOT READY** สำหรับการเริ่ม Full Historical Facebook Sync แบบต่อเนื่องทันที

> สถานะภายในเครื่อง/local พร้อมสำหรับ **controlled continuation** จาก checkpoint ปัจจุบัน และ PostgreSQL ผ่านการตรวจสอบทั้งหมด แต่ยังไม่ควรเริ่ม Full Historical Sync แบบต่อเนื่องจนกว่าจะปรับค่า Sync configuration และตรวจสอบสิทธิ์/อายุของ Meta token ในขั้นตอนที่ได้รับอนุญาตแยกต่างหาก

---

## 1. ขอบเขตและข้อห้ามที่ปฏิบัติตาม

การตรวจครั้งนี้ดำเนินการแบบ read-only เท่านั้น:

- ไม่ได้เรียก Meta Graph API
- ไม่ได้เริ่ม Sync
- ไม่ได้แก้ไขฐานข้อมูล (ใช้เฉพาะ `SELECT` ภายใน `BEGIN TRANSACTION READ ONLY` แล้ว `ROLLBACK`)
- ไม่ได้ Seed หรือเขียนข้อมูล
- ไม่ได้เปิด Scheduler (`SYNC_SCHEDULER_ENABLED` มีผลเป็น `false`)
- ไม่ได้แก้ไขไฟล์ใด ๆ ระหว่างการตรวจ
- ไม่ได้อ่าน/แสดงข้อมูลจาก `server/.env` โดยตรง และไม่แสดง Token, Secret หรือค่า Credential ใด ๆ

การตรวจ configuration ใช้ loader ของโปรเจกต์ (`loadSyncConfig()`, `loadSchedulerConfig()`) และรายงานเฉพาะค่าที่ไม่เป็นความลับ

---

## 2. สิ่งที่ผ่านการตรวจสอบ

### 2.1 PostgreSQL และตาราง `posts`

ตรวจด้วย `runReadOnlyVerification()` ภายใน read-only transaction (`BEGIN TRANSACTION READ ONLY` → `SELECT` → `ROLLBACK`) และตรวจเพิ่มด้วย `SELECT` แบบ aggregate เท่านั้น

| รายการ | ผล |
|---|---|
| Database | `social_analytics` |
| Schema | `public` |
| PostgreSQL Server | `16.16 (Debian 16.16-1.pgdg13+1)` |
| Expected database/schema | ตรงกัน |
| Target Page | `472557406152242` → internal UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697` |
| Configured page matches | `true` |
| External Page ID matches | `true` |
| Internal UUID matches | `true` |
| Page active | `true` |
| Schema / columns | ผ่าน — ไม่มีตารางหรือคอลัมน์ที่ขาด |
| Constraints | ผ่าน — ไม่มี constraint ที่ขาด |
| Indexes | ผ่าน — ไม่มี index ที่ขาด |
| Triggers | ผ่าน — ไม่มี trigger ที่ไม่คาดหวัง |
| Privileges | ผ่านทั้งหมด (schema usage, page/posts/sync_logs select/insert/update, uuid function execute) |
| Categories | `10` รายการ |
| `posts` ทั้งหมด | `2` แถว |
| `posts` ของ target Page | `2` แถว |
| `facebook_post_id` ซ้ำใน target Page | `0` |
| ช่วง `created_time` ของ target Page | `2026-12-25T07:55:45.000Z` ถึง `2026-12-25T08:47:28.000Z` |
| `last_synced_at` | `2026-12-28T02:14:54.536Z` |
| `last_updated_at` | `2026-12-28T02:14:54.536Z` |
| Data integrity | duplicate `0`, orphan posts `0`, orphan analysis `0`, negative engagement `0`, invalid sync logs `0` |

### 2.2 `SyncService` และ `CheckpointStore`

- `SyncService` ใช้ PostgreSQL session advisory lock ต่อ Page (`pg_try_advisory_lock`) เพื่อป้องกันการรันซ้อนกัน
- รองรับการ resume จาก checkpoint เดิม:
  - อ่าน checkpoint ผ่าน `CheckpointStore`
  - ตรวจ ownership กับ Sync Log ล่าสุด
  - ถ้าเป็น `partial` จะสร้าง running log ใหม่และโอน checkpoint ownership แบบ atomic ก่อนดึงข้อมูลต่อ
- `CheckpointStore` validate โครงสร้าง, Page ID, Graph API version, run ID, page ordinal และ continuation URL
- `inspectCheckpointSnapshot()` ตรวจ checkpoint แบบไม่แก้ไขไฟล์ ไม่ quarantine/rename/delete
- Readiness evaluator สรุปเป็น `verified` / `resumable-local` และไม่มี blocker

### 2.3 Sync configuration ที่มีผลจริง

ตรวจผ่าน `loadSyncConfig()` โดยไม่แสดงค่า secret

| ค่า | ค่าที่มีผลจริง | ค่า default ในโค้ด | ขอบเขตที่อนุญาต |
|---|---:|---:|---|
| Target Page ID | `472557406152242` | — | ต้องตรงกับ `TARGET_FACEBOOK_PAGE_ID` |
| Graph API version | `v27.0` | — | — |
| `pageSize` | **`1`** | `50` | `1`–`100` |
| `maxPages` | **`1`** | `5` | `1`–`100` |
| `retryCount` | **`0`** | `2` | `0`–`5` |
| Checkpoint path | configured และ absolute | — | — |
| Meta Page token | ผ่าน validation เบื้องต้นของ loader | — | ไม่แสดงค่า |
| Scheduler enabled | `false` | `false` | ไม่ได้เปิด |

Scheduler defaults ที่โหลดได้: cron `0 2 * * *`, timezone `Asia/Bangkok`, run timeout `300000` ms, max consecutive failures `3`, shutdown grace `30000` ms — และ `enabled = false`

### 2.4 Sync Logs และ Checkpoint ล่าสุด

- Sync Logs ทั้งหมด: `3`
  - `running`: `0`
  - `partial`: `2`
  - `failed`: `1`
- Latest partial log: `e69bf6b4-c349-4ada-87a2-f2b47142e9e1`
  - `status = partial`
  - `fetched_count = 1`
  - `inserted_count = 1`
  - `updated_count = 0`
  - `failed_count = 0`
  - `started_at = 2026-12-28T02:14:53.425Z`
  - `completed_at = 2026-12-28T02:14:54.582Z`
- Checkpoint ปัจจุบัน:
  - `status = valid`
  - `formatVersion = 1` และตรงกับ format version ที่รองรับ
  - `schemaValid = true`
  - `pageMatches = true`
  - `graphApiVersionMatches = true`
  - `syncRunIdValid = true`
  - `pageOrdinalValid = true`
  - `continuationValid = true`
  - `credentialsAbsent = true`
  - `syncRunId = e69bf6b4-c349-4ada-87a2-f2b47142e9e1` (ตรงกับ latest partial log)
  - `graphApiVersion = v27.0`
  - `pageOrdinal = 3`
  - `updatedAt = 2026-12-28T02:14:54.566Z`
  - Continuation URL present และผ่าน validation (`continuationUrlLength = 1120`; ไม่บันทึกเนื้อหา URL)

สรุป: local state พร้อม resume จากตำแหน่ง page ordinal `3` ได้ในทางเทคนิค

### 2.5 Meta Graph API configuration

- `loadSyncConfig()` ผ่านเงื่อนไขทั้งหมดโดยไม่แสดงหรือบันทึก Token/Secret
- ไม่ได้เรียก Meta Graph API ตามข้อห้าม
- ไม่สามารถยืนยันจากภายนอกได้ว่า token ยังไม่หมดอายุ มี permission ครบ หรือ defensive limits ของ Meta จะอนุญาตให้เข้าถึงย้อนหลังได้แค่ไหน
- ค่า `externalValidation` จึงเป็น `not-checked` ตามการออกแบบ

### 2.6 ความต่อเนื่องของ Full Historical Sync

- `SyncService` รองรับ pagination ต่อเนื่องผ่าน continuation URL และเขียน checkpoint หลังแต่ละหน้า
- รองรับการหยุดเมื่อถึง `maxPages` แล้วจบด้วย `partial` พร้อมเก็บ checkpoint ไว้สำหรับรอบถัดไป
- รองรับการจบสมบูรณ์ (`success`) เมื่อ pagination หมดและไม่มี failure จากนั้นจะลบ checkpoint
- **ข้อจำกัดจากค่าปัจจุบัน:** `pageSize = 1`, `maxPages = 1`, `retryCount = 0` ทำให้หนึ่งรอบดึงได้สูงสุด 1 page และประมาณ 1 โพสต์ อีกทั้ง transient error เพียงครั้งเดียวทำให้ run fail ทันที ดังนั้นจึงยังไม่เหมาะสำหรับ Full Historical Sync แบบต่อเนื่อง

---

## 3. สิ่งที่ยังต้องแก้ไข / ความเสี่ยง

1. **ค่าปัจจุบันเป็นลักษณะ test/controlled batch มากเกินไปสำหรับ Full Historical Sync**
   - `pageSize = 1`
   - `maxPages = 1`
   - `retryCount = 0`
   - ผลคือหนึ่งครั้งดึงได้สูงสุด 1 page และประมาณ 1 โพสต์ต่อการรัน อีกทั้ง transient error เพียงครั้งเดียวจะทำให้ run fail ทันที

2. **`maxPages` จำกัดจำนวนหน้าต่อการเรียกใช้หนึ่งครั้ง**
   - แม้เพิ่ม `maxPages` แล้ว `SyncService` ยังคงหยุดเมื่อถึง limit และจบด้วย `partial` พร้อมเขียน checkpoint
   - Full Historical Sync ต้องรันหลายรอบต่อเนื่องจนกว่าจะได้ `status = success` / CLI exit code `0`

3. **Meta ยังไม่ผ่าน external validation**
   - ไม่ได้ตรวจ token expiry, permission, rate limit หรือขอบเขตข้อมูลย้อนหลังที่ Meta อนุญาต
   - จำเป็นต้องมีขั้นตอนตรวจสอบหรือ controlled run ที่ได้รับอนุญาตแยกต่างหาก

4. **Scheduler ถูกปิดอยู่**
   - เหมาะสมแล้วสำหรับการตรวจสอบนี้
   - หากเปิด scheduler ภายหลัง จะมีข้อจำกัดเพิ่มเติมเรื่องรอบเวลา, per-run timeout และ pause หลัง failures ต่อเนื่อง

5. **Database user ปัจจุบันคือ `admin`**
   - ผ่าน privilege check แต่มีสิทธิ์มากกว่าที่ Sync จำเป็น
   - ไม่ใช่ blocker สำหรับ Sync แต่ควรพิจารณา least-privilege role ในงาน hardening แยกต่างหาก

---

## 4. คำแนะนำสำหรับการทำ Full Historical Sync

1. **ปรับ configuration โดยผู้มีอำนาจอนุมัติก่อนเริ่มจริง** เช่น:
   - `META_SYNC_PAGE_SIZE`: `50` หรือ `100`
   - `META_SYNC_MAX_PAGES`: `5`–`100` ตามขนาด batch ที่ยอมรับได้
   - `META_SYNC_RETRY_COUNT`: `2`–`3`
   - คง checkpoint path เดิม และห้ามลบ/ย้าย checkpoint ปัจจุบัน

2. **รักษา checkpoint ปัจจุบันไว้**
   - Checkpoint page ordinal `3` ผูกกับ partial log ล่าสุดอยู่แล้ว
   - ไม่ควร quarantine, rename หรือลบไฟล์ checkpoint ด้วยมือ

3. **รันแบบ controlled batch ทีละรอบ**
   - ใช้ CLI เดิม: `npm run server:sync-postgres`
   - ตีความ exit code:
     - `0` = success / pagination จบ
     - `2` = partial / ยังมี continuation
     - `3` = already running
     - `1` = failed
   - ถ้าได้ `2` ให้ตรวจ checkpoint/log แล้วรันรอบถัดไปจนได้ `0`
   - ไม่ควรรันซ้อนกัน แม้ advisory lock จะป้องกันไว้แล้วก็ตาม

4. **ตรวจสอบ Meta permission/token expiry ในขั้นตอนที่ได้รับอนุญาต**
   - หลังได้รับอนุญาตให้ทดสอบ Meta แบบ read-only หรือเริ่ม controlled run
   - ห้ามพิมพ์หรือบันทึกค่า token ใน log

5. **ติดตาม Sync Logs และจำนวนโพสต์หลังแต่ละรอบ**
   - ดูเฉพาะ status/counts/error code ที่ sanitized
   - หยุดและตรวจสอบทันทีหากได้ `failed` หรือ checkpoint readiness ไม่ผ่าน

6. **ไม่ต้องเปิด Scheduler สำหรับ Full Historical Sync รอบนี้**
   - ควรเป็น operator-controlled batch จนกว่าจะยืนยันความเสถียรและขอบเขตข้อมูลได้

---

## 5. ไฟล์และบรรทัดที่เกี่ยวข้อง

| ไฟล์ | บรรทัด | เนื้อหา |
|---|---:|---|
| `server/src/db/verify-db.ts` | 34–56 | รายการตาราง/คอลัมน์ที่ต้องมี รวมถึง `posts` |
| `server/src/db/verify-db.ts` | 253–688 | Read-only verification, transaction, integrity checks, readiness output |
| `server/src/db/verify-db.ts` | 290, 488 | `BEGIN TRANSACTION READ ONLY` และ `ROLLBACK` |
| `server/src/sync/syncService.ts` | 113–160 | โหลด config, resolve Page, advisory lock |
| `server/src/sync/syncService.ts` | 159–216 | Checkpoint read/adoption/ownership transfer |
| `server/src/sync/syncService.ts` | 231–339 | Pagination loop, `maxPages`, checkpoint write |
| `server/src/sync/syncService.ts` | 341–381 | Final status, checkpoint delete/retain |
| `server/src/sync/syncService.ts` | 411–428 | Advisory unlock และ client release |
| `server/src/sync/syncService.ts` | 432–453 | `createDefaultSyncService()` |
| `server/src/sync/checkpointStore.ts` | 7–8 | รูปแบบ checkpoint และชื่อไฟล์ |
| `server/src/sync/checkpointStore.ts` | 77–109 | Validation ของ continuation URL |
| `server/src/sync/checkpointStore.ts` | 111–144 | Pure checkpoint validation |
| `server/src/sync/checkpointStore.ts` | 159–195 | Read และ quarantine behavior |
| `server/src/sync/checkpointStore.ts` | 197–238 | Atomic write และ delete |
| `server/src/sync/checkpointInspection.ts` | 144–199 | Non-mutating checkpoint inspection |
| `server/src/sync/syncConfig.ts` | 3–8 | Target Page ID และ default page/max/retry |
| `server/src/sync/syncConfig.ts` | 48–84 | Validation ของ Sync configuration และขอบเขตค่า |
| `server/src/sync/syncLogSnapshot.ts` | 12–21 | SELECT-only Sync Log snapshot queries |
| `server/src/sync/syncLogSnapshot.ts` | 74+ | `readSyncLogSnapshot()` |
| `server/src/sync/syncReadiness.ts` | 185–297 | Checkpoint validity และ readiness/blocker policy |
| `server/src/meta/graphClient.ts` | 7–17 | Fields, retry codes, backoff cap |
| `server/src/meta/graphClient.ts` | 113–158 | Retryable detection และ URL validation |
| `server/src/meta/graphClient.ts` | 239–306 | Meta request, retry และ backoff behavior |
| `server/src/sync/operatorCli.ts` | 27–32 | CLI exit codes `0/1/2/3` |
| `server/src/sync/operatorCli.ts` | 44–98 | Sanitized CLI output |
| `server/src/sync/runSync.ts` | 1–3 | CLI entrypoint |
| `server/src/sync/schedulerConfig.ts` | 3–10 | Scheduler default disabled |
| `server/src/sync/schedulerConfig.ts` | 107–141 | Scheduler env validation |
| `server/src/config/env.ts` | 6, 48–66 | Configuration loading/validation โดยไม่แสดง secret |

---

## 6. หลักฐานการตรวจ (สรุปคำสั่งที่ใช้)

- `npm run server:verify-db` — read-only verification ผ่านทุกหมวด
- Inline read-only script ผ่าน `tsx`:
  - `BEGIN TRANSACTION READ ONLY` → aggregate `SELECT` ใน `public.posts`, `public.sync_logs`, `public.facebook_pages` → `ROLLBACK`
  - เรียก `loadSyncConfig()` และ `inspectCheckpointSnapshot()` แล้วรายงานเฉพาะค่าที่ไม่เป็นความลับ
  - เรียก `loadSchedulerConfig()` เพื่อยืนยันว่า scheduler ถูกปิด

---

## 7. ยืนยันความปลอดภัยของการตรวจสอบครั้งนี้

- ตรวจแบบ **READ-ONLY** เท่านั้น
- ใช้เฉพาะ `SELECT` ภายใน read-only transaction และ `ROLLBACK`
- ไม่มีการเขียนฐานข้อมูล
- ไม่มีการเรียก Meta Graph API
- ไม่มีการเริ่ม Sync
- ไม่มีการเปิด Scheduler
- ไม่มีการ Seed
- ไม่ได้แก้ไขไฟล์ใด ๆ ระหว่างการตรวจ
- ไม่ได้แสดงค่า Token, Secret หรือข้อมูลจาก `server/.env`
