import { useState, type ReactNode } from 'react';
import {
  Activity,
  Copy,
  FileWarning,
  Film,
  FlaskConical,
  LayoutDashboard,
  Menu,
  RefreshCw,
  RotateCcw,
  Search,
  Server,
  Settings,
  ShieldAlert,
  Sparkles,
  Tv,
  VideoOff,
  X,
} from 'lucide-react';
import type { AppSettingsPublic, LibraryScanProgress } from '@shared/types';
import { ScanProgressBanner, TopProgressBar } from './LoadingProgress';

export type NavTab =
  | 'dashboard'
  | 'duplicates'
  | 'movies'
  | 'shows'
  | 'playback'
  | 'activity'
  | 'logs'
  | 'settings';

interface LayoutProps {
  activeTab: NavTab;
  onNavigate: (tab: NavTab) => void;
  settings: AppSettingsPublic;
  duplicateCount: number;
  unplayableCount: number;
  errorCount: number;
  globalSearch: string;
  onGlobalSearchChange: (val: string) => void;
  onGlobalSearchSubmit: () => void;
  refreshing: boolean;
  scanProgress?: LibraryScanProgress | null;
  onRefresh: () => void;
  onResetDemo: () => void;
  children: ReactNode;
}

export function Layout({
  activeTab,
  onNavigate,
  settings,
  duplicateCount,
  unplayableCount,
  errorCount,
  globalSearch,
  onGlobalSearchChange,
  onGlobalSearchSubmit,
  refreshing,
  scanProgress,
  onRefresh,
  onResetDemo,
  children,
}: LayoutProps) {
  const [mobileOpen, setMobileOpen] = useState(false);

  const navItems: Array<{
    id: NavTab;
    label: string;
    icon: typeof LayoutDashboard;
    badge?: number;
    badgeTone?: 'amber' | 'rose';
  }> = [
    { id: 'dashboard', label: 'Dashboard', icon: LayoutDashboard },
    { id: 'duplicates', label: 'Duplicates', icon: Copy, badge: duplicateCount, badgeTone: 'amber' },
    { id: 'movies', label: 'Movies', icon: Film },
    { id: 'shows', label: 'TV Shows', icon: Tv },
    { id: 'playback', label: 'Playback Check', icon: VideoOff, badge: unplayableCount, badgeTone: 'rose' },
    { id: 'activity', label: 'Activity', icon: Activity },
    { id: 'logs', label: 'Error Logs', icon: FileWarning, badge: errorCount, badgeTone: 'rose' },
    { id: 'settings', label: 'Settings', icon: Settings },
  ];

  const handleNav = (tab: NavTab) => {
    onNavigate(tab);
    setMobileOpen(false);
  };

  return (
    <div className="flex min-h-screen text-slate-100">
      {/* Mobile backdrop */}
      {mobileOpen && (
        <div
          className="fixed inset-0 z-40 bg-slate-950/70 backdrop-blur-xs lg:hidden"
          onClick={() => setMobileOpen(false)}
        />
      )}

      {/* Sidebar */}
      <aside
        className={`fixed inset-y-0 left-0 z-50 flex w-64 flex-col border-r border-slate-800/80 bg-[#0d1426]/95 backdrop-blur-xl transition-transform duration-200 lg:static lg:translate-x-0 ${
          mobileOpen ? 'translate-x-0' : '-translate-x-full'
        }`}
      >
        <div className="flex h-16 items-center justify-between px-5 border-b border-slate-800/70">
          <button
            onClick={() => handleNav('dashboard')}
            className="flex items-center gap-3 text-left group"
          >
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-purple-600 shadow-lg shadow-indigo-500/25">
              <Sparkles className="h-5 w-5 text-white" />
            </div>
            <div>
              <div className="text-base font-extrabold tracking-tight text-white">
                Plex<span className="text-indigo-400">Sweep</span>
              </div>
              <div className="text-[11px] font-medium text-slate-400">Library Cleaner</div>
            </div>
          </button>
          <button
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white lg:hidden"
            onClick={() => setMobileOpen(false)}
            aria-label="Close menu"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <nav className="flex-1 space-y-1 px-3 py-4">
          {navItems.map((item) => {
            const Icon = item.icon;
            const active = activeTab === item.id;
            return (
              <button
                key={item.id}
                onClick={() => handleNav(item.id)}
                className={`flex w-full items-center justify-between rounded-xl px-3.5 py-2.5 text-sm font-medium transition-all ${
                  active
                    ? 'bg-gradient-to-r from-indigo-600/90 to-indigo-500/80 text-white shadow-md shadow-indigo-500/20'
                    : 'text-slate-300 hover:bg-slate-800/70 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3">
                  <Icon className={`h-4 w-4 ${active ? 'text-white' : 'text-slate-400'}`} />
                  {item.label}
                </span>
                {typeof item.badge === 'number' && item.badge > 0 && (
                  <span
                    className={`rounded-full px-2 py-0.5 text-[11px] font-bold ${
                      active
                        ? 'bg-white/20 text-white'
                        : item.badgeTone === 'rose'
                          ? 'bg-rose-500/20 text-rose-300 border border-rose-400/35'
                          : 'bg-amber-500/20 text-amber-300 border border-amber-400/30'
                    }`}
                  >
                    {item.badge}
                  </span>
                )}
              </button>
            );
          })}
        </nav>

        {/* Connection status footer */}
        <div className="border-t border-slate-800/70 p-4">
          <div className="rounded-xl bg-slate-900/90 border border-slate-800 p-3">
            <div className="flex items-center gap-2.5">
              <div
                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                  settings.demoMode
                    ? 'bg-amber-500/15 text-amber-300'
                    : settings.configured
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : 'bg-slate-800 text-slate-400'
                }`}
              >
                {settings.demoMode ? (
                  <FlaskConical className="h-4 w-4" />
                ) : (
                  <Server className="h-4 w-4" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                <div className="truncate text-xs font-semibold text-slate-100">
                  {settings.demoMode
                    ? 'Demo Mode Active'
                    : settings.configured
                      ? settings.serverName || 'Plex Server'
                      : 'Not Connected'}
                </div>
                <div className="flex items-center gap-1.5 text-[11px] text-slate-400">
                  <span
                    className={`h-1.5 w-1.5 rounded-full ${
                      settings.demoMode
                        ? 'bg-amber-400'
                        : settings.configured
                          ? 'bg-emerald-400'
                          : 'bg-slate-500'
                    }`}
                  />
                  <span className="truncate">
                    {settings.demoMode
                      ? 'Simulated library'
                      : settings.configured
                        ? `v${settings.serverVersion || '1.x'}`
                        : 'Configure in Settings'}
                  </span>
                </div>
              </div>
            </div>
          </div>
        </div>
      </aside>

      {/* Main Content */}
      <div className="flex min-w-0 flex-1 flex-col">
        {/* Top bar */}
        <header className="sticky top-0 z-30 flex h-16 items-center gap-3 border-b border-slate-800/70 bg-[#0b1120]/80 px-4 backdrop-blur-xl sm:px-6">
          <button
            className="rounded-lg p-2 text-slate-300 hover:bg-slate-800 lg:hidden"
            onClick={() => setMobileOpen(true)}
            aria-label="Open menu"
          >
            <Menu className="h-5 w-5" />
          </button>

          <form
            className="relative flex-1 max-w-xl"
            onSubmit={(e) => {
              e.preventDefault();
              onGlobalSearchSubmit();
            }}
          >
            <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
            <input
              type="search"
              value={globalSearch}
              onChange={(e) => onGlobalSearchChange(e.target.value)}
              placeholder="Search movies, TV shows, or file paths..."
              className="w-full rounded-full border border-slate-700/70 bg-slate-900/80 py-2 pl-10 pr-4 text-sm text-slate-100 placeholder-slate-400 transition focus:border-indigo-500 focus:outline-none focus:ring-2 focus:ring-indigo-500/25"
            />
          </form>

          <div className="flex items-center gap-2">
            {settings.dryRun && (
              <span
                title="Dry Run Mode is enabled — deletions are simulated and no files are removed."
                className="hidden sm:inline-flex items-center gap-1.5 rounded-full border border-amber-400/35 bg-amber-500/15 px-3 py-1 text-xs font-semibold text-amber-300"
              >
                <ShieldAlert className="h-3.5 w-3.5" />
                Dry Run
              </span>
            )}

            {settings.demoMode && (
              <button
                onClick={onResetDemo}
                title="Reset demo library back to original items"
                className="hidden md:inline-flex items-center gap-1.5 rounded-full border border-indigo-400/30 bg-indigo-500/15 px-3 py-1 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
              >
                <RotateCcw className="h-3.5 w-3.5" />
                Reset Demo
              </button>
            )}

            {settings.configured && (
              <button
                onClick={onRefresh}
                disabled={refreshing}
                className="inline-flex items-center gap-1.5 rounded-full border border-slate-700/80 bg-slate-800/80 px-3.5 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-indigo-500/50 hover:bg-slate-800 disabled:opacity-60"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${refreshing ? 'animate-spin' : ''}`} />
                <span className="hidden sm:inline">{refreshing ? 'Scanning...' : 'Refresh'}</span>
              </button>
            )}
          </div>
          <TopProgressBar
            active={refreshing || Boolean(scanProgress?.scanning)}
            progress={scanProgress}
          />
        </header>

        <main className="flex-1 px-4 py-6 pb-28 sm:px-6 lg:px-8 max-w-[1600px] w-full mx-auto">
          <ScanProgressBanner
            active={refreshing || Boolean(scanProgress?.scanning)}
            progress={scanProgress}
          />
          {children}
        </main>
      </div>
    </div>
  );
}
