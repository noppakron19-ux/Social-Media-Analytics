# Phase 5.4.8.4.1 — PostgreSQL Connection Troubleshooting (Read-only)

**Date:** 2026-12-25  
**Project:** `C:\Users\thato\OneDrive\Desktop\SocialAnalyze\Social-Media-Analytics`  
**Scope:** Read-only local environment diagnosis only. No verifier rerun, no ingestion, no external API call, no configuration or database modification.

## สรุปผลการวินิจฉัย

**สาเหตุที่เป็นไปได้สูงสุด: PostgreSQL ไม่ได้ทำงานอยู่ในเครื่องนี้ และ Docker daemon/engine ไม่ได้ทำงานอยู่ด้วย**

หลักฐานสำคัญ:

1. ไม่มี process `postgres` / `pg_ctl` / `postmaster` ทำงานอยู่
2. ไม่มี Windows Service ที่เกี่ยวกับ PostgreSQL/Docker ลงทะเบียนหรือทำงานอยู่
3. ไม่มี TCP port 5432 รับ connection ในเครื่อง (`Get-NetTCPConnection` และ `netstat` ไม่พบ)
4. `Test-NetConnection` ไปยัง `127.0.0.1:5432` และ `localhost:5432` ได้ `False` ทั้งคู่
5. คำสั่ง `docker ps -a` ล้มเหลวเพราะเชื่อมต่อ Docker daemon ไม่ได้ (`npipe:////./pipe/dockerDesktopLinuxEngine` ไม่พบ) และไม่พบ process Docker ที่ทำงานอยู่
6. การตั้งค่า `PGHOST`/`PGPORT` ที่มีผลจริงในฝั่ง Backend **อยู่ในกลุ่ม loopback และ port 5432** จึงไม่ตรงกับปัญหา config host ผิดเหมือนการตรวจใน Phase 5.4.6

ดังนั้น `ECONNREFUSED` จาก `pool.connect` ใน Phase 5.4.8.4 เกิดจากไม่มีอะไรรับ connection ที่ port 5432 ของเครื่องนี้ ไม่ใช่ข้อผิดพลาดเรื่อง credential หรือ schema

**สถานะ readiness: ยัง BLOCKED จนกว่า PostgreSQL จะเริ่มทำงานและตรวจสอบแบบ read-only ผ่าน**

## 1. Docker Container Status

คำสั่งที่ตรวจ (read-only):

```powershell
docker ps -a --format "table {{.ID}}\t{{.Names}}\t{{.Image}}\t{{.Status}}\t{{.Ports}}"
```

ผลลัพธ์:

```text
failed to connect to the docker API at npipe:////./pipe/dockerDesktopLinuxEngine;
the daemon may not be running: open //./pipe/dockerDesktopLinuxEngine:
The system cannot find the file specified.
DOCKER_EXIT=1
```

- ไม่สามารถแสดงรายการ container ได้ เนื่องจาก Docker daemon/engine ไม่ได้ทำงาน
- ไม่พบ process ที่เกี่ยวข้องกับ Docker (`docker`, `com.docker.*`) ในรายการ process
- ไม่พบ Windows Service ที่เกี่ยวกับ Docker
- ยัง **ไม่สามารถยืนยัน** สถานะ container หรือภาพรวมของ container ได้ (เพราะตรวจไม่ได้ ไม่ใช่ยืนยันว่าไม่มี container อยู่)

## 2. PostgreSQL Port Mapping

- ตรวจสอบ port mapping ของ container โดยตรงไม่ได้ เนื่องจาก Docker daemon ไม่ทำงาน
- จากข้อมูล Docker ที่มีอยู่: ไม่มี Docker engine/process ให้ container ทำงานหรือจับ port mapping ได้
- ต้องเริ่ม Docker Desktop/engine ก่อน (หลังได้รับอนุญาต) จึงจะตรวจ `docker ps -a`, `docker port <container>` หรือ `docker inspect` เพื่อดู mapping ว่า map ไปที่ host port 5432 ถูกต้องหรือไม่

## 3. Port 5432 Listening Status

| การตรวจ | ผล |
|---|---|
| `Get-NetTCPConnection -LocalPort 5432 -State Listen` | ไม่พบรายการ (ไม่มี process ใด listen ที่ 5432) |
| `netstat -ano -p tcp` กรอง `:5432` | ไม่พบรายการ |
| `Test-NetConnection 127.0.0.1 -Port 5432` | `False` |
| `Test-NetConnection localhost -Port 5432` | `False` |

สรุป: **ไม่มี TCP listener ที่ port 5432 ทั้งบน loopback และอินเทอร์เฟซที่ตรวจได้** รองรับ `ECONNREFUSED` โดยตรง

## 4. PostgreSQL Service / Process Status

| การตรวจ | ผล |
|---|---|
| PostgreSQL processes (`postgres`, `pg_ctl`, `postmaster`) | ไม่พบ process ทำงาน |
| Windows services (`*postgre*`, `*pgsql*`) | ไม่พบ service ที่ลงทะเบียน/ทำงาน |
| Docker-related processes/services | ไม่พบ |

สรุป: ไม่มีหลักฐานของ PostgreSQL ที่กำลังทำงานทั้งในรูปแบบ native service และ Docker บนเครื่องนี้

## 5. Backend PGHOST / PGPORT Configuration Status

ตรวจสอบเฉพาะการจัดประเภทและความสอดคล้อง โดย **ไม่พิมพ์ค่า secret หรือค่า environment ทั้งหมด**

| รายการ | ผล |
|---|---|
| มีไฟล์ `server/.env` | มี |
| `PGHOST` มีอยู่ใน `server/.env` | มี |
| ประเภทของ `PGHOST` ในไฟล์ | loopback (ไม่ใช่ hostname ภายนอก และไม่มี port ปนอยู่ในค่า) |
| `PGHOST` จาก process environment | ไม่มี |
| `PGHOST` ที่มีผลจริง | loopback |
| มี colon/whitespace ผิดปกติใน `PGHOST` | ไม่มี |
| `PGPORT` ใน `server/.env` | 5432 (ตรงกับค่าที่คาดหวัง) |
| `PGPORT` จาก process environment | ไม่มี |
| `PGPORT` ที่มีผลจริง | 5432 |
| `PGDATABASE` ที่มีผลจริง | `social_analytics` |
| `PGSSLMODE` ที่มีผลจริง | `disable` |
| `PGUSER` / `PGPASSWORD` | มีค่ากำหนดไว้ (ไม่แสดงค่า) |
| `TRACKED_FACEBOOK_PAGE_ID` | มีค่ากำหนดไว้ (ไม่แสดงค่า) |

ตรวจสอบโค้ดที่เกี่ยวข้อง:

- `server/src/config/env.ts` โหลด `server/.env` และกำหนด `pg.host`, `pg.port` จาก environment
- `server/src/db/pool.ts` ส่งค่า `env.pg.host` และ `env.pg.port` เข้า `new Pool(...)` โดยตรง
- ค่า config ปัจจุบันในฝั่ง Backend **สอดคล้องกับ loopback:5432** ไม่พบหลักฐานว่า host/port ตั้งผิดในรอบนี้

> หมายเหตุ: จากการตรวจ Phase 5.4.6 ก่อนหน้ามีปัญหา effective `PGHOST` ไม่ใช่ loopback แต่จากการตรวจครั้งนี้ ค่าในไฟล์ได้เป็น loopback แล้ว และ process environment ไม่ได้ override ค่า

## 6. สาเหตุที่เป็นไปได้ เรียงตามหลักฐาน

1. **PostgreSQL ไม่ได้เริ่มทำงานในเครื่อง (หลักฐานหนักที่สุด)**
   - ไม่มี process PostgreSQL, ไม่มี service, ไม่มี listener ที่ 5432
   - สอดคล้องกับ `ECONNREFUSED` ที่ได้จาก `pool.connect` โดยตรง

2. **Docker Desktop / Docker engine ไม่ได้ทำงาน**
   - `docker ps -a` เชื่อมต่อ named pipe ของ Docker Desktop ไม่ได้
   - ไม่พบ process/service ของ Docker
   - หาก PostgreSQL ถูกออกแบบให้รันใน Docker container ผ่าน port mapping 5432 การที่ Docker ไม่ทำงานทำให้ไม่มี container และไม่มี port mapping ทำงาน

3. **Container ไม่ได้ถูกสร้าง/ไม่ได้ผูก port mapping (ยังตรวจไม่ได้จนกว่า Docker จะทำงาน)**
   - ต้องตรวจ `docker ps -a` และ port mapping หลัง Docker engine ทำงาน
   - ปัจจุบันไม่มีหลักฐานยืนยันเรื่อง mapping เพราะคำสั่ง Docker ล้มเหลวก่อน

4. **PostgreSQL ถูกติดตั้งในสภาพแวดล้อมอื่น (เช่น WSL หรือเครื่องอื่น) แต่ Backend ถูกตั้งให้เชื่อม loopback ของ Windows**
   - ยังไม่ได้ตรวจ WSL/remote เพิ่มเติมในรอบนี้
   - หากเป็นกรณีนี้ ต้องตรวจให้แน่ใจว่า PostgreSQL listening ในตำแหน่งที่ Backend มองเห็นได้จริง

5. **Configuration mismatch (โอกาสต่ำจากหลักฐานปัจจุบัน)**
   - `PGHOST` เป็น loopback, `PGPORT` เป็น 5432, `PGDATABASE` เป็น `social_analytics`, `PGSSLMODE=disable`
   - ไม่พบ process environment override ค่า host/port

## 7. แนวทางแก้ไขที่แนะนำ (ยังไม่ลงมือแก้ไข)

เรียงตามลำดับ:

1. **ตรวจและเริ่ม PostgreSQL ให้ทำงาน**
   - หากใช้ Docker: เปิด Docker Desktop หรือเริ่ม Docker engine ให้พร้อม แล้วตรวจ `docker ps -a` ว่ามี container PostgreSQL และสถานะ `Up`
   - ตรวจ port mapping ว่ามี `5432->5432` (หรือ map ไป host port 5432 ให้ตรงกับ `PGPORT`) และไม่มี container อื่นจับ port ซ้ำ
   - หากใช้ PostgreSQL แบบ native: ตรวจว่ามี service/instance ถูกติดตั้งและเริ่มทำงาน แล้วตรวจว่ามี listener ที่ 5432

2. **ตรวจสอบว่ามี PostgreSQL process ฟังที่ 5432 จริง**
   - ตรวจด้วย `Get-NetTCPConnection -LocalPort 5432 -State Listen` หรือ `Test-NetConnection` หลังเริ่มระบบ
   - ต้องได้ผลเป็น listening/True ก่อนจึงจะรัน verifier ต่อได้

3. **หลีกเลี่ยงการแก้ secret หรือแก้ `server/.env` โดยไม่จำเป็น**
   - จากการตรวจ ค่า host/port ใน config ดูถูกต้องแล้ว จึงไม่ควรเปลี่ยน credential หรือยิงคำสั่งทดสอบที่ทำให้เกิดความเสี่ยง
   - หากจะแก้ไข config ใด ๆ ให้ผู้ใช้อนุมัติแยกต่างหากและไม่พิมพ์ค่า secret

4. **เมื่อ PostgreSQL พร้อมแล้ว**
   - ขออนุญาตรัน `npm run server:verify-db` อีกครั้งเพียงครั้งเดียว
   - ต้องได้ `status: "verified"` และ exit code 0 ก่อนพิจารณา Phase live ingestion ต่อไป
   - ห้ามรัน `npm run server:sync-postgres` จนกว่า verifier จะผ่าน

## 8. Safety Confirmation

- ไม่ได้รัน `npm run server:verify-db` ซ้ำ
- ไม่ได้รัน `npm run server:sync-postgres`
- ไม่ได้เรียก Meta Graph API, Firebase หรือ Firestore
- ไม่ได้เริ่ม/หยุด/รีสตาร์ท Docker หรือสร้าง/แก้ไข container
- ไม่ได้แก้ไข `server/.env`, source code, schema หรือข้อมูลฐานข้อมูล
- ไม่ได้อ่านหรือแสดง Password, Access Token, Secret, connection string หรือ environment ทั้งหมด
- การตรวจสอบทั้งหมดเป็น read-only local diagnostics เท่านั้น

**หยุดหลังการตรวจสอบเสร็จตามข้อกำหนด — ยังไม่เริ่ม Phase ถัดไป**
