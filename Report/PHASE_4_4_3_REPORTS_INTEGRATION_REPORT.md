# Phase 4.4.3 — Reports API Integration Preparation Report

## 1. สรุป

เพิ่ม Reports API Adapter และแยก Data Flow สำหรับ PostgreSQL Reports API แล้ว Reports UI ที่ผู้ใช้เห็นและ Export ปัจจุบันยังใช้ Firestore/Legacy Data ตามเดิม API Preview เก็บไว้ใน `reportsApiData` เท่านั้น ไม่ถูกส่งเข้า `ReportsView` และไม่ผสมกับ Legacy Posts/Stats

## 2. ไฟล์ที่เปลี่ยนแปลง

| ไฟล์ | รายละเอียด |
| --- | --- |
| `src/services/reportsApiMapper.ts` | แปลง Reports DTO เป็น ViewModel; รักษา Preview Metadata, Nullable Fields, Aggregate/Preview แยกกัน และระบุความเข้ากันได้กับ Export เดิม |
| `src/App.tsx` | เพิ่ม API state, query cache, AbortController, request sequence, Error/Retry; เก็บผลแยกจาก Legacy State และยกเลิกคำขอเมื่อออกจากหน้า Reports |
| `src/components/ReportsView.tsx` | ส่ง Report Type และ Date Range ที่ผู้ใช้เลือกให้ App เพื่อเรียก API; ไม่เปลี่ยน Data Source ที่ UI หรือ Export ใช้ |
| `PHASE_4_4_3_REPORTS_INTEGRATION_REPORT.md` | รายงานผล Phase นี้ |

ไม่มีการแก้ `exportService.ts`, Dashboard, Topics, Backend Routes, PostgreSQL Schema หรือ Firebase Configuration

## 3. Data Flow ก่อนและหลัง

**ก่อน:** ReportsView รับ Legacy Posts, Pages, Daily Stats และ Monthly Stats จาก Firestore; ใช้ Stats คำนวณ Total/Category/Peak Day/Previous Month และใช้ Legacy Posts ที่โหลดอยู่สูงสุด 50 รายการเป็น Preview/Export List

**หลัง:** Data Flow ที่แสดงผลและ Export ยังเหมือนเดิม ส่วน API เพิ่มทางแยก:

`ReportsView reportType/dateWindow` → `GET /api/v1/reports` → `mapReportsApiToViewModel()` → `reportsApiData`

API State ไม่ถูกส่งเข้า `ReportsView`, Export Excel/HTML หรือ Print จึงไม่มีตัวเลขจากสองแหล่งปะปนกัน และประวัติรายงานเดิมยังคงไม่ถูกสร้างหรือเติมข้อมูล

## 4. Request, Date Range และ Timezone

ReportsView ส่ง `reportType`, `startDate`, `endDate` ตามหน้าต่างวันที่ที่เลือก:

- Daily: วันเริ่มและวันสิ้นสุดเป็นวันเดียวกัน
- Weekly: 7 วันรวมวันสิ้นสุด
- Monthly: วันแรกถึงวันสุดท้ายของเดือน

API Request ใช้ `getReports(filters, { signal })` และ Mapper ตรวจ `Asia/Bangkok`, Date Range และ half-open interval metadata `[startDate, endDate + 1 day)` โดยคง Date keys เป็น `YYYY-MM-DD` ไม่เลื่อนผ่าน UTC

Cache key ประกอบด้วย Report Type และ Date Range จำกัดไว้ 12 Query; Retry ข้าม Cache การเปลี่ยน Tab/Date ส่ง Query ใหม่ ส่วน AbortController/request sequence กันคำตอบเก่าทับผลใหม่และยกเลิก request เมื่อออกจากหน้า Reports

## 5. Aggregate และ Preview Mapping

- `preview.overview.totalPosts`, `averagePostsPerDay`, `spanDays` มาจาก Backend Aggregate; Adapter ไม่คำนวณซ้ำ
- Daily/Monthly Stats, Post Type Breakdown, Category Breakdown, Workload, Peak Day และ Previous Month Comparison คงค่าจาก API; category UUID/null และ nullable percentage/Peak Day ยังคงตามจริง
- Preview Posts ถูกแยกเป็น `preview.posts` และไม่ใช้คำนวณ Total Posts, Category Breakdown หรือ Aggregate ใด ๆ
- `meta.previewOnly`, `snapshotSaved`, `historyIncluded`, `postListLimit`, `postListCount`, `postListTruncated` คงค่าจาก Backend; Mapper ตรวจว่า postListCount ตรงกับจำนวน Preview DTO และไม่เกิน Limit แต่ไม่ใช้จำนวนนี้แทน Total Posts
- Nullable Post fields เช่น message, imageUrl, permalinkUrl, engagement counts, categoryId, aiSummary และ analysisStatus ถูกคงไว้ตาม DTO

## 6. Export Compatibility

`exportService.ts` ต้องการ `Post[]` ที่มี `mediaCount` และ `FacebookPage[]` แบบเต็ม แต่ Reports API Preview DTO ไม่มี `mediaCount` และมีเพียง Page summary `{pageId, name}` จึงไม่สามารถแปลงเป็น Export Payload เดิมโดยไม่สร้างค่าที่ไม่มีหลักฐาน

Adapter ระบุ `canUseExistingExportPayload: false`, `missingPostFields: ['mediaCount']` และ `pageModelAvailable: false` โดยไม่เติมค่าปลอม การ Export Excel/HTML และ Print PDF ยังคงใช้ Legacy Firestore Data Source เท่านั้น

## 7. ผลการทดสอบ

เรียก Reports API จริงด้วย GET และส่ง Response จริงผ่าน Adapter ทั้งสามประเภท:

| Type | ช่วงวันที่ | HTTP | Total Posts | Preview Count | ผล Metadata |
| --- | --- | --- | ---: | ---: | --- |
| Daily | 2026-12-18 ถึง 2026-12-18 | 200 | 0 | 0/50 | Preview only, ไม่บันทึก Snapshot, ไม่มี History |
| Weekly | 2026-12-12 ถึง 2026-12-18 | 200 | 0 | 0/50 | Preview only, ไม่บันทึก Snapshot, ไม่มี History |
| Monthly | 2026-12-01 ถึง 2026-12-31 | 200 | 0 | 0/50 | Previous Month เป็น 2026-11, count 0, percentageChange null |

ทุก Response ระบุ `Asia/Bangkok`; `peakDay` เป็น null; `postListTruncated=false`; Export Compatibility เป็น false ตาม DTO ที่ขาดข้อมูลจำเป็น

การตรวจเพิ่มเติม:

- `npm run lint` ผ่าน (`tsc --noEmit`)
- `npm run build` ผ่าน; มี Vite warning เดิมเรื่อง `__dirname` และ Bundle เกิน 500 kB
- `git diff --check` ผ่าน; Git แสดงคำเตือน line ending ของไฟล์เดิม `src/services/apiClient.ts`
- `npm run lint` เป็น TypeScript typecheck; ESLint config ไม่ได้ครอบคลุม React/TypeScript

เนื่องจาก PostgreSQL ไม่มี Posts จึงทดสอบได้เฉพาะ Empty Preview/Zero Aggregate จริง ยังทดสอบการแยก Aggregate ที่มีค่าจาก Preview บางส่วน, nullable fields ใน Post จริง, Peak Day, category/type breakdown ที่มีค่า และ export จาก API ไม่ได้ และไม่ได้ทดสอบ Error/Abort ด้วยการจำลองเครือข่าย

การเรียก Backend ทั้งหมดเป็น GET เท่านั้น ไม่มี Database Writes, Snapshot, History, Firestore/Meta calls, Facebook Sync หรือ Seed

## 8. ผลกระทบและข้อจำกัด

- Dashboard และ Topics ไม่ได้รับการแก้ไขหรือเปลี่ยนพฤติกรรม
- Reports UI และ Export ยังคง Firestore Data Flow เดิม; ไม่มี Firestore Reads/Writes เพิ่ม
- เปิดหน้า Reports/เปลี่ยน Report Type หรือ Date Range จะเรียก Reports API หนึ่งครั้งต่อ Query ที่ยังไม่ cache; Route ใช้ Page lookup SELECT และ Aggregate SELECT
- API Preview สูงสุด 50 Posts ขณะที่ Aggregates ครอบคลุมทั้งช่วง; State ยังคงแยกเพื่อไม่ให้นำ Preview Count ไปแทน Aggregate
- Export จาก PostgreSQL Preview ยังทำไม่ได้อย่างปลอดภัยจนกว่าจะมี `mediaCount` และ page model ที่ Export เดิมต้องใช้ หรือมีการออกแบบ Export contract แยกใน Phase อนาคต
- หยุดหลัง Phase 4.4.3; ยังไม่ได้เริ่ม Phase 4.4.4
