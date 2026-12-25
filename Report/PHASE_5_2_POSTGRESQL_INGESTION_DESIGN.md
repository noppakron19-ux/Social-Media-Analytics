# Phase 5.2 — PostgreSQL Ingestion Design & Data Contract

**ประเภทงาน:** Static Inspection and Design only  
**วันที่:** 2026-12-18  
**สถานะ:** ยังไม่เริ่ม implementation; หยุดตาม Stop Condition

## 1. Existing Architecture
ฟ
### Meta / Legacy Sync

`scripts/sync-facebook.js` โหลด env จาก `scripts/.env`, ตรวจ Page ID/token/version/page size, สร้าง request ไป `/{version}/{pageId}/published_posts`, ส่ง Page token ด้วย Bearer header, เดิน `paging.next`, map response แล้วเก็บ posts ทั้งหมดใน memory ก่อนเรียก `upsertPosts()` ไป Firestore `posts/{postId}`

Script นี้ใช้ `getAdminFirestore()` จาก `scripts/firebase-admin.js`; ไม่มี import `pg`, PostgreSQL pool หรือ server module การ upsert ทำ `getAll()` แบ่งชุดและ `batch.set(..., { merge: true })` ทุก post ที่ดึงได้ รวมถึงรันซ้ำที่ข้อมูลไม่เปลี่ยน ตาม Phase 5.1 ไม่มีการเขียน `facebook_pages`, stats หรือ sync logs ใน Firestore

### PostgreSQL / Read API

- `server/src/db/pool.ts` เป็น PostgreSQL pool ที่มีอยู่แล้วและถูกใช้โดย Express read routes
- `server/src/config/env.ts` อ่าน connection configuration และ `TRACKED_FACEBOOK_PAGE_ID`; ยังไม่มี Meta token/version หรือ Sync limits ใน config
- `server/src/app.ts` mount `GET /api/v1/health`, `/categories`, `/posts`, `/dashboard`, `/topics`, `/reports`; ไม่มี POST Sync route
- `server/src/routes/posts.routes.ts` resolve Page ด้วย `facebook_pages.external_page_id`, อ่าน `facebook_pages.id` ซึ่งเป็น UUID ภายใน แล้วใช้ UUID กรอง `posts.page_id`
- Phase 3.2.2 metadata report ยืนยัน `posts.facebook_post_id` unique, `posts.page_id` FK ไป `facebook_pages.id`, timestamp และ nullable fields; Phase 3.2.5 รายงาน field `posts.synced_at` เพิ่มเติม
- รายงาน Phase 3.2.2 และ 3.2.5 ไม่ตรงกันเรื่องรายการ timestamp ที่ระบุ; ยังไม่มี database-audit CSV/SQL schema ใน Workspace รอบนี้เพื่อ reconcile

### PostgreSQL Schema หลักฐานที่พบ

| ตาราง | หลักฐานที่มี | ข้อจำกัดของหลักฐาน |
|---|---|---|
| `facebook_pages` | `id uuid`, `external_page_id` unique, `name`, `is_active`; Phase 3.2.5 เคย resolve target Page เป็น active | สถานะปัจจุบันไม่ได้ query ซ้ำ |
| `posts` | `id uuid`, `page_id uuid FK`, `facebook_post_id varchar NOT NULL UNIQUE`, `message text NULL`, `created_time timestamptz NOT NULL`, `post_type varchar NULL`, `permalink_url text NULL`, `media_url text NULL`, engagement counts integer nullable, `updated_at timestamptz NOT NULL` | Phase 3.2.5 ระบุ `synced_at`; Phase 3.2.2 ไม่ระบุ field นี้; `created_at` ไม่พบใน schema facts ที่มีอยู่ |
| `post_analysis` | `post_id` unique/FK, `category_id` nullable/FK, `summary`, `keywords jsonb`, `analysis_status` constrained to `pending/completed/failed` | ไม่ควรถูกแตะโดย ingest; ไม่มี post rows ในการตรวจเดิม |
| `sync_logs` | ชื่อตารางอยู่ในรายการ schema ของโปรเจกต์ | ไม่พบ metadata columns, type, nullability, default, key, check constraint หรือ writer ใน Workspace; ทุก field contract ยัง UNVERIFIED |

แหล่งข้อมูล: `PHASE_3_2_2_POSTS_API.md`, `PHASE_3_2_5_REPORTS_API.md`, `server/src/routes/posts.routes.ts`, `server/src/config/env.ts` และ `src/types/firestore.ts` ไม่ได้เปิด PostgreSQL ในรอบนี้

## 2. Proposed Ingestion Flow

| ขั้น | การทำงานที่เสนอ | Module/ไฟล์ใน Implementation Phase |
|---|---|---|
| 1. Validate config | ตรวจ target Page ID ให้ตรง tracked ID, token presence, Graph version, page size, max pages และ checkpoint path; ห้าม log ค่า secret | `server/src/config/env.ts` หรือ config module แยก `server/src/sync/syncConfig.ts` |
| 2. Resolve Page | ใช้ `pool` ทำ parameterized SELECT จาก `facebook_pages` ด้วย `external_page_id`; ต้องพบและ active; เก็บ `id` UUID ภายใน | `server/src/sync/pageRepository.ts` |
| 3. Fetch | ใช้ Graph API logic จาก legacy script ที่ย้าย/แยกอย่างระมัดระวัง; ไม่ import `firebase-admin` หรือ Firestore | `server/src/meta/graphClient.ts` |
| 4. Validate/normalize | ตรวจ required ID/time, page scope, numeric ranges, nullable fields, attachment/media และชนิดโพสต์ | `server/src/sync/postMapper.ts` |
| 5. Map | แปลง external Page ID เป็น internal `page_id` UUID; ให้ fields ตรง schema ที่ยืนยันแล้ว | `server/src/sync/postMapper.ts` |
| 6. Upsert | Upsert ชุดเล็กใน transaction; คง `post_analysis` แยก; no-op เมื่อ mutable values เท่ากัน | `server/src/sync/postRepository.ts` |
| 7. Checkpoint | บันทึก cursor ที่ไม่มี token หลัง commit; URL ที่นำกลับมาใช้ต้องผ่าน validation ซ้ำ | `server/src/sync/checkpointStore.ts` หรือ durable storage ที่ schema ปัจจุบันรองรับ (ยัง UNVERIFIED) |
| 8. Sync Log | บันทึก started/completed/count/status ด้วย columns ที่ metadata ยืนยันจริงเท่านั้น | `server/src/sync/syncLogRepository.ts` หลังตรวจ `sync_logs` schema |
| 9. Orchestrate | เรียงลำดับ fetch/validate/upsert/checkpoint/log และส่ง exit code สรุปผล | `server/src/sync/syncService.ts`, entry `server/src/sync/runSync.ts` |

ข้อเสนอให้เริ่มเป็น **operator-run CLI/job** แยกจาก Express public routes เพราะปัจจุบันไม่มี Authentication และ Express CORS allowlist ไม่ใช่ authorization การเปิด POST Sync route โดยไม่มี Auth จะสร้าง write surface ที่เรียกได้จากผู้ใช้ที่เข้าถึง API

## 3. PostgreSQL Field Mapping

| Field | PostgreSQL Column | Input/Conversion | NULL และ Validation Policy |
|---|---|---|---|
| Facebook Post ID | `posts.facebook_post_id` | Meta `id` → string; ใช้ unique conflict key | NOT NULL; reject ว่าง/รูปแบบไม่ถูกต้อง; duplicate ภายใน batch collapse ด้วย ID |
| Page UUID | `posts.page_id` | Resolve `facebook_pages.external_page_id = targetPageId`, นำ `facebook_pages.id` UUID มาใช้ | NOT NULL FK; ห้ามนำ external Page ID ใส่ตรง ๆ; Page ไม่พบ/inactive ให้ fail ก่อน Meta fetch |
| Message | `posts.message` | Meta `message` string | DB nullable; เสนอ missing → `NULL`; Script เดิมใช้ `''` ซึ่งต้องไม่ย้ายตามโดยไม่ตัดสินใจ |
| Created Time | `posts.created_time` | Meta `created_time` parse เป็น timestamp with timezone; bind parameter ไม่ต่อ SQL string | NOT NULL; reject missing/invalid; คง absolute instant และไม่เปลี่ยน timezone semantics |
| Post Type | `posts.post_type` | derived จาก attachments ตาม classifier เดิม: text/photo/video/reels/link/shared/unknown | Column nullable; เสนอใช้ `unknown` เมื่อ classify ไม่ได้; allowed DB check constraint ยัง UNVERIFIED |
| Permalink | `posts.permalink_url` | Meta `permalink_url` string | Nullable; เสนอ missing → NULL; legacy สร้าง fallback URL จาก ID ซึ่งไม่ใช่ URL ที่ API ส่งมา |
| Media URL | `posts.media_url` | `full_picture` หรือภาพแรกจาก attachment/subattachment | Nullable; เก็บ URL เดียว ไม่ดาวน์โหลด media; ต้องยอมรับ URL ที่อาจเปลี่ยน/หมดอายุ |
| Likes | `posts.like_count` | `likes.summary.total_count` → integer | Nullable; missing → NULL; require safe integer ช่วง `0..2147483647` ตาม `integer` ที่รายงานไว้; นอกช่วง reject/flag |
| Shares | `posts.share_count` | `shares.count` → integer | Nullable; policy เหมือน Likes |
| Comments | `posts.comment_count` | `comments.summary.total_count` → integer | Nullable; policy เหมือน Likes |
| Created timestamp | `posts.created_at` | ไม่มี source column ยืนยัน; Meta `created_time` เป็นเวลาสร้าง post ไม่ใช่เวลาสร้าง row | **UNVERIFIED** ว่ามี column หรือ default; ห้ามใส่ใน INSERT จนตรวจ metadata จริง |
| Ingest timestamp | `posts.synced_at` | Phase 3.2.5 ระบุ column แต่ Phase 3.2.2 ไม่ระบุ | Column type/default/ความหมาย **UNVERIFIED**; ต้องตรวจ schema ก่อนกำหนดว่าจะตั้งเฉพาะ insert, เมื่อ content เปลี่ยน หรือทุกครั้งที่พบ |
| Updated timestamp | `posts.updated_at` | Phase 3.2.2 ระบุ NOT NULL; ควรเป็นเวลาที่ข้อมูลใน row เปลี่ยนจริง | set เฉพาะ insert หรือเมื่อ mutable content เปลี่ยน; ห้ามเปลี่ยนเมื่อ no-op; trigger/default ยัง UNVERIFIED |

`category_id`, `summary`, `keywords`, `analysis_status` เป็นข้อมูลของ `post_analysis` ตาม schema contract ที่รายงานไว้ ไม่ใช่ input ของ Post ingestion การ ingest นี้ต้องไม่ insert/update analysis row และไม่ใช้ `categoryId: null` ไป reset analysis

## 4. NULL and Update Policy

### Insert policy

- `facebook_post_id`, `page_id`, `created_time` เป็น required; row ที่ขาดค่าให้ reject ก่อนเริ่ม SQL
- `message`, `permalink_url`, `media_url`, engagement counts ใช้ NULL เมื่อ Meta ไม่ส่งค่าที่เชื่อถือได้ ไม่แทน NULL ด้วย 0 หรือข้อความ/URL จำลอง
- `post_type` ใช้ `unknown` เมื่อ classify ไม่ได้ หากพบ constraint ที่ไม่รองรับให้หยุดและรายงาน ไม่แก้ schema เอง
- `id uuid` ของ row ควรปล่อย default `gen_random_uuid()` ทำงานตาม schema report
- `created_at`/`synced_at` ต้องรอ metadata ยืนยันก่อนใส่ใน INSERT; อย่าสมมติ defaults

### Conflict update policy

- เปลี่ยนเฉพาะ source-owned fields: message, created_time, post_type, permalink_url, media_url, like_count, share_count, comment_count และ timestamp fields ที่อนุมัติแล้ว
- ถ้า Meta field เป็น NULL/missing ตอน update ให้คงค่าที่มีอยู่เดิม (preserve-existing) สำหรับ fields ที่มี meaningful value; สำหรับกรณี Meta ระบุอย่างชัดเจนว่า field ถูกลบ/ไม่มี media ต้องมี policy แยกและหลักฐานจาก API ก่อน clear
- เปรียบเทียบด้วย `IS DISTINCT FROM` เพื่อรองรับ NULL-safe equality; update เฉพาะเมื่อ field source-owned เปลี่ยนจริง
- ตั้ง `updated_at` เฉพาะ changed row; no-op ไม่ออก UPDATE และไม่เปลี่ยน timestamp
- `page_id` ต้องตรง Page UUID เดิม; ถ้า conflict ID เดิมผูก Page อื่นให้ถือเป็น integrity error ไม่ย้าย Post ข้าม Page
- ไม่แตะ `post_analysis`, `category_id`, `analysis_status`, `summary`, `keywords`; ไม่มี analysis side effects จาก Meta Sync

## 5. Upsert Strategy

ฐานข้อมูลมี unique constraint `posts_facebook_post_id_key` ตาม Phase 3.2.2/3.2.5 reports จึงออกแบบ conflict target เป็น `facebook_post_id` ได้สำหรับ one-Page scope ปัจจุบัน โดยต้องยืนยัน constraint นี้อีกครั้งจาก metadata ก่อน implementation หาก schema report ถูกแก้ภายหลัง

แนว SQL เชิงแนวคิด (ยังไม่ใช่ SQL ที่นำไปรัน):

```sql
INSERT INTO public.posts (...source-owned columns...)
VALUES (...parameterized values...)
ON CONFLICT (facebook_post_id) DO UPDATE
SET ...source-owned columns..., updated_at = now()
WHERE public.posts.page_id = EXCLUDED.page_id
  AND (...source-owned columns... IS DISTINCT FROM ...)
RETURNING ...;
```

ข้อควรระวัง: ถ้า `WHERE` ไม่ผ่านเพราะ ID ซ้ำแต่ Page UUID ต่างกัน ต้องตรวจให้แยกจากกรณี no-op และยุติด้วย integrity error ไม่รายงานเป็น successful unchanged row

Counts `inserted/updated/unchanged` ต้องนับจากผล PostgreSQL จริง ไม่ใช่จำนวน fetched IDs หรือทำ full-table read ก่อนเขียน ข้อเสนอคือใช้ batch-local classification ภายใน transaction และทดสอบ concurrent conflict บน PostgreSQL 16 ก่อนสรุป implementation ที่แม่นยำ; ไม่ควรพึ่ง Firestore-style existence read ทุก Post

Batch parameters ควรจำกัดเป็นชุดเล็กที่เหมาะกับจำนวน columns/driver parameter limit (เช่น 50–100 Posts ต่อ transaction) แล้ววัด/ทดสอบจริง ไม่สร้าง Index หรือ schema ใหม่

## 6. Pagination and Checkpoint

### ค่าเริ่มต้นสำหรับ controlled trial (ข้อเสนอ ไม่ใช่ Meta-verified contract)

- Page size: `50` สำหรับรอบทดลอง แม้ legacy utility อนุญาต 100
- Maximum pages: `5` ต่อ run (ไม่เกิน 250 fetched rows ก่อน dedup) เพื่อจำกัด call/write scope
- Maximum API calls: 5 page fetches + retry budget ที่จำกัดไว้; ตั้ง retry ได้ไม่เกิน 2 ครั้งต่อ page (3 attempts รวม) สำหรับ transient failures เท่านั้น
- หนึ่ง Page ID เท่านั้น; ตรวจ external Page ID เท่ากับ `472557406152242` ทุก run

### Date limit

Legacy code ไม่ส่ง `since`/`until` และไม่มีหลักฐานใน Workspace ยืนยันว่า request shape/ordering ของ `published_posts` รองรับการหยุดตามช่วงวันอย่างถูกต้อง จึง **UNVERIFIED** ว่าจะใช้ date-bound API parameter ได้หรือไม่ ห้ามหยุด pagination จาก `created_time` ที่เก่ากว่า cutoff จนกว่าจะยืนยันลำดับผลลัพธ์ของ API เอกสารเวอร์ชันที่ใช้ และ behavior ของ paging

สำหรับ first trial ให้ใช้ hard `maxPages=5`; หากต้องการ date range ให้เพิ่มหลังตรวจ contract/API docs แยกต่างหาก

### Checkpoint/resume

- Checkpoint ต้องบันทึกเฉพาะ sanitized next URL/cursor, target Page ID, API version, run ID/page ordinal และเวลา; ห้ามเก็บ token, Authorization header หรือ query `access_token`
- เขียน checkpoint **หลัง** transaction ของ Posts batch commit สำเร็จเท่านั้น
- เมื่อ resume ต้อง validate host/protocol/edge path ซ้ำด้วย logic ที่เข้มงวด; ถ้า token หมดอายุให้หยุดและให้ operator ใส่ token ใหม่โดย checkpoint ยังคงไม่มี credential
- ถ้าบันทึก checkpoint ล้มเหลวหลัง commit หน้าเดิมอาจถูก fetch ซ้ำ จึงต้องให้ Upsert no-op safe
- ไม่พบ checkpoint column ใน `sync_logs` schema evidence; เริ่มต้นอาจใช้ local checkpoint file ภายนอก source control/permissions จำกัด แต่ต้องกำหนดตำแหน่งและ retention ก่อน implementation หากต้องการ run บนหลายเครื่อง/หลาย instance ต้องมี durable checkpoint contract ซึ่งอาจต้อง schema change และต้องขออนุมัติแยก

Legacy fetch ทุกหน้าก่อนเขียนทั้งชุด; flow ใหม่ที่เขียนทีละ Meta page ลด memory และจำกัด transaction แต่เมื่อ Meta ล้มเหลวระหว่างทางจะมีข้อมูลบางหน้า commit แล้ว ต้องบันทึกสถานะ partial/resume ได้

## 7. Transaction and Error Handling

- Resolve Page ก่อนเรียก Meta; Page missing/inactive ให้ fail fast โดยไม่ใช้ Meta call
- Fetch Meta page นอก DB transaction เพื่อไม่ถือ transaction/lock ค้างระหว่าง network wait
- ต่อหนึ่ง mapped batch (แนะนำเริ่ม 50–100 rows) ใช้ transaction สั้น: begin → upsert source-owned Posts → commit; batch SQL error ให้ rollback batch นั้น
- ไม่ใช้ transaction เดียวครอบทั้งประวัติ/ทุก Meta pages
- หาก batch ก่อนหน้า commit แล้ว batch ถัดไปล้มเหลว ให้เก็บข้อมูลที่ commit แล้วและ mark run เป็น partial/failed ตามความหมาย status จริง พร้อม checkpoint ของหน้าที่สำเร็จล่าสุด; ไม่ย้อนทั้ง run
- Validation error ระดับ row: reject แถวที่ผิดก่อน SQL, เพิ่ม failed count ตามนิยามที่ตกลง และดำเนินต่อได้เฉพาะเมื่อไม่กระทบความถูกต้อง/ความสัมพันธ์; DB transaction failure ให้ rollback batch และหยุดหรือ mark partial ไม่ retry ซ้ำแบบไม่จำกัด
- Retry เฉพาะ network transient, HTTP 5xx และ Meta throttling/HTTP 429 ตาม code/`Retry-After`; bounded exponential backoff + jitter; token expired/permission/Page access/invalid request หยุดทันที ไม่มี retry
- Log เฉพาะ HTTP status, Meta code/subcode/type, trace ID และ sanitized message; ห้าม URL ที่มี token, token, Authorization header, service account หรือ DB connection string
- Sync log start/completion writes ต้องสอดคล้องกับ schema จริง; จนกว่าจะยืนยัน columns ให้กำหนด logging contract แต่ห้ามสร้าง SQL เดา

## 8. Sync Logs Design

มีหลักฐานว่าตาราง `sync_logs` อยู่ในรายการ schema ของระบบ แต่ไม่พบ DDL, metadata CSV หรือ Backend query/insert ที่ยืนยัน columns/constraints ใน Workspace การออกแบบด้านล่างจึงเป็น **semantic proposal เท่านั้น** ไม่ใช่ schema ที่ยืนยันแล้ว:

| Concept | ความหมายที่แนะนำ | Column name/type ใน PostgreSQL |
|---|---|---|
| status | `success` ครบตาม scope, `partial` มีบาง page/batch commit แต่ run ไม่ครบ, `failed` ล้มเหลวก่อน commit ข้อมูล หรือไม่มีข้อมูลที่ commit; ค่า enum/check ที่ table รองรับ | **UNVERIFIED** |
| fetched_count | จำนวน Post IDs ที่ดึงและ deduplicate สำเร็จใน scope ของ run | **UNVERIFIED** |
| inserted_count | จำนวน rows ที่ insert ใหม่จริงจาก DB return | **UNVERIFIED** |
| updated_count | จำนวน rows เดิมที่เปลี่ยน source-owned field จริง; no-op ไม่นับ | **UNVERIFIED** |
| failed_count | จำนวน rows ที่ปฏิเสธ/เขียนไม่สำเร็จ; แยกจากจำนวน batch/API errors ให้ชัดเจน | **UNVERIFIED** |
| error_message | sanitized summary/code/trace ID; ไม่มี token, header, credentials หรือ full sensitive URL | **UNVERIFIED** |
| started_at | เวลาที่ run เริ่มใน UTC instant (`timestamptz` หาก schema รองรับ) | **UNVERIFIED** |
| completed_at | เวลาที่ run สิ้นสุด/ล้มเหลวใน UTC instant; null เฉพาะระหว่าง run หาก schema รองรับ | **UNVERIFIED** |

ก่อนเขียน code ต้องตรวจ `sync_logs` columns, types, nullability, defaults, PK/FK, unique/check constraints และ index จาก DBeaver CSV/DDL ที่ถูกต้อง ถ้าตารางจริงใช้ชื่อแบบ Firestore เช่น `syncStatus`, `newPosts`, `updatedPosts`, `syncedAt` หรือไม่รองรับ count fields ห้าม map/สร้าง column เองโดยไม่อนุมัติ

## 9. Firestore Isolation

- PostgreSQL ingestion entry point อยู่ใต้ `server/` และใช้ `server/src/db/pool.ts` เท่านั้น
- ไม่ import `scripts/firebase-admin.js`, Firebase Admin, `src/services/firebase.ts` หรือ `src/services/firestoreService.ts`
- ไม่ใช้ Firestore fallback และไม่ dual-write
- คง `scripts/sync-facebook.js` ไว้เป็น Legacy utility; ห้ามเปลี่ยนปลายทาง/ลบใน design phase นี้
- ตั้งชื่อ command แยก เช่น `npm run server:sync-facebook`; ห้ามใช้ชื่อเดิมที่ root ชี้ไปยัง `scripts/` ซึ่งอาจเขียน Firestore
- ไม่มี public POST Sync route จนกว่าจะมี authentication/authorization และ operator policy ที่อนุมัติ
- ห้ามนำ PostgreSQL token/password ไป VITE env; Meta token ต้องอยู่ใน server-only env/secret store

## 10. Implementation File Plan

| ไฟล์ใหม่/แก้ในอนาคต | หน้าที่ |
|---|---|
| `server/src/meta/graphClient.ts` (ใหม่) | Meta request, Bearer header, pagination validation, bounded retries, redacted errors; ไม่มี database/Firestore logic |
| `server/src/sync/postMapper.ts` (ใหม่) | validate/normalize Graph DTO → Post ingestion DTO; null/type/ID rules |
| `server/src/sync/pageRepository.ts` (ใหม่) | Resolve tracked external Page ID เป็น internal UUID และตรวจ active status |
| `server/src/sync/postRepository.ts` (ใหม่) | Transactional batch upsert `public.posts`; no-op guard; ไม่แตะ `post_analysis` |
| `server/src/sync/syncLogRepository.ts` (ใหม่ หลังตรวจ schema) | Log run โดยใช้ columns/constraints ที่ยืนยันแล้ว |
| `server/src/sync/checkpointStore.ts` (ใหม่) | Sanitized cursor checkpoint; no credential; location/persistence decision required |
| `server/src/sync/syncService.ts` (ใหม่) | Orchestration, max pages, counts, partial/resume semantics |
| `server/src/sync/runSync.ts` (ใหม่) | CLI entry point สำหรับ operator; exit code; ไม่มี Express route |
| `server/src/config/env.ts` (แก้ภายหลัง) | เพิ่ม server-only Meta configuration/limits โดยไม่ log values |
| `server/.env.example` (แก้ภายหลัง) | ชื่อตัวแปร/placeholder เท่านั้น; ไม่ใส่ credentials |
| `package.json` (แก้ภายหลัง) | เพิ่ม script ที่ชี้ไป PostgreSQL worker โดยแยกจาก Legacy `sync:facebook` |
| `.gitignore` (อาจแก้) | ignore checkpoint/local state หากเลือก file checkpoint |

ไม่มีไฟล์ใดถูกสร้าง/แก้ใน Phase 5.2 นอกจากรายงานนี้

## 11. Risks and Blockers

1. **Sync Logs schema — BLOCKER/UNVERIFIED:** ไม่มี column metadata ใน Workspace จึงกำหนด SQL mapping ไม่ได้
2. **Timestamp schema — UNVERIFIED:** Phase 3.2.2 ระบุ `updated_at`, Phase 3.2.5 ระบุ `synced_at`; ไม่มีหลักฐาน `created_at` และยังไม่ทราบ default/trigger
3. **Meta contract — UNVERIFIED:** date bound, ordering guarantees, Graph version validity, rate-limit headers และ permission grants ยังไม่ได้ยืนยัน (ห้ามเรียก Meta ใน Phase นี้)
4. **Post type constraint — UNVERIFIED:** ประเภทที่ Sync จัดหมวดต้องตรง check constraint จริงก่อน ingest
5. **Counts and concurrency:** inserted/updated/no-op ต้องนับ DB outcome จริงและป้องกัน concurrent sync; ห้ามใช้ fetched count แทน upsert result
6. **Partial commits:** page-by-page design ทำให้ข้อมูลบางส่วนอาจ commit ก่อน Meta failure; ต้องมี partial status/checkpoint ที่ schema รองรับ
7. **Checkpoint safety:** `paging.next` ต้อง strip token; checkpoint location, backup, concurrency และ recovery ยังต้องตัดสินใจ
8. **Existing Page row:** เคยตรวจพบ active ใน Phase 3.2 reports แต่ไม่ได้ยืนยันสถานะปัจจุบัน; missing Page ต้อง fail fast ไม่สร้าง Page อัตโนมัติ
9. **Local-only credentials:** ยังไม่มี Auth บน Frontend; ห้ามเปิด sync เป็น unauthenticated API route

## 12. Recommended Implementation Sequence

1. รับ DBeaver export/DDL ที่ยืนยัน `posts` และ `sync_logs` fields, defaults, constraints, timestamp semantics; reconcile Phase 3.2.2 กับ 3.2.5
2. ตรวจ/ตัดสิน Meta permission, Graph version, `since/until` และ paging order ใน Meta Developer Dashboard/เอกสารที่เหมาะสม โดยไม่ส่ง secret เข้า source control
3. อนุมัติ NULL policy, permalink fallback policy, updated/synced timestamp semantics, failed_count semantics, max-pages/checkpoint และ operator trigger
4. สร้าง pure mapping/validation tests โดย fixture ไม่เรียกบริการภายนอก
5. สร้าง Page resolver และ Post repository พร้อม SQL integration tests ที่ rollback transaction; ห้าม seed production data
6. เพิ่ม Meta Graph client และ bounded retry หลัง contract ผ่านการอนุมัติ
7. เพิ่ม per-batch transaction, counters, log และ checkpoint ด้วย schema ที่ยืนยันแล้ว
8. ตรวจ dependency graph ว่า new ingestion module ไม่มี Firebase imports; คง Legacy script แยกไว้
9. ทดลอง dry-run ที่ไม่เขียน แล้วขออนุมัติแยกก่อน limited live ingestion; ไม่เริ่มขั้นนี้โดยอัตโนมัติ

## Final Status

**NOT READY TO IMPLEMENT** จนกว่าจะยืนยัน Sync Logs schema และ reconcile timestamp facts; ส่วน Meta request/date/pagination semantics และ token permissions เป็น **UNVERIFIED** จาก Static Inspection รอบนี้

รอบนี้อ่าน Source Code/รายงานที่มีอยู่เท่านั้น ไม่เรียก Meta, Firebase/Firestore หรือ PostgreSQL, ไม่รัน Sync, ไม่มี SQL writes, schema/index change, dependency install หรือ implementation change
