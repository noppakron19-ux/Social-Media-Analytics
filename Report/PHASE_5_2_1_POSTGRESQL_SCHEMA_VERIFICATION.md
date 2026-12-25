# Phase 5.2.1 — PostgreSQL Schema Verification

วันที่ตรวจสอบ: 2026-12-18
Database: `social_analytics` · Schema: `public` · Target Page: `472557406152242`

## 1. Database Connection Status

| รายการ | ผล |
|---|---|
| ใช้ Backend connection configuration/pool | VERIFIED |
| Database | `social_analytics` — VERIFIED |
| Schema | `public` — VERIFIED |
| PostgreSQL version | `16.16 (Debian 16.16-1.pgdg13+1)` — VERIFIED |
| Transaction read-only | `on` — VERIFIED |
| SQL ที่ใช้ | `SELECT` จาก `information_schema`, `pg_catalog` และ Page lookup ที่ระบุ; จบด้วย `ROLLBACK` |
| Credentials/connection string | ไม่แสดงและไม่ใส่รายงาน |

การเชื่อมต่อครั้งแรกจาก sandbox timeout; จากนั้นรัน catalog inspection ผ่าน Backend configuration ใน read-only transaction สำเร็จ ไม่มีคำสั่งเขียนข้อมูลหรือ DDL

## 2. Posts Schema

Columns ที่อ่านจาก `information_schema.columns`:

| # | Column | Data type | Max length | Nullable | Default | Status |
|---:|---|---|---:|---|---|---|
| 1 | `id` | uuid | — | NO | `gen_random_uuid()` | VERIFIED |
| 2 | `page_id` | uuid | — | NO | — | VERIFIED |
| 3 | `facebook_post_id` | character varying | 150 | NO | — | VERIFIED |
| 4 | `message` | text | — | YES | — | VERIFIED |
| 5 | `created_time` | timestamp with time zone | — | NO | — | VERIFIED |
| 6 | `post_type` | character varying | 50 | YES | — | VERIFIED |
| 7 | `permalink_url` | text | — | YES | — | VERIFIED |
| 8 | `media_url` | text | — | YES | — | VERIFIED |
| 9 | `like_count` | integer | — | YES | — | VERIFIED |
| 10 | `comment_count` | integer | — | YES | — | VERIFIED |
| 11 | `share_count` | integer | — | YES | — | VERIFIED |
| 12 | `synced_at` | timestamp with time zone | — | NO | `now()` | VERIFIED |
| 13 | `updated_at` | timestamp with time zone | — | NO | `now()` | VERIFIED |

ไม่มี column `created_at` ใน `public.posts` — VERIFIED จาก complete catalog result. ห้ามใส่ `created_at` ใน Post INSERT/UPDATE เว้นแต่ schema จะเปลี่ยนภายหลังโดยได้รับอนุมัติ

## 3. Post Analysis Schema

| # | Column | Data type | Max length | Nullable | Default | Status |
|---:|---|---|---:|---|---|---|
| 1 | `id` | uuid | — | NO | `gen_random_uuid()` | VERIFIED |
| 2 | `post_id` | uuid | — | NO | — | VERIFIED |
| 3 | `category_id` | uuid | — | YES | — | VERIFIED |
| 4 | `summary` | text | — | YES | — | VERIFIED |
| 5 | `keywords` | jsonb | — | NO | `'[]'::jsonb` | VERIFIED |
| 6 | `sentiment` | character varying | 30 | YES | — | VERIFIED |
| 7 | `analysis_status` | character varying | 30 | NO | `'pending'::character varying` | VERIFIED |
| 8 | `analysis_provider` | character varying | 100 | YES | — | VERIFIED |
| 9 | `analysis_model` | character varying | 100 | YES | — | VERIFIED |
| 10 | `analyzed_at` | timestamp with time zone | — | YES | — | VERIFIED |
| 11 | `created_at` | timestamp with time zone | — | NO | `now()` | VERIFIED |
| 12 | `updated_at` | timestamp with time zone | — | NO | `now()` | VERIFIED |

Ingestion safety:

- `post_analysis.post_id` มี UNIQUE constraint และ FK ไป `posts.id`; analysis หนึ่งชุดต่อ post
- FK `post_analysis.post_id → posts.id` ใช้ `ON DELETE CASCADE`; Post ingestion ต้องไม่ใช้ delete/reinsert strategy
- Upsert เฉพาะ `posts` ที่ไม่ลบ row ไม่กระทบ Analysis; การ UPDATE Post ไม่ทำให้ FK cascade ทำงาน
- Ingestion ห้าม insert/update/delete `post_analysis` และห้ามแก้ `category_id`, `summary`, `keywords`, `analysis_status`

## 4. Sync Logs Schema

| # | Column | Data type | Max length | Nullable | Default | Status |
|---:|---|---|---:|---|---|---|
| 1 | `id` | uuid | — | NO | `gen_random_uuid()` | VERIFIED |
| 2 | `page_id` | uuid | — | NO | — | VERIFIED |
| 3 | `status` | character varying | 30 | NO | — | VERIFIED |
| 4 | `fetched_count` | integer | — | NO | `0` | VERIFIED |
| 5 | `inserted_count` | integer | — | NO | `0` | VERIFIED |
| 6 | `updated_count` | integer | — | NO | `0` | VERIFIED |
| 7 | `failed_count` | integer | — | NO | `0` | VERIFIED |
| 8 | `error_message` | text | — | YES | — | VERIFIED |
| 9 | `started_at` | timestamp with time zone | — | NO | `now()` | VERIFIED |
| 10 | `completed_at` | timestamp with time zone | — | YES | — | VERIFIED |

Columns ของ `status`, counters, timestamps และ error text ยืนยันจาก metadata จริง; ไม่พบ checkpoint/cursor column ใน table นี้

## 5. Facebook Page Verification

Lookup ด้วย `external_page_id = 472557406152242` เท่านั้น:

| Internal UUID | External Page ID | Name | Active | Status |
|---|---|---|---|---|
| `57f2fec7-83f3-41e4-ba6a-a59e02abe697` | `472557406152242` | องค์การบริหารส่วนตำบลท่าตูม | true | VERIFIED |

ไม่มีข้อมูล Page อื่นถูกเลือกหรือแสดง

## 6. Indexes and Constraints

### Primary, Unique, Foreign Key และ Check constraints

| Table | Name | Type / Definition | Status |
|---|---|---|---|
| `posts` | `posts_pkey` | PRIMARY KEY (`id`) | VERIFIED |
| `posts` | `posts_facebook_post_id_key` | UNIQUE (`facebook_post_id`) | VERIFIED |
| `posts` | `posts_page_id_fkey` | FOREIGN KEY (`page_id`) REFERENCES `facebook_pages(id)` | VERIFIED |
| `posts` | `posts_comment_count_check` | `comment_count IS NULL OR comment_count >= 0` | VERIFIED |
| `posts` | `posts_like_count_check` | `like_count IS NULL OR like_count >= 0` | VERIFIED |
| `posts` | `posts_share_count_check` | `share_count IS NULL OR share_count >= 0` | VERIFIED |
| `post_analysis` | `post_analysis_pkey` | PRIMARY KEY (`id`) | VERIFIED |
| `post_analysis` | `post_analysis_post_id_key` | UNIQUE (`post_id`) | VERIFIED |
| `post_analysis` | `post_analysis_post_id_fkey` | FOREIGN KEY (`post_id`) REFERENCES `posts(id) ON DELETE CASCADE` | VERIFIED |
| `post_analysis` | `post_analysis_category_id_fkey` | FOREIGN KEY (`category_id`) REFERENCES `categories(id)` | VERIFIED |
| `post_analysis` | `post_analysis_analysis_status_check` | `analysis_status` in `pending`, `completed`, `failed` | VERIFIED |
| `sync_logs` | `sync_logs_pkey` | PRIMARY KEY (`id`) | VERIFIED |
| `sync_logs` | `sync_logs_page_id_fkey` | FOREIGN KEY (`page_id`) REFERENCES `facebook_pages(id)` | VERIFIED |
| `sync_logs` | `sync_logs_status_check` | `status` in `running`, `success`, `partial`, `failed` | VERIFIED |
| `sync_logs` | `sync_logs_fetched_count_check` | `fetched_count >= 0` | VERIFIED |
| `sync_logs` | `sync_logs_inserted_count_check` | `inserted_count >= 0` | VERIFIED |
| `sync_logs` | `sync_logs_updated_count_check` | `updated_count >= 0` | VERIFIED |
| `sync_logs` | `sync_logs_failed_count_check` | `failed_count >= 0` | VERIFIED |

ไม่พบ CHECK constraint ของ `posts.post_type` ใน constraints ของตาราง — VERIFIED; values ยังต้องผ่าน validation ของ ingestion ตาม contract ฝั่งแอป

### Indexes

| Table | Index | Primary | Unique | Definition | Status |
|---|---|---:|---:|---|---|
| `posts` | `posts_pkey` | YES | YES | btree (`id`) | VERIFIED |
| `posts` | `posts_facebook_post_id_key` | NO | YES | btree (`facebook_post_id`) | VERIFIED |
| `posts` | `idx_posts_page_created` | NO | NO | btree (`page_id`, `created_time DESC`, `id DESC`) | VERIFIED |
| `posts` | `idx_posts_created_time` | NO | NO | btree (`created_time DESC`) | VERIFIED |
| `posts` | `idx_posts_type` | NO | NO | btree (`post_type`) | VERIFIED |
| `post_analysis` | `post_analysis_pkey` | YES | YES | btree (`id`) | VERIFIED |
| `post_analysis` | `post_analysis_post_id_key` | NO | YES | btree (`post_id`) | VERIFIED |
| `post_analysis` | `idx_analysis_category` | NO | NO | btree (`category_id`) | VERIFIED |
| `post_analysis` | `idx_analysis_status` | NO | NO | btree (`analysis_status`) | VERIFIED |
| `sync_logs` | `sync_logs_pkey` | YES | YES | btree (`id`) | VERIFIED |
| `sync_logs` | `idx_sync_logs_started` | NO | NO | btree (`started_at DESC`) | VERIFIED |

## 7. Triggers

| Table | User-defined triggers | Status |
|---|---|---|
| `posts` | None | VERIFIED |
| `post_analysis` | None | VERIFIED |
| `sync_logs` | None | VERIFIED |

Query excluded PostgreSQL internal triggers (`tgisinternal=true`), so this result describes non-internal/user-defined triggers. Foreign keys/constraints remain verified separately.

## 8. Comparison with Previous Reports

| Previous source | Earlier statement | Actual schema result | Assessment |
|---|---|---|---|
| `PHASE_3_2_2_POSTS_API.md` | Listed Posts fields including `updated_at`, but not `synced_at` or `created_at` | `synced_at` exists, NOT NULL, default `now()`; `created_at` absent | INCOMPLETE, not a contradictory claim if the earlier list was a relevant-field subset; add `synced_at` to contract and do not invent `created_at` |
| `PHASE_3_2_5_REPORTS_API.md` | Listed `synced_at` and `updated_at` without types/defaults | Both are `timestamptz NOT NULL DEFAULT now()` | CONSISTENT; metadata now completes details |
| `PHASE_3_2_2_POSTS_API.md` | Summarized core Post Analysis fields only | Table also has `sentiment`, `analysis_provider`, `analysis_model`, `analyzed_at`, `created_at`, `updated_at` | INCOMPLETE summary; no conflict with listed fields |
| `PHASE_5_2_POSTGRESQL_INGESTION_DESIGN.md` | Marked `sync_logs` fields as UNVERIFIED and timestamp facts as unresolved | `sync_logs` columns/status values/counters/timestamps now confirmed; `posts.synced_at` confirmed and `posts.created_at` absent | Resolved by this catalog inspection; update design facts before implementation |

## 9. Confirmed Ingestion Contract

1. Resolve Page external ID `472557406152242` to internal UUID `57f2fec7-83f3-41e4-ba6a-a59e02abe697`; confirmed active at inspection time. Store the UUID in `posts.page_id` and `sync_logs.page_id`.
2. Use `posts.facebook_post_id` as the upsert conflict key; it is NOT NULL, max 150 characters, and UNIQUE.
3. `posts.id` has `gen_random_uuid()` default. `posts.created_time` is required `timestamptz`; message, post type, permalink, media and engagement fields are nullable.
4. Engagement integers must be NULL or non-negative per checks and within PostgreSQL `integer` range. `post_type` max length is 50 and has no database check constraint.
5. `posts.synced_at` and `updated_at` are required timestamps with defaults. `created_at` must not be included for `posts` because no such column exists. Semantics of whether `synced_at` changes for an unchanged Post still require a product/data decision; `updated_at` should remain stable for no-op updates if that remains the agreed policy.
6. Do not delete/reinsert Posts; this preserves `post_analysis` FK rows and avoids `ON DELETE CASCADE`. Do not write `post_analysis` at all during ingestion.
7. `sync_logs` supports `running/success/partial/failed`, requires `page_id` and `status`, initializes counts to 0, sets `started_at` by default, and allows nullable `completed_at`/`error_message`. All counts have non-negative checks.
8. `sync_logs` has no checkpoint field; checkpoint persistence needs a separate local file or an explicitly approved schema change. No checkpoint column should be assumed.
9. Existing `sync_logs` has only an index on `started_at DESC` plus primary key; no unique run key is present.

## 10. Remaining Blockers

- **Meta permissions/token/version:** UNVERIFIED; this Phase did not call Meta and did not inspect any secret.
- **`synced_at` no-op policy:** column/default VERIFIED; business meaning/update behavior UNVERIFIED. Updating it on every scan would force writes even when Post content is unchanged.
- **Checkpoint durability:** no PostgreSQL column exists for checkpoint; decide local-only checkpoint and recovery/concurrency policy before implementation.
- **Sync log semantics:** column names/types/checks VERIFIED; exact meaning of `fetched_count` versus rejected rows and `failed_count` should be fixed in the implementation contract. Use status `running` at start then a terminal allowed value; no default status exists.
- **Partial-run semantics:** `partial` is a valid DB status; define when a page cap, Meta failure, row validation failure or DB batch rollback maps to `partial`/`failed`.
- **Post type validation:** schema accepts any varchar up to 50 (no check); keep application allowlist/mapping validation.
- **Postgres remains populated?** Not queried in this phase; only schema and tracked Page were read. Prior reports said Posts were empty at their inspection time, not a current count.

No implementation was started. No Meta/Firebase/Firestore calls, Sync, INSERT/UPDATE/DELETE, DDL, dependency changes or Source Code edits were performed.
