import { Loader2, Sparkles } from 'lucide-react';
import type { LibraryScanProgress } from '@shared/types';

function hasDeterminatePercent(progress?: LibraryScanProgress | null): boolean {
  return Boolean(progress && (progress.scanning || progress.percent > 0) && progress.percent > 0);
}

interface LoadingProgressCardProps {
  progress?: LibraryScanProgress | null;
  title?: string;
  subtitle?: string;
  fullScreen?: boolean;
}

export function LoadingProgressCard({
  progress,
  title = 'Loading Plex Library...',
  subtitle,
  fullScreen = false,
}: LoadingProgressCardProps) {
  const determinate = hasDeterminatePercent(progress);
  const pct = determinate ? Math.min(100, Math.max(0, Math.round(progress!.percent))) : 0;
  const statusMessage =
    progress?.message || subtitle || 'Connecting to Plex server...';
  const showLibStep = Boolean(progress && progress.totalLibraries > 0 && progress.libraryIndex > 0);
  const showItemCount = Boolean(progress && progress.fetchedItems > 0);

  return (
    <div
      className={
        fullScreen
          ? 'flex min-h-screen items-center justify-center p-6'
          : 'flex min-h-[280px] items-center justify-center p-6'
      }
    >
      <div className="glass-panel w-full max-w-md rounded-2xl border border-slate-700/60 p-7 shadow-2xl shadow-indigo-950/40">
        <div className="flex items-center gap-4">
          <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-purple-600 shadow-lg shadow-indigo-500/25">
            <Sparkles className="h-6 w-6 text-white" />
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex items-center justify-between gap-2">
              <h2 className="truncate text-base font-bold text-white">{title}</h2>
              {determinate ? (
                <span className="shrink-0 font-mono text-sm font-extrabold text-indigo-300">
                  {pct}%
                </span>
              ) : (
                <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-400" />
              )}
            </div>
            <p className="mt-0.5 truncate text-xs text-slate-400">{statusMessage}</p>
          </div>
        </div>

        <div className="relative mt-5 h-2.5 w-full overflow-hidden rounded-full bg-slate-800/90">
          {determinate ? (
            <div
              className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400 transition-all duration-300 ease-out"
              style={{ width: `${Math.max(pct, 2)}%` }}
            >
              <div className="animate-progress-shimmer absolute inset-0 bg-gradient-to-r from-transparent via-white/25 to-transparent" />
            </div>
          ) : (
            <div className="animate-progress-indeterminate h-full w-1/3 rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400" />
          )}
        </div>

        {(showLibStep || showItemCount) && (
          <div className="mt-3.5 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
            {showLibStep ? (
              <span className="inline-flex items-center rounded-full border border-indigo-400/25 bg-indigo-500/10 px-2.5 py-0.5 font-semibold text-indigo-200">
                Library {progress!.libraryIndex} of {progress!.totalLibraries}
              </span>
            ) : (
              <span />
            )}
            {showItemCount && (
              <span className="font-mono text-slate-300">
                {progress!.totalItems && progress!.totalItems > 0
                  ? `${progress!.fetchedItems.toLocaleString()} / ${progress!.totalItems.toLocaleString()} items`
                  : `${progress!.fetchedItems.toLocaleString()} items`}
              </span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

interface TopProgressBarProps {
  active: boolean;
  progress?: LibraryScanProgress | null;
}

export function TopProgressBar({ active, progress }: TopProgressBarProps) {
  if (!active) return null;
  const determinate = hasDeterminatePercent(progress) && Boolean(progress?.scanning);
  const pct = determinate ? Math.min(100, Math.max(0, Math.round(progress!.percent))) : 0;

  return (
    <div
      className="pointer-events-none absolute inset-x-0 bottom-0 h-1 overflow-hidden bg-slate-800/70"
      role="progressbar"
      aria-valuenow={determinate ? pct : undefined}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-label="Library loading progress"
    >
      {determinate ? (
        <div
          className="h-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400 transition-all duration-300 ease-out"
          style={{ width: `${Math.max(pct, 2)}%` }}
        />
      ) : (
        <div className="animate-progress-indeterminate h-full w-1/3 bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400" />
      )}
    </div>
  );
}

interface ScanProgressBannerProps {
  active: boolean;
  progress?: LibraryScanProgress | null;
}

export function ScanProgressBanner({ active, progress }: ScanProgressBannerProps) {
  if (!active) return null;
  const determinate = hasDeterminatePercent(progress);
  const pct = determinate ? Math.min(100, Math.max(0, Math.round(progress!.percent))) : 0;
  const message = progress?.message || 'Refreshing Plex library...';

  return (
    <div className="glass-panel mb-5 rounded-2xl border border-indigo-500/30 bg-indigo-950/30 px-4 py-3.5 shadow-lg">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex min-w-0 items-center gap-2.5 text-slate-100">
          <Loader2 className="h-4 w-4 shrink-0 animate-spin text-indigo-400" />
          <span className="truncate font-semibold">{message}</span>
          {progress && progress.totalLibraries > 0 && progress.libraryIndex > 0 && (
            <span className="hidden shrink-0 rounded-full border border-indigo-400/25 bg-indigo-500/15 px-2 py-0.5 text-[10px] font-bold text-indigo-200 sm:inline-flex">
              Library {progress.libraryIndex}/{progress.totalLibraries}
            </span>
          )}
        </div>
        {determinate && (
          <span className="shrink-0 font-mono text-xs font-extrabold text-indigo-300">{pct}%</span>
        )}
      </div>
      <div className="relative mt-2.5 h-2 w-full overflow-hidden rounded-full bg-slate-800/90">
        {determinate ? (
          <div
            className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400 transition-all duration-300 ease-out"
            style={{ width: `${Math.max(pct, 2)}%` }}
          >
            <div className="animate-progress-shimmer absolute inset-0 bg-gradient-to-r from-transparent via-white/25 to-transparent" />
          </div>
        ) : (
          <div className="animate-progress-indeterminate h-full w-1/3 rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400" />
        )}
      </div>
    </div>
  );
}
