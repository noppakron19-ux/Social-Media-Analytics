# Phase 5.8.9 — Historical Facebook Sync Continuation (Round 3)

- **วันที่:** 2026-12-29
- **รูปแบบ:** Controlled live sync 1 รอบ (resume จาก checkpoint เดิม) + read-only post-check
- **Target Page ID:** `472557406152242`
- **Graph API version:** `v27.0`
- **Configuration:** `pageSize=50`, `maxPages=5`, `retryCount=2`
- **CLI ที่ใช้:** `npm run server:sync-postgres` (เรียกเพียง 1 ครั้ง)
- **ผลลัพธ์ Sync:** **PARTIAL** (CLI exit code `2`)

---

## 1. Pre-check Results

ตรวจก่อนเริ่ม Sync แบบ read-only ทั้งหมด:

| รายการ | ผล |
|---|---|
| PostgreSQL | `READ_ONLY_TX_OK` (read-only transaction) |
| Target Page | `472557406152242` → internal UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697`; found = `true`, active = `true`, external Page ID ตรง |
| Sync config ที่โหลดจริง | `pageSize=50`, `maxPages=5`, `retryCount=2` ตรงตามที่กำหนด |
| Page ID / Graph API | Page ID ตรง target; Graph API `v27.0` |
| Token present / format ผ่าน loader | `true` (ไม่ได้แสดงค่า) |
| Checkpoint path | configured และเป็น absolute path (ไม่ได้แสดง path) |
| Scheduler | `enabled = false` (cron `0 2 * * *`, `Asia/Bangkok`) |
| Sync Logs ก่อนเริ่ม | total `5`, running `0`, partial `4`, failed `1`, success `0` |
| Checkpoint ก่อนเริ่ม | `status = valid`, `formatVersion=1`, `pageOrdinal=13`, `syncRunId = 80989879-5e7e-4b3b-911e-f1062319e45b`, `matchesLatestPartial = true`, continuation present |
| Checkpoint hash ก่อนเริ่ม | `e3ea2a67c5883e3a8b1a9f8659ce90b4a7327600baa7fe2d47174659a6a08984` |
| Readiness ก่อนเริ่ม | `status = verified`, `state = resumable-local`, `blockers = []` |
| Posts ก่อนเริ่ม | total `12`, target `12`, duplicate `0` |
| Checkpoint pageOrdinal = 13 | ผ่าน (ตรงตามที่คาดหวังสำหรับ Round 3) |
| `post_analysis` ก่อนเริ่ม | rows `0`, snapshot hash `d41d8cd98f00b204e9800998ecf8427e` |

**Pre-check ยืนยันผล:** `PASS` → ดำเนินการ Sync ต่อได้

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
| id | `6eafc0a1-8251-4029-96af-3f3c754867d4` |
| status | `partial` |
| fetched_count | `5` |
| inserted_count | `5` |
| updated_count | `0` |
| failed_count | `0` |
| started_at | `2026-12-29T04:06:57.374Z` |
| completed_at | `2026-12-29T04:06:59.934Z` |

---

## 3. Post-Sync Read-only Checks

| รายการ | ก่อน Sync | หลัง Sync |
|---|---:|---:|
| Posts ทั้งหมด | `12` | `17` |
| Posts ของ target Page | `12` | `17` |
| Duplicate `facebook_post_id` (target) | `0` | `0` |
| Duplicate `facebook_post_id` (ทั้งหมด) | `0` | `0` |
| Sync Logs total | `5` | `6` |
| Sync Logs running | `0` | `0` |
| Sync Logs partial | `4` | `5` |
| Sync Logs failed | `1` | `1` |
| Sync Logs success | `0` | `0` |
| `post_analysis` rows | `0` | `0` |
| `post_analysis` snapshot hash | `d41d8cd98f00b204e9800998ecf8427e` | `d41d8cd98f00b204e9800998ecf8427e` (ไม่เปลี่ยนแปลง) |

### Data integrity (`npm run server:verify-db` หลัง Sync)

- Overall status: `verified`
- Database, target Page, schema, constraints, indexes, triggers, privileges: `verified` ทั้งหมด
- `duplicateFacebookPostIds = 0`
- `orphanPosts = 0`
- `orphanPostAnalysis = 0`
- `negativePostEngagement = 0`
- `invalidSyncLogs = 0`
- Missing required fields: `facebook_post_id = 0`, `page_id = 0`, `created_time = 0`
- Negative engagement: `like_count = 0`, `comment_count = 0`, `share_count = 0`
- Categories: `10`
- ช่วง `created_time` ของ posts ปัจจุบัน: `2026-12-23T06:50:23.000Z` ถึง `2026-12-25T08:47:28.000Z`
- `last_synced_at`: `2026-12-29T04:06:59.918Z`

### Checkpoint หลัง Sync

- `status = valid`, `reasonCode = null`
- `formatVersion = 1`
- `pageOrdinal = 18` (เดิม `13`; เพิ่มขึ้น 5 ตามจำนวน pages ที่ดึง)
- `updatedAt = 2026-12-29T04:06:59.926Z`
- `syncRunId = 6eafc0a1-8251-4029-96af-3f3c754867d4` (ตรงกับ Sync Log ล่าสุด)
- `continuationUrlPresent = true` (ผ่าน validation, ไม่บันทึกเนื้อหา URL)
- Checkpoint ถูกอัปเดตโดย `SyncService`/`CheckpointStore` ตามกลไกเดิมเท่านั้น — ไม่มีการลบ ย้าย หรือแก้ไขด้วยมือ
- SHA-256 หลัง Sync: `84ecbf2cf7d5cc02851ce1bac7fe71d5bfd2547b5005a3f42796ea5decbaabf4`

### Readiness หลัง Sync

- `status = verified`
- `state = resumable-local`
- `runningLogs = 0`, `partialLogs = 5`, `failedLogs = 1`
- `latestPartialLogId = 6eafc0a1-8251-4029-96af-3f3c754867d4`
- `checkpoint.matchesLatestPartial = true`
- `blockers = []`

### Scheduler

- ตรวจหลัง Sync: `enabled = false` (ไม่ได้เปิดใช้งาน)

---

## 4. สรุปและคำแนะนำ

1. **ผลการทดลอง:** `PARTIAL` — ไม่ใช่ failure; เป็นพฤติกรรมตาม design เพราะดึงครบ `maxPages = 5` แล้วยังมี continuation จึงหยุดพร้อมเก็บ checkpoint
2. **ข้อมูลที่บันทึกจริง:** เพิ่ม `5` โพสต์ใหม่ (`12 → 17`) ด้วย Upsert/Mapping เดิม; ไม่มี `updated`, `failed`, หรือ duplicate
3. **Checkpoint พร้อมสำหรับรอบถัดไป:** `valid`, `pageOrdinal = 18`, matches latest partial log และ readiness evaluator ให้ `verified / resumable-local` โดยไม่มี blocker
4. **`post_analysis` ไม่ถูกแก้ไข:** ยังมี `0` rows และ snapshot hash ก่อน/หลังตรงกัน (`d41d8cd98f00b204e9800998ecf8427e`)
5. **ต้องทำ Round 4 ต่อ:** Historical Sync **ยังไม่จบ** เนื่องจากได้ `status = partial`, `success = 0`, และ Checkpoint ยังมี continuation อยู่ — ต้องรอการอนุมัติแยกต่างหากก่อนเริ่ม Round 4 (ห้ามเริ่มอัตโนมัติ)
6. **ข้อสังเกต:** ยังไม่มีโพสต์เดิมถูก update ในรอบนี้ (`updatedCount = 0`); ควรติดตาม Data Access Expiration ของ Token (~3 เดือนจากการตรวจก่อนหน้า)

---

## 5. การยืนยันข้อห้าม

- เรียก `npm run server:sync-postgres` เพียง 1 ครั้งเท่านั้น
- ใช้ Checkpoint เดิมเพื่อ Resume ผ่าน `SyncService` และ `CheckpointStore` เดิม
- ไม่เริ่ม Round 4 หรือ Sync รอบถัดไปอัตโนมัติ
- ไม่ได้เปิด Scheduler (`enabled = false` ทั้งก่อนและหลัง)
- ไม่ได้ลบ/ย้าย/แก้ไข Checkpoint ด้วยมือ (SyncService อัปเดตเองตามกลไกปกติ)
- ไม่มี `DELETE`/`REINSERT` โพสต์เดิม, ไม่แตะ `post_analysis`, ไม่ Seed, ไม่แก้ Database Schema
- ไม่แสดง Token, Secret, Authorization Header หรือ URL ที่มี Credential ในรายงานหรือ console
- หลังจบ 1 รอบ หยุดทันทีและรอการอนุญาตก่อน Round 4
