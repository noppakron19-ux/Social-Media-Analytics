import { CalendarDays, Database, Menu } from 'lucide-react';
import { MenuSection } from '../types/analytics';
import { formatThaiDate } from '../services/postAnalyzer';

export type BackendApiStatus = 'idle' | 'loading' | 'ready' | 'error';

interface TopbarProps {
  activeMenu: MenuSection;
  onOpenMobileMenu: () => void;
  onNavigate: (menu: MenuSection) => void;
  backendApiStatus: BackendApiStatus;
}

const MENU_TITLES: Record<MenuSection, { title: string; subtitle: string }> = {
  dashboard: {
    title: 'Dashboard ภาพรวมการโพสต์',
    subtitle: 'สรุปสถิติจำนวนโพสต์ แนวโน้มรายช่วงเวลา และประเภทเนื้อหาจาก PostgreSQL Backend API',
  },
  posts: {
    title: 'โพสต์ทั้งหมด',
    subtitle: 'ค้นหา กรอง และตรวจสอบรายละเอียดโพสต์ผ่าน PostgreSQL Backend API',
  },
  topics: {
    title: 'Content Intelligence',
    subtitle: 'วิเคราะห์เนื้อหาและรูปแบบการสื่อสารขององค์การบริหารส่วนตำบลท่าตูม',
  },
  reports: {
    title: 'รายงานสรุป',
    subtitle: 'สร้างรายงานรายวัน รายสัปดาห์ รายเดือน พร้อมส่งออกไฟล์ Excel และ PDF',
  },
  settings: {
    title: 'ตั้งค่าระบบ',
    subtitle: 'จัดการ Manual Facebook Sync และตรวจสอบสถานะระบบหลังบ้าน',
  },
};

const BACKEND_STATUS_META: Record<
  BackendApiStatus,
  { label: string; iconClassName: string }
> = {
  ready: {
    label: 'PostgreSQL API พร้อมใช้งาน',
    iconClassName: 'text-emerald-600',
  },
  loading: {
    label: 'กำลังโหลด Backend API',
    iconClassName: 'text-blue-600',
  },
  error: {
    label: 'Backend API โหลดไม่สำเร็จ',
    iconClassName: 'text-amber-600',
  },
  idle: {
    label: 'PostgreSQL Backend API',
    iconClassName: 'text-slate-400',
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
  backendApiStatus,
}: TopbarProps) {
  const current = MENU_TITLES[activeMenu];
  const statusMeta = BACKEND_STATUS_META[backendApiStatus];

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
            data-backend-api-status={backendApiStatus}
            className="hidden xl:inline-flex items-center gap-1.5 text-xs text-slate-600 hover:text-blue-700 transition-colors whitespace-nowrap"
            title="ตรวจสอบสถานะการเชื่อมต่อ PostgreSQL Backend API"
          >
            <Database className={`h-4 w-4 ${statusMeta.iconClassName}`} />
            <span>{statusMeta.label}</span>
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
