# Phase 3.2.5 — Reports Read API

## Reports UI and Models ที่ตรวจสอบ

- `src/components/ReportsView.tsx` รองรับรายงาน `daily`, `weekly`, `monthly`; ค่าเริ่มต้นคือ weekly
- รายงานรายวันใช้วันเดียว, รายสัปดาห์ใช้วันสิ้นสุดและนับย้อนหลัง 6 วัน (รวม 7 วัน), รายเดือนใช้ทั้งเดือนปฏิทิน
- UI รวมยอดจาก daily/monthly stats, สรุปหมวดหมู่จาก daily stats, หา peak day และเปรียบเทียบเดือนก่อนสำหรับรายงานรายเดือน
- ตารางโพสต์และ Export จำกัดอยู่กับ Posts ที่ UI โหลดมาในขณะนั้น; Backend นี้จึงให้ preview list สูงสุด 50 รายการ พร้อมแจ้งจำนวนและสถานะถูกตัดรายการ
- `reportsHistory` ใน `App.tsx` เป็น Array ว่าง และ UI แสดงข้อความว่ายังไม่มีระบบบันทึกประวัติรายงาน
- `src/types/analytics.ts` กำหนด `AnalysisReport`, `DailyStat`, `MonthlyStat` และ `Post`; ไม่มีการเปลี่ยน Frontend ใน Phase นี้
- `src/services/exportService.ts` สร้าง Excel/HTML ฝั่ง Browser และใช้ Print สำหรับ PDF; API ไม่สร้าง Snapshot และไม่ทำ Export เอง

## Database ที่ตรวจสอบจริง

ตรวจผ่าน PostgreSQL ด้วย SELECT เท่านั้น (ไม่เชื่อม Firebase/Meta):

- Page `472557406152242` พบและ Active; internal UUID ที่ใช้ใน Query คือ `57f2fec7-83f3-41e4-ba6a-a59e02abe697`
- Active Categories: 10 รายการ
- จำนวน `posts`: 0, `post_analysis`: 0, `reports`: 0
- `posts` มี `id`, `page_id`, `facebook_post_id`, `message`, `created_time`, `post_type`, `permalink_url`, `media_url`, engagement counts, `synced_at`, `updated_at`
- `post_analysis` มี `post_id` แบบ Unique, `category_id`, `summary`, `keywords` JSONB และ `analysis_status`
- `reports` มี `id`, `report_type`, `title`, `start_date`, `end_date`, `filters` JSONB, `result_snapshot` JSONB และ `generated_at`; ตารางนี้ไม่ได้ถูกใช้ใน Endpoint
- Constraints ที่เกี่ยวข้อง: `posts.page_id → facebook_pages.id`, `post_analysis.post_id → posts.id`, `post_analysis.category_id → categories.id`; `post_analysis_post_id_key` ป้องกัน Analysis ซ้ำต่อ Post; `facebook_pages.external_page_id` มี Unique
- Index ที่เกี่ยวข้อง: `idx_posts_page_created (page_id, created_time DESC, id DESC)`, `posts_facebook_post_id_key`, `post_analysis_post_id_key`, `idx_analysis_category`, `idx_reports_generated`
- `holidays.holiday_date` มี Unique constraint จึงไม่ทำให้ View `v_post_workload` คูณแถวโพสต์

## Tables / Views ที่ใช้

- Page resolution อ่าน `facebook_pages` ด้วย `external_page_id = TRACKED_FACEBOOK_PAGE_ID`; ไม่พบคืน 404 และไม่ Active คืน 409 ตามรูปแบบ API ที่มีอยู่
- Aggregate ใช้ `v_post_workload` แล้ว join `posts` ด้วย `id` เพื่อกรอง internal `page_id` ก่อนรวมผล
- ใช้ `post_analysis` และ `categories` แบบ `LEFT JOIN`; `post_analysis.post_id` ที่ Unique ทำให้ Post ไม่ถูกนับซ้ำ
- สร้าง daily/monthly series, ประเภทโพสต์, หมวดหมู่, workload และยอดเดือนก่อนด้วย PostgreSQL Aggregate ใน Query เดียว ไม่โหลดชุดโพสต์เข้า Node.js
- ไม่ใช้ `v_daily_post_stats` หรือ `v_monthly_post_stats` โดยตรง เพราะ View สองตัวนี้ไม่มี Page key และรวมทุกเพจ จึงไม่ปลอดภัยต่อการกรอง Page เดียว
- แสดงชื่อหมวดที่ไม่มีการจัดหมวดเป็น `ยังไม่จัดหมวด`; ไม่อนุมาน keyword frequency จาก Preview Posts

## Endpoint และ Query Parameters

`GET /api/v1/reports`

| Parameter | ความหมาย |
| --- | --- |
| `reportType` | `daily`, `weekly`, `monthly`; ค่าเริ่มต้น `weekly` |
| `startDate` | วันที่ `YYYY-MM-DD`; ความหมายขึ้นกับ reportType |
| `endDate` | วันที่ `YYYY-MM-DD`; weekly ใช้เป็นวันสิ้นสุด |

- Daily: เลือก start หรือ end; ถ้าส่งทั้งคู่ต้องเป็นวันเดียวกัน
- Weekly: `endDate` (หรือ `startDate` หากส่งค่าเดียว) เป็นวันสิ้นสุด; คำนวณช่วง 7 วันรวมวันสิ้นสุด และถ้าส่ง `startDate` ต้องตรงกับวันเริ่มที่คำนวณได้
- Monthly: วันที่ที่ส่งใช้เลือกเดือน; หากส่งทั้งสองวัน ต้องเป็นวันแรกและวันสุดท้ายของเดือนเดียวกัน
- ค่าเริ่มต้นอิงวันที่ปัจจุบันใน `Asia/Bangkok`
- SQL ใช้ช่วงเวลาแบบ half-open: `created_time >= start local midnight` และ `< midnight หลัง endDate` ใน `Asia/Bangkok`
- ค่าที่ไม่รองรับ, วันที่ผิดรูปแบบ/ไม่มีอยู่จริง หรือช่วงไม่ตรงกับ reportType ตอบ HTTP 400

## Response Contract

Response แยก `preview` ออกจาก metadata อย่างชัดเจน มี `dateRange`, `overview`, `dailyStats`, `monthlyStats`, `postTypeBreakdown`, `categoryBreakdown`, `workload`, `peakDay`, `previousMonthComparison` และ `posts` สูงสุด 50 รายการ

ค่า engagement ที่เป็น SQL `NULL` จะส่งเป็น `null`; ไม่แทนค่าเป็น 0 โดยไม่ตั้งใจ ส่วน Aggregate count แปลงเป็น Number โดยตรวจขอบเขต integer ที่ JSON รองรับ

ตัวอย่าง Response จริงจาก HTTP บนฐานข้อมูลปัจจุบัน (ข้อมูล Posts ว่าง):

```json
{
  "success": true,
  "data": {
    "preview": {
      "reportType": "weekly",
      "page": {
        "pageId": "472557406152242",
        "name": "องค์การบริหารส่วนตำบลท่าตูม"
      },
      "dateRange": {
        "startDate": "2026-12-12",
        "endDate": "2026-12-18",
        "timeZone": "Asia/Bangkok",
        "interval": "[startDate, endDate + 1 day)"
      },
      "overview": {
        "totalPosts": 0,
        "averagePostsPerDay": 0,
        "spanDays": 7
      },
      "dailyStats": [],
      "monthlyStats": [],
      "postTypeBreakdown": [],
      "categoryBreakdown": [],
      "workload": {
        "outsideOfficePosts": 0,
        "weekendPosts": 0,
        "holidayPosts": 0,
        "normalWorkdayPosts": 0
      },
      "peakDay": null,
      "previousMonthComparison": null,
      "posts": []
    },
    "meta": {
      "source": "postgresql",
      "previewOnly": true,
      "snapshotSaved": false,
      "historyIncluded": false,
      "postListLimit": 50,
      "postListCount": 0,
      "postListTruncated": false
    }
  }
}
```

`reports` ไม่ถูกอ่านเป็นประวัติและไม่มีการสร้าง Snapshot; `historyIncluded: false` และ `snapshotSaved: false` ป้องกันการสื่อว่ามีประวัติที่บันทึกแล้ว

## Validation และ HTTP Tests

| กรณี | ผล |
| --- | --- |
| `GET /api/v1/reports?reportType=weekly&endDate=2026-12-18` | HTTP 200, Page ID ถูกต้อง, โพสต์ 0, Preview list ว่าง |
| Daily สำหรับ `2026-12-18` | HTTP 200, สถิติและโพสต์ว่าง |
| Monthly สำหรับ `2026-12` | HTTP 200, สถิติและโพสต์ว่าง |
| วันที่ `2026-02-30` | HTTP 400 `INVALID_QUERY` |
| Weekly ช่วงวันที่ไม่ตรง 7 วัน/ย้อนช่วง | HTTP 400 `INVALID_QUERY` |
| `reportType=yearly` | HTTP 400 `INVALID_QUERY` |
| Page isolation | SQL จำกัดด้วย internal UUID ที่ resolve จาก external Page ID; Response ระบุ Page `472557406152242` |
| Empty data | ยืนยันจาก DB ว่า `posts=0`, `post_analysis=0`; API ส่ง arrays ว่างและ count 0 |
| Writes | Route มีเฉพาะ SELECT; `reports` ยังคง 0 แถวหลัง HTTP tests |

Page-not-found/inactive และ Database-unavailable paths ใช้ status/error contract เดียวกับ APIs ก่อนหน้า แต่ไม่ได้ทำให้ Page/DB อยู่ในสถานะนั้นเพื่อทดสอบ เพราะจะต้องแก้ข้อมูลหรือ config จริง

## Files Created/Modified

- `server/src/routes/reports.routes.ts` — date validation, Page resolution, SQL aggregate, preview serialization, error handling
- `server/src/app.ts` — mount `/api/v1/reports`
- `PHASE_3_2_5_REPORTS_API.md` — รายงาน Phase นี้

## Validation Commands

- `npm run server:typecheck` — ผ่าน
- `npm run lint` — ผ่าน (สคริปต์ปัจจุบันเรียก `tsc --noEmit`)
- `npm run build` — ผ่าน; Vite แสดงคำเตือนเดิมเรื่อง `__dirname` ใน config และขนาด bundle
- `git diff --check` — ผ่าน

## ข้อจำกัดที่เหลือ

- ฐานข้อมูลขณะทดสอบไม่มี Posts จึงยังยืนยันความถูกต้องของตัวเลข Aggregate กับชุดข้อมูลจริงที่ไม่ว่างไม่ได้
- Schema ไม่มี `media_count`; Preview ไม่สร้างจำนวนไฟล์แนบขึ้นเองจาก URL เดียว
- Frontend ยังไม่ได้เชื่อมมาเรียก Reports API ใน Phase นี้ และยัง Export จากข้อมูลที่ Frontend มีอยู่
- ไม่มี Report History ใน API และไม่มีการบันทึก Snapshot ตามข้อกำหนด
