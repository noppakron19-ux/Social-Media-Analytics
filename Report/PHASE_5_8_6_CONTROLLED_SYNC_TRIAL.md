# Phase 5.8.6 — Controlled Facebook Sync Trial

- **วันที่:** 2026-12-29
- **รูปแบบ:** Controlled live sync 1 รอบ + read-only post-check
- **Target Page ID:** `472557406152242`
- **Graph API version:** `v27.0`
- **Configuration:** `pageSize=50`, `maxPages=5`, `retryCount=2`
- **CLI ที่ใช้:** `npm run server:sync-postgres` (เรียกเพียง 1 ครั้ง)
- **ผลลัพธ์ Sync:** **PARTIAL** (CLI exit code `2`)

---

## 1. Precondition Results

ตรวจก่อนเริ่ม Sync แบบ read-only ทั้งหมด:

| รายการ | ผล |
|---|---|
| PostgreSQL | `READ_ONLY_TX_OK`; `server:verify-db` = `verified` |
| Database / Schema | `social_analytics` / `public`; PostgreSQL `16.16` |
| Target Page | `472557406152242` → internal UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697`; found = `true`, active = `true`, external Page ID ตรง |
| Sync config ที่โหลดจริง | `pageSize=50`, `maxPages=5`, `retryCount=2` ตรงตามที่อนุมัติ |
| Page ID / Graph API | Page ID ตรง target; Graph API `v27.0` |
| Token present / format ผ่าน loader | `true` (ไม่ได้แสดงค่า) |
| Checkpoint path | configured และเป็น absolute path (ไม่ได้แสดง path) |
| Scheduler | `enabled = false` (cron `0 2 * * *`, `Asia/Bangkok`) |
| Sync Logs ก่อนเริ่ม | total `3`, running `0`, partial `2`, failed `1`, success `0` |
| Readiness ก่อนเริ่ม | `status = verified`, `state = resumable-local`, `blockers = []` |
| Checkpoint ก่อนเริ่ม | `status = valid`, `formatVersion=1`, `pageOrdinal=3`, `syncRunId = e69bf6b4-c349-4ada-87a2-f2b47142e9e1`, `matchesLatestPartial = true`, continuation present |
| Checkpoint hash ก่อนเริ่ม | `dd28b168a58b1c143a3cda1494e65426f7157ffacd7e9088c5e8f36632439889` |
| Posts ก่อนเริ่ม | total `2`, target `2`, duplicate `0` |
| Meta Token evidence | ใช้หลักฐานจาก Meta Access Token Debugger ที่ผู้ใช้ตรวจสอบเอง: Token Valid `true`, Page ID ตรง, Expiry `Never`, Data Access Expiration ~3 เดือน, Permissions: `read_insights`, `pages_show_list`, `pages_read_engagement`, `pages_read_user_content`, `public_profile` |

**Precondition ยืนยันผล:** `PASS` → ดำเนินการ Sync ได้

---

## 2. Sync Result

### CLI output (sanitized ตามที่ CLI เดิมส่งออก)

```json
{"status":"partial","pagesFetched":5,"fetchedCount":5,"insertedCount":5,"updatedCount":0,"failedCount":0}
```

- **CLI exit code:** `2` (partial)
- **Pages fetched:** `5` (ถึง `maxPages = 5` ตาม configuration จึงหยุดและเก็บ checkpoint ไว้)
- **Fetched:** `5`
- **Inserted:** `5`
- **Updated:** `0`
- **Failed:** `0`
- **Error code:** ไม่มี

### Sync Log ล่าสุด

| Field | Value |
|---|---|
| id | `89a97bcd-e2e4-4686-88f8-dadc5f2791ec` |
| status | `partial` |
| fetched_count | `5` |
| inserted_count | `5` |
| updated_count | `0` |
| failed_count | `0` |
| started_at | `2026-12-29T03:57:20.557Z` |
| completed_at | `2026-12-29T03:57:24.554Z` |

---

## 3. Post-Sync Read-only Checks

| รายการ | ก่อน Sync | หลัง Sync |
|---|---:|---:|
| Posts ทั้งหมด | `2` | `7` |
| Posts ของ target Page | `2` | `7` |
| Duplicate `facebook_post_id` (target) | `0` | `0` |
| Duplicate `facebook_post_id` (ทั้งหมด) | `0` | `0` |
| Sync Logs total | `3` | `4` |
| Sync Logs running | `0` | `0` |
| Sync Logs partial | `2` | `3` |
| Sync Logs failed | `1` | `1` |
| Sync Logs success | `0` | `0` |

### Data integrity (`npm run server:verify-db` หลัง Sync)

- Overall status: `verified`
- Database, target Page, schema, constraints, indexes, triggers, privileges: `verified` ทั้งหมด
- `duplicateFacebookPostIds = 0`
- `orphanPosts = 0`
- `orphanPostAnalysis = 0`
- `negativePostEngagement = 0`
- `invalidSyncLogs = 0`
- Categories: `10`
- ช่วง `created_time` ของ posts ปัจจุบัน: `2026-12-24T07:39:27.000Z` ถึง `2026-12-25T08:47:28.000Z`
- `last_synced_at`: `2026-12-29T03:57:24.540Z`

### Checkpoint หลัง Sync

- `status = valid`, `reasonCode = null`
- `formatVersion = 1`
- `pageOrdinal = 8` (เดิม `3`; เพิ่มขึ้น 5 ตามจำนวน pages ที่ดึง)
- `updatedAt = 2026-12-29T03:57:24.546Z`
- `syncRunId = 89a97bcd-e2e4-4686-88f8-dadc5f2791ec` (ตรงกับ Sync Log ล่าสุด)
- `continuationUrlPresent = true` (ผ่าน validation, ไม่บันทึกเนื้อหา URL)
- Checkpoint ถูกอัปเดตโดย `SyncService`/`CheckpointStore` ตามกลไกเดิมเท่านั้น — ไม่มีการลบ ย้าย หรือแก้ไขด้วยมือ
- SHA-256 หลัง Sync: `70e2d981ef526fefa78c787d9556bf07da59702c81e7ec77aca828801c563fdf`

### Readiness หลัง Sync

- `status = verified`
- `state = resumable-local`
- `runningLogs = 0`, `partialLogs = 3`, `failedLogs = 1`
- `latestPartialLogId = 89a97bcd-e2e4-4686-88f8-dadc5f2791ec`
- `checkpoint.matchesLatestPartial = true`
- `blockers = []`

### Scheduler

- ตรวจหลัง Sync: `enabled = false` (ไม่ได้เปิดใช้งาน)

---

## 4. สรุปและข้อควรระวัง

1. **ผลการทดลอง:** `PARTIAL` — ไม่ใช่ failure; เป็นพฤติกรรมตาม design เพราะดึงครบ `maxPages = 5` แล้วยังมี continuation จึงหยุดพร้อมเก็บ checkpoint
2. **ข้อมูลที่บันทึกจริง:** เพิ่ม `5` โพสต์ใหม่ (`2 → 7`) ด้วย `INSERT`/Upsert ตาม Mapping เดิม; ไม่มี `updated`, `failed`, หรือ duplicate
3. **Checkpoint พร้อมสำหรับรอบถัดไป:** `valid`, `pageOrdinal = 8`, matches latest partial log และ readiness evaluator ให้ `verified / resumable-local` โดยไม่มี blocker
4. **ยังไม่จบ Full Historical Sync:** เนื่องจากได้ `status = partial` และยังมี continuation อยู่ ต้องรอการอนุมัติแยกต่างหากก่อนเริ่มรอบที่สอง — **ไม่ได้เริ่มรอบที่สองใน Phase นี้**
5. **ความเสี่ยง/ข้อสังเกต:**
   - Meta permission/expiry ใน Phase นี้ใช้หลักฐานจาก Access Token Debugger ที่ผู้ใช้ตรวจสอบเอง (ไม่ได้เรียก Meta ระหว่าง Phase นี้)
   - Token มี Data Access Expiration ประมาณ 3 เดือน ควรติดตามและเตรียม renew ก่อนหมดอายุ
   - `failed_count = 0`, `updated_count = 0`; ยังไม่มีข้อมูลพอจะยืนยันพฤติกรรม upsert ของโพสต์เดิมในรอบนี้ (รอบนี้มีแต่โพสต์ใหม่)
   - ไม่มีการแก้ Database schema, ไม่มี Seed, ไม่ลบ/เขียนทับ `post_analysis` และไม่ได้เปิด Scheduler

---

## 5. การยืนยันข้อห้าม

- เรียก `npm run server:sync-postgres` เพียง 1 ครั้งเท่านั้น
- ใช้ `SyncService` และ `CheckpointStore` เดิม ไม่มีระบบ Sync ใหม่
- ไม่เรียก Sync ซ้ำอัตโนมัติ
- ไม่ได้เปิด Scheduler (`enabled = false` ทั้งก่อนและหลัง)
- ไม่ได้ลบ/ย้าย/แก้ไข Checkpoint ด้วยมือ (SyncService อัปเดตเองตามกลไกปกติ)
- ไม่มี `DELETE`/`REINSERT` โพสต์เดิม, ไม่แตะ `post_analysis`, ไม่ Seed, ไม่แก้ Database Schema
- ไม่แสดง Token, Secret, Authorization Header หรือ URL ที่มี Credential ในรายงานหรือ console
- หลังจบ 1 รอบ หยุดทันที ไม่เริ่มรอบที่สอง
