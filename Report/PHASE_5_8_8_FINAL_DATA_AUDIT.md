# Phase 5.8.8 — Final Data Audit หลัง Historical Facebook Sync

- **วันที่:** 2026-12-29
- **รูปแบบ:** Read-only data audit (BEGIN TRANSACTION READ ONLY → SELECT → ROLLBACK)
- **Target Page ID:** `472557406152242`
- **Overall Status:** **WARNING** — ข้อมูล `posts` ผ่านเกณฑ์คุณภาพและ integrity ทั้งหมด แต่ยังมีข้อจำกัดที่ต้องรายงาน (Sync ยังไม่จบสมบูรณ์, `post_analysis` ยังไม่มีข้อมูล, และมี Sync Log ที่ failed จากรอบก่อนหน้า)

> หมายเหตุ: WARNING นี้ไม่ได้เกิดจากข้อมูล `posts` เสียหายหรือผิด integrity — ทุกการตรวจสอบข้อมูลหลักผ่าน; เป็นการเตือนถึงความไม่สมบูรณ์ของขอบเขตงาน (Partial sync / ยังไม่มีข้อมูล analysis)

---

## 1. จำนวนโพสต์ทั้งหมด

| รายการ | จำนวน |
|---|---:|
| Posts ทั้งหมดในฐานข้อมูล | `12` |
| Posts ของ Facebook Page เป้าหมาย (`472557406152242`) | `12` |
| Posts ของ Page อื่น | `0` |
| ช่วง `created_time` | `2026-12-23T07:24:26.000Z` ถึง `2026-12-25T08:47:28.000Z` |
| `latest_synced_at` | `2026-12-29T04:00:36.614Z` |
| `latest_updated_at` | `2026-12-29T04:00:36.614Z` |

---

## 2. ผลการตรวจสอบแต่ละรายการ

| # | รายการตรวจสอบ | ผลลัพธ์ | รายละเอียด |
|---:|---|---|---|
| 1 | จำนวน Posts ของ target Page | **PASS** | `12` แถว; ไม่มีโพสต์นอก target Page |
| 2 | `facebook_post_id` ซ้ำ | **PASS** | duplicate groups = `0`, duplicate extra rows = `0` (ทั้ง target และทั้งตาราง) |
| 3 | ข้อมูลที่จำเป็น (`facebook_post_id`, `page_id`, `created_time`) | **PASS** | missing = `0` ทั้งสามคอลัมน์ (ทั้งตารางและ target) |
| 4 | ค่า engagement ไม่ติดลบ | **PASS** | negative `like_count=0`, `comment_count=0`, `share_count=0`; `null` like/comment = `0`; `share_count` เป็น `NULL` 6 แถว (เป็นไปตาม contract) |
| 5 | `permalink_url` และ `media_url` | **PASS** | missing/empty = `0`; เป็น `https://` ครบ `12/12` ทั้งสองคอลัมน์; non-http = `0` |
| 6 | ความสัมพันธ์ `posts` ↔ `facebook_pages` | **PASS** | target Page found = `true`, `is_active=true`; orphan posts = `0`; posts under other pages = `0` |
| 7 | `post_analysis` ไม่ได้รับผลกระทบ | **PASS / หมายเหตุ** | total rows = `0`, missing post_id = `0`, orphan analysis = `0`; ไม่มีการเขียน/แก้ไขจาก Phase นี้; ไม่มี baseline เดิมให้เทียบการเปลี่ยนแปลง |
| 8 | Sync Logs ทั้งหมด | **PASS (มีข้อสังเกต)** | total `5`; running `0`; partial `4`; failed `1`; success `0` |
| 9 | Checkpoint ถูกต้องและตรงกับ Sync Log ล่าสุด | **PASS** | `status=valid`, `pageOrdinal=13`, `syncRunId` ตรงกับ latest partial log, `matchesLatestPartial=true`, continuation present, credentials absent |
| 10 | ไม่มี Sync ที่กำลังทำงานค้างอยู่ | **PASS** | Sync Logs `running = 0` |
| 11 | Scheduler | **PASS** | `enabled = false` (ไม่ได้เปิดใช้งาน) |
| 12 | `npm run server:verify-db` | **PASS** | overall `verified`; duplicate=0, orphanPosts=0, orphanPostAnalysis=0, negativePostEngagement=0, invalidSyncLogs=0; readiness `verified / resumable-local`, blockers `[]` |

### รายละเอียด Sync Logs ทั้งหมด

| id | status | fetched | inserted | updated | failed | started_at | completed_at | has_error_message |
|---|---|---:|---:|---:|---:|---|---|---|
| `80989879-5e7e-4b3b-911e-f1062319e45b` | `partial` | 5 | 5 | 0 | 0 | `2026-12-29T04:00:34.244Z` | `2026-12-29T04:00:36.631Z` | false |
| `89a97bcd-e2e4-4686-88f8-dadc5f2791ec` | `partial` | 5 | 5 | 0 | 0 | `2026-12-29T03:57:20.557Z` | `2026-12-29T03:57:24.554Z` | false |
| `e69bf6b4-c349-4ada-87a2-f2b47142e9e1` | `partial` | 1 | 1 | 0 | 0 | `2026-12-28T02:14:53.425Z` | `2026-12-28T02:14:54.582Z` | false |
| `1d7d5240-8147-4ddb-87a1-005250186dd3` | `partial` | 1 | 1 | 0 | 0 | `2026-12-28T01:58:49.125Z` | `2026-12-28T01:58:50.252Z` | false |
| `f672ca02-4d8a-4fc2-a58a-d6ebdd80bdcb` | `failed` | 0 | 0 | 0 | 0 | `2026-12-25T08:40:15.938Z` | `2026-12-25T08:40:16.242Z` | true |

### รายละเอียด Checkpoint

- `status = valid`, `reasonCode = null`
- `formatVersion = 1`
- `pageOrdinal = 13`
- `updatedAt = 2026-12-29T04:00:36.623Z`
- `syncRunId = 80989879-5e7e-4b3b-911e-f1062319e45b` (ตรงกับ Sync Log ล่าสุด)
- `pageMatches = true`, `graphApiVersionMatches = true`, `continuationValid = true`, `credentialsAbsent = true`
- `matchesLatestPartial = true`, continuation URL present (ไม่บันทึกเนื้อหา URL)
- SHA-256: `e3ea2a67c5883e3a8b1a9f8659ce90b4a7327600baa7fe2d47174659a6a08984`

### Configuration / Scheduler ที่ตรวจพบ (ไม่แสดง secret)

- `pageSize = 50`, `maxPages = 5`, `retryCount = 2`
- Graph API `v27.0`, Page ID ตรงกับ target
- Scheduler `enabled = false` (cron `0 2 * * *`, timezone `Asia/Bangkok`)
- Token/Secret: ไม่ได้อ่านหรือแสดงค่า

---

## 3. ปัญหาหรือข้อจำกัดที่พบ

1. **Historical Sync ยังไม่สมบูรณ์ (Partial):**
   - Sync ล่าสุดเป็น `partial` และ Checkpoint ยังมี continuation (`pageOrdinal = 13`)
   - ยังไม่ได้ดึงข้อมูลทั้งหมดที่ Meta อนุญาต — ต้องรอการอนุมัติเพื่อ Sync รอบถัดไป
2. **`post_analysis` ยังไม่มีข้อมูล (`0` แถว):**
   - ไม่พบ orphan หรือข้อมูลเสียหาย และ Phase นี้ไม่ได้แตะตาราง
   - แต่ยังไม่มีผลการวิเคราะห์ให้ตรวจสอบ และไม่สามารถยืนยันการเปลี่ยนแปลงเทียบ baseline ได้
3. **`share_count` เป็น `NULL` จำนวน 6 แถว:**
   - เป็นไปตาม ingestion contract เดิม (NULL ได้เมื่อ Meta ไม่ส่ง usable count) และไม่ถือเป็น error
   - ไม่มีค่าติดลบในทุกคอลัมน์ engagement
4. **มี Sync Log ที่ `failed` 1 รายการจาก `2026-12-25`:**
   - เป็นประวัติก่อนรอบที่ 1 และ 2 ของ Phase 5.8.6/5.8.7; มี `error_message` แต่ไม่ได้แสดงเนื้อหาในรายงานนี้
   - ไม่มี Sync ที่กำลังทำงาน (`running = 0`) ในปัจจุบัน
5. **Token expiry/data-access:** ข้อมูลจาก Access Token Debugger ก่อนหน้าแสดง Token Expiry `Never` และ Data Access Expiration ประมาณ 3 เดือน — ควรติดตามก่อนหมดอายุ
6. **ขอบเขต READ-ONLY:** การตรวจนี้ไม่เรียก Meta API และไม่แก้ไขข้อมูลใด ๆ จึงไม่ยืนยันสถานะฝั่ง Meta ล่าสุดหรือผลของ analysis pipeline

---

## 4. ข้อเสนอแนะสำหรับขั้นตอนถัดไป

1. **รอการอนุมัติก่อนเริ่ม Sync รอบที่ 3:**
   - ใช้ Checkpoint เดิม (`pageOrdinal = 13`) ต่อ ไม่ต้องลบ/แก้ไขเอง
   - รัน `npm run server:sync-postgres` เพียงรอบละ 1 ครั้ง และตรวจ post-check ทุกครั้ง
2. **ติดตาม Sync ต่อไปจนกว่าจะได้ `status = success` / exit code `0`:**
   - ถ้ายังได้ `partial` (exit code `2`) ให้หยุดและขออนุมัติรอบถัดไป
3. **เมื่อ Post sync ครบแล้ว จึงค่อยดำเนินการ analysis pipeline แยกต่างหาก** เพื่อสร้าง `post_analysis` และตรวจคุณภาพข้อมูล analysis ต่อไป
4. **รักษา Scheduler ให้ disabled** จนกว่าจะยืนยันเสถียรภาพและความครบถ้วนของ Full Historical Sync
5. **ติดตาม Token Data Access Expiration** ล่วงหน้าก่อนหมดอายุ
6. **ไม่ควรแก้ไขปัญหาเองก่อนได้รับอนุมัติ** — หากพบ blocker หรือข้อมูลผิดปกติ ให้หยุดและรายงานก่อน

---

## 5. การยืนยันความปลอดภัยและข้อห้าม

- ทำงานแบบ **READ-ONLY** เท่านั้น: `BEGIN TRANSACTION READ ONLY` → `SELECT` → `ROLLBACK`
- ไม่ได้เรียก Meta API และไม่ได้รัน Sync เพิ่ม
- ไม่มี `INSERT`, `UPDATE`, `DELETE` หรือการแก้ไขข้อมูลใน PostgreSQL
- ไม่ได้แก้ไข Schema, Code หรือ Configuration
- ไม่ได้แตะต้อง/แก้ไข `post_analysis` (อ่านเฉพาะ aggregate count เพื่อตรวจ integrity)
- ไม่ได้เปิดใช้งาน Scheduler (`enabled = false`)
- ไม่ได้อ่านหรือแสดง Token และ Secret จาก `.env`
- ไม่ได้แก้ไขปัญหาเอง — รายงานผลและข้อเสนอแนะเท่านั้น
