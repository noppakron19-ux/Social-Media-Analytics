# Phase 5.8.5 — Meta Token & Permission Validation

- **วันที่:** 2026-12-29
- **รูปแบบ:** Meta Graph API READ-ONLY validation (เฉพาะ GET)
- **Target Page ID:** `472557406152242`
- **Graph API version ที่ใช้:** `v27.0`
- **ผลสรุปความพร้อมสำหรับ Controlled Sync:** **NOT READY**

---

## 1. สรุปผลลัพธ์ตามที่ร้องขอ

| รายการ | ผล |
|---|---|
| Config precondition (`loadReadOnlyProbeConfig`) | `PASS` |
| Token validity | **VALID** (ยืนยันจาก `GET /v27.0/me?fields=id,name` สำเร็จ) |
| Token expiry | **UNKNOWN** — ไม่มี App Access Token ใน configuration จึงไม่สามารถเรียก `debug_token` ได้ และห้ามสร้าง Credential ใหม่ |
| Token type | **UNKNOWN (formal)** — ยังไม่ได้ยืนยันผ่าน `debug_token`; อย่างไรก็ตาม `/me` ส่งกลับ Page ID ตรงกับ target จึงสอดคล้องกับ Page Access Token ของ Page เป้าหมาย |
| Page identity | **MATCH** — `GET /v27.0/me?fields=id,name` คืน `id` ตรงกับ `472557406152242` |
| Graph API connectivity | **PASS** — `GET /v27.0/me` สำเร็จด้วย HTTP 2xx |
| Permissions | **UNKNOWN** — ไม่สามารถตรวจรายการ permission ได้จาก endpoint ที่ใช้ |
| Permissions ที่ตรวจพบ | ไม่มี (`[]`) — การเรียก `/me/permissions` ไม่สำเร็จ |
| Required permissions | **UNKNOWN** |
| Meta error | HTTP `400`, code `100`, subcode `null`, type `OAuthException`, sanitized message: `(#100) Tried accessing nonexisting field (permissions)` |

**สรุป:** Token ใช้งานได้กับ Page เป้าหมายผ่าน Graph API `v27.0` และ Page identity ตรงกัน แต่ยังไม่สามารถยืนยัน Permission ที่จำเป็นหรือวันหมดอายุของ Token ได้ เนื่องจากข้อจำกัดของ endpoint และการไม่มี App Access Token ใน configuration จึงต้องหยุดตรวจและจัดสถานะเป็น **NOT READY** สำหรับ Controlled Sync

---

## 2. รายละเอียดการตรวจสอบ

### 2.1 การโหลด configuration และ precondition

- ใช้ `loadReadOnlyProbeConfig(process.env)` จาก `server/src/meta/readOnlyProbe.ts` (บรรทัด 64–95) โดยโหลด `server/.env` ผ่าน `server/src/config/env.ts` (บรรทัด 5–6)
- ผล precondition: `PASS`
  - Page ID ตรงกับ `TARGET_FACEBOOK_PAGE_ID`
  - Graph API version เป็น `v27.0`
  - Token ผ่านการตรวจรูปแบบเบื้องต้น (ไม่ได้แสดงค่า)
  - ไม่พบ `VITE_META_PAGE_ACCESS_TOKEN`
  - `META_PROBE_REQUIRE_APP_SECRET` อยู่ในสถานะที่ผ่าน gate ของ probe (`false`)
- ตรวจชื่อ key ใน configuration แล้วไม่พบ App Access Token (`META_APP_ACCESS_TOKEN` / token สำหรับ debug) — มีเพียง App ID และ App Secret ซึ่งไม่ได้ถูกนำไปสร้าง App Access Token ตามข้อห้าม

### 2.2 Request ที่เรียกจริง (READ-ONLY GET เท่านั้น)

| ลำดับ | Request | ผล |
|---:|---|---|
| 1 | `GET https://graph.facebook.com/v27.0/me?fields=id,name` (Authorization: Bearer header) | สำเร็จ — คืน Page ID `472557406152242` ตรงกับ target |
| 2 | `GET https://graph.facebook.com/v27.0/me/permissions` (Authorization: Bearer header) | ล้มเหลว — HTTP `400` / Meta code `100` |

**ไม่ได้เรียก** `published_posts`, `/{post-id}`, engagement fields, `/debug_token` หรือ endpoint อื่นใดเพิ่มเติม หลังพบ Meta error ในลำดับที่ 2 ได้หยุดการตรวจสอบทันที

### 2.3 เหตุผลที่ตรวจ Permission และ Expiry ไม่ได้

- **Permissions:** เมื่อใช้ Page Access Token, `/me` resolve เป็น Page node ซึ่งไม่มี edge `permissions` ทำให้ Meta ตอบกลับ error `100` (`Tried accessing nonexisting field (permissions)`) จึงไม่สามารถอ่านรายการ permission ด้วยวิธีนี้ได้
- **Token expiry / token type (formal) / scopes:** โดยทั่วไปต้องใช้ `GET /v27.0/debug_token` ซึ่งต้องใช้ App Access Token หรือ app token ที่สร้างจาก App ID + App Secret; เนื่องจากไม่มี App Access Token ใน configuration และข้อกำหนดห้ามสร้าง Credential ใหม่ จึงไม่ได้เรียก endpoint นี้
- ไม่ได้เดา permission จากความสำเร็จของ `/me`

### 2.4 Sanitization และความปลอดภัยของ error

- รายงานเฉพาะ HTTP status, Meta `code`, `error_subcode`, `type` และ sanitized message เท่านั้น
- ไม่ได้บันทึกหรือแสดง Token, App Secret, Authorization header, หรือ URL ที่มี Token
- ข้อความ error ผ่านการ redact ค่า Token และ pattern ที่อาจเป็น Token แล้ว
- ไม่ได้แก้ไข Token, `server/.env`, ฐานข้อมูล, `SyncService`, Checkpoint หรือ Scheduler

---

## 3. เมทอด/ไฟล์เดิมที่นำมาใช้

| ไฟล์ | บรรทัด | การนำมาใช้ |
|---|---:|---|
| `server/src/config/env.ts` | 5–6 | โหลด `server/.env` เข้า `process.env` โดยไม่พิมพ์ค่า |
| `server/src/meta/readOnlyProbe.ts` | 64–95 | `loadReadOnlyProbeConfig()` ตรวจ precondition และดึง config แบบ server-side |
| `server/src/meta/readOnlyProbe.ts` | 146–193 | แนวทาง runner และการ emit ผลแบบ allowlisted/sanitized |
| `server/src/meta/graphClient.ts` | 76–107 | แนวทาง redact/sanitize ค่า Token และ Meta error |
| `server/src/meta/graphClient.ts` | 249–257 | แนวทางเรียก Meta ด้วย `GET`, `redirect: 'manual'`, Bearer header |
| `server/src/meta/graphClient.ts` | 267–271 | แนวทางปฏิเสธ redirect |
| `server/src/sync/syncConfig.ts` | 3, 48–84 | ค่า target Page ID และการตรวจ config ฝั่ง server |

หมายเหตุ: ไม่ได้ใช้ `npm run server:probe-meta-readonly` เพราะ probe เดิมเรียก `published_posts` (`limit=1`) ซึ่งเป็นการดึงรายการโพสต์ และขัดกับข้อห้ามของ Phase นี้

---

## 4. ข้อจำกัดและขั้นตอนถัดไปที่แนะนำ

1. **Permission validation ยังไม่ผ่าน:** ควรตรวจสอบ granted permissions ของ Page Access Token ผ่าน Meta Developer Dashboard / Access Token Debugger ด้วยเครื่องมือของเจ้าของระบบ (โดยไม่ส่ง Token เข้ามาในแชตหรือ log)
2. **Token expiry ยังไม่ทราบ:** ตรวจอายุ Token และ `data_access_expires_at` ผ่าน Meta Dashboard เช่นเดียวกัน
3. **หากต้องการให้ตรวจอัตโนมัติในรอบถัดไป:** ต้องมีการอนุมัติและจัดเตรียม App Access Token ใน configuration อย่างชัดเจน (Phase แยกต่างหาก) — ห้ามสร้างหรือเดา Credential เอง
4. **ยังไม่ควรเริ่ม Controlled Sync** จนกว่าจะยืนยัน `pages_read_engagement` และ permission อื่นที่เกี่ยวข้องตามเส้นทาง Page-owned/PPCA ตลอดจนอายุ Token ได้
5. หลังยืนยัน Permission/Expiry แล้ว ให้ทำ Phase ตรวจ readiness ซ้ำก่อนเริ่ม Controlled Sync

---

## 5. การยืนยันข้อห้าม

- เรียกเฉพาะ Meta Graph API แบบ `GET` 2 ครั้ง (`/me` และ `/me/permissions`)
- ไม่ได้ดึงรายการโพสต์หรือข้อมูล Engagement
- ไม่ได้เรียก `SyncService.run()`
- ไม่มี `INSERT`, `UPDATE`, `DELETE` หรือการเขียนฐานข้อมูลใด ๆ
- ไม่ได้แก้ไข `server/.env`
- ไม่ได้แสดงหรือบันทึก Token, App Secret หรือ App Access Token
- ไม่ได้สร้างหรือขอ Credential ใหม่
- ไม่เปิด Scheduler
- ไม่แก้ไข Checkpoint
- เมื่อพบ Meta error ได้หยุดการตรวจสอบทันทีและรายงานผลตามที่กำหนด
