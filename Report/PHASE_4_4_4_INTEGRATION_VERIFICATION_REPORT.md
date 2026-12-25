# Phase 4.4.4 — Frontend API Integration Verification Report

วันที่ตรวจสอบ: 2026-12-18

## 1. สรุปผล

ตรวจสอบ API Client, Express read routes, DTOs, mappers และ Data Flow ของหน้า Posts, Dashboard, Topics และ Reports แล้ว โครงสร้างแยก PostgreSQL API State ออกจาก Legacy Firestore State ชัดเจน และ Posts UI ใช้ PostgreSQL API ส่วน Dashboard, Topics, Reports และ Export ยังคงใช้ Firestore

**สถานะยังไม่พร้อมสำหรับ Final Cutover/Phase 5** เนื่องจากพบจุดที่ควรแก้หรือยืนยันก่อน:

1. Cache-hit ของ Dashboard, Topics และ Reports ไม่ยกเลิก/ทำให้ request ที่กำลังทำงานอยู่เก่าหมดสิทธิ์ จึงมีโอกาสที่ response เก่าจะเขียนทับค่าจาก query ที่ผู้ใช้เลือกกลับมาแล้ว
2. Weekly date window ใน `ReportsView.tsx` แปลงวันจาก local midnight ผ่าน `toISOString()` ซึ่งในเขตเวลา Asia/Bangkok อาจทำให้ `startDate` ย้อนหลังไปหนึ่งวัน
3. Posts API และ Categories API ไม่มีการ abort เพียงเพราะผู้ใช้ออกจากหน้า Posts; API request อาจทำงานต่อแม้ component ถูกถอดออก
4. Health API มี Client method แต่ไม่มี call site ใน Frontend และการเรียก HTTP ในรอบนี้ตรวจไม่ได้ เพราะพอร์ต Backend ที่ตั้งค่าไว้ไม่ตอบ HTTP
5. ข้อมูลจริงใน PostgreSQL ยังว่างตามรายงาน Phase 4.4.1–4.4.3 ก่อนหน้า จึงยืนยันได้เฉพาะ Empty Response ไม่ใช่ผลลัพธ์ที่มีโพสต์จริง

รอบนี้ไม่มีการแก้ Source Code, Backend, Firebase หรือ Database; ไม่มี Firestore Reads/Writes, Database Writes, Meta API calls หรือ Sync

## 2. API ที่ตรวจสอบ

| Endpoint | Client / Route | Query และ Response ที่ตรวจจาก Source | ผล HTTP รอบนี้ |
|---|---|---|---|
| `GET /api/v1/health` | `getHealth()` ใน `src/services/apiClient.ts`; `health.routes.ts` | ไม่มี Query; `SELECT 1`; envelope success/error | เรียกไม่สำเร็จ: ไม่มี HTTP response จาก `127.0.0.1:3001` |
| `GET /api/v1/categories` | `getCategories()`; `categories.routes.ts` | ไม่มี Query; active categories เรียง `name ASC`; id เป็น UUID | เรียกไม่สำเร็จ: ไม่มี HTTP response |
| `GET /api/v1/posts` | `getPosts()`; `posts.routes.ts` | `limit`, `cursor`, `search`, `categoryId`, `postType`, `startDate`, `endDate`; limit สูงสุด 50; cursor ผูกกับ filter hash | เรียกไม่สำเร็จ: ไม่มี HTTP response |
| `GET /api/v1/dashboard` | `getDashboard()`; `dashboard.routes.ts` | `startDate`, `endDate`; summary, daily/monthly series และ breakdowns | เรียกไม่สำเร็จ: ไม่มี HTTP response |
| `GET /api/v1/topics` | `getTopics()`; `topics.routes.ts` | `startDate`, `endDate`, `categoryId`; counts, category/keyword/status/monthly summaries | เรียกไม่สำเร็จ: ไม่มี HTTP response |
| `GET /api/v1/reports` | `getReports()`; `reports.routes.ts` | `reportType`, `startDate`, `endDate`; aggregate พร้อม Preview สูงสุด 50; metadata ไม่บันทึก Snapshot/History | เรียกไม่สำเร็จ: ไม่มี HTTP response |

ตรวจใน `src/services/apiClient.ts` พบว่า Client ใช้ GET, `Accept: application/json`, ส่ง `AbortSignal`, แปลง HTTP/network/invalid JSON/invalid envelope/abort เป็น `ApiClientError` และไม่แนบ Authorization header โดยอัตโนมัติ

**ข้อจำกัดการทดสอบ HTTP:** ลอง GET ทั้ง 6 endpoint ไปที่ `127.0.0.1:3001` แล้วไม่พบ HTTP response คำสั่งเริ่ม Backend อีกครั้งหยุดด้วย `EADDRINUSE` ขณะที่ตรวจไม่พบ listener ที่ตอบ HTTP จาก address ดังกล่าว จึงไม่ยืนยันสถานะฐานข้อมูลหรือผล API ณ เวลานี้ รายงานก่อนหน้าของ Phase 3.2.1–3.2.5 และ Phase 4.4.1–4.4.3 บันทึกการทดสอบ GET ที่ผ่านสำหรับ Categories, Posts, Dashboard, Topics และ Reports โดยได้ผล Empty Posts ตามที่รายงานไว้ แต่ไม่ใช่การยืนยัน runtime ใหม่ในรอบนี้

## 3. Data Flow รายหน้า

| ส่วน | Data Source ที่ UI ใช้ | API State | สถานะ |
|---|---|---|---|
| Posts | `apiPosts`, `apiCategories` จาก `GET /posts` และ `/categories` | API เป็นข้อมูลที่ส่งให้ `PostsView` โดยตรง; PostgreSQL UUID ใช้ใน `categoryId` filter | Live API integration; ข้อมูลว่าง/ผิดพลาดแสดงตามสถานะ API ไม่ใช้ Firestore Posts |
| Dashboard | `legacyPosts`, `liveDailyStats`, `liveMonthlyStats`, `pages` จาก Firestore | `dashboardApiData` แยกไว้เพื่อเตรียม integration | UI ยังเป็น Firestore |
| Topics | `legacyPosts`, `pages`, taxonomy และ analysis จาก Firestore | `topicsApiData` แยกไว้ | UI ยังเป็น Firestore |
| Reports | `legacyPosts`, `pages`, daily/monthly stats จาก Firestore | `reportsApiData` แยกไว้และไม่ส่งเข้า `ReportsView` | UI ยังเป็น Firestore |
| Export Excel / HTML | `ReportsView` ส่ง `scopedPosts`, `pages` และตัวเลข Legacy เข้า `exportService.ts` | ไม่มี Reports API preview ใน payload | ยังคง Legacy Data |
| Print PDF | `window.print()` จากหน้า Reports ปัจจุบัน | ไม่มี API Preview ใน Print data flow | ยังคง Legacy UI/Data |

`src/App.tsx` แสดงให้เห็นว่ามี State แยก เช่น `apiPosts`, `dashboardApiData`, `topicsApiData`, `reportsApiData` และมีการส่ง `legacyPosts` ให้ Dashboard/Topics/Reports แต่ส่ง `apiPosts` ให้ Posts เท่านั้น ไม่มีการ concatenate หรือรวมผล PostgreSQL กับ Firestore

## 4. Adapter และ Data Contract

| Mapper | การตรวจสอบที่พบ | ข้อจำกัด |
|---|---|---|
| `src/services/postsApiMapper.ts` | Post type ที่ไม่รู้จัก map เป็น `unknown`; Category filter เก็บ UUID ใน `categoryId`; null ของ Like/Share/Comment ยังคง null; mediaCount ตรงกับ API 0/1 | UI Model แปลง `message`, `permalinkUrl`, `categoryId`, `category`, `aiSummary` จาก null เป็น string/placeholder จึงไม่รักษา null ทุก field ถึงชั้น UI; engagement counts ยังคง null |
| `src/services/dashboardApiMapper.ts` | ตรวจ date-only, timezone `Asia/Bangkok`, จำนวน/summary; เก็บ date key เป็น string; ไม่คำนวณ aggregates ซ้ำ; สี Category ใช้ชื่อ taxonomy ที่ตรงกัน | Dashboard DTO breakdown มีชื่อ Category แต่ไม่มี UUID; การทดสอบที่มีหลักฐานก่อนหน้าเป็น Empty Response |
| `src/services/topicsApiMapper.ts` | คง Category UUID/null, count, percentage, nullable avgLikes, keywords, status และ Bangkok date/month keys; engagement ที่ไม่มีใน API แสดง unavailable/null | ไม่มีข้อมูลจริงที่มี Post/Keyword/Trend ให้ยืนยัน; Category UI ที่ใช้ legacy ยังไม่ได้ consume mapper |
| `src/services/reportsApiMapper.ts` | แยก aggregate จาก `preview.posts`; ไม่คำนวณ total จาก 50 posts; คง UUID/null, null percentage, peakDay และ comparison; เก็บ preview metadata; ระบุ Export compatibility ว่าขาด `mediaCount` และ Page model | Preview ยังใช้กับ Export เดิมไม่ได้โดยปลอดภัย ซึ่งถูกต้องตามข้อกำหนด; Runtime values ตรวจได้เฉพาะ empty response ตามรายงานก่อนหน้า |

Post pagination ใช้ opaque keyset cursor จาก API; Client ส่ง cursor กลับโดยไม่ decode และ reset cursor stack เมื่อ filter เปลี่ยน `limit` คงที่ 50 ใน Posts UI ไม่มีการโหลดโพสต์ทั้งหมดเพื่อทำ Dashboard aggregate

## 5. Cache, Abort และ Request Race

| Request | Cache/Trigger | Cancellation / Race | ผลประเมิน |
|---|---|---|---|
| Categories | โหลดเมื่อเข้า Posts; ref กันโหลดซ้ำหลังสำเร็จ; retry ข้าม cache | abort เมื่อ retry/request ใหม่หรือ unmount App; ไม่ abort เมื่อออกจาก Posts | มีโอกาสปล่อย request ทำงานต่อหลังออกจากหน้า |
| Posts | เข้า Posts/เปลี่ยน filter/search/page เรียก API; search debounce 300ms; ไม่มี response cache | abort request ก่อนหน้า; sequence guard; filter เปลี่ยน reset cursor/page | ควบคุม response race และ cursor ได้; การออกจาก Posts ไม่ได้ abort |
| Dashboard | Query key `startDate:endDate`; cache สูงสุด 12; trigger เมื่อเข้า Dashboard/เปลี่ยนวันที่ | abort ตอนเปลี่ยนวันที่หรือออกจากหน้า; sequence guard | ปลอดภัยใน cache miss; cache-hit path ไม่ abort/invalidate request ที่ค้างอยู่ |
| Topics | key คือ start/end/category; cache สูงสุด 12; trigger เมื่อเข้า Topics | abort เมื่อเปลี่ยนหน้า; sequence guard | ไม่มีตัวเลือก filter ใน UI ปัจจุบัน; cache-hit race ยังเป็นไปได้เมื่อมี request ค้าง |
| Reports | key คือ reportType/start/end; cache สูงสุด 12; Trigger ตามค่าที่ `ReportsView` เลือก | abort เมื่อออกจาก Reports; sequence guard บน cache miss | cache-hit race อาจให้ response query เก่าทับ state ที่ cache เพิ่งนำมาแสดง |

Cache-hit branches ของ Dashboard/Topics/Reports อยู่ก่อนการ abort request เดิมและก่อนเพิ่ม request sequence จึงไม่ทำให้ in-flight request เก่าหมดสิทธิ์เสมอไป ตัวอย่างคือเปลี่ยนจาก query A ไป B ที่กำลังโหลด แล้วกลับไป A ที่ cache แล้ว: response B อาจยังมาเขียน state ทับ A ได้ ควรแก้การควบคุม request ในงานถัดไปก่อนพึ่ง API state สำหรับ Cutover

### จำนวน Request โดยประมาณ

- เข้า Dashboard: Dashboard API สูงสุด 1 GET ต่อ date range ที่ cache miss; Firestore flow เดิมยังทำงานตามเดิม
- เข้า Posts: Posts API 1 GET สำหรับ filter เริ่มต้น และ Categories API สูงสุด 1 GET ต่อ app session หลังโหลดสำเร็จ; ทุก filter/page เปลี่ยนทำ Posts GET เพิ่ม
- ค้นหา Posts: 1 GET หลังหยุดพิมพ์อย่างน้อย 300ms; เปลี่ยน filter อื่นส่ง GET ทันที
- เข้า Topics: 1 GET ต่อ query cache miss; กลับ query ที่ cache แล้วไม่ควรเพิ่ม GET หากไม่มี request ค้างที่ชน race
- เข้า Reports/เปลี่ยน type หรือ date: 1 GET ต่อ query cache miss; query ที่ cache แล้วไม่เพิ่ม GET; การเลือกช่วงต่อเนื่องสามารถสร้าง GET หลายครั้ง
- Health: ไม่มี Frontend call site จึงไม่มี Request อัตโนมัติจาก UI

API routes ใช้ SELECT เท่านั้นตาม Source Code: Health `SELECT 1`; Categories อ่าน active rows; Posts มี Page lookup และ paginated posts query; Dashboard/Topics/Reports มี Page resolution และ SQL aggregates. Requests ถูกจำกัดโดยหน้า/ตัวกรองและ Posts limit 50 แต่ SQL cost จริงขึ้นกับจำนวนแถวและ execution plan ซึ่งไม่ได้วัดในรอบนี้

## 6. Export Compatibility

- Excel และ HTML เรียก `exportService.ts` ด้วยข้อมูล `scopedPosts` และ `pages` จาก Legacy props
- Print PDF เรียก `window.print()` จากหน้า Reports ที่ render ด้วย Legacy Data
- Reports API response ไม่ได้ถูกส่งเข้า export handlers
- API Preview DTO ไม่มี `mediaCount` และ Page object แบบ `FacebookPage[]`; mapper จึงไม่ประกอบ Export payload หรือสร้างค่าแทน

ยืนยันจาก Data Flow ว่า Export ทั้งสามทางยังไม่ใช้ PostgreSQL Preview

## 7. Security Review

- `src` ไม่มี PostgreSQL username/password, Firebase Admin credential, Meta Page Access Token หรือ `serviceAccount` ที่ hardcode ตามการค้นหา Source Code
- `.env.example` มี Firebase Web SDK public config placeholders และ `VITE_BACKEND_API_URL`; ไม่มี Meta token หรือ PostgreSQL credential ใน VITE variables
- Firebase Web API key เป็น client configuration ไม่ใช่ Firebase Admin secret; ห้ามนำ Service Account/Meta token/DB password มาใช้แทนใน Frontend
- API Client ไม่มี Authorization token/header; ใช้ Accept header เท่านั้น
- Firebase Client SDK และ Firestore services ยังอยู่ใน Frontend และยังเป็น Data Source ของบางหน้าตามที่กำหนด
- ไม่พบการแก้ Authentication หรือ CORS ใน Phase นี้; การตรวจเป็น Source Code เท่านั้น ไม่ใช่ deployment security penetration test

## 8. ผลการตรวจสอบและข้อจำกัด

| รายการ | ผล |
|---|---|
| `npm run lint` | ผ่าน — script นี้รัน `tsc --noEmit` ไม่ใช่ ESLint สำหรับ React |
| `npm run server:typecheck` | ผ่าน |
| `npm run build` | ผ่าน; Vite แจ้งเตือนเรื่อง `__dirname` ใน config และ JavaScript bundle ขนาด 1.63 MB เกิน 500 kB |
| `git diff --check` | ผ่าน; มี warning เดิมว่า line ending ของ `src/services/apiClient.ts` อาจเปลี่ยนเป็น CRLF |
| API Client/DTO/Mapper | ตรวจจาก Source Code; ไม่ได้เพิ่ม unit test ในรอบนี้ |
| HTTP runtime | ไม่ตรวจยืนยันได้ในรอบนี้; ไม่มี HTTP response จาก local port 3001 |
| Empty State | API/Mapper รองรับ empty data จาก DTO; รายงานก่อนหน้าของ Dashboard/Topics/Reports ระบุ HTTP 200 และ 0 posts; ไม่ได้ยืนยันใหม่รอบนี้ |
| populated data | ยังทดสอบไม่ได้ตามรายงานก่อนหน้า เนื่องจาก PostgreSQL ไม่มี Posts; ไม่สร้างข้อมูลทดสอบ |
| Database/Firestore writes | ไม่มี |

## 9. ประเด็นก่อน Phase 5

1. แก้ cache-hit/in-flight race ของ Dashboard, Topics และ Reports โดย invalidate/abort request เก่าก่อนนำ cache มาแสดง
2. แก้ weekly date calculation ให้ใช้ date-only arithmetic ที่ไม่ผ่าน timezone conversion
3. abort Posts และ Categories request เมื่อออกจากหน้า Posts
4. เมื่อต้องยืนยัน runtime ให้เปิด Backend ที่ตอบสนองบน port ที่ถูกต้อง แล้วทดสอบ GET เท่านั้น พร้อมระบุผลจากฐานข้อมูล ณ เวลาทดสอบ
5. ทดสอบ response ที่มีโพสต์จริง, null fields, cursor ข้ามหน้า, category UUID, non-empty reports aggregate เทียบกับ preview และ request abort/cache race โดยไม่ seed data หากไม่มีข้อมูลจริงให้ทดสอบ
6. ตัดสินใจภายหลังว่าจะเรียก Health API จาก Frontend หรือใช้เฉพาะ monitoring/diagnostic; ปัจจุบันมี method แต่ไม่มี call site
7. แก้ข้อจำกัด export ก่อนจะย้าย Export ไป PostgreSQL; ห้ามใช้ Preview Posts หรือเติม `mediaCount`/Page model ที่ไม่มีใน API

## 10. ความพร้อมสำหรับ Phase 5

**พร้อมในระดับ API Client/DTO/Adapter และการแยก Data Flow แต่ยังไม่พร้อม Cutover เต็มระบบหรือเริ่ม Phase 5 โดยไม่แก้ข้อค้นพบข้างต้น** Posts เป็นหน้าเดียวที่ UI ใช้ PostgreSQL API แล้ว ส่วน Dashboard, Topics, Reports และ Export ยังคง Firestore ตามเจตนาของ Phase นี้ ไม่มีการผสมข้อมูลและไม่มี Firestore Reads/Writes เพิ่มจากการเปลี่ยนแปลงรอบนี้

ไม่มี Database Writes, Schema changes, Firebase/Firestore access เพิ่ม, Meta API calls, Facebook Sync, Seed หรือการเปลี่ยน Authentication/CORS ในรอบนี้
