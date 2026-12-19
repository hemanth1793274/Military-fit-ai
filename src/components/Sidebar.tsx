import { AnimatePresence, motion } from 'motion/react';
import {
  BarChart3,
  Camera,
  ClipboardCheck,
  FileSpreadsheet,
  Hand,
  LayoutDashboard,
  LogOut,
  ScanFace,
  ShieldCheck,
  Users,
  X,
} from 'lucide-react';
import type { AuthUser } from '../types/domain';

export type NavSection =
  | 'overview'
  | 'trainees'
  | 'assessments'
  | 'ml'
  | 'pose'
  | 'reports';

interface SidebarProps {
  activeSection: NavSection;
  onSelect: (section: NavSection) => void;
  user: AuthUser | null;
  onOpenAuth: () => void;
  onOpenFaceEnroll: () => void;
  onLogout: () => void;
  handControlEnabled: boolean;
  onToggleHandControl: () => void;
  mobileOpen: boolean;
  onCloseMobile: () => void;
}

const NAV_ITEMS: Array<{ id: NavSection; label: string; icon: typeof LayoutDashboard }> = [
  { id: 'overview', label: 'Overview', icon: LayoutDashboard },
  { id: 'trainees', label: 'Trainees', icon: Users },
  { id: 'assessments', label: 'Assessments', icon: ClipboardCheck },
  { id: 'ml', label: 'ML Analytics', icon: BarChart3 },
  { id: 'pose', label: 'Pose Studio', icon: Camera },
  { id: 'reports', label: 'Reports & Plans', icon: FileSpreadsheet },
];

export function Sidebar({
  activeSection,
  onSelect,
  user,
  onOpenAuth,
  onOpenFaceEnroll,
  onLogout,
  handControlEnabled,
  onToggleHandControl,
  mobileOpen,
  onCloseMobile,
}: SidebarProps) {
  const renderNavContent = (instanceId: 'desktop' | 'mobile') => (
    <div className="tactical-armor-surface flex h-full flex-col border-r border-[#233028] text-slate-100">
      {/* Armored Command Brand Header */}
      <div className="flex h-16 items-center justify-between border-b border-[#233028] px-5">
        <div className="flex items-center gap-2.5">
          <motion.div
            whileHover={{ rotate: -6, scale: 1.06 }}
            transition={{ type: 'spring', stiffness: 420, damping: 24 }}
            className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-[#B47B2B]/45 bg-[#1B2B22] shadow-inner"
          >
            <ShieldCheck className="h-4 w-4 text-[#D6A34A]" aria-hidden="true" />
          </motion.div>
          <span className="font-display text-base font-bold tracking-wide text-white whitespace-nowrap">
            MILITARY-FIT AI
          </span>
        </div>
        <button
          type="button"
          onClick={onCloseMobile}
          aria-label="Close navigation menu"
          className="rounded-md p-1.5 text-slate-400 hover:bg-[#1E2A23] hover:text-white lg:hidden"
        >
          <X className="h-4 w-4" />
        </button>
      </div>

      {/* Primary Tactical Navigation with Spring Sliding Rail */}
      <nav aria-label="Primary navigation" className="flex-1 space-y-1 px-3 py-5">
        {NAV_ITEMS.map((item) => {
          const Icon = item.icon;
          const isActive = activeSection === item.id;
          return (
            <motion.button
              key={item.id}
              type="button"
              whileHover={{ x: isActive ? 0 : 3 }}
              whileTap={{ scale: 0.98 }}
              transition={{ duration: 0.14 }}
              onClick={() => {
                onSelect(item.id);
                onCloseMobile();
              }}
              aria-current={isActive ? 'page' : undefined}
              className={`relative flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-sm font-medium transition-colors whitespace-nowrap ${
                isActive ? 'text-white' : 'text-slate-300 hover:bg-[#1B2620] hover:text-white'
              }`}
            >
              {isActive && (
                <motion.span
                  layoutId={`sidebar-active-bg-${instanceId}`}
                  transition={{ type: 'spring', stiffness: 460, damping: 34 }}
                  className="absolute inset-0 rounded-lg border border-[#3B6B51]/70 bg-[#1F4E3D] shadow-sm"
                  aria-hidden="true"
                />
              )}
              <Icon
                className={`relative z-10 h-4 w-4 shrink-0 transition-colors ${
                  isActive ? 'text-[#E3B866]' : 'text-slate-400'
                }`}
                aria-hidden="true"
              />
              <span className="relative z-10">{item.label}</span>
            </motion.button>
          );
        })}
      </nav>

      {/* Interactive Hand Gesture Control Toggle */}
      <div className="border-t border-[#233028] px-3 py-3">
        <motion.button
          type="button"
          whileHover={{ y: -1 }}
          whileTap={{ scale: 0.98 }}
          onClick={() => {
            onToggleHandControl();
            onCloseMobile();
          }}
          aria-pressed={handControlEnabled}
          data-testid="sidebar-hand-control-toggle"
          className={`flex w-full items-center justify-between gap-2 rounded-lg border px-3 py-2 text-xs font-semibold transition-colors whitespace-nowrap ${
            handControlEnabled
              ? 'border-[#3B7A57] bg-[#193B2C] text-emerald-100 hover:bg-[#1E4735]'
              : 'border-[#28362E] bg-[#18221C] text-slate-200 hover:border-[#394E42] hover:text-white'
          }`}
        >
          <span className="inline-flex items-center gap-2.5">
            <Hand
              className={`h-4 w-4 shrink-0 ${
                handControlEnabled ? 'text-[#E3B866]' : 'text-emerald-400'
              }`}
              aria-hidden="true"
            />
            <span>Hand Control</span>
          </span>
          <span className="inline-flex items-center gap-1.5 font-mono text-[11px] text-slate-300">
            <span>{handControlEnabled ? 'On' : 'Off'}</span>
            <span
              aria-hidden="true"
              className={`flex h-4 w-7 items-center rounded-full p-0.5 transition-colors ${
                handControlEnabled ? 'bg-emerald-500/80 justify-end' : 'bg-slate-700 justify-start'
              }`}
            >
              <motion.span
                layout
                transition={{ type: 'spring', stiffness: 520, damping: 32 }}
                className="h-3 w-3 rounded-full bg-white shadow-xs"
              />
            </span>
          </span>
        </motion.button>
      </div>

      {/* Operator Session Footer */}
      <div className="border-t border-[#233028] p-4">
        {user ? (
          <div className="space-y-3">
            <div className="min-w-0">
              <p className="truncate text-sm font-medium text-white">{user.name}</p>
              <p className="truncate text-xs text-slate-400">
                {user.rank} · {user.role.charAt(0).toUpperCase() + user.role.slice(1)}
              </p>
            </div>
            <div className="space-y-2">
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={() => {
                  onOpenFaceEnroll();
                  onCloseMobile();
                }}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2C3C33] bg-[#1A251F] px-3 py-2 text-xs font-medium text-slate-100 transition-colors hover:bg-[#23322A] whitespace-nowrap"
              >
                <ScanFace
                  className={`h-3.5 w-3.5 ${user.faceEnrolled ? 'text-[#E3B866]' : 'text-slate-300'}`}
                  aria-hidden="true"
                />
                <span>{user.faceEnrolled ? 'Manage Face ID' : 'Enroll Face ID'}</span>
              </motion.button>
              <motion.button
                type="button"
                whileTap={{ scale: 0.98 }}
                onClick={onLogout}
                className="flex w-full items-center justify-center gap-2 rounded-lg border border-[#2C3C33] px-3 py-2 text-xs font-medium text-slate-200 transition-colors hover:bg-[#1E2A23] hover:text-white whitespace-nowrap"
              >
                <LogOut className="h-3.5 w-3.5" aria-hidden="true" />
                <span>Sign Out</span>
              </motion.button>
            </div>
          </div>
        ) : (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.98 }}
            onClick={() => {
              onOpenAuth();
              onCloseMobile();
            }}
            className="w-full rounded-lg border border-[#3B6B51]/70 bg-[#1F4E3D] px-3 py-2 text-xs font-semibold text-white transition-colors hover:bg-[#265E4A] whitespace-nowrap"
          >
            Sign In
          </motion.button>
        )}
      </div>
    </div>
  );

  return (
    <>
      <aside className="sticky top-0 hidden h-screen w-[248px] shrink-0 lg:block">
        {renderNavContent('desktop')}
      </aside>

      <AnimatePresence>
        {mobileOpen && (
          <div className="fixed inset-0 z-50 flex lg:hidden" role="dialog" aria-modal="true">
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.16 }}
              className="fixed inset-0 bg-[#0B110D]/60 backdrop-blur-[2px]"
              onClick={onCloseMobile}
              aria-hidden="true"
            />
            <motion.aside
              initial={{ x: '-100%' }}
              animate={{ x: 0 }}
              exit={{ x: '-100%' }}
              transition={{ type: 'spring', stiffness: 420, damping: 36 }}
              className="relative z-10 w-[264px] max-w-[85vw]"
            >
              {renderNavContent('mobile')}
            </motion.aside>
          </div>
        )}
      </AnimatePresence>
    </>
  );
}
