# Phase 5.2.2 — Final PostgreSQL Ingestion Contract

**สถานะ:** Design Finalization เท่านั้น
**Target:** Facebook Page `472557406152242`
**Database:** `social_analytics.public`
**อ้างอิง Schema:** `PHASE_5_2_1_POSTGRESQL_SCHEMA_VERIFICATION.md`

## 1. Contract Status Summary

| รายการ | Status | หลักฐาน/หมายเหตุ |
|---|---|---|
| PostgreSQL Post columns และ defaults | CONFIRMED | Phase 5.2.1 อ่าน catalog ใน `READ ONLY` transaction |
| Page external ID และ internal UUID | CONFIRMED | พบ Page target และ Active ใน Phase 5.2.1; UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697` |
| Conflict key `facebook_post_id` | CONFIRMED | UNIQUE, `varchar(150) NOT NULL` |
| `posts.created_at` | CONFIRMED ABSENT | ห้ามใส่ใน SQL; Post มี `created_time`, `synced_at`, `updated_at` |
| `sync_logs` columns/status values | CONFIRMED | status allowed: running/success/partial/failed |
| Timestamp behavior และ NULL/update policy ด้านล่าง | APPROVED BY DESIGN | เป็น contract ที่เสนอให้ implementation ใช้; ยังไม่มี code |
| Meta permissions/token/version validity | UNVERIFIED | ไม่มี Meta API call หรือ secret inspection |
| Meta date-window support/paging order | UNVERIFIED | legacy code ไล่ `paging.next`; ไม่มี `since`/`until` evidence |
| Database implementation | BLOCKED | Phase นี้ห้ามแก้ Source Code หรือเขียนข้อมูล |

## 2. Final Ingestion Flow

1. **Validate config:** ตรวจ server-only Page ID, token presence, Graph version, page size, max pages, retry budget และ checkpoint path โดยห้าม log ค่า secret
2. **Resolve Page ก่อนเรียก Meta:** parameterized `SELECT id, external_page_id, is_active FROM public.facebook_pages WHERE external_page_id = $1 LIMIT 1`; ต้องพบและ active หากไม่พบ/ปิดใช้งานให้จบโดยไม่เรียก Meta
3. **Acquire single-run lock:** ใช้ PostgreSQL session advisory lock keyed ด้วย tracked external Page ID เพื่อกัน Sync ซ้อนข้าม process/เครื่อง; ไม่ใช้ transaction lock ค้างขณะ network call แต่ยอม reserve หนึ่ง DB connection ระหว่าง run
4. **Create Sync Log:** เมื่อ Page UUID และ lock พร้อม ให้เพิ่ม `sync_logs` row โดย `status='running'`, `page_id` internal UUID และ counters ใช้ defaults เป็นศูนย์; `started_at` ใช้ default `now()`
5. **Fetch Meta pages:** ใช้ Page ID ภายนอก, Bearer header และ pagination URL ที่ตรวจ host/protocol/path แล้ว; ห้าม import Firebase หรือ Firestore modules
6. **Normalize/deduplicate:** validate Post ID/created time/ชนิด/ตัวเลข; deduplicate ด้วย `facebook_post_id` ตลอด run; ถ้ารหัสซ้ำและ payload ต่างกันให้ใช้ payload ที่พบล่าสุดตามพฤติกรรม Map เดิม พร้อมนับ ID เดียว
7. **Persist bounded batches:** transaction สั้นต่อ batch (เริ่มต้น 50 posts); แตะเฉพาะ `public.posts`; commit batch ที่ผ่าน validation และ rollback เฉพาะ batch ที่ SQL ล้มเหลว
8. **Checkpoint:** บันทึก sanitized continuation state หลัง Post batch และ Sync Log counters commit แล้วเท่านั้น
9. **Finalize Sync Log:** ตั้ง status terminal, final counts, sanitized `error_message` และ `completed_at=now()`; release advisory lock และ connection เสมอ

ไม่เปิด public POST endpoint สำหรับเริ่ม Sync ใน Phase นี้หรือ Implementation Phase แรก เพราะระบบยังไม่มี Authentication/Authorization; เริ่มผ่าน operator-run CLI เท่านั้น

## 3. Final PostgreSQL Field Mapping

| API/Meta value | PostgreSQL column | Final conversion/validation | Insert/Update behavior |
|---|---|---|---|
| Meta `id` | `posts.facebook_post_id varchar(150) NOT NULL UNIQUE` | เก็บ string เดิม; reject empty, non-string หรือยาวเกิน 150; ไม่ split ID ที่มีรูปแบบผสม | Conflict key; ไม่แก้ ID |
| Tracked Page ID | `posts.page_id uuid NOT NULL` | resolve จาก `facebook_pages.external_page_id`; ใช้ internal UUID เท่านั้น | ต้องตรง Page UUID ที่ resolve สำหรับทุก row |
| `message` | `text NULL` | string ที่ไม่ว่างคงข้อความเดิม; missing/blank/untrusted → NULL ตอน insert; ไม่สร้างข้อความแทน | ถ้า Meta omit/null/untrusted ตอน update ให้ preserve ค่าเดิม |
| `created_time` | `timestamptz NOT NULL` | parse Meta datetime ที่มี timezone; reject missing/invalid; bind เป็น timestamp parameter | ใช้เวลาที่ Facebook สร้างโพสต์; ถ้า API ไม่ส่ง/invalid ให้ reject row ไม่ upsert |
| Derived `post_type` | `varchar(50) NULL` | ใช้ classifier ของ attachment ที่อนุมัติ; ค่าที่ได้เป็น `text/photo/video/reels/link/shared/unknown`; ถ้าไม่มีหลักฐานพอให้ NULL | NULL จากข้อมูลที่ Meta ไม่ส่งให้ preserve ค่าเดิม; ไม่ trim เกิน schema |
| `permalink_url` | `text NULL` | ใช้ Meta URL ที่ valid; missing/blank/untrusted → NULL; ห้ามสร้าง URL จาก ID | missing/untrusted ระหว่าง update ให้ preserve ค่าเดิม |
| `media_url` | `text NULL` | เลือก `full_picture` หรือรูปแรกจาก attachments/subattachments ตาม legacy mapping; missing/untrusted → NULL; ไม่ดาวน์โหลด binary | missing/untrusted ระหว่าง update ให้ preserve ค่าเดิม |
| Like summary | `integer NULL` | number ต้องเป็น safe integer `0..2147483647`; invalid/missing → NULL | preserve existing หาก Meta ไม่ส่ง/ไม่เชื่อถือ |
| Share count | `integer NULL` | number ต้องเป็น safe integer `0..2147483647`; invalid/missing → NULL | preserve existing หาก Meta ไม่ส่ง/ไม่เชื่อถือ |
| Comment summary | `integer NULL` | number ต้องเป็น safe integer `0..2147483647`; invalid/missing → NULL | preserve existing หาก Meta ไม่ส่ง/ไม่เชื่อถือ |
| DB Post UUID | `id uuid NOT NULL DEFAULT gen_random_uuid()` | ไม่ส่งค่าใน INSERT; ใช้ default ของ PostgreSQL | immutable |
| `synced_at` | `timestamptz NOT NULL DEFAULT now()` | เวลาที่ Post ถูก insert หรือเปลี่ยน source-owned values ครั้งล่าสุด | ตั้งตอน INSERT และ UPDATE ที่ข้อมูลเปลี่ยน; ห้าม UPDATE เพียงเพื่อ refresh ตอน no-op |
| `updated_at` | `timestamptz NOT NULL DEFAULT now()` | เวลาที่ source-owned Post data เปลี่ยน | ตั้งตอน INSERT และ UPDATE ที่ข้อมูลเปลี่ยน; no-op ต้องคงค่าเดิม |
| `created_at` | **ไม่มีใน `posts`** | — | ห้ามใช้ใน INSERT, UPDATE, SELECT contract ของ `posts` |

`post_analysis` แยกจาก Post ingestion โดยเด็ดขาด: ห้าม INSERT/UPDATE/DELETE ตารางนี้ และห้ามแตะ category, status, summary, keywords, provider/model หรือ analysis timestamp

## 4. Timestamp Policy

- `created_time` คือเวลาที่ Facebook สร้างโพสต์ ไม่ใช่เวลานำเข้าฐานข้อมูล
- `synced_at` คือเวลาที่ข้อมูล source-owned ของ Post ถูกนำเข้าครั้งแรกหรือมีการปรับปรุงครั้งล่าสุด
- `updated_at` คือเวลาเปลี่ยนแปลง Post row จากข้อมูล Facebook ตามนิยามของ ingestion นี้
- ตั้ง `synced_at` และ `updated_at` ด้วยเวลา run เดียวกันใน insert/changed update เพื่อให้สอดคล้องกัน
- ถ้า Post ไม่เปลี่ยน ห้ามส่ง `UPDATE`; ทั้ง `synced_at` และ `updated_at` ต้องคงเดิม
- ค่า `now()` defaults เป็น fallback ของ schema สำหรับ insert; implementation ควรใช้ timestamp parameter เดียวต่อ batch หากต้องการเวลาสอดคล้องกัน

## 5. NULL, Preserve และ Upsert Policy

### NULL policy

- ID, Page UUID และ `created_time` เป็น required; invalid row นับ failed และไม่สร้าง Post
- optional fields ที่ไม่มีค่าจริงใช้ SQL NULL ตอน insert ไม่แปลงเป็น empty string, `0` หรือ fake URL
- สำหรับ update ให้ถือ input optional ที่ missing, NULL หรือ invalid ว่า “ไม่มีข้อมูลอัปเดตที่เชื่อถือได้” และ preserve ค่าเดิม
- ไม่มีการ clear existing optional value ใน contract นี้; การ clear ต้องมีหลักฐาน/API signal แยกและอนุมัติก่อน
- `post_type='unknown'` ใช้เมื่อ classifier มีข้อมูลพอแต่จัดชนิดไม่ได้; NULL ใช้เมื่อไม่มี type evidence ที่เชื่อถือได้

### Conflict/update policy

- `ON CONFLICT` target: `facebook_post_id`
- `page_id` ต้องเท่ากับ internal UUID ของ Page ที่กำลัง Sync; ID เดิมที่ผูกกับ Page UUID อื่นเป็น integrity error ห้ามย้าย/overwrite
- เปรียบเทียบ source-owned fields ด้วย `IS DISTINCT FROM` ซึ่งเปรียบเทียบ NULL ได้ถูกต้อง
- Update เฉพาะเมื่อ effective value หลัง preserve-NULL ต่างจากค่าปัจจุบันอย่างน้อยหนึ่ง field
- `updated_at` และ `synced_at` เป็น metadata ของการเปลี่ยนแปลง ไม่รวมใน predicate ที่บังคับ update; เมื่อ predicate ไม่ต่าง ห้ามแตะ row
- ห้าม DELETE/REINSERT; ห้ามเขียน `post_analysis`

### Batch-local SQL behavior ที่ใช้แยก counters และ integrity errors

เพื่อไม่พึ่ง `xmax` และไม่ต้องอ่าน Posts ทั้งตาราง ให้ implementation ใช้แนวทางใน transaction ต่อ batch:

1. `INSERT ... ON CONFLICT (facebook_post_id) DO NOTHING RETURNING facebook_post_id` เพื่อระบุ INSERT จริง
2. สำหรับ IDs ที่เหลือ ทำ parameterized `UPDATE ... FROM (VALUES ...)` โดย Page UUID ต้องตรง และ WHERE ใช้ `IS DISTINCT FROM` เฉพาะ effective source fields; `RETURNING facebook_post_id` คือ UPDATE จริง
3. สำหรับ IDs ที่ไม่อยู่ใน INSERT/UPDATE result ทำ SELECT เฉพาะ unique IDs ใน batch เพื่อยืนยันว่าเป็น no-op ของ Page เดียวกัน; หาก UUID ไม่ตรงหรือ row หายระหว่าง transaction ให้ rollback batch และรายงาน integrity/persistence failure
4. Update rows ให้ตั้งทั้ง `synced_at` และ `updated_at` เป็น run timestamp; unchanged IDs ไม่ถูก UPDATE

ทุก statement อยู่ใน transaction เดียวกันต่อ batch; `page_id` ไม่ถูกเปลี่ยนจาก Page เป้าหมาย และ response counters derive จาก `RETURNING`/batch result จริง

## 6. Analysis Protection Contract

`post_analysis` มี FK `post_id → posts.id ON DELETE CASCADE`, unique หนึ่ง analysis row ต่อ Post และ CHECK status `pending/completed/failed` ตาม Phase 5.2.1 การคง Post row ด้วย INSERT/UPDATE ปกติไม่เรียก cascade; ห้ามใช้ delete/reinsert workaround เพราะจะลบ analysis row ได้

Ingestion SQL allowlist มีตารางเดียว: `public.posts` สำหรับ Post records และ `public.sync_logs` สำหรับ run metadata เท่านั้น ห้าม SQL target `public.post_analysis`

## 7. Sync Log Contract

Schema ที่ยืนยันมี `id`, `page_id`, `status`, counters, `error_message`, `started_at`, `completed_at`; `status` ไม่มี default จึงต้องใส่ `running` ตอนสร้าง run

| Field | Final semantic |
|---|---|
| `running` | Run log ถูกสร้างและ run เริ่มทำงาน |
| `success` | ประมวลผลครบตาม scope (ไม่มี continuation เหลือ) และ `failed_count=0`; จำนวน inserted/updated เป็น 0 ได้หากทั้งหมด no-op |
| `partial` | มี Post commit สำเร็จแล้ว แต่บาง Post validation/persistence ล้มเหลว, Meta/page-level call ล้มเหลวภายหลัง, checkpoint ล้มเหลว หรือ max pages หยุดทั้งที่มี cursor ต่อ |
| `failed` | ไม่มี Post commit สำเร็จใน run หรือเริ่มทำงานต่อไม่ได้หลัง log ถูกสร้าง |
| `fetched_count` | จำนวน unique Post IDs ที่ผ่าน dedup และ row validation ใน pages ที่อ่านได้; ไม่ใช่จำนวน rows ใน DB และไม่รวม invalid rows |
| `inserted_count` | จำนวน INSERT จริงจาก DB result |
| `updated_count` | จำนวน existing Post ที่ source-owned values เปลี่ยนและ UPDATE จริง; no-op ไม่รวม |
| `failed_count` | จำนวน Post rows ที่ validation/persistence ล้มเหลว; page/network error อย่างเดียวไม่เพิ่มเป็นจำนวน Post หากไม่มี row ที่ระบุได้ |
| `error_message` | sanitized error สั้น ๆ ที่ขึ้นต้นด้วย `scope=page` หรือ `scope=post`; อาจมี HTTP status/Meta code/FB trace ID; ห้ามมี token, Authorization header, full secret URL หรือ credentials |
| `started_at` | เวลา insert run log; ใช้ default `now()` |
| `completed_at` | เวลา terminal status; NULL ระหว่าง `running`, ตั้งตอน success/partial/failed |

### Count และ failure details

- Row validation failure เพิ่ม `failed_count` หนึ่งต่อ unique Post ID
- หาก DB batch rollback ทำให้ candidate rows ทั้ง batch ไม่ commit ให้เพิ่ม failed count ตามจำนวน unique valid Posts ใน batch และหยุด/mark partial ตามว่ามี batch ก่อนหน้าสำเร็จหรือไม่
- API page failure แยกใน `error_message` เป็น `scope=page`; ไม่ปั้น failed_count จาก page count
- `fetched_count` และ inserted/updated/failed counters ต้องถูกอัปเดตใน transaction เดียวกับ Post batch commit เพื่อไม่ให้ log อ้างว่า rows สำเร็จก่อน commit
- ถ้า terminal log update ล้มเหลว ให้ process รายงาน failure ทาง stderr แบบ sanitized; ห้ามพิมพ์ token
- `sync_logs` ไม่มี unique run key หรือ checkpoint column; use generated `id` เป็น run identifier และอย่าเก็บ checkpoint ใน table โดยไม่เปลี่ยน schema

## 8. Checkpoint and Resume Policy

### File contract

เสนอ local file นอก repository/source control ที่มี ACL จำกัด เช่น operator-selected path หรือ OS user data directory; ยังไม่กำหนด path เพราะเป็น configuration decision

ไฟล์เก็บเฉพาะ:

- format version
- external Page ID
- Graph API version
- run ID / current page ordinal / completed-page marker
- sanitized continuation URL/cursor ที่ไม่มี `access_token`, token value หรือ Authorization header
- last successful batch/page timestamp และ checksum/format validation field ตามความจำเป็น

ห้ามเก็บ service credentials หรือ Post payload เต็มใน checkpoint

### Resume validation

- Parse เป็น structured JSON; reject invalid JSON/schema/version
- Page ID ต้องตรง `472557406152242`; API version ต้องตรงกับ run config; mismatch ห้าม resume
- URL ต้องเป็น HTTPS, host `graph.facebook.com`, exact expected version/Page/`published_posts` path; remove any `access_token` parameter before persist and before replay; reject unknown hosts/paths
- ตรวจ continuation state ไม่ซ้ำวน; จำกัด URL length และ page ordinal ให้อยู่ใน configured max
- ก่อน fetch ต่อ ใช้ token ปัจจุบันจาก server-only env ผ่าน Bearer header; หาก token expired ให้หยุดแบบ sanitized และเก็บ checkpoint ไว้จน operator ตัดสินใจ

### Save/recovery/concurrency

- Atomic write ไป temp file แล้ว rename หลัง PostgreSQL batch transaction + Sync Log counter update commit สำเร็จเท่านั้น
- ถ้า checkpoint หาย: เริ่มจาก page 1; upsert ต้อง idempotent และ no-op-safe; report run ใหม่แยกใน `sync_logs`
- ถ้า checkpoint เสีย/ไม่ผ่าน validation: quarantine หรือหยุดพร้อมข้อความบอกให้ operator ย้ายไฟล์ออก; ห้ามเดา cursor และห้ามต่อ URL ที่ตรวจไม่ได้
- ถ้า checkpoint save fail หลัง DB commit: mark run partial เมื่อทำได้; recovery เริ่มจาก last persisted checkpoint แล้วอาจ fetch page ซ้ำได้อย่างปลอดภัย
- ป้องกัน process ซ้อนด้วย `pg_try_advisory_lock` สำหรับ tracked Page; หาก lock ไม่ได้ ห้าม fetch Meta หรือแก้ checkpoint; ปล่อย log `failed` ได้เฉพาะเมื่อสามารถสร้าง/ปิด log อย่างถูกต้องโดยไม่รบกวน run ที่ถือ lock

## 9. Controlled Trial Configuration

| Configuration | Default/Policy | Status |
|---|---|---|
| Target Page | `472557406152242` เพียงเพจเดียว; internal UUID resolve จาก DB | APPROVED BY DESIGN |
| Meta page size | 50 | APPROVED BY DESIGN; อยู่ในช่วงที่ legacy validator รองรับ (1–100) |
| Maximum pages/run | 5 | APPROVED BY DESIGN; fetch ไม่เกิน 5 successful page responses ต่อ run |
| Retry | ไม่เกิน 2 retries เพิ่มจาก attempt แรก ต่อ page (สูงสุด 3 attempts) | APPROVED BY DESIGN |
| Retryable | network transient, HTTP 5xx และ Meta rate-limit/throttle; ใช้ bounded exponential backoff+jitter และ `Retry-After` หากมี | APPROVED BY DESIGN; headers/codes ที่ Meta ใช้จริง UNVERIFIED |
| Non-retryable | permission, expired/revoked token, invalid request/field/Page, malformed response/cursor | APPROVED BY DESIGN |
| Max API fetches | สูงสุด 5 page successes และ retry attempts ตาม budget ต่อ page; ไม่มี auto-loop เกิน max pages | APPROVED BY DESIGN |
| Public POST endpoint | ไม่มี | REQUIRED |
| Date range | ยังไม่มี default; ไม่อาศัย `created_time` หยุด pagination จนกว่าจะยืนยัน ordering และ API support | UNVERIFIED |

สอดคล้องกับ legacy pagination ที่เริ่มที่ initial edge, เดิน `paging.next` และป้องกัน URL loop แต่ต้องเปลี่ยน `fetchAllPosts()` ที่ปัจจุบันไม่จำกัด pages และไม่ retry ให้เป็น bounded page-at-a-time flow การตรวจ `paging.next` ของ legacy ใช้ path prefix `startsWith`; Implementation ต้องตรวจ exact Page/edge path ก่อน replay

## 10. Transaction and Failure Boundary

- Resolve Page และ validate config ก่อน Meta call; ไม่สร้าง Page อัตโนมัติ
- เปิด/สร้าง `running` log และ acquire lock ก่อน fetch; log start/finish เป็น transaction สั้น
- ไม่ถือ DB transaction ระหว่างเรียก Meta; fetch หนึ่ง page แล้ว normalize และ commit Post batch ขนาดไม่เกิน page-size 50
- ในแต่ละ batch: BEGIN → Post insert/update/no-op classification → update `sync_logs` counters → COMMIT; error ให้ ROLLBACK ทั้ง Post batch และ counter update
- Batch ก่อนหน้าที่ commit แล้วไม่ rollback หาก batch/page ถัดไปล้มเหลว; status เป็น partial หากมี Post commit แล้ว มิฉะนั้น failed
- Update terminal `status`, `error_message`, `completed_at` หลังจบ scope; `running` ห้ามเป็น terminal state
- ไม่ retry database constraint/integrity errors; Meta retry เฉพาะ transient ตามตารางข้างต้น

## 11. Implementation Readiness

### Confirmed

- Posts/sync log schema, defaults, FK/unique/check constraints และ indexes จาก Phase 5.2.1
- Target Page/internal UUID และ Active state ตอนตรวจ
- Post ingestion สามารถจำกัด SQL table writes ที่ `posts`; Sync Log ใช้ `sync_logs`; ไม่จำเป็นต้องเขียน `post_analysis`
- No `posts.created_at`; มี `synced_at` และ `updated_at`

### Approved by design

- Timestamp/no-op policy; preserve optional values; no fake URL/empty substitute
- Page-safe conflict rule; no delete/reinsert; no analysis writes
- Sync log status/counter semantics
- Local sanitized checkpoint, per-run limits, retry policy, single-run lock และ CLI-only operation

### UNVERIFIED

- Current Meta token/permissions/expiry, Graph version compatibility, rate-limit codes/headers, `paging.next` semantics under token stripping
- Meta `since`/`until` support and reliable sort ordering for `published_posts`
- Checkpoint directory/ACL/retention selection

### Blocked until implementation approval

- สร้าง/แก้ server config และ ingestion modules
- เขียน SQL หรือ Sync Log rows
- เรียก Meta หรือเริ่ม controlled trial
- ปรับ Frontend Data Source หรือเพิ่ม HTTP route

## 12. Implementation File Plan

| File | Action | Responsibility |
|---|---|---|
| `server/src/meta/graphClient.ts` | CREATE | Bearer request, exact paging URL validation, page-size/max-page, bounded retry, redacted Meta errors |
| `server/src/sync/syncConfig.ts` | CREATE | Server-only config validation and controlled trial defaults |
| `server/src/sync/pageRepository.ts` | CREATE | Resolve/check tracked Page UUID and active flag via parameterized SELECT |
| `server/src/sync/postMapper.ts` | CREATE | Meta DTO validation/normalization to schema-backed Post input |
| `server/src/sync/postRepository.ts` | CREATE | Batch transaction, insert/update/no-op classification, `IS DISTINCT FROM`, Page integrity check |
| `server/src/sync/syncLogRepository.ts` | CREATE | `running` log, transactional counters, terminal status/error/completion |
| `server/src/sync/checkpointStore.ts` | CREATE | Sanitize, validate, atomic local checkpoint save/resume |
| `server/src/sync/syncService.ts` | CREATE | Orchestrate fetch → map → transaction → checkpoint → log; partial/failure outcomes |
| `server/src/sync/runSync.ts` | CREATE | CLI-only entry point, advisory lock lifecycle, sanitized exit result |
| `server/src/config/env.ts` | MODIFY | Load/validate Meta env names without exposing values; keep existing PG settings |
| `server/.env.example` | MODIFY | Add empty/placeholder Meta token and non-secret config names only |
| root `package.json` | MODIFY | Add separate `server:sync-facebook` command; preserve legacy `sync:facebook` target until explicit retirement |
| `.gitignore` | MODIFY only if needed | Ignore local checkpoint/lock/temp files |
| `scripts/sync-facebook.js` | KEEP unchanged | Legacy Firestore Sync; do not import into new PostgreSQL ingestion path |

## 13. Remaining Blockers / Decisions

1. Operator must approve implementation; this report is design only.
2. Meta Dashboard/token permission and current Graph API version must be verified by the project owner without sharing credentials in chat.
3. Date-bound import remains unavailable in contract until Meta request semantics/order are verified; initial trial is bounded by 5 pages instead.
4. Choose checkpoint directory and retention policy; no DB checkpoint column exists.
5. Decide whether a Sync blocked by an already-held lock gets a `failed` log row or only a sanitized process-level message. It must not modify another active run's log.
6. Confirm exact definition of the `partial` status when row errors and max-page truncation occur together; both should be represented in sanitized `error_message` and counters.

## Final Status

**Design contract finalized; implementation not authorized by this phase.** Schema-driven field mapping and no-op/upsert/log rules are documented. Meta access details and checkpoint location remain UNVERIFIED. No source code, dependencies or database data were changed; no Meta, Firebase/Firestore or PostgreSQL API was called in this phase.
