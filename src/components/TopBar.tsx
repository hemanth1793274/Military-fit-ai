import { AnimatePresence, motion } from 'motion/react';
import { Hand, Menu, UserCheck } from 'lucide-react';
import type { AuthUser } from '../types/domain';
import type { NavSection } from './Sidebar';

const SECTION_LABELS: Record<NavSection, string> = {
  overview: 'Command Overview',
  trainees: 'Trainee Roster',
  assessments: 'Fitness Assessments',
  ml: 'Random Forest & K-Means Lab',
  pose: 'MediaPipe Pose Studio',
  reports: 'Recommendations & Reports',
};

const SECTION_MOBILE_LABELS: Record<NavSection, string> = {
  overview: 'Overview',
  trainees: 'Trainees',
  assessments: 'Assessments',
  ml: 'ML Lab',
  pose: 'Pose Studio',
  reports: 'Reports',
};

interface TopBarProps {
  activeSection: NavSection;
  user: AuthUser | null;
  loading?: boolean;
  handControlEnabled: boolean;
  onToggleHandControl: () => void;
  onOpenMobileMenu: () => void;
  onOpenAuth: () => void;
  primaryAction?: { label: string; onClick: () => void };
}

export function TopBar({
  activeSection,
  user,
  loading = false,
  handControlEnabled,
  onToggleHandControl,
  onOpenMobileMenu,
  onOpenAuth,
  primaryAction,
}: TopBarProps) {
  return (
    <header className="sticky top-0 z-30 flex h-16 items-center justify-between gap-2 border-b border-[#D2DBD0] bg-[#F7F9F5]/92 px-4 backdrop-blur-md lg:gap-4 lg:px-8">
      <div className="flex min-w-0 items-center gap-2 sm:gap-3">
        <motion.button
          type="button"
          whileTap={{ scale: 0.94 }}
          onClick={onOpenMobileMenu}
          aria-label="Open navigation menu"
          className="rounded-lg border border-[#CBD5C9] bg-white p-2 text-slate-700 hover:bg-[#EFF3EC] lg:hidden"
        >
          <Menu className="h-4 w-4" />
        </motion.button>

        <motion.button
          type="button"
          whileTap={{ scale: 0.94 }}
          onClick={onToggleHandControl}
          aria-pressed={handControlEnabled}
          aria-label="Toggle mobile front-camera hand gesture control"
          data-testid="mobile-hand-control-toggle"
          className={`rounded-lg border p-2 transition-colors lg:hidden ${
            handControlEnabled
              ? 'border-[#1F4E3D] bg-[#1F4E3D] text-[#E3B866]'
              : 'border-[#CBD5C9] bg-white text-slate-700 hover:bg-[#EFF3EC]'
          }`}
        >
          <Hand className="h-4 w-4" />
        </motion.button>

        <div className="flex min-w-0 items-center gap-2 text-sm">
          <span className="hidden font-mono text-xs font-medium tracking-wider text-[#4C5F52] sm:inline whitespace-nowrap">
            MILITARY-FIT AI
          </span>
          <span className="hidden text-[#B4C2B6] sm:inline" aria-hidden="true">
            /
          </span>
          <AnimatePresence mode="wait">
            <motion.h1
              key={activeSection}
              initial={{ opacity: 0, y: 4 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -4 }}
              transition={{ duration: 0.16, ease: [0.16, 1, 0.3, 1] }}
              className="truncate font-display text-sm font-semibold text-[#121A15] sm:text-base"
            >
              <span className="sm:hidden">{SECTION_MOBILE_LABELS[activeSection]}</span>
              <span className="hidden sm:inline">{SECTION_LABELS[activeSection]}</span>
            </motion.h1>
          </AnimatePresence>
        </div>
      </div>

      <div className="flex shrink-0 items-center gap-1.5 sm:gap-3">
        {primaryAction && (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            onClick={primaryAction.onClick}
            className="rounded-lg border border-[#2B624E] bg-[#1F4E3D] px-2.5 py-1.5 text-xs font-semibold text-white shadow-xs transition-colors hover:bg-[#193F31] sm:px-4 sm:py-2 whitespace-nowrap shrink-0"
          >
            {primaryAction.label}
          </motion.button>
        )}

        {user ? (
          <div className="hidden items-center gap-2 text-xs text-slate-700 sm:flex whitespace-nowrap">
            <UserCheck className="h-4 w-4 text-[#1F4E3D]" aria-hidden="true" />
            <span className="font-medium text-[#121A15]">{user.name}</span>
          </div>
        ) : (
          <motion.button
            type="button"
            whileHover={{ y: -1 }}
            whileTap={{ scale: 0.97 }}
            onClick={onOpenAuth}
            className="rounded-lg border border-[#C7D1C5] bg-white px-2.5 py-1.5 text-xs font-semibold text-[#18241D] transition-colors hover:border-[#95AA9C] hover:bg-[#F1F5EE] sm:px-4 sm:py-2 whitespace-nowrap shrink-0"
          >
            Sign In
          </motion.button>
        )}
      </div>

      {/* Subtle animated loading sweep along bottom edge while data refreshes */}
      {loading && (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-x-0 bottom-0 h-0.5 overflow-hidden bg-[#D5DDD2]"
        >
          <div className="animate-tactical-shimmer h-full w-1/3 bg-gradient-to-r from-transparent via-[#1F4E3D] to-[#B47B2B]" />
        </div>
      )}
    </header>
  );
}
