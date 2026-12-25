# Phase 5.4.8.4.3 — PostgreSQL Authentication Diagnostic (Read-only)

**Date:** 2026-12-25  
**Scope:** Read-only diagnosis of PostgreSQL credential configuration mismatch. No verifier rerun, no ingestion, no password change, no `.env` or Docker modification.

## Executive Summary

พบความไม่ตรงกันของ **รหัสผ่าน (PGPASSWORD)** โดยตรง:

- Backend `PGUSER` (effective) **ตรงกับ** container `POSTGRES_USER`
- Backend `PGDATABASE` (effective) **ตรงกับ** container `POSTGRES_DB`
- Backend `PGPASSWORD` (effective) **ไม่ตรงกับ** container `POSTGRES_PASSWORD`

การเปรียบเทียบทำในหน่วยความจำและรายงานเฉพาะผล boolean โดยไม่แสดงค่าจริงของ username, password, หรือ environment ใด ๆ

นี่เป็นหลักฐานสอดคล้องโดยตรงกับ `errorCode: 28P01` (invalid_password) ที่พบใน Phase 5.4.8.4.2

## 1. Backend Credential Source

ตรวจจาก `server/src/config/env.ts` และ `server/src/db/pool.ts`:

| ประเด็น | ผล |
|---|---|
| แหล่งโหลด environment | `loadDotEnv({ path: resolve(currentDir, '../../.env') })` → `server/.env` |
| ลำดับความสำคัญ | `dotenv` ไม่ override ค่าที่มีอยู่แล้วใน `process.env`; ดังนั้น process environment มีสิทธิ์เหนือกว่า `server/.env` |
| การอ่าน `PGUSER` / `PGPASSWORD` | `required('PGUSER')`, `required('PGPASSWORD')` — ต้องมีค่าและ trim แล้วไม่ว่าง |
| การอ่าน `PGDATABASE` | `process.env.PGDATABASE?.trim() || 'social_analytics'` |
| การส่งค่าเข้า pool | `server/src/db/pool.ts` ใช้ `env.pg.host`, `env.pg.port`, `env.pg.database`, `env.pg.user`, `env.pg.password`, `env.pg.sslMode` |

ตรวจ `server/.env` แบบปลอดภัย (ไม่พิมพ์ค่า):

| การตรวจ | ผล |
|---|---|
| มีไฟล์ `server/.env` | มี |
| มี key `PGUSER` | มี |
| ค่า `PGUSER` ไม่ว่าง | ใช่ |
| มี key `PGPASSWORD` | มี |
| ค่า `PGPASSWORD` ไม่ว่าง | ใช่ |
| ค่าเป็น placeholder ของ `.env.example` (`YOUR_LOCAL_DB_USER` / `YOUR_LOCAL_DB_PASSWORD`) | ไม่ใช่ทั้งคู่ |
| มี `PGUSER` ใน process environment (override) | ไม่มี |
| มี `PGPASSWORD` ใน process environment (override) | ไม่มี |
| แหล่งที่มาที่มีผลจริงของ `PGUSER` | `server/.env` |
| แหล่งที่มาที่มีผลจริงของ `PGPASSWORD` | `server/.env` |
| `PGSSLMODE` ที่มีผลจริง | `disable` |

สรุป: credential ที่ Backend ใช้จริงมาจาก `server/.env` เท่านั้น ไม่มี process environment override

## 2. Docker Credential Source

Container metadata ที่ตรวจแบบปลอดภัย (`docker inspect` โดยอ่านเฉพาะ metadata/ชื่อตัวแปร ไม่พิมพ์ค่า):

| รายการ | ผล |
|---|---|
| Container name | `social-analytics-db` |
| Image | `postgres:16` |
| Status | `running` |
| Created | `2026-12-11T08:14:40.355776103Z` |
| StartedAt | `2026-12-25T07:56:22.975400055Z` |
| Port mapping | `5432/tcp -> 5432` |
| Mount | named volume `social_analytics_data` → `/var/lib/postgresql/data` (RW) |
| Compose labels (`com.docker.compose.*`) | ไม่มี |
| `POSTGRES_USER` ถูกกำหนด | มี (ค่าไม่ว่าง) |
| `POSTGRES_PASSWORD` ถูกกำหนด | มี (ค่าไม่ว่าง) |
| `POSTGRES_DB` ถูกกำหนด | มี (ค่าไม่ว่าง) |
| `PGDATA` ถูกกำหนด | มี |

การตรวจหา Docker Compose / config files ในโปรเจกต์และโฟลเดอร์ parent:

- ไม่พบไฟล์ `docker-compose*`, `compose.yaml`, `Dockerfile`, หรือ `init*.sql` ในโปรเจกต์และโฟลเดอร์ parent
- ไม่มี Docker Compose labels บน container
- ดังนั้นค่าที่ container ใช้อยู่ในปัจจุบันคือ environment ของ container ที่ถูกสร้างเมื่อ `2026-12-11` (ไม่พบแหล่ง compose แยกใน workspace); ไม่ได้พิมพ์ค่าจริงของ environment เหล่านั้น

การเปรียบเทียบค่าในหน่วยความจำ (ผลเป็น boolean เท่านั้น):

| การเปรียบเทียบ | ผล |
|---|---|
| Backend `PGUSER` (effective) = container `POSTGRES_USER` | **True** |
| Backend `PGPASSWORD` (effective) = container `POSTGRES_PASSWORD` | **False** |
| Backend `PGDATABASE` (effective) = container `POSTGRES_DB` | **True** |
| Process-env `PGUSER` = container `POSTGRES_USER` | False (ไม่มี process-env override) |
| Process-env `PGPASSWORD` = container `POSTGRES_PASSWORD` | False (ไม่มี process-env override) |

## 3. Database Name Consistency

| การตรวจ | ผล |
|---|---|
| Backend effective `PGDATABASE` เป็น `social_analytics` | **True** |
| Container `POSTGRES_DB` เป็น `social_analytics` | **True** |
| Backend `PGDATABASE` = container `POSTGRES_DB` | **True** |

สรุป: ชื่อฐานข้อมูลตรงกัน ไม่ใช่สาเหตุของปัญหา authentication

## 4. Username Consistency (ไม่แสดงค่าจริง)

| การตรวจ | ผล |
|---|---|
| Backend `PGUSER` มีค่าและไม่ว่าง | ใช่ |
| Container `POSTGRES_USER` มีค่าและไม่ว่าง | ใช่ |
| ค่า `PGUSER` (effective) เท่ากับ `POSTGRES_USER` | **ตรงกัน (True)** |
| ค่าเป็น placeholder ของ template | ไม่ใช่ |

สรุป: ชื่อผู้ใช้ตรงกัน ไม่ใช่สาเหตุหลักของ `28P01` (อย่างไรก็ตาม ยังไม่ได้ทดสอบ login จริงเพราะห้ามรัน verifier ซ้ำ/ห้ามแก้ไข)

## 5. Password Configuration Presence

| การตรวจ | ผล |
|---|---|
| Backend `server/.env` มี `PGPASSWORD` และไม่ว่าง | มี |
| Backend effective `PGPASSWORD` มีค่าและไม่ว่าง | มี |
| Container มี `POSTGRES_PASSWORD` และไม่ว่าง | มี |
| Backend `PGPASSWORD` เป็น placeholder ของ template | ไม่ใช่ |
| **Backend `PGPASSWORD` = container `POSTGRES_PASSWORD`** | **ไม่ตรงกัน (False)** |
| Process environment override `PGPASSWORD` | ไม่มี |

สรุป: ทั้งสองฝั่งมีรหัสผ่านกำหนดไว้ แต่ **ค่ารหัสผ่านไม่ตรงกัน** ซึ่งเป็นสาเหตุตรงหน้าและสอดคล้องกับ `28P01` (invalid_password)

## 6. Volume Persistence Status

| รายการ | ผล |
|---|---|
| Volume name | `social_analytics_data` |
| Driver | `local` |
| Scope | `local` |
| CreatedAt | `2026-12-11T08:14:40Z` |
| Mount destination | `/var/lib/postgresql/data` (RW) |
| Container CreatedAt | `2026-12-11T08:14:40.355776103Z` |
| Container StartedAt | `2026-12-25T07:56:22.975400055Z` |
| Volume ถูกสร้างพร้อม container ครั้งแรกหรือไม่ | ใช่ (เวลาใกล้เคียงกันจนถึงระดับวินาที) |
| ใช้ volume เดิมหลังจาก restart หรือไม่ | ใช่ — container ถูก start ใหม่วันที่ 2026-12-25 โดย CreatedAt ยังเป็น 2026-12-11 และ volume เดิมยัง mount อยู่ |

ข้อสรุปด้าน persistence:

- Container ใช้ named volume `social_analytics_data` แบบ persistent ไม่ใช่ ephemeral storage
- Volume ถูกสร้างพร้อม container ตั้งแต่ `2026-12-11` และยังอยู่เมื่อ container ถูก start ใหม่ใน `2026-12-25`
- โดยพฤติกรรมของ official `postgres` image: `POSTGRES_PASSWORD` (และ `POSTGRES_USER`/`POSTGRES_DB`) มีผลตอน **initialize database ครั้งแรก** บน volume ว่างเท่านั้น; หลังจากนั้น role/password จริงจะถูกเก็บใน volume
- ดังนั้นหาก volume ถูก initialize ไปแล้วตั้งแต่ 12-11 รหัสผ่านจริงของ role คือค่าที่ใช้ตอน initialize ไม่ใช่การอ่าน environment ปัจจุบันแบบ dynamic

## 7. สาเหตุที่เป็นไปได้ เรียงตามหลักฐาน

1. **`server/.env` มี `PGPASSWORD` ไม่ตรงกับ container `POSTGRES_PASSWORD` (หลักฐานชี้ชัดที่สุด)**
   - การเปรียบเทียบค่าในหน่วยความจำได้ `False`
   - ทั้ง username และ database ตรงกัน จึงเหลือ password เป็นตัวแปรเดียวที่แตกต่างและทำให้เกิด `28P01`
   - Container ถูกสร้างเมื่อ 12-11 และไม่ได้ถูกสร้างใหม่ (CreatedAt เดิม) จึงมีแนวโน้มสูงว่า `POSTGRES_PASSWORD` ใน container คือค่าตั้งต้น และ `server/.env` อาจเป็นค่าที่ค้าง/ไม่ถูกอัปเดต

2. **Persistent volume เก็บ credential จาก initialize ครั้งก่อน**
   - Volume `social_analytics_data` ถูกสร้างพร้อม container ตั้งแต่ 12-11 และยังใช้ต่อเนื่อง
   - หาก container/volume ถูก initialize ด้วยรหัสผ่านอื่นมาก่อน หรือมีการเปลี่ยน environment โดยไม่ recreate volume รหัสผ่านจริงใน PostgreSQL role จะเป็นค่าเดิมจาก volume ไม่ใช่ค่า environment ปัจจุบัน
   - อย่างไรก็ตาม หลักฐาน CreatedAt ที่ตรงกันชี้ว่า container ไม่ได้ถูกสร้างใหม่ จึงทำให้สมมติฐานนี้เป็นปัจจัยเสริมมากกว่าสาเหตุตรงหน้า

3. **Environment variable ถูก override**
   - ตรวจแล้วไม่มี `PGUSER`/`PGPASSWORD` ใน process environment ของ shell ที่รัน diagnostic
   - จึงไม่มีหลักฐานของ override (โอกาสต่ำ) — แต่ถ้ามี process อื่นรัน Backend ด้วย environment คนละชุด ควรตรวจสอบจาก process environment ของ process นั้นโดยไม่พิมพ์ค่า secret

4. **Backend `PGUSER` ไม่ตรงกับ PostgreSQL role**
   - ตรวจแล้ว `PGUSER` (effective) = container `POSTGRES_USER` → True
   - จึงไม่ใช่สาเหตุหลักจากหลักฐานปัจจุบัน

5. **ชื่อฐานข้อมูลไม่ตรง**
   - ตรวจแล้วทั้งสองฝั่งเป็น `social_analytics` → True
   - จึงไม่ใช่สาเหตุ

6. **ไม่มี Compose configuration ใน workspace ที่ทำให้เกิดความต่าง**
   - ไม่พบไฟล์ compose/docker/init SQL และไม่มี compose labels บน container
   - ค่าที่ใช้คือ container environment ที่ผูกกับ container ตั้งแต่สร้าง

## 8. แนวทางแก้ไขที่ปลอดภัย (ยังไม่ลงมือแก้ไข)

1. **ตัดสินใจแหล่งความจริงของรหัสผ่าน (operator เท่านั้น)**
   - ตรวจสอบ privately ว่าตั้งใจให้รหัสผ่าน PostgreSQL ของ role นี้เป็นค่าที่กำหนดใน container `POSTGRES_PASSWORD` หรือค่าอื่น
   - ห้ามพิมพ์หรือ paste ค่ารหัสผ่านลงในแชท รายงาน หรือ log

2. **กรณีรหัสผ่านที่ถูกต้องคือค่าใน container environment และ volume ถูก initialize ด้วยค่านั้น**
   - ปรับ `PGPASSWORD` ใน `server/.env` ให้ตรงกันโดยใช้ editor/secret manager ในเครื่องแบบส่วนตัว (ต้องได้รับอนุญาตแก้ไข `.env` ก่อน — Phase นี้ไม่ได้แก้)
   - ระวังไม่ให้ค่าไปอยู่ใน shell history หรือ command line
   - หลังปรับแล้วไม่ต้อง restart container

3. **กรณี volume ถูก initialize ด้วยรหัสผ่านเก่าที่ไม่ตรงกับ environment ปัจจุบัน**
   - การแก้ `server/.env` หรือ `POSTGRES_PASSWORD` อย่างเดียวอาจไม่พอ เพราะ environment มีผลเฉพาะ initialization
   - ต้องมีขั้นตอนที่ได้รับอนุมัติแยกต่างหาก เช่น ใช้ผู้ดูแลเปลี่ยนรหัสผ่าน role ผ่าน secure session (เป็น database modification ต้องอนุมัติชัดเจน) หรือจัดการ volume อย่างระมัดระวังตาม procedure ที่อนุมัติแล้ว
   - **ห้ามลบ volume หรือสร้าง container ใหม่เอง** และห้าม ALTER ROLE ใน Phase นี้

4. **ตรวจค่า override ของ process ที่จะรัน verifier จริง**
   - ก่อนรันครั้งถัดไป ให้ operator ยืนยันว่า process/terminal ที่จะรันไม่มี `PGUSER`/`PGPASSWORD` ค้างอยู่ใน environment หรือถ้ามีต้องตั้งใจให้ตรงกัน (โดยไม่พิมพ์ค่า)

5. **ตรวจความสอดคล้องอื่น (ผ่านอยู่แล้ว)**
   - `PGUSER` ตรงกับ `POSTGRES_USER`
   - `PGDATABASE` เป็น `social_analytics` ตรงกับ `POSTGRES_DB`
   - `PGSSLMODE=disable` และ port mapping `5432->5432` ทำงานแล้ว
   - ไม่ควรเปลี่ยน username/database/port เพิ่มเติม

6. **หลังแก้ไข credential ส่วนตัวเรียบร้อย**
   - ขออนุญาตผู้ใช้เพื่อรัน `npm run server:verify-db` อีกครั้งเพียง 1 ครั้ง
   - ต้องได้ `status: "verified"` และ exit code 0 ก่อนพิจารณา Phase ingestion
   - ห้ามรัน `npm run server:sync-postgres` จนกว่า verifier จะผ่าน

## 9. Safety Confirmation

- ไม่ได้รัน `npm run server:verify-db` ซ้ำ
- ไม่ได้รัน `npm run server:sync-postgres`
- ไม่ได้เรียก Meta Graph API, Firebase หรือ Firestore
- ไม่ได้เปลี่ยน Password, ไม่ได้แก้ไข `server/.env`, source code, schema หรือข้อมูลฐานข้อมูล
- ไม่ได้ start/stop/restart Docker, ไม่ได้สร้าง/ลบ container หรือ volume
- ไม่ได้รัน INSERT/UPDATE/DELETE/TRUNCATE/ALTER/DROP ใด ๆ
- การเปิดเผยข้อมูล: รายงานเฉพาะผล boolean การมีอยู่/ความตรงกัน และ metadata ที่ไม่ใช่ secret; ไม่ได้แสดงค่า `PGUSER`, `PGPASSWORD`, `POSTGRES_USER`, `POSTGRES_PASSWORD`, `POSTGRES_DB`, token, connection string หรือ environment ทั้งหมด
- การตรวจทั้งหมดเป็น read-only

**หยุดหลังการตรวจสอบเสร็จตามข้อกำหนด — ยังไม่เริ่ม Phase ถัดไป**
