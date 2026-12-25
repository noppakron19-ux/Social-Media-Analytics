# Phase 4.4.1 — Dashboard Integration Preparation Report

## 1. สรุป

เตรียม Adapter และ Data Flow สำหรับ `GET /api/v1/dashboard` แล้ว โดย Dashboard ที่ผู้ใช้เห็นยังคงแสดงข้อมูลจาก Firestore ผ่าน `liveDailyStats`, `liveMonthlyStats` และ `legacyPosts` เท่านั้น ข้อมูล API ถูกเก็บแยกเป็น `dashboardApiData` และไม่ถูกรวมกับ Firestore หรือส่งไปใช้คำนวณ/แสดง Dashboard ปัจจุบัน

## 2. ไฟล์ที่เปลี่ยนแปลง

| ไฟล์ | รายละเอียด |
| --- | --- |
| `src/services/dashboardApiMapper.ts` | เพิ่ม Adapter จาก Dashboard API DTO ไปยัง `DashboardApiViewModel` และ Daily/Monthly UI models; ตรวจช่วงวันที่, timezone, ตัวเลข, post type และ category summary |
| `src/App.tsx` | เพิ่ม API state แยก, โหลด Dashboard API เมื่อเปิด Dashboard/เปลี่ยน Date Range, ใช้ AbortController และ request sequence, cache ตาม Date Range และเตรียม Retry สำหรับ API แยกจาก Firestore |
| `src/types/analytics.ts` | ขยาย Daily/Monthly summary ให้รองรับ category labels จาก API และ workload counters ที่ API ส่งมา โดย workload fields เป็น optional เพื่อรองรับ Firestore เดิม |
| `src/services/statsAggregationService.ts` | รักษา Category Summary keys ตามชื่อจริงที่ได้รับ แทนการ cast ทุกชื่อเป็น static taxonomy |
| `src/components/DashboardView.tsx` | เปลี่ยนชนิดของ Category color map ให้รองรับชื่อ API ที่ไม่อยู่ใน taxonomy ด้วยสี fallback; ไม่มีการเปลี่ยน Layout หรือ Data Source |
| `PHASE_4_4_1_DASHBOARD_INTEGRATION_REPORT.md` | รายงานผล Phase นี้ |

`getDashboard()` ใน `src/services/apiClient.ts` และ DTO ใน `src/types/api.ts` มีอยู่แล้วจาก Phase 4.2 จึงไม่ต้องแก้ไขสองไฟล์นั้น

## 3. Dashboard Data Flow ก่อนและหลัง

**ก่อน:** App โหลด Posts, Pages และ Daily/Monthly Stats จาก Firestore; `DashboardView` รับ `legacyPosts`, `dailyStats`, `monthlyStats` และคำนวณช่วงวันที่, KPI, Post Type/Category breakdown และการจัดกลุ่มตาม Granularity ใน Browser

**หลัง (Phase 4.4.1):** Data Flow เดิมข้างต้นยังเป็น Data Source ที่ใช้แสดงผลจริง ส่วน API แยกเป็น:

`GET /api/v1/dashboard?startDate=YYYY-MM-DD&endDate=YYYY-MM-DD` → `mapDashboardApiToViewModel()` → `dashboardApiData` (เตรียมไว้ ไม่แสดงแทน Firestore)

เรียก API เมื่อเปิดหน้า Dashboard หรือเปลี่ยน `startDate`/`endDate` เท่านั้น ไม่เรียกซ้ำเมื่อเปลี่ยน Post Type หรือ Granularity เพราะ Backend Contract ไม่มี Query Parameters สองรายการนี้ และ response มี breakdown/series ให้ใช้ใน Phase cutover ต่อไป มี cache ในหน่วยความจำต่อ Date Range; Retry บังคับเรียกใหม่ได้

## 4. KPI, Charts และ Mapping

Dashboard ปัจจุบันใช้:

- KPI จำนวนโพสต์, วันนี้, 7 วัน และเฉลี่ยต่อวัน จาก Firestore Daily Stats และการคำนวณใน `DashboardView.tsx`
- Post Type Breakdown จาก `postTypeSummary` รายวัน
- Trend หลักจาก Daily Stats แล้วจัดกลุ่มเป็น Daily/Weekly/Monthly/Yearly ใน Browser
- Monthly Trend จาก Monthly Stats
- Category Pie จาก Daily `categorySummary`
- Peak-time ปัจจุบันเป็น Array ว่าง; Dashboard API มี `workloadStats` ตามช่วงเวลาและ Adapter เก็บค่าดังกล่าวไว้

Adapter เก็บ `overview` ที่ Backend คำนวณแล้วไว้ตามเดิม โดยไม่ aggregate ซ้ำ; map Daily/Monthly series เป็น `DailyStat[]`/`MonthlyStat[]`; เติมศูนย์เฉพาะ Post Type ที่ไม่มี key ใน summary; เก็บ category keys ตามชื่อ API เพื่อไม่ทิ้งชื่อที่ไม่อยู่ใน static taxonomy; และแมปสีด้วยการเทียบชื่อหมวดหมู่แบบตรงกัน ใช้สี `#64748B` หากไม่พบชื่อ

Dashboard API ส่ง `timeZone: Asia/Bangkok` และ Date keys รูปแบบ `YYYY-MM-DD`/`YYYY-MM`; Adapter คงค่าเหล่านี้เป็น string ไม่แปลงผ่าน UTC หรือ `Date` จึงไม่เลื่อนวัน

Dashboard DTO ไม่มี Field ที่ระบุ Nullable ใน Contract ปัจจุบัน ตัวเลขที่ไม่ถูกต้องหรือวันที่/timezone ไม่รองรับทำให้ Adapter ปฏิเสธ Response และเก็บเป็น API Error แทนการแปลง null เป็นศูนย์โดยไม่ตั้งใจ

`categoryBreakdown` และ Daily/Monthly category summaries ของ Endpoint ส่งชื่อ Category แต่ไม่มี Category UUID จึงยัง map UUID จาก Dashboard response ไม่ได้; UI ปัจจุบันใช้ชื่อ Category สำหรับ Chart อยู่แล้ว การเพิ่ม UUID ต้องรอ Contract/Backend Phase ถัดไป ไม่ได้เรียก Categories API เพิ่มเพื่อหลีกเลี่ยง Query ที่ไม่จำเป็น

## 5. Loading, Error, Retry และ Request Race

เพิ่ม State แยก `dashboardApiData`, `isDashboardApiLoading` และ `dashboardApiError`; Request รับ `AbortSignal`; เปลี่ยน Date Range หรือออกจากหน้า Dashboard จะยกเลิก request เก่า และ request sequence ป้องกันผลเก่าทับผลใหม่ Error ถูกเก็บแยกจาก Firestore error และ Retry ที่เตรียมไว้จะข้าม cache

เนื่องจากยังห้ามสลับ/เพิ่ม UI ของ Dashboard, API loading/error ไม่เปลี่ยน Layout และแจ้ง API error ผ่าน screen-reader-only status พร้อมปุ่ม Retry; ข้อมูลและ Error ของ Firestore ยังคงควบคุมหน้าจอเดิม

## 6. ผลการทดสอบ

| การตรวจสอบ | ผล |
| --- | --- |
| Dashboard GET จริง | HTTP 200, `success=true`, Request Method GET |
| Date Range | Response คืน `2025-12-18` ถึง `2026-12-18` ตาม request |
| Timezone | `Asia/Bangkok` ตรงกับ Contract |
| ข้อมูลจริงที่ตอบกลับ | 0 Posts, 0 Daily rows, 0 Monthly rows, ไม่มี Breakdown/Workload rows |
| Adapter กับ Response จริง | ผ่าน; ได้ Date Range/Timezone ตาม response และเก็บ Overview 0 โดยไม่คำนวณใหม่ |
| `npm run lint` | ผ่าน; Script นี้รัน `tsc --noEmit` |
| `npm run build` | ผ่าน; มี Vite warning เรื่อง `__dirname` และ Bundle เกิน 500 kB |
| `git diff --check` | ผ่าน; มีเพียงคำเตือน line ending ของไฟล์เดิม `src/services/apiClient.ts` |

การทดสอบ Backend ใช้ GET เท่านั้น ไม่มีการเรียก Firestore, Meta API หรือ Database Write เนื่องจากข้อมูล Posts ใน PostgreSQL ว่าง จึงยังทดสอบ mapping ของ Rows/Breakdowns ที่มีค่า, Nullable Runtime Values หรือ Chart กับข้อมูลจริงไม่ได้

ESLint configuration ปัจจุบันมี Firebase Security Rules plugin และ `npm run lint` เป็น TypeScript typecheck; ไม่มี ESLint lint ครอบคลุม React/TypeScript

## 7. Database Query และค่าใช้จ่าย

ไม่มีการเพิ่ม Firestore Reads/Writes และไม่มีการเปลี่ยน Firestore flow เดิม การเปิด Dashboard/เปลี่ยน Date Range เรียก Dashboard API หนึ่งครั้งต่อช่วงที่ยังไม่ cache; Route ปัจจุบัน resolve Page ด้วย SELECT แล้วรัน Dashboard aggregate SELECT อีกหนึ่งคำสั่ง การเปลี่ยน Post Type/Granularity ไม่เรียก API เพิ่ม Retry เรียก API ใหม่ตามเจตนาผู้ใช้

## 8. ยืนยันขอบเขตและข้อจำกัด

- Dashboard ที่แสดงจริงยังใช้ Firestore; API State ไม่ถูกรวมกับ Legacy State
- Topics และ Reports ยังคงรับ `legacyPosts`/Stats จาก Firestore และไม่ได้เปลี่ยน Data Source
- ไม่มี Backend, Schema, Firebase configuration หรือ Firestore Rules ที่ถูกแก้
- API รองรับ Date Range เท่านั้น ไม่รับ `postType`, `granularity` หรือ `pageId`; API data จึงยังไม่ถูกใช้คำนวณ KPI ตามตัวกรองเหล่านั้น
- ไม่มีข้อมูลจริงใน Dashboard API response รอบนี้ จึงยืนยันได้เฉพาะ Empty Response, Date Range, Timezone และ Adapter บนผลลัพธ์ว่าง
- หยุดหลัง Phase 4.4.1; ยังไม่ได้เริ่ม Topics หรือ Reports Integration
