# Phase 5.1 — Meta API Readiness Audit

**ประเภทการตรวจ:** Static Source Code Audit เท่านั้น  
**วันที่:** 2026-12-18  
**Target Page:** `472557406152242`  
**ผลรวม:** **NOT READY** สำหรับนำเข้า PostgreSQL

## 1. Executive Summary

มี Local Node.js utility ที่เรียก Meta Graph API สำหรับ Page ที่กำหนด ดึง `published_posts` แบบ pagination และแปลง post/engagement/media fields ได้ แต่ utility นี้เขียนข้อมูลลง Firebase Admin Firestore (`posts/{postId}`) เท่านั้น ไม่มีการเชื่อมต่อ PostgreSQL หรือใช้ `pg` ใน Sync Script

Backend `server/` ปัจจุบันเป็น Express Read API มี GET routes เท่านั้น ไม่พบ endpoint หรือ service สำหรับนำเข้าข้อมูล Meta ลง PostgreSQL ดังนั้นเป้าหมายระยะนี้ที่ระบุ PostgreSQL เป็นฐานข้อมูลหลักยังไม่มี ingestion path

ตัวโค้ดไม่เปิดเผย Page token ใน URL หรือ log ตามแนวทางปัจจุบัน และตรวจ URL ของ pagination แต่ไม่มีการจัดการ retry/backoff หรือ rate-limit โดยเฉพาะ การ Sync อ่าน pagination ต่อจนหมดโดยไม่มี page/date limit และ upsert Firestore ทุกโพสต์ซ้ำ แม้เนื้อหาไม่เปลี่ยน

ความพร้อมของ Token, Permissions, Meta App mode/review, และการทำงานจริงของ Graph API เป็น **UNVERIFIED** เพราะรอบนี้ไม่ได้อ่านค่า secret และไม่ได้เรียก Meta

## 2. Existing Meta Integration

### ไฟล์และหน้าที่

| ไฟล์ | หน้าที่ |
|---|---|
| `scripts/sync-facebook.js` | โหลด environment, validate Page/Graph version/token presence, เรียก Meta, paginate, map posts และเรียก Firestore upsert |
| `scripts/.env.example` | Template ของ Page ID, Page token, Graph version, Firebase project/database และ service account path; ไม่มีค่า Token ที่กรอกไว้ใน template |
| `scripts/firebase-admin.js` | Validate Firebase Project/Database ID และ Service Account project แล้วสร้าง Firebase Admin Firestore client |
| `scripts/package.json` | Local utility แยกจาก Frontend; ใช้ `dotenv` และ `firebase-admin`; ไม่มี PostgreSQL driver ใน script package |
| `scripts/README.md` | อธิบายวิธีรันและข้อจำกัดของ Sync ที่เขียน Firestore |
| `server/src/routes/*` | มี GET routes สำหรับ health/categories/posts/dashboard/topics/reports; ไม่พบ POST sync route |
| `server/src/db/pool.ts` | PostgreSQL pool ของ API; ใช้โดย Read APIs ไม่ได้ถูก import โดย `scripts/sync-facebook.js` |

### Request, fields และ pagination

- Endpoint ถูกประกอบเป็น `https://graph.facebook.com/{META_GRAPH_API_VERSION}/{META_PAGE_ID}/published_posts`
- กำหนด `fields`: `id`, `message`, `created_time`, `permalink_url`, `full_picture`, attachments และ subattachments, `shares`, likes summary และ comments summary
- Page size เริ่มต้น 100; `META_PAGE_SIZE` ปรับได้ในช่วง 1–100
- Authorization ส่งเป็น `Bearer` header; token ไม่ได้ถูกตั้งใน query string
- ไล่หน้าต่อโดย `paging.next`; ตรวจ HTTPS, host, path และลบ `access_token` จาก URL ถัดไปก่อนใช้
- การตรวจ path ใช้ `startsWith()` กับ expected edge prefix ไม่ใช่ equality เต็ม path; host/protocol ยังถูก pin ไว้กับ Graph host จึงไม่ส่ง Bearer ไป host อื่น แต่ควรตรวจ edge path แบบตรงตัวเมื่อมีการ harden ใน implementation phase
- มี Set ป้องกัน URL pagination ซ้ำวนไม่จบ
- ดึงทุกหน้าจนไม่มี `paging.next`; ไม่มี date filter, maximum page count หรือ checkpoint สำหรับ resume

### Error และ Rate Limit

- Network error และ timeout 30 วินาทีถูกแปลงเป็นข้อความทั่วไป; Graph API error แสดง HTTP status, error code/subcode/type/message และ FB trace ID
- มีการ sanitize token, Bearer authorization และ `access_token` query parameter ก่อน log; redirect ถูกปฏิเสธด้วย `redirect: 'error'`
- Token type ไม่สามารถตรวจได้จากเครื่อง; ตัว script ระบุใน log ว่าไม่สามารถยืนยัน Token type
- ไม่พบ retry, exponential backoff, `Retry-After` handling หรือการตรวจ usage headers สำหรับ rate limiting; error จาก Meta ทำให้ Sync ยุติ
- หากหน้ากลาง pagination ล้มเหลว `fetchAllPosts()` throw ก่อนเรียก `upsertPosts()` เพราะการ fetch ทั้งชุดเสร็จก่อนจึงเริ่มเขียน Firestore

## 3. Existing Sync Flow

ลำดับใน `scripts/sync-facebook.js`:

1. โหลด `scripts/.env` ผ่าน dotenv โดย process environment มี precedence ตามพฤติกรรม dotenv; ถ้ามี Token ทั้งสองแหล่งและไม่ตรงกันจะหยุดโดยไม่พิมพ์ค่า
2. ตรวจ Page ID ให้ตรงกับ Page ที่ติดตาม ตรวจรูปแบบ Graph version, token presence/whitespace และ page size
3. ตรวจ Firebase Project ID, Database ID และ credentials; `firebase-admin.js` ตรวจ project ID ใน service account ให้ตรงกับ Project ที่กำหนด
4. เรียก `db.listCollections()` เป็น Firestore preflight
5. เรียก Meta ทุกหน้าจนหมดและเก็บผลใน Map โดยใช้ Facebook Post ID เป็น key
6. map posts ทั้งหมด แล้ว `getAll()` เอกสารเดิมใน Firestore แบ่ง chunk ไม่เกิน 450
7. เขียนทุกโพสต์ด้วย `batch.set(ref, post, { merge: true })` แบ่ง batch สูงสุด 450
8. รายงาน fetched unique, inserted, updated counts

**ปลายทางจริง:** Firestore project/database ที่กำหนด, collection `posts`, document ID = Facebook Post ID  
**PostgreSQL:** ไม่ได้เชื่อมต่อและไม่มีการเขียน  
**facebook_pages / daily_stats / monthly_stats / sync_logs:** Sync Script ไม่สร้างหรืออัปเดต collections เหล่านี้ตาม README  
**Backend:** มีเฉพาะ GET API; ไม่พบการเรียก Sync จาก Express

### Duplicate และ overwrite behavior

- ภายใน response pagination ใช้ Map keyed by `postId`, จึงลด ID ซ้ำในผลที่ดึงได้ให้เหลือเอกสารเดียว
- Firestore document ID ป้องกันการสร้างเอกสารซ้ำจากการรันซ้ำ แต่โค้ดยังอ่าน existence ก่อนเพื่อรายงาน insert/update เท่านั้น ไม่ได้ข้าม write เมื่อข้อมูลเหมือนเดิม
- ทุกโพสต์ถูกเขียนซ้ำทุกครั้งที่ Sync ทำงาน; `updatedAt` เปลี่ยนเป็นเวลาปัจจุบันเสมอ
- Mapping ตั้ง `categoryId: null`, `analyzed: false`, `analysisStatus: 'pending'` ทุกครั้ง หากเอกสารเดิมมีค่าใน field เหล่านี้ การ merge จะเขียนทับ field ดังกล่าวด้วยค่าจาก Sync ได้
- ไม่มี Sync Log จริงใน `sync_logs`; failure จะถูกเขียนเฉพาะ stderr และ success แสดงใน stdout

## 4. Environment Variables Checklist

ตรวจชื่อและการอ้างอิงจาก template/source โดยไม่อ่านค่าจากไฟล์ secret:

| Variable | Template / การใช้งาน | ผลตรวจ |
|---|---|---|
| `META_PAGE_ID` | `scripts/.env.example`; validate เทียบ tracked Page ID | มี และใช้จริง |
| `META_PAGE_ACCESS_TOKEN` | `scripts/.env.example`; อ่านจาก process environment ที่ dotenv เตรียมไว้ | มี; ค่าและชนิด Token เป็น UNVERIFIED |
| `META_GRAPH_API_VERSION` | `scripts/.env.example`; ตรวจรูปแบบ `vN.N` | มี; template แสดง `v27.0`; version นี้ยังไม่ได้ยืนยันกับ Meta ในรอบนี้ |
| `META_PAGE_SIZE` | Optional; default 100, จำกัด 1–100 | มีใน template และใช้จริง |
| `FIREBASE_PROJECT_ID` | `scripts/.env.example`; Admin SDK ตรวจเทียบ expected project | มี; เป็น Firebase legacy destination ของ Script ปัจจุบัน |
| `FIREBASE_DATABASE_ID` | `scripts/.env.example`; Admin SDK ใช้เลือก database | มี; Script ยังผูกกับ Firestore |
| `GOOGLE_APPLICATION_CREDENTIALS` | `scripts/.env.example`; resolve path และอ่าน Service Account JSON ใน Admin helper | มี; path/file/project ไม่ได้ตรวจใน Audit นี้ |
| `TRACKED_FACEBOOK_PAGE_ID` | `server/.env.example`; Backend env validation | มี; ใช้จำกัด Read API ที่มีอยู่ |
| `PGHOST`, `PGPORT`, `PGDATABASE`, `PGUSER`, `PGPASSWORD`, `PGSSLMODE` | `server/.env.example`; โหลดโดย Backend PostgreSQL pool | มีสำหรับ Backend; Sync Script ไม่อ่านตัวแปร PostgreSQL เหล่านี้ |
| `VITE_*` | Root `.env.example` เฉพาะ Firebase Web config และ Backend URL | ไม่พบ Meta Page token หรือ PostgreSQL credentials ที่ตั้งใจให้ Frontend อ่าน |

Page ID เดียวกันถูกกำหนดแบบ hardcoded เป็น constant ใน Sync Script และเป็น config ใน Backend; มี validation ป้องกัน Sync ไป Page อื่นใน Script ปัจจุบัน ส่วน Graph version รับจาก env และตรวจเฉพาะรูปแบบ ไม่ได้ pin/ตรวจความเข้ากันได้กับ Meta

`FIREBASE_DATABASE_ID` ถูกอ่านและ validate จาก environment ใน `scripts/firebase-admin.js`; `scripts/sync-facebook.js` ยังมี constant ของ Database ID เดียวกันเพื่อแสดงในข้อความ log จึงเป็นค่าซ้ำใน Source ไม่ใช่ secret

ไม่ตรวจ ไม่แสดง และไม่บันทึกค่าจาก `scripts/.env` หรือ Service Account JSON ในรายงานนี้

## 5. Meta Permissions Assessment

### สิ่งที่น่าจะจำเป็นตามการเรียก API

- `pages_read_engagement` น่าจะจำเป็นสำหรับการอ่าน published Page content และ engagement summaries ตาม fields ที่ขอ แต่สถานะการอนุมัติ/ผูกกับ token ยัง **UNVERIFIED**
- ต้องเป็น Page Access Token ที่มีสิทธิ์ต่อ Page เป้าหมายตามข้อกำหนดของ Meta; โค้ดรับ token จาก env และส่ง Bearer แต่ไม่ตรวจชนิด token ด้วย debugger หรือ API

### ยังไม่พบหลักฐานว่าจำเป็นจากโค้ดนี้

- `pages_manage_posts`/สิทธิ์ publish: ไม่พบการสร้างหรือเผยแพร่โพสต์
- `read_insights`: ไม่พบการเรียก Insights endpoint หรือ field ดังกล่าว
- `pages_show_list`: Script ไม่เรียก `/me/accounts` หรือค้นหา Page; รับ Page ID และ token ที่เตรียมไว้แล้ว จึงไม่ใช่ permission ที่พิสูจน์จาก request ปัจจุบัน
- `pages_read_user_content`: ไม่พบการอ่าน visitor/user-generated content endpoint; ต้องประเมินใหม่หาก scope ขยายไป content ประเภทนั้น

### ต้องตรวจใน Meta Developer Dashboard ก่อนเปิดใช้จริง

- App mode และ App Review/Advanced Access ตามประเภทผู้ใช้และ Page
- Permission grants และ Page task/access ที่ token ได้รับ
- Token expiry/revocation และผูกกับ Page ID ที่ระบุ
- Graph API version ที่ยังรองรับ และ field availability ของ Page/โพสต์จริง
- API usage/rate-limit headers และข้อจำกัดการอ่านย้อนหลัง

ไม่มี permission หรือ token ใดได้รับการยืนยันจาก Static Audit นี้; การทดลอง Graph API ที่ผู้ใช้รายงานในอดีตไม่ได้พิสูจน์ว่า environment ปัจจุบันใช้ได้

## 6. PostgreSQL Field Mapping

Mapping ที่อ้างอิง PostgreSQL metadata ที่บันทึกไว้ใน `PHASE_3_2_2_POSTS_API.md` และ route ปัจจุบัน โดยไม่ได้เชื่อม Database ใน Phase นี้:

| Meta/Sync field | PostgreSQL target ที่ยืนยันได้ | Mapping/สถานะ |
|---|---|---|
| Page | `facebook_pages.external_page_id`, `facebook_pages.id`; `posts.page_id` เป็น UUID FK | Meta external Page ID ต้อง resolve เป็น internal Page UUID ก่อน insert Post; Sync ปัจจุบันส่ง external ID ตรงใน `pageId` สำหรับ Firestore และไม่มี Page lookup/DB operation |
| Facebook Post ID (`id`) | `posts.facebook_post_id` (`varchar NOT NULL`, unique ตาม Phase 3.2.2 report) | ตรงกับค่า `rawPost.id`; ต้องใช้เป็น conflict key สำหรับ PostgreSQL upsert |
| Message | `posts.message` (`text NULL`) | Meta field อาจไม่มี; Script ปัจจุบันแปลง missing เป็น `''`; PostgreSQL contract ควรตัดสินใจว่าจะคง NULL หรือ normalize เป็น empty string |
| Created Time (`created_time`) | `posts.created_time` (`timestamptz NOT NULL`) | Script ตรวจ parse แล้วแปลงเป็น ISO UTC string; ส่งเป็น timestamp parameter ให้ PostgreSQL ได้ แต่ห้ามทิ้ง timezone semantics |
| Post Type | `posts.post_type` (`varchar NULL`) | Script จัดประเภทจาก attachments เป็น `text/photo/video/reels/link/shared/unknown`; เป็น derived mapping ไม่ใช่ field Meta โดยตรง และต้องตรวจ allowed/check constraint ก่อนเขียนจริง |
| Permalink URL | `posts.permalink_url` (`text NULL`) | ใช้ Meta permalink เมื่อมี; หากไม่มี Script สร้าง fallback URL จาก ID ซึ่งไม่ใช่ค่า permalink ที่ API ส่งมา ควรพิจารณาเก็บ NULL แทนการอ้างว่าเป็น permalink จริง |
| Media URL | `posts.media_url` (`text NULL`) | ใช้ `full_picture` หรือรูปแรกจาก attachments/subattachments; ไม่มีรูปได้ NULL; URL อาจหมดอายุ/เปลี่ยนได้ และไฟล์ไม่ถูกดาวน์โหลด |
| Likes | `posts.like_count` (`integer NULL`) | มาจาก `likes.summary.total_count`; ค่าไม่มี/invalid เป็น NULL; validator ปัจจุบันตรวจ finite/nonnegative แต่ไม่ได้บังคับ integer/safe integer |
| Shares | `posts.share_count` (`integer NULL`) | มาจาก `shares.count`; missing/invalid เป็น NULL; เช่นเดียวกันควรตรวจ integer/range ก่อน insert |
| Comments | `posts.comment_count` (`integer NULL`) | มาจาก `comments.summary.total_count`; missing/invalid เป็น NULL; ควรตรวจ integer/range |
| DB created timestamp | ไม่พบหลักฐาน field `posts.created_at` ใน Post schema fields ที่รายงานไว้ | **UNVERIFIED** ว่ามี column/default หรือไม่; ห้ามสมมติว่าจะ map ได้ |
| Updated timestamp | `posts.updated_at` (`timestamptz NOT NULL`) | Script มี `updatedAt = now` สำหรับ Firestore; PostgreSQL ควรกำหนดจาก ingestion/update semantics ไม่ใช่แทน Facebook `created_time` |

Post schema details ข้างต้นมาจาก metadata verification ที่บันทึกใน Phase 3.2.2; ยังไม่ re-query PostgreSQL ตามข้อห้ามของ Phase 5.1 หากต้องใช้ `created_at`, defaults, triggers หรือ constraints อื่น ให้ตรวจจาก schema export/รายงาน metadata ก่อน implementation

### Duplicate และ stale overwrite เมื่อย้ายไป PostgreSQL

- Verified report ระบุ unique constraint `posts_facebook_post_id_key`; Page เดียวตรงกับขอบเขตปัจจุบัน แต่ conflict key ต้องตรงกับ constraint จริง
- Resolve `facebook_pages.id` จาก `external_page_id` ทุกการ Sync/ก่อน batch; ห้ามใส่ external ID ลง `posts.page_id`
- ต้องตัดสิน update policy สำหรับ null/missing Meta fields เพื่อไม่ให้ข้อมูลเดิมที่ยังดีถูกทับด้วย NULL หรือ fallback
- อย่า update `updated_at` และเขียนทั้ง row หาก payload ไม่เปลี่ยน; เปรียบเทียบ field ที่เกี่ยวข้องแล้วข้าม unchanged record หากต้องการลด I/O
- ปัจจุบันมี Posts 0 rows ตามรายงาน Phase 3.2.2 ในเวลาที่ตรวจครั้งนั้น; สถานะฐานข้อมูลปัจจุบันไม่ตรวจใน Audit นี้

## 7. Security and Cost Risks

### Security

- ดี: token รับจาก environment, ส่งผ่าน Bearer header, sanitize ก่อน log, redirect ถูกปฏิเสธ, pagination URL จำกัด host/protocol/path และ strip token query parameter
- ดี: Service Account path มาจาก environment; project ID ใน JSON ต้องตรง expected Firebase project; README แนะนำให้อยู่ภายนอก repo; `.gitignore` มี `scripts/.env` และ patterns สำหรับ service-account files
- ดี: ไม่พบ Meta token, PostgreSQL password หรือ Firebase Admin private key แบบ hardcoded ใน Source Code ที่ตรวจ; ไม่ได้อ่านไฟล์ secret
- ความเสี่ยง: Firebase Admin ข้าม Firestore Security Rules และ utility ทำงานด้วย Service Account privilege; เป็น local privileged process
- ความเสี่ยง: endpoint Meta ยังเป็น external dependency; ห้ามเปลี่ยน token ไป Frontend หรือ VITE variables
- ไม่มีการตรวจ token type/permission/expiry ล่วงหน้าก่อน Graph request; error จะเกิดตอน request จริง

### Calls และ database operations

- Meta calls ต่อ run เท่ากับจำนวน pagination pages ที่ API ส่งกลับ; page size 100 ลดจำนวนหน้าโดยทั่วไป แต่ไม่มี hard maximum จึงดึงประวัติทั้งหมดที่ API เปิดให้
- ไม่มี retry ซึ่งหลีกเลี่ยง retry storm แต่ transient error ทำให้ run ล้มเหลว; หากเพิ่ม retry ควรจำกัดเฉพาะ transient/rate-limit status และใช้ bounded exponential backoff + jitter/`Retry-After`; ห้าม retry permission/token errors ซ้ำ
- Firestore legacy path อ่าน existence ของทุก Post ด้วย `getAll()` และเขียนทุก Post ซ้ำเป็น batch สูงสุด 450; ไม่ตรวจเนื้อหาว่าเปลี่ยนหรือไม่
- Target PostgreSQL path ยังไม่มี จึงไม่มี PostgreSQL operation cost ให้ประเมินจากโค้ดปัจจุบัน
- ไม่มี Firestore calls เกิดจาก Audit นี้

## 8. Blockers

1. **Critical:** Sync ปัจจุบันเขียน Firestore ไม่ใช่ PostgreSQL
2. **Critical:** ไม่มี PostgreSQL ingestion/upsert implementation หรือ API/job endpoint
3. **High:** Page row ไม่ถูกสร้าง/อัปเดตโดย sync; ต้องยืนยันว่า Page ID มี internal UUID ที่ active อยู่ก่อน upsert
4. **High:** Token validity, permission grants, app review/mode และ Graph version support เป็น UNVERIFIED
5. **High:** ไม่มี page/date cap หรือ resumable checkpoint; การ Sync ใหม่เริ่มตั้งแต่หน้าแรกและไล่จนหมด
6. **High:** ไม่มี rate-limit/backoff; transient errors ทำให้ sync ล้มและต้องเริ่มใหม่
7. **Medium:** Firestore upsert เดิมเขียนทุก Post ซ้ำและอาจ reset analysis/category flags
8. **Medium:** Schema field `created_at` และ defaults/triggers ไม่ยืนยันจาก metadata ที่อยู่ใน Workspace; nullable-to-empty/fallback choices ต้อง finalize
9. **Medium:** `numericCount()` ไม่ enforce integer/safe range ทั้งที่คอลัมน์ PostgreSQL เป็น integer

## 9. Recommended Next Steps

1. ยืนยัน Page row/internal UUID และ schema/default/constraint ปัจจุบันจาก metadata export ที่มีอยู่ โดยไม่แก้ฐานข้อมูล
2. ตรวจ Meta Developer Dashboard/token details ด้วยเครื่องมือของเจ้าของระบบโดยไม่ส่ง token ให้แชต; ยืนยัน Page access, `pages_read_engagement`, app mode/review และ Graph version
3. ออกแบบ ingestion contract สำหรับ PostgreSQL: resolve internal page UUID, field null policy, post type mapping, media URL, timestamp semantics และ conflict/update policy
4. เพิ่ม PostgreSQL writer ใน isolated backend worker/script ไม่พึ่ง Firestore Admin; ใช้ parameterized statements/transaction และ `ON CONFLICT` ตาม unique constraint ที่ยืนยันแล้ว; หลีกเลี่ยง update ที่ไม่มีการเปลี่ยนแปลง
5. วาง controlled backfill: bounded pages/date range, checkpoint/resume, per-run limits และ progress reporting ก่อนดึงทุกประวัติ
6. เพิ่ม bounded retry สำหรับ transient/rate-limit errors, หยุดทันทีเมื่อ permission/token error และไม่ log token
7. ทดสอบ mapping/upsert ด้วย fixture แบบ isolated ก่อน แล้วค่อยอนุมัติ dry-run/limited live test แยกจากการเขียนจริง
8. ยืนยัน PostgreSQL rows, duplicate behavior, nulls, counters และ sync log design ก่อนเชื่อม Frontend/Phase 5.2

## 10. Final Readiness Status

| Area | Status |
|---|---|
| Meta request/pagination code exists | READY WITH BLOCKERS — static implementation present; live token/API not tested |
| Token and Meta permissions | UNVERIFIED |
| Legacy Firestore sync | READY WITH BLOCKERS — code path exists but not run in this audit; cost/rewrite limitations remain |
| PostgreSQL ingestion | NOT READY — no writer or sync route exists |
| PostgreSQL field contract | READY WITH BLOCKERS — key columns/constraints are documented; created timestamp and several insert/update semantics need confirmation |
| Overall Phase 5.1 target | **NOT READY** |

การตรวจนี้อ่าน Source Code และ template/config ที่ไม่เป็นความลับเท่านั้น ไม่เรียก Meta API, Firebase/Firestore หรือ PostgreSQL; ไม่รัน Sync/Seed; ไม่มี Database Writes, Dependency install, Schema change หรือ implementation edit

### Source locations ที่ตรวจหลัก

- `scripts/sync-facebook.js:35–64` — Env validation; `:70–100` — log sanitization/Meta error formatting; `:130–168` — URL และ pagination URL validation; `:172–205` — Graph request/error handling; `:237–268` — Post mapping; `:273–300` — pagination; `:302–349` — Firestore getAll/batch upsert; `:352–380` — Sync entry point
- `scripts/firebase-admin.js:8–67` — Firebase project/database/credential validation และ Admin Firestore initialization
- `scripts/.env.example:1–12`, `server/.env.example:1–12`, `.env.example:1–23` — Environment variable templates (ไม่มีการอ่านค่าจาก local secret files)
- `server/src/app.ts:32–37` — Backend route mounts; routes เป็น GET read APIs เท่านั้น
- `server/src/config/env.ts:48–65` และ `server/src/db/pool.ts` — Tracked Page กับ PostgreSQL connection configuration
- `server/src/routes/posts.routes.ts:270–325` — PostgreSQL Posts Read API; `PHASE_3_2_2_POSTS_API.md` — Verified Post schema/unique constraints และข้อมูลว่างในครั้งตรวจเดิม
- `src/types/firestore.ts:17–53` — tracked Page ID และ `FirestorePostDoc`
