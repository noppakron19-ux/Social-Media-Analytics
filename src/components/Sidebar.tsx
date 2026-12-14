import {
  BarChart3,
  FileSpreadsheet,
  FileText,
  Facebook,
  LayoutDashboard,
  Settings,
  Tags,
  X,
} from 'lucide-react';
import { MenuSection } from '../types/analytics';

interface SidebarProps {
  activeMenu: MenuSection;
  onSelectMenu: (menu: MenuSection) => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
  totalPostsCount: number;
  totalPagesCount: number;
}

const NAV_ITEMS: Array<{
  id: MenuSection;
  label: string;
  icon: typeof LayoutDashboard;
}> = [
  { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
  { id: 'posts', label: 'โพสต์ทั้งหมด', icon: FileText },
  { id: 'topics', label: 'วิเคราะห์หัวข้อ', icon: Tags },
  { id: 'reports', label: 'รายงานสรุป', icon: FileSpreadsheet },
  { id: 'pages', label: 'จัดการ Facebook Pages', icon: Facebook },
  { id: 'settings', label: 'ตั้งค่าระบบ', icon: Settings },
];

export default function Sidebar({
  activeMenu,
  onSelectMenu,
  mobileOpen,
  onCloseMobile,
  totalPostsCount,
  totalPagesCount,
}: SidebarProps) {
  const handleSelect = (menu: MenuSection) => {
    onSelectMenu(menu);
    onCloseMobile();
  };

  const sidebarContent = (
    <div className="flex h-full flex-col bg-white border-r border-slate-200">
      {/* Brand header */}
      <div className="flex items-center justify-between px-5 h-16 border-b border-slate-200 shrink-0">
        <div className="flex items-center gap-2.5 min-w-0">
          <div className="flex h-8 w-8 items-center justify-center rounded-lg bg-blue-600 text-white shrink-0">
            <BarChart3 className="h-4.5 w-4.5" />
          </div>
          <span className="font-display text-base font-semibold tracking-tight text-slate-900 truncate">
            Social Media Analytics
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          className="lg:hidden p-1.5 rounded-md text-slate-500 hover:bg-slate-100 hover:text-slate-900"
          aria-label="ปิดเมนู"
        >
          <X className="h-5 w-5" />
        </button>
      </div>

      {/* Navigation links */}
      <nav className="flex-1 px-3 py-5 space-y-1 overflow-y-auto" aria-label="เมนูหลัก">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeMenu === item.id;
          return (
            <button
              key={item.id}
              type="button"
              onClick={() => handleSelect(item.id)}
              className={`w-full flex items-center justify-between gap-3 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors text-left whitespace-nowrap ${
                isActive
                  ? 'bg-blue-50 text-blue-700'
                  : 'text-slate-600 hover:bg-slate-50 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-3 min-w-0">
                <Icon
                  className={`h-4.5 w-4.5 shrink-0 ${
                    isActive ? 'text-blue-600' : 'text-slate-400'
                  }`}
                />
                <span className="truncate">{item.label}</span>
              </span>
              {item.id === 'posts' && (
                <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                  {totalPostsCount}
                </span>
              )}
              {item.id === 'pages' && (
                <span className="text-xs font-mono tabular-nums text-slate-400 shrink-0">
                  {totalPagesCount}
                </span>
              )}
            </button>
          );
        })}
      </nav>

      {/* Quiet dataset context note (honest mode indicator, no fake telemetry) */}
      <div className="px-5 py-4 border-t border-slate-200 text-xs text-slate-500 space-y-1">
        <p className="font-medium text-slate-700">ชุดข้อมูลตัวอย่าง (Mock Data)</p>
        <p className="leading-relaxed">
          นับ 1 Post ID = 1 โพสต์ · เตรียมโครงสร้างสำหรับ Meta Graph API และ Ollama
        </p>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop fixed sidebar */}
      <aside className="hidden lg:block w-64 shrink-0 no-print">
        <div className="fixed inset-y-0 left-0 w-64 z-30">{sidebarContent}</div>
      </aside>

      {/* Mobile slide-over drawer */}
      {mobileOpen && (
        <div className="fixed inset-0 z-50 lg:hidden no-print">
          <div
            className="fixed inset-0 bg-slate-900/40 backdrop-blur-[1px]"
            onClick={onCloseMobile}
            aria-hidden="true"
          />
          <div className="fixed inset-y-0 left-0 w-72 max-w-[85vw] z-50">
            {sidebarContent}
          </div>
        </div>
      )}
    </>
  );
}
