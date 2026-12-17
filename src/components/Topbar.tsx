import { CalendarDays, Database, Menu } from 'lucide-react';
import { MenuSection } from '../types/analytics';
import { hasFirebaseConfig } from '../services/firebase';
import { formatThaiDate } from '../services/postAnalyzer';

interface TopbarProps {
  activeMenu: MenuSection;
  onOpenMobileMenu: () => void;
  onNavigate: (menu: MenuSection) => void;
  isUsingLiveFirestore: boolean;
  isPostsLoading: boolean;
  postsError: string | null;
}

const MENU_TITLES: Record<MenuSection, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard ภาพรวมการโพสต์',
    subtitle: 'สรุปสถิติจำนวนโพสต์ แนวโน้มรายช่วงเวลา และประเภทเนื้อหาจาก Facebook Pages',
  },
  posts: {
    title: 'โพสต์ทั้งหมด',
    subtitle: 'ค้นหา กรอง และตรวจสอบรายละเอียดโพสต์ (1 Facebook Post ID = 1 โพสต์)',
  },
  topics: {
    title: 'วิเคราะห์หัวข้อและเนื้อหา',
    subtitle: 'แสดงผลวิเคราะห์และคำสำคัญที่มีอยู่จริงใน post_analysis',
  },
  reports: {
    title: 'รายงานสรุป',
    subtitle: 'สร้างรายงานรายวัน รายสัปดาห์ รายเดือน พร้อมส่งออกไฟล์ Excel และ PDF',
  },
  settings: {
    title: 'ตั้งค่าระบบและ Firebase BaaS',
    subtitle: 'จัดการ Cloud Firestore (Spark Plan), Caching และโครงสร้างเชื่อมต่อในอนาคต',
  },
};

function currentDate(): string {
  const now = new Date();
  return new Date(now.getTime() - now.getTimezoneOffset() * 60_000)
    .toISOString()
    .slice(0, 10);
}

export default function Topbar({
  activeMenu,
  onOpenMobileMenu,
  onNavigate,
  isUsingLiveFirestore,
  isPostsLoading,
  postsError,
}: TopbarProps) {
  const current = MENU_TITLES[activeMenu];
  const hasConfig = hasFirebaseConfig();

  return (
    <header className="sticky top-0 z-20 bg-white/95 backdrop-blur border-b border-slate-200 no-print">
      <div className="flex items-center justify-between gap-6 px-4 sm:px-6 lg:px-8 h-16">
        <div className="flex items-center gap-3 min-w-0">
          <button
            type="button"
            onClick={onOpenMobileMenu}
            className="lg:hidden p-2 -ml-1 rounded-lg text-slate-600 hover:bg-slate-100 hover:text-slate-900"
            aria-label="เปิดเมนูนำทาง"
          >
            <Menu className="h-5 w-5" />
          </button>
          <div className="min-w-0">
            <h1 className="font-display text-lg font-semibold text-slate-900 truncate">
              {current.title}
            </h1>
            <p className="hidden sm:block text-xs text-slate-500 truncate">
              {current.subtitle}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-4 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate('settings')}
            className="hidden xl:inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-blue-700 transition-colors whitespace-nowrap"
            title="ตรวจสอบสถานะการเชื่อมต่อ Firebase Cloud Firestore"
          >
            <Database
              className={`h-4 w-4 ${
                isUsingLiveFirestore
                  ? 'text-emerald-600'
                  : hasConfig
                    ? 'text-blue-600'
                    : 'text-slate-400'
              }`}
            />
            <span>
              {isUsingLiveFirestore
                ? 'Cloud Firestore (Live)'
                : postsError
                  ? 'Firestore โหลดไม่สำเร็จ'
                  : isPostsLoading
                    ? 'กำลังโหลด Firestore'
                    : hasConfig
                      ? 'Firestore ยังไม่พร้อม'
                      : 'ยังไม่ได้ตั้งค่า Firestore'}
            </span>
          </button>

          <div className="hidden md:flex items-center gap-2 text-xs text-slate-600 whitespace-nowrap">
            <CalendarDays className="h-4 w-4 text-slate-400" />
            <span className="tabular-nums">
              ข้อมูล ณ วันที่ {formatThaiDate(currentDate())}
            </span>
          </div>

          {activeMenu !== 'reports' ? (
            <button
              type="button"
              onClick={() => onNavigate('reports')}
              className="px-4 py-2 rounded-lg bg-blue-600 text-white text-xs font-medium hover:bg-blue-700 transition-colors whitespace-nowrap shrink-0"
            >
              สร้างรายงานสรุป
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onNavigate('dashboard')}
              className="px-4 py-2 rounded-lg border border-slate-200 bg-white text-slate-700 text-xs font-medium hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0"
            >
              กลับหน้า Dashboard
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
