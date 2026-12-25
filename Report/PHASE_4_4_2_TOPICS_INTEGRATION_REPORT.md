# Phase 4.4.2 — Topics API Integration Preparation Report

## 1. สรุป
ฟ
เพิ่ม Topics API Adapter และโหลด `GET /api/v1/topics` เป็น Data Flow แยกจาก Topics เดิม หน้า Topics ที่ผู้ใช้เห็นยังรับ `legacyPosts`, `pages` และ static taxonomy ตาม Firestore flow เดิม ข้อมูล API เก็บใน `topicsApiData` เท่านั้นและไม่ได้ส่งให้ `TopicsView`

## 2. ไฟล์ที่เปลี่ยนแปลง

| ไฟล์ | รายละเอียด |
| --- | --- |
| `src/services/topicsApiMapper.ts` | เพิ่ม `mapTopicsApiToViewModel()` สำหรับ Categories, Keywords, Analysis Status, Monthly Trend, Nullable Fields และ Date/Timezone |
| `src/App.tsx` | เพิ่ม API state, โหลด Topics API เมื่อเปิด Topics, cache ตาม Query Parameters, AbortController, request sequence, Error และ Retry; คง props ของ `TopicsView` จาก Legacy Data เดิม |
| `PHASE_4_4_2_TOPICS_INTEGRATION_REPORT.md` | รายงานผล Phase นี้ |

ไม่มีการแก้ `TopicsView.tsx`, Dashboard, Reports, API Client, Backend หรือ Database Schema

## 3. Data Flow ก่อนและหลัง

**ก่อน:** App โหลด Posts จาก Firestore สูงสุด 50 รายการ พร้อม Post Analysis; `TopicsView` deduplicate ตาม Post ID, เลือกเฉพาะ `analyzed` แล้วคำนวณ Category Summary, Percentage, Average Likes, Keywords, Monthly Trend และ Engagement ใน Browser

**หลัง:** Topics UI ยังคงทำงานแบบเดิมทุกประการ ส่วน API ทำงานแยกเมื่อเข้า Topics:

`GET /api/v1/topics` → `mapTopicsApiToViewModel()` → `topicsApiData`

API State ไม่ถูกส่งเข้า TopicsView และไม่รวมกับ Legacy Posts/Analysis จึงไม่มีการปะปนจำนวนเต็มช่วงจาก PostgreSQL กับตัวเลขที่คำนวณจาก Firestore สูงสุด 50 Posts

## 4. DTO Mapping

- `totalPosts` และ `analyzedPosts` คงค่าที่ Backend สรุปมา ไม่คำนวณใหม่
- Category Summary เก็บ `id`/`categoryId` เป็น PostgreSQL UUID จริง; ถ้าเป็น Unclassified จะคง `null`; ชื่อและคำอธิบายมาจาก API
- `count`, `percentage`, `avgLikes`, `topKeywords` คงค่าจาก API; `avgLikes: null` และ `description: null` ไม่แปลงเป็นศูนย์หรือข้อความจำลอง
- สี Category ใช้ taxonomy เดิมโดยจับคู่จากชื่อแบบตรงกันเท่านั้น; สี fallback เป็น `#64748B`; ไม่มีการนำ `cat-1` ถึง `cat-10` ไปแทน UUID
- `keywordsSummary` และ per-category `topKeywords` มาจาก API เท่านั้น ไม่มีการสร้าง Keyword ใหม่
- `analysisStatus` คงจำนวนต่อ Status ที่ Backend ส่ง รวม key ที่ไม่รู้จักโดยไม่สร้างค่าเอง
- `monthlyTrend` เก็บเดือน `YYYY-MM`, ชื่อ Category, count และ UUID/null ตาม API; ไม่แปลงเป็น Date ใน Browser
- `filters` เก็บ `startDate`, `endDate`, `categoryId` และ `timeZone` จาก `meta`; วันที่ไม่ถูกแปลงผ่าน UTC และตรวจว่า timezone เป็น `Asia/Bangkok`
- `engagementSummary` เป็น `null` เพราะ Topics API ไม่มีผลรวม Likes/Shares/Comments; API มีเพียง Average Likes ต่อ Category ซึ่งยังเก็บแยกใน Category Summary

## 5. API State, Cache และ Request Control

ใช้ `getTopics(filters, { signal })` โดยรองรับ `startDate`, `endDate`, `categoryId` ตาม `TopicsQueryParams` เมื่อเปิด Topics จะขอข้อมูลโดยไม่มี Filters เพราะ UI ปัจจุบันไม่มีตัวกรองวันที่/หมวดหมู่ หากมีการต่อ UI Filter ในอนาคต Loader รองรับการส่ง Query เหล่านี้

Cache ใช้ชุด Query Parameters เป็น Key และจำกัด 12 รายการ Retry ข้าม Cache; การเปลี่ยนหน้า/Unmount ยกเลิก Request ที่ยังทำงาน และ request sequence ป้องกันผลเก่าทับผลใหม่ Error/Loading/Retry แยกจากสถานะ Firestore ผ่าน API State และ status/Retry สำหรับ screen reader โดยไม่เปลี่ยน Layout

## 6. ผลการทดสอบ

เรียก GET จริงกับ PostgreSQL ด้วย `startDate=2025-12-18` และ `endDate=2026-12-18`; ส่ง Response จริงผ่าน Adapter:

- HTTP 200, `success=true`
- `meta` คืน Date Range ตามคำขอและ `timeZone=Asia/Bangkok`
- `totalPosts=0`, `analyzedPosts=0`
- Category Summary 10 รายการ; ทั้ง 10 เป็น count 0 และมี UUID ที่ผ่านรูปแบบ PostgreSQL UUID
- `avgLikes` เป็น null ทั้ง 10 รายการและ Adapter คง null ไว้
- Analysis Status: failed/pending/completed เป็น 0
- Keywords Summary และ Monthly Trend ว่าง
- ไม่มี Unclassified row ในผลจริงรอบนี้ เพราะไม่มี Posts; จึงยังทดสอบการคง `id=null` ของ Unclassified กับข้อมูลจริงไม่ได้
- ไม่มีข้อมูลจริงสำหรับตรวจ Keywords, Trend ที่มีค่า, หรือ Analysis Status ที่ไม่เป็นศูนย์

การตรวจอื่น:

- `npm run lint` ผ่าน (`tsc --noEmit`)
- `npm run build` ผ่าน; มี Vite warning เดิมเรื่อง `__dirname` และ Bundle เกิน 500 kB
- `git diff --check` ผ่าน; Git แสดงคำเตือน line ending ของไฟล์เดิม `src/services/apiClient.ts`
- ESLint config ปัจจุบันไม่ครอบคลุม React/TypeScript; `npm run lint` เป็น TypeScript typecheck

การทดสอบ Backend ใช้ GET เท่านั้น ไม่มี Database Writes, Firestore/Meta API calls, Sync หรือ Seed

## 7. ผลกระทบต่อ Dashboard, Reports และค่าใช้จ่าย

Dashboard และ Reports ไม่ได้แก้ไขและ Data Flow เดิมยังอยู่ครบ การเพิ่ม API request เกิดเฉพาะเมื่อเปิดหน้า Topics; การกลับเข้าหน้าเดิมใช้ cache สำหรับ Query เดิม การ Retry เป็น GET ใหม่ตามการสั่งของผู้ใช้ ไม่มีการเพิ่ม Firestore Reads/Writes

Topics endpoint ปัจจุบันทำ Page lookup และ Aggregate SELECT ใน PostgreSQL; API Response ยังไม่ถูกใช้แสดง UI ใน Phase นี้

## 8. ข้อจำกัดที่เหลือ

- Topics UI ปัจจุบันไม่มี Date/Category Filters จึงทดสอบ API จริงเฉพาะ Date Range ได้; Category UUID filter มีใน Loader/DTO แต่ยังไม่ได้ทดสอบด้วย UUID จากข้อมูลจริง
- ฐานไม่มี Posts จึงทดสอบได้เฉพาะ Empty Posts result, Category rows ที่ count 0 และ `avgLikes=null`
- Unclassified ที่มีข้อมูล, Keywords/Monthly Trend ที่มีค่า และตัวเลขวิเคราะห์จริงยังยืนยันไม่ได้
- Engagement API ไม่มี total Likes/Shares/Comments; Adapter ระบุ unavailable แทนการคำนวณจาก Legacy 50 Posts
- หยุดหลัง Phase 4.4.2; ยังไม่ได้เริ่ม Phase 4.4.3
