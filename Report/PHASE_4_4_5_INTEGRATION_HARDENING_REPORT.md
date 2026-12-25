# Phase 4.4.5 — Frontend Integration Hardening Report

วันที่: 2026-12-18

## 1. ปัญหาที่พบและการแก้ไข

| ปัญหา | การแก้ไข |
|---|---|
| Dashboard/Topics/Reports ตรวจ Cache ก่อน invalidate request เดิม ทำให้ response เก่าอาจเขียนทับ Cache hit | เพิ่ม `requestControl.ts`; ทุกครั้งที่เลือก Query จะ abort controller เดิมและเพิ่ม request generation ก่อนตรวจ Cache เมื่อใช้ Cache ค่า generation ใหม่ทำให้ response เก่าหมดสิทธิ์อัปเดต State |
| Weekly date ใช้ local `Date` และ `toISOString()` จึงเสี่ยงเลื่อนวันเมื่อ timezone ไม่ใช่ UTC | เพิ่ม date-only arithmetic ใน `dateOnly.ts`; คำนวณย้อนหลัง 6 วันด้วยปฏิทินโดยตรง ไม่สร้าง Date key ผ่าน UTC |
| Posts/Categories requests อาจทำงานต่อเมื่อออกจากหน้า Posts | เมื่อ `activeMenu` เปลี่ยนออกจาก Posts จะ invalidate request generation และ abort ทั้งสอง controller พร้อมปิด Loading; ข้อมูล Categories ที่โหลดสำเร็จแล้วไม่ถูกล้าง |

## 2. ไฟล์ที่เปลี่ยน

- `src/App.tsx` — ผูก request control สำหรับ Dashboard, Topics, Reports และยกเลิก Posts/Categories เมื่อออกจากหน้า Posts
- `src/components/ReportsView.tsx` — ใช้ Weekly date window จาก date-only helper
- `src/services/requestControl.ts` — helper สำหรับ abort/invalidate generation, cache lookup ที่รองรับ bypass และตรวจ request ล่าสุด
- `src/services/dateOnly.ts` — calendar arithmetic สำหรับ date-only strings และ weekly range
- `tests/phase-4-4-5-hardening.test.mjs` — Isolated tests ด้วย Node built-in test runner
- `PHASE_4_4_5_INTEGRATION_HARDENING_REPORT.md` — รายงานนี้

ไม่มีการเพิ่ม Dependency หรือเปลี่ยน API/Backend, Database, Firebase config, UI layout หรือ Data Source

## 3. Cache Race และ Retry

Dashboard, Topics และ Reports เรียก `beginLatestRequest()` ก่อนตรวจ Cache เสมอ ฟังก์ชันจะ abort request ก่อนหน้าและเลื่อน generation หาก Query อยู่ใน Cache จะนำค่ามาแสดงโดยไม่ส่ง API request ใหม่; response ของ Query ที่ถูกยกเลิกจะไม่ผ่าน `isLatestRequest()` จึงไม่เขียน State

Retry ยังคงส่ง `retry=true`; `getCachedValue(..., true)` คืน cache miss เพื่อให้ Retry ส่ง GET ใหม่ ส่วน cache size เดิมยังจำกัด 12 entries ต่อหน้าตามเดิม ไม่มี API request เพิ่มจาก cache hit

Posts/Categories ใช้ request sequence ของตนเอง เมื่อนำทางออกจาก Posts จะเพิ่ม sequence ก่อน abort ทำให้ catch/finally ของ request ที่ยกเลิกไม่มีสิทธิ์เปลี่ยน State หลังจากนั้น Loading ถูกปิดโดย navigation effect โดยตรง เมื่อกลับหน้า Posts จะเรียก Posts ใหม่ตาม filter เริ่มต้น และ Categories โหลดใหม่เฉพาะกรณีที่ยังไม่เคยโหลดสำเร็จหรือผู้ใช้ Retry

## 4. Weekly Date Range

`getWeeklyDateWindow(endDate)` ตรวจรูปแบบและความถูกต้องของวัน แล้วลบ 6 วันด้วย calendar arithmetic โดยตรง ช่วงจึงมี 7 วันรวมวันสิ้นสุด และไม่มีการแปลงผ่าน UTC หรือ local midnight

- `2026-12-18` → `2026-12-12` ถึง `2026-12-18`
- ข้ามเดือน: `2026-03-03` ลบ 6 วัน → `2026-02-25`
- ข้ามปี: `2026-01-03` → `2025-12-28` ถึง `2026-01-03`
- ทดสอบด้วย `TZ=Asia/Bangkok` และ `TZ=UTC`; ผล date range เหมือนกัน

Daily และ Monthly range ไม่ได้เปลี่ยน

## 5. ผลการทดสอบ

รัน `node --experimental-strip-types --test tests/phase-4-4-5-hardening.test.mjs`:

| กรณี | ผล |
|---|---|
| Query A กำลังโหลด → Query B กำลังโหลด → กลับไป Cache A → B ตอบกลับทีหลัง | ผ่าน; Cache A ยังคงเป็น State ล่าสุด |
| Abort และ stale-response generation guard | ผ่าน |
| Retry ข้าม Cache และเริ่ม generation ใหม่ | ผ่าน |
| Abort requests ของ Posts และ Categories เมื่อออกจากหน้า | ผ่าน; signal ถูก abort และ generation เก่าหมดสิทธิ์ |
| Weekly วันที่ 2026-12-18 | ผ่าน; 2026-12-12 ถึง 2026-12-18 |
| ข้ามเดือนและปี | ผ่าน |
| ผลไม่เปลี่ยนตาม Asia/Bangkok/UTC | ผ่าน |

Validation เพิ่มเติม:

- `npm run lint` — ผ่าน (`tsc --noEmit`)
- `npm run server:typecheck` — ผ่าน
- `npm run build` — ผ่าน; ยังมี Vite warning เดิมเรื่อง `__dirname` และ bundle ใหญ่กว่า 500 kB
- `git diff --check` — ผ่าน; Git แสดงคำเตือน line ending เดิมของ `src/services/apiClient.ts`

## 6. Data Flow และผลกระทบ

- Posts ยังคงใช้ PostgreSQL API
- Dashboard, Topics และ Reports ยังคงแสดงข้อมูล Firestore
- Export Excel, HTML และ Print ยังคงใช้ Legacy Data
- ไม่มีการนำ API data ไปผสมกับ Legacy State
- ไม่เพิ่ม Firestore Reads/Writes
- ไม่มีการเรียก Backend จริง, PostgreSQL, Firebase/Firestore หรือ Meta API ในการทดสอบนี้
- ไม่มี Database Writes, Facebook Sync หรือ Seed

## 7. ข้อจำกัด

- Isolated tests ตรวจ request generation/cache behavior และ abort helper โดยไม่ mount React component; การทดสอบ HTTP จริงไม่อยู่ในขอบเขต Phase นี้
- PostgreSQL ยังไม่มี Posts ตามรายงานก่อนหน้า จึงยังไม่มี populated response สำหรับทดสอบ data path ที่มีโพสต์จริง
- Cache ยังไม่มี TTL; อายุข้อมูลในหน่วยความจำไม่ได้เปลี่ยนใน Phase นี้
- ผลลัพธ์จาก Retry เป็นการ GET ใหม่ตามเจตนาผู้ใช้

จบเฉพาะ Phase 4.4.5; ไม่ได้เริ่ม Phase 5
