# Phase 4.3 — Categories & Posts API Integration Report

## 1. ผลดำเนินงาน

หน้า Posts เปลี่ยนมาโหลด Categories และ Posts จาก Express API ซึ่งอ่าน PostgreSQL แล้ว โดยยังคงโครงหน้า ตาราง รายละเอียดโพสต์ ลิงก์ต้นฉบับ ตัวเลือกเรียงลำดับ และตัวควบคุมแบ่งหน้าไว้ Dashboard, Topics และ Reports ยังคงใช้ Legacy Firestore Data Flow ตามเดิม

## 2. ไฟล์ที่เปลี่ยนแปลง

| ไฟล์ | การเปลี่ยนแปลง |
| --- | --- |
| `src/App.tsx` | แยก `apiPosts` สำหรับหน้า Posts ออกจาก `legacyPosts` สำหรับ Dashboard, Topics และ Reports; เรียก Categories/Posts API; จัดการ Loading, Error, Retry, AbortController, request sequence และ cursor history |
| `src/components/PostsView.tsx` | ส่ง Search, Category UUID, Post Type และ Date Range ไป Backend; รับหมวดหมู่จาก API; รักษา Sorting เฉพาะหน้าปัจจุบัน; เพิ่มสถานะ API Loading/Empty/Error/Retry |
| `src/types/analytics.ts` | เพิ่ม `PostsCategoryOption` และปรับคำอธิบาย `Post` ให้สอดคล้องกับ API/ความหมาย `mediaCount` ปัจจุบัน |
| `src/services/postsApiMapper.ts` | เพิ่ม mapping ระหว่าง Category/Post API DTO กับ UI model; แมปสีหมวดหมู่ด้วยชื่อที่ตรงกับ taxonomy เดิม |
| `PHASE_4_3_CATEGORIES_POSTS_INTEGRATION_REPORT.md` | รายงานผล Phase นี้ |

ไม่มีการแก้ Backend, PostgreSQL Schema, Firebase Configuration หรือ Firestore Rules

## 3. Data Flow ก่อนและหลัง

**ก่อน:** Firestore Posts สูงสุด 50 รายการถูกใช้ร่วมกันใน Dashboard, Posts, Topics และ Reports; Categories ของ UI มาจาก `CATEGORY_TAXONOMY` แบบ static

**หลัง:**

- Posts: `GET /api/v1/posts` → `mapPostApiToPost()` → `apiPosts` → `PostsView`
- Categories: `GET /api/v1/categories` → `mapCategoryApiToPostsOption()` → `apiCategories` → ตัวเลือกหมวดหมู่ใน `PostsView`
- Dashboard, Topics, Reports: ยังคงใช้ `legacyPosts`, Pages และ Stats จาก Firestore ตามเดิม

หน้า Posts จะไม่แสดง Mock Posts เมื่อ API ล้มเหลว และแสดง Empty State เมื่อ API สำเร็จแต่ไม่มีรายการ

## 4. Category UUID Mapping

`category.id` จาก PostgreSQL ถูกเก็บใน `PostsCategoryOption.categoryId` และใช้เป็นค่า `categoryId` ใน API Filter โดยตรง ไม่มีการส่ง `cat-1` ถึง `cat-10` ไป Backend

ชื่อจาก API เป็นชื่อหลักสำหรับแสดงผล ส่วนสี/คำอธิบายจับคู่กับ `CATEGORY_TAXONOMY` ด้วยชื่อที่ตรงกันเท่านั้น หากไม่พบชื่อคู่กัน ใช้สีเริ่มต้นและยังแสดงชื่อจาก API ได้ การจับคู่ไม่ได้อาศัยลำดับใน Array

## 5. Post DTO Mapping และ Nullable Fields

`mapPostApiToPost()` รักษา DTO ต้นทางและแปลงเฉพาะเพื่อให้เข้ากับ UI Model เดิม:

- `message: null` แสดงเป็นข้อความว่าง
- `imageUrl: null` เป็นไม่มีรูป
- `permalinkUrl: null` เป็นลิงก์ว่าง ทำให้ UI ไม่แสดงปุ่มเปิดต้นฉบับ
- `postType` ที่เป็น null/ไม่รู้จักแสดงเป็น `unknown`
- Like/Share/Comment ที่เป็น null ยังคง null เพื่อไม่เปลี่ยนเป็น 0
- `categoryId: null` แปลงเป็นสตริงว่างตามชนิดเดิมของ UI Model; ชื่อหมวดหมู่ null แสดงเป็น `—`
- `aiSummary: null` แสดงเป็นข้อความว่าง
- `analyzed` อิง `analysisStatus === 'completed'`
- `mediaCount` ของ Backend ปัจจุบันหมายถึงมี/ไม่มี `media_url` (0/1) ไม่ใช่จำนวนไฟล์แนบจริง; รายละเอียดหน้า Posts จึงแสดงเฉพาะว่ามี URL สื่อหรือไม่

## 6. Search, Filters และ Sorting

Search, Category UUID, Post Type, `startDate` และ `endDate` ถูกส่งเป็น Query Parameters ไป Backend ไม่กรองข้อมูลทั้งชุดใน Browser ขณะพิมพ์ค้นหามี debounce 300 ms; ตัวกรองอื่นส่งทันที วันที่ใช้การตีความ Asia/Bangkok ตาม Backend Contract

ตัวเลือก Newest, Oldest, Likes, Shares และ Comments ยังคงอยู่ แต่เรียงเฉพาะรายการที่ API ส่งกลับมาในหน้าปัจจุบัน Backend ยังคงเรียง Cursor ตาม `created_time DESC, id DESC` จึงไม่ใช่ Global Sorting สำหรับ Oldest/Engagement

## 7. Cursor Pagination และ Request Race

ขนาดหน้าจำกัด 50 รายการ ใช้ `hasNextPage` และ `nextCursor` จาก API โดยส่ง Cursor กลับโดยไม่แก้ไขหรือถอดรหัส เก็บ Cursor History ฝั่ง Frontend สำหรับ Previous และ reset history เมื่อ Filter/Search เปลี่ยน การเปลี่ยนตัวกรองระหว่างรอ debounce ซ่อนตารางเดิมและปิดปุ่มเปลี่ยนหน้า

คำขอ Posts ใช้ AbortController และ request sequence เพื่อไม่ให้คำตอบเก่ามาเขียนทับผลของคำขอใหม่ Retry เรียกเฉพาะ Posts API ส่วน Categories โหลดเมื่อเปิดหน้า Posts และมี Retry แยก

## 8. ผลทดสอบ

| การตรวจสอบ | ผล |
| --- | --- |
| `npm run lint` | ผ่าน (`tsc --noEmit`) |
| `npm run server:typecheck` | ผ่าน |
| `npm run build` | ผ่าน; มี Vite warning เดิมเรื่อง `__dirname` และ bundle ใหญ่กว่า 500 kB |
| `git diff --check` | ผ่าน; Git แจ้งเพียงคำเตือน line ending ของไฟล์เดิม `src/services/apiClient.ts` |
| GET `/api/v1/health` | HTTP 200 |
| GET `/api/v1/categories` | HTTP 200, 10 Categories, ทุกแถว active |
| GET `/api/v1/posts?limit=50` | HTTP 200, 0 Posts, limit 50, `hasNextPage=false`, `nextCursor=null` |
| GET Posts พร้อม Date Range และ `postType=text` | HTTP 200, 0 Posts |
| GET Posts พร้อม Category UUID จาก Categories API | HTTP 200, 0 Posts |
| GET Posts พร้อม Search | HTTP 200, 0 Posts |

คำขอทดสอบทั้งหมดเป็น GET เท่านั้น ไม่ได้เรียก Firebase, Firestore, Meta API และไม่มี Database Writes

ฐาน PostgreSQL ที่ทดสอบยังไม่มี Posts จึงยืนยัน Empty result ได้ แต่ไม่สามารถทดสอบการเลื่อนไปหน้าถัดไป/ก่อนหน้าด้วย Cursor จริง, Nullable Post fields จากแถวจริง, Post Detail หรือ Permalink ที่มาจากแถวจริงได้ การทำงานเหล่านี้ตรวจจากโค้ดและ TypeScript เท่านั้น

`npm run lint` ใน `package.json` เป็น TypeScript typecheck ไม่ใช่ ESLint lint; `eslint.config.mjs` มีเฉพาะ Firebase Security Rules plugin จึงไม่ได้ยืนยันการ lint React/TypeScript ด้วย ESLint

## 9. ผลกระทบต่อหน้าที่ยังไม่ย้าย

Dashboard, Topics และ Reports ยังคงรับ `legacyPosts` จาก Firestore ตามเดิม การเปลี่ยนนี้ไม่เพิ่มหรือลด Firestore Reads/Writes: โหลด Posts/Analyses/Pages/Stats ใน startup flow เดิมไม่ได้เพิ่ม query และหน้า Posts ไม่เรียก Firestore เพื่อโหลด Categories

## 10. ข้อจำกัดและสิ่งที่ต้องทำต่อ

- ขณะนี้ Posts API ตอบรายการว่าง จึงต้องมีข้อมูล Posts ใน PostgreSQL ก่อนจึงทดสอบ Cursor หลายหน้าและหน้ารายละเอียดกับข้อมูลจริงได้
- Pages สำหรับชื่อเพจในตารางยังใช้ Pages จาก Legacy Firestore Data Flow; หาก Firestore ไม่มี Page จะแสดง Page ID ตามที่ API ส่งมา การย้าย Page data อยู่นอกขอบเขต Phase 4.3
- Global Sorting ตาม Oldest/Like/Share/Comment ยังไม่รองรับและไม่ได้เปลี่ยน Backend
- ยังไม่มีการทดสอบ UI ผ่าน Browser ในงานนี้
