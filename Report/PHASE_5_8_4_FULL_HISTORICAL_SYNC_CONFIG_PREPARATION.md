# Phase 5.8.4 — Prepare Full Historical Sync Configuration

- **วันที่:** 2026-12-29
- **รูปแบบ:** Configuration preparation + read-only validation
- **อ้างอิง:** `Report/PHASE_5_8_3_FULL_HISTORICAL_SYNC_READINESS.md`
- **ผลสรุป:** ปรับ configuration สำเร็จ และพร้อมสำหรับขั้นตอนตรวจสอบ Meta Token แยกต่างหาก (ยังไม่ได้เรียก Meta Graph API)

---

## 1. ตำแหน่ง configuration ที่ใช้งานจริง

- `server/src/config/env.ts` บรรทัด 5–6 โหลด `server/.env` ผ่าน `dotenv` (`loadDotEnv({ path: resolve(currentDir, '../../.env') })`)
- `server/src/sync/syncConfig.ts` บรรทัด 48–84 อ่านค่า `META_SYNC_PAGE_SIZE`, `META_SYNC_MAX_PAGES`, `META_SYNC_RETRY_COUNT` จาก `process.env`
- ดังนั้นไฟล์ configuration ที่ใช้งานจริงคือ **`server/.env`**
- ตรวจพบ key เป้าหมายอย่างละ 1 บรรทัด (ไม่ได้อ่านหรือแสดงค่าของ key อื่น)

## 2. การแก้ไข

แก้เฉพาะ 3 key ต่อไปนี้ใน `server/.env` โดยรักษารูปแบบไฟล์ (UTF-8, CRLF, BOM เดิม) และไม่แตะ key อื่น:

| Key | ค่าเดิม | ค่าใหม่ |
|---|---:|---:|
| `META_SYNC_PAGE_SIZE` | `1` | `50` |
| `META_SYNC_MAX_PAGES` | `1` | `5` |
| `META_SYNC_RETRY_COUNT` | `0` | `2` |

ไม่ได้แก้ไข `SyncService`, Database schema, Checkpoint หรือ Scheduler

## 3. ผลตรวจสอบหลังแก้ไข (เฉพาะค่าที่ไม่เป็นความลับ)

ตรวจผ่าน `loadSyncConfig()` และ `loadSchedulerConfig()` จริง:

| รายการ | ผล |
|---|---|
| `pageSize` | `50` |
| `maxPages` | `5` |
| `retryCount` | `2` |
| `pageIdMatches` (`TRACKED_FACEBOOK_PAGE_ID` = target) | `true` |
| Graph API version | `v27.0` |
| Token present / ผ่าน validation ของ loader | `true` (ไม่แสดงค่า) |
| Checkpoint path configured | `true` (ไม่แสดง path) |
| Scheduler enabled | `false` |
| Scheduler cron / timezone (default) | `0 2 * * *` / `Asia/Bangkok` |

### Checkpoint preservation

- ตรวจ `inspectCheckpointSnapshot()` แบบ non-mutating: `status = valid`, `reasonCode = null`
- SHA-256 และ mtime ของไฟล์ checkpoint ก่อนและหลังแก้ไขตรงกันทุกประการ:
  - `sha256 = dd28b168a58b1c143a3cda1494e65426f7157ffacd7e9088c5e8f36632439889`
  - ไม่มีการลบ ย้าย หรือแก้ไข checkpoint

## 4. ไฟล์ที่แก้ไข

- `server/.env` — แก้เฉพาะ `META_SYNC_PAGE_SIZE`, `META_SYNC_MAX_PAGES`, `META_SYNC_RETRY_COUNT`
- `Report/PHASE_5_8_4_FULL_HISTORICAL_SYNC_CONFIG_PREPARATION.md` — รายงานฉบับนี้

ไม่ได้แก้ไฟล์อื่น (การเปลี่ยนแปลง `vite.config.ts` ก่อนหน้านี้ไม่เกี่ยวข้องกับ Phase นี้และไม่ได้แตะ)

## 5. การยืนยันความปลอดภัย

- ไม่ได้อ่าน/แสดงค่า Token, Secret, รหัสผ่าน หรือข้อมูลลับจาก `server/.env`
- ไม่ได้เรียก Meta Graph API
- ไม่ได้เริ่ม Sync
- ไม่ได้เขียนข้อมูลลงฐานข้อมูล
- ไม่เปิด Scheduler (`enabled = false`)
- ไม่แก้ไข Checkpoint
- ไม่แก้ไข `SyncService` หรือ Database schema

## 6. ความพร้อมสำหรับขั้นตอนถัดไป

**พร้อมสำหรับขั้นตอนตรวจสอบ Meta Token** (เช่น ตรวจอายุ token / permission ผ่านขั้นตอนที่ได้รับอนุญาตแยกต่างหาก) เนื่องจาก configuration โหลดค่าที่กำหนดได้ถูกต้องครบถ้วน และ local state/checkpoint ยังอยู่ในสภาพพร้อม resume เดิม

หมายเหตุ: การตรวจสอบนี้ยังไม่ยืนยันว่า Meta token ยังไม่หมดอายุหรือมี permission ครบ — ต้องดำเนินการในขั้นตอนถัดไปและยังคงห้ามแสดงค่า token ใน log
