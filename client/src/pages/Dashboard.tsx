import { useState } from 'react';
import {
  ArrowRight,
  Check,
  Copy,
  Film,
  HardDrive,
  History,
  Pencil,
  Sparkles,
  Trash2,
  Tv,
  VideoOff,
  X,
} from 'lucide-react';
import type { DashboardStats, DeleteTarget, DriveStorageBreakdown } from '@shared/types';
import type { NavTab } from '../components/Layout';
import { targetKey, useSelection } from '../context/SelectionContext';
import {
  formatBytes,
  formatTimestamp,
  getArtworkUrl,
  resolutionBadgeClasses,
} from '../lib/format';

interface DashboardProps {
  stats: DashboardStats;
  onNavigate: (tab: NavTab) => void;
  onOpenDrive: (drive: DriveStorageBreakdown, preferredType?: 'movie' | 'show') => void;
  onOpenDetail: (ratingKey: string) => void;
  onSaveDriveLabel: (driveRoot: string, label: string) => Promise<void>;
}

export function Dashboard({
  stats,
  onNavigate,
  onOpenDrive,
  onOpenDetail,
  onSaveDriveLabel,
}: DashboardProps) {
  const { isSelected, toggle } = useSelection();
  const [editingDrive, setEditingDrive] = useState<string | null>(null);
  const [draftLabel, setDraftLabel] = useState('');
  const [savingLabel, setSavingLabel] = useState(false);

  const commitDriveLabel = async (driveRoot: string) => {
    setSavingLabel(true);
    try {
      await onSaveDriveLabel(driveRoot, draftLabel);
      setEditingDrive(null);
    } finally {
      setSavingLabel(false);
    }
  };

  const statCards = [
    {
      label: 'Total Movies',
      value: String(stats.totalMovies),
      sub: `${stats.duplicateMovieGroups} duplicate group${stats.duplicateMovieGroups === 1 ? '' : 's'}`,
      icon: Film,
      color: 'text-indigo-300 bg-indigo-500/15 border-indigo-400/25',
      onClick: () => onNavigate('movies'),
    },
    {
      label: 'Total TV Shows',
      value: String(stats.totalShows),
      sub: `${stats.totalEpisodes} episodes indexed`,
      icon: Tv,
      color: 'text-purple-300 bg-purple-500/15 border-purple-400/25',
      onClick: () => onNavigate('shows'),
    },
    {
      label: 'Duplicate Groups',
      value: String(stats.duplicateGroupCount),
      sub: `${stats.duplicateFileCount} extra cop${stats.duplicateFileCount === 1 ? 'y' : 'ies'} found`,
      icon: Copy,
      color: 'text-amber-300 bg-amber-500/15 border-amber-400/25',
      onClick: () => onNavigate('duplicates'),
    },
    {
      label: 'Reclaimable Space',
      value: formatBytes(stats.reclaimableBytes),
      sub: `of ${formatBytes(stats.totalStorageBytes)} total`,
      icon: HardDrive,
      color: 'text-emerald-300 bg-emerald-500/15 border-emerald-400/25',
      onClick: () => onNavigate('duplicates'),
    },
  ];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Dashboard
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Overview of {stats.serverName || 'your Plex server'} · Last scanned{' '}
            {formatTimestamp(stats.lastScannedAt)}
          </p>
        </div>
        {stats.totalReclaimedBytes > 0 && (
          <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 px-4 py-2 text-xs text-emerald-200">
            Total cleaned so far:{' '}
            <strong className="text-emerald-300">
              {formatBytes(stats.totalReclaimedBytes)}
            </strong>
          </div>
        )}
      </div>

      {/* Stat Cards */}
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {statCards.map((card) => {
          const Icon = card.icon;
          return (
            <button
              key={card.label}
              onClick={card.onClick}
              className="glass-panel group rounded-2xl p-5 text-left transition hover:border-indigo-500/40 hover:bg-slate-900/90"
            >
              <div className="flex items-start justify-between">
                <div>
                  <div className="text-xs font-medium text-slate-400">{card.label}</div>
                  <div className="mt-2 text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
                    {card.value}
                  </div>
                  <div className="mt-1 text-xs text-slate-400">{card.sub}</div>
                </div>
                <div className={`flex h-11 w-11 items-center justify-center rounded-xl border ${card.color}`}>
                  <Icon className="h-5 w-5" />
                </div>
              </div>
            </button>
          );
        })}
      </div>

      {/* Duplicates Callout */}
      {stats.duplicateGroupCount > 0 && (
        <div className="relative overflow-hidden rounded-2xl border border-indigo-500/35 bg-gradient-to-r from-indigo-950/90 via-slate-900/90 to-purple-950/80 p-6 shadow-xl">
          <div className="relative flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="space-y-1.5">
              <div className="inline-flex items-center gap-1.5 rounded-full bg-amber-500/20 border border-amber-400/35 px-3 py-0.5 text-xs font-bold text-amber-300">
                <Sparkles className="h-3.5 w-3.5" />
                Ready to Clean
              </div>
              <h2 className="text-xl font-bold text-white">
                {stats.duplicateFileCount} duplicate file{stats.duplicateFileCount === 1 ? '' : 's'} using{' '}
                <span className="text-emerald-300">{formatBytes(stats.reclaimableBytes)}</span>
              </h2>
              <p className="text-sm text-slate-300/90">
                {stats.duplicateMovieGroups} movie group{stats.duplicateMovieGroups === 1 ? '' : 's'},{' '}
                {stats.duplicateShowGroups} split show{stats.duplicateShowGroups === 1 ? '' : 's'}, and{' '}
                {stats.duplicateEpisodeGroups} episode group{stats.duplicateEpisodeGroups === 1 ? '' : 's'} detected.
              </p>
            </div>
            <button
              onClick={() => onNavigate('duplicates')}
              className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-indigo-600 px-5 py-3 text-sm font-bold text-white shadow-lg shadow-indigo-600/30 transition hover:bg-indigo-500"
            >
              Review Duplicates
              <ArrowRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      )}

      {/* Unplayable Videos Callout */}
      {stats.unplayableCount > 0 && (
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 rounded-2xl border border-rose-500/35 bg-gradient-to-r from-rose-950/70 via-slate-900/90 to-slate-900/90 p-5 shadow-lg">
          <div className="flex items-start gap-3.5">
            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-rose-400/35 bg-rose-500/20 text-rose-300">
              <VideoOff className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-white">
                {stats.unplayableCount} unplayable video{stats.unplayableCount === 1 ? '' : 's'} detected
              </h2>
              <p className="text-xs text-slate-300/90 mt-0.5">
                Missing, inaccessible, empty, or corrupted files that won&apos;t play in Plex.
              </p>
            </div>
          </div>
          <button
            onClick={() => onNavigate('playback')}
            className="inline-flex shrink-0 items-center justify-center gap-2 rounded-xl bg-rose-600 px-4 py-2.5 text-xs font-bold text-white shadow-lg shadow-rose-600/20 transition hover:bg-rose-500"
          >
            Open Playback Check
            <ArrowRight className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Storage Breakdown by Drive */}
      {stats.drives && stats.drives.length > 0 && (() => {
        const capacityDrives = stats.drives.filter(
          (d) => d.diskTotalBytes && d.diskTotalBytes > 0
        );
        const totalCap = capacityDrives.reduce((s, d) => s + (d.diskTotalBytes ?? 0), 0);
        const totalFree = capacityDrives.reduce((s, d) => s + (d.diskFreeBytes ?? 0), 0);
        const totalFreePct =
          totalCap > 0 ? Math.max(0, Math.min(100, Math.round((totalFree / totalCap) * 100))) : 0;
        const totalFreeTone =
          totalFreePct < 10
            ? 'border-rose-400/35 bg-rose-500/15 text-rose-200'
            : totalFreePct < 25
              ? 'border-amber-400/35 bg-amber-500/15 text-amber-200'
              : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-200';

        return (
        <div className="space-y-3">
          <div className="flex flex-wrap items-end justify-between gap-2">
            <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400">
              Storage Breakdown by Drive
            </h2>
            {totalCap > 0 ? (
              <span className={`rounded-full border px-3 py-0.5 text-[11px] font-bold ${totalFreeTone}`}>
                Total free: {formatBytes(totalFree)} ({totalFreePct}% left)
              </span>
            ) : (
              <span className="text-[11px] text-slate-400">
                Mount drives read-only at matching paths (e.g.{' '}
                <code className="text-slate-300">/mnt/disk1:/mnt/disk1:ro</code>) to see free/total disk capacity.
              </span>
            )}
          </div>
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {stats.drives.map((drive) => {
              const hasCapacity = Boolean(drive.diskTotalBytes && drive.diskTotalBytes > 0);
              const usedPct = hasCapacity
                ? Math.min(100, Math.round(((drive.diskUsedBytes ?? 0) / drive.diskTotalBytes!) * 100))
                : stats.totalStorageBytes > 0
                  ? Math.round((drive.plexBytes / stats.totalStorageBytes) * 100)
                  : 0;
              const freePct = hasCapacity
                ? Math.max(0, Math.min(100, Math.round(((drive.diskFreeBytes ?? 0) / drive.diskTotalBytes!) * 100)))
                : 0;
              const freeColor =
                freePct < 10
                  ? 'text-rose-300'
                  : freePct < 25
                    ? 'text-amber-300'
                    : 'text-emerald-300';
              const barColor = hasCapacity
                ? usedPct >= 90
                  ? 'bg-gradient-to-r from-rose-500 to-red-400'
                  : usedPct >= 75
                    ? 'bg-gradient-to-r from-amber-500 to-orange-400'
                    : 'bg-gradient-to-r from-indigo-500 to-emerald-400'
                : 'bg-gradient-to-r from-indigo-500 to-purple-400';

              return (
                <div
                  key={drive.driveRoot}
                  role="button"
                  tabIndex={0}
                  onClick={() => {
                    if (editingDrive !== drive.driveRoot) {
                      onOpenDrive(drive);
                    }
                  }}
                  onKeyDown={(e) => {
                    if (editingDrive === drive.driveRoot) return;
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault();
                      onOpenDrive(drive);
                    }
                  }}
                  className="glass-panel group cursor-pointer rounded-2xl p-5 space-y-3.5 transition hover:border-indigo-500/50 hover:bg-slate-900/90 focus:outline-none focus:ring-2 focus:ring-indigo-500/40"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-indigo-400/25 bg-indigo-500/15 text-indigo-300">
                        <HardDrive className="h-4 w-4" />
                      </div>
                      <div className="min-w-0 flex-1">
                        {editingDrive === drive.driveRoot ? (
                          <div
                            className="flex items-center gap-1"
                            onClick={(e) => e.stopPropagation()}
                            onKeyDown={(e) => e.stopPropagation()}
                          >
                            <input
                              type="text"
                              autoFocus
                              value={draftLabel}
                              onChange={(e) => setDraftLabel(e.target.value)}
                              onKeyDown={(e) => {
                                e.stopPropagation();
                                if (e.key === 'Enter') void commitDriveLabel(drive.driveRoot);
                                if (e.key === 'Escape') setEditingDrive(null);
                              }}
                              placeholder="Leave blank for auto label"
                              disabled={savingLabel}
                              className="w-full min-w-0 rounded-lg border border-indigo-500/70 bg-slate-950 px-2 py-1 text-xs font-semibold text-white placeholder-slate-500 focus:outline-none"
                            />
                            <button
                              type="button"
                              disabled={savingLabel}
                              onClick={(e) => {
                                e.stopPropagation();
                                void commitDriveLabel(drive.driveRoot);
                              }}
                              className="rounded-lg bg-indigo-600 p-1 text-white hover:bg-indigo-500 disabled:opacity-50"
                              title="Save label"
                            >
                              <Check className="h-3.5 w-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingDrive(null);
                              }}
                              className="rounded-lg bg-slate-800 p-1 text-slate-300 hover:bg-slate-700"
                              title="Cancel"
                            >
                              <X className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="flex items-center gap-1.5 group/label">
                            <div className="truncate text-sm font-bold text-white" title={drive.driveRoot}>
                              {drive.label}
                            </div>
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                setEditingDrive(drive.driveRoot);
                                setDraftLabel(drive.customLabel ?? drive.label);
                              }}
                              className="shrink-0 rounded p-0.5 text-slate-500 opacity-70 transition hover:bg-slate-800 hover:text-indigo-300 group-hover/label:opacity-100"
                              title="Rename drive label"
                              aria-label={`Rename ${drive.label}`}
                            >
                              <Pencil className="h-3 w-3" />
                            </button>
                          </div>
                        )}
                        <div className="truncate font-mono text-[10px] text-slate-500" title={drive.driveRoot}>
                          {drive.driveRoot}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-400">
                          {drive.fileCount} file{drive.fileCount === 1 ? '' : 's'}
                          {drive.diskStatsSource === 'host' && (
                            <span className="ml-1.5 rounded bg-emerald-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-emerald-300">
                              Host Mount
                            </span>
                          )}
                          {drive.diskStatsSource === 'demo' && (
                            <span className="ml-1.5 rounded bg-amber-500/15 px-1.5 py-0.2 text-[10px] font-semibold text-amber-300">
                              Demo
                            </span>
                          )}
                        </div>
                      </div>
                    </div>
                    {hasCapacity ? (
                      <div className="shrink-0 text-right leading-tight">
                        <div className={`text-xs font-extrabold ${freeColor}`}>{freePct}% left</div>
                        <div className="text-[10px] text-slate-400">{usedPct}% used</div>
                      </div>
                    ) : (
                      <span className="shrink-0 text-xs font-bold text-slate-200">
                        {usedPct}%
                      </span>
                    )}
                  </div>

                  <div className="space-y-1.5">
                    <div className="h-2.5 overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${barColor}`}
                        style={{ width: `${Math.max(usedPct, drive.plexBytes > 0 ? 3 : 0)}%` }}
                      />
                    </div>
                    {hasCapacity ? (
                      <div className="flex items-center justify-between text-[11px] text-slate-300">
                        <span>
                          <strong className="text-white">{formatBytes(drive.diskUsedBytes ?? 0)}</strong> used
                        </span>
                        <span>
                          <strong className={freeColor}>
                            {formatBytes(drive.diskFreeBytes ?? 0)} free ({freePct}% left)
                          </strong>{' '}
                          / {formatBytes(drive.diskTotalBytes!)}
                        </span>
                      </div>
                    ) : (
                      <div className="flex items-center justify-between text-[11px] text-slate-300">
                        <span>
                          Plex media: <strong className="text-white">{formatBytes(drive.plexBytes)}</strong>
                        </span>
                        <span className="text-slate-400">{usedPct}% of library</span>
                      </div>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-800/80 pt-3 text-[11px] text-slate-400">
                    <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDrive(drive, 'movie');
                        }}
                        disabled={drive.movieFileCount === 0}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-indigo-500/15 hover:text-indigo-200 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                        title={`View movies on ${drive.label}`}
                      >
                        <Film className="h-3 w-3 text-indigo-400" />
                        {formatBytes(drive.movieBytes)}
                      </button>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onOpenDrive(drive, 'show');
                        }}
                        disabled={drive.episodeFileCount === 0}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 transition hover:bg-purple-500/15 hover:text-purple-200 disabled:cursor-default disabled:opacity-60 disabled:hover:bg-transparent disabled:hover:text-slate-400"
                        title={`View TV shows on ${drive.label}`}
                      >
                        <Tv className="h-3 w-3 text-purple-400" />
                        {formatBytes(drive.showBytes)}
                      </button>
                    </div>
                    {drive.reclaimableBytes > 0 ? (
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          onNavigate('duplicates');
                        }}
                        className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300 hover:bg-emerald-500/25"
                      >
                        {formatBytes(drive.reclaimableBytes)} reclaimable ({drive.duplicateFileCount})
                      </button>
                    ) : (
                      <span className="text-[10px] font-semibold text-indigo-300 opacity-0 transition group-hover:opacity-100">
                        Browse →
                      </span>
                    )}
                  </div>

                  {drive.libraries.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {drive.libraries.map((libName) => (
                        <span
                          key={libName}
                          className="rounded-md border border-slate-700/70 bg-slate-900/70 px-2 py-0.5 text-[10px] font-medium text-slate-300"
                        >
                          {libName}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
        );
      })()}

      {/* Libraries */}
      <div className="space-y-3">
        <h2 className="text-sm font-bold uppercase tracking-wider text-slate-400">
          Libraries
        </h2>
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {stats.libraries.map((lib) => {
            const pct =
              stats.totalStorageBytes > 0
                ? Math.round((lib.totalSize / stats.totalStorageBytes) * 100)
                : 0;
            return (
              <button
                key={lib.key}
                onClick={() => onNavigate(lib.type === 'movie' ? 'movies' : 'shows')}
                className="glass-panel rounded-2xl p-5 text-left transition hover:border-indigo-500/40"
              >
                <div className="flex items-center justify-between">
                  <div className="flex items-center gap-2.5">
                    {lib.type === 'movie' ? (
                      <Film className="h-4 w-4 text-indigo-400" />
                    ) : (
                      <Tv className="h-4 w-4 text-purple-400" />
                    )}
                    <span className="font-bold text-white">{lib.title}</span>
                  </div>
                  <span className="text-xs font-semibold text-slate-400">
                    {lib.itemCount} {lib.type === 'movie' ? 'movies' : 'shows'}
                  </span>
                </div>
                <div className="mt-4 flex items-center justify-between text-xs">
                  <span className="font-semibold text-slate-200">{formatBytes(lib.totalSize)}</span>
                  <span className="text-slate-400">{pct}% of total</span>
                </div>
                <div className="mt-2 h-2 overflow-hidden rounded-full bg-slate-800">
                  <div
                    className={`h-full rounded-full ${
                      lib.type === 'movie'
                        ? 'bg-gradient-to-r from-indigo-500 to-sky-400'
                        : 'bg-gradient-to-r from-purple-500 to-pink-400'
                    }`}
                    style={{ width: `${Math.max(pct, 3)}%` }}
                  />
                </div>
              </button>
            );
          })}
        </div>
      </div>

      {/* Largest Items + Recent Activity */}
      <div className="grid gap-6 xl:grid-cols-5">
        <div className="glass-panel rounded-2xl p-5 xl:col-span-3">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Largest Titles</h2>
            <button
              onClick={() => onNavigate('movies')}
              className="text-xs font-semibold text-indigo-400 hover:text-indigo-300"
            >
              Browse All →
            </button>
          </div>
          <div className="divide-y divide-slate-800/70">
            {stats.topLargestItems.map((item) => {
              const target: DeleteTarget = {
                kind: 'item',
                ratingKey: item.ratingKey,
                mediaType: item.type,
                title: item.title,
                subtitle: item.libraryTitle,
                libraryTitle: item.libraryTitle,
                filePath: item.media[0]?.filePath,
                size: item.totalSize,
                thumb: item.thumb,
              };
              const selected = isSelected(targetKey(target));
              const poster = getArtworkUrl(item.thumb, 100, 150);

              return (
                <div
                  key={item.ratingKey}
                  className="flex items-center gap-3 py-2.5 group"
                >
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggle(target)}
                    className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-indigo-500"
                    aria-label={`Select ${item.title}`}
                  />
                  <button
                    onClick={() => onOpenDetail(item.ratingKey)}
                    className="flex flex-1 items-center gap-3 min-w-0 text-left"
                  >
                    <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-slate-800">
                      {poster && (
                        <img src={poster} alt={item.title} className="h-full w-full object-cover" />
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <span className="truncate text-sm font-semibold text-white group-hover:text-indigo-300">
                          {item.title}
                        </span>
                        {item.hasDuplicates && (
                          <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                            DUP
                          </span>
                        )}
                      </div>
                      <div className="flex items-center gap-2 text-xs text-slate-400">
                        <span>{item.libraryTitle}</span>
                        {item.year && <span>• {item.year}</span>}
                        <span
                          className={`rounded border px-1.5 text-[10px] font-bold ${resolutionBadgeClasses(
                            item.highestResolution
                          )}`}
                        >
                          {item.highestResolution}
                        </span>
                      </div>
                    </div>
                    <span className="shrink-0 text-sm font-bold text-slate-200">
                      {formatBytes(item.totalSize)}
                    </span>
                  </button>
                </div>
              );
            })}
          </div>
        </div>

        <div className="glass-panel rounded-2xl p-5 xl:col-span-2">
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-bold text-white">Recent Activity</h2>
            <button
              onClick={() => onNavigate('activity')}
              className="text-xs font-semibold text-indigo-400 hover:text-indigo-300"
            >
              View Log →
            </button>
          </div>
          {stats.recentAudit.length === 0 ? (
            <div className="flex h-48 flex-col items-center justify-center text-center text-slate-500">
              <History className="h-8 w-8 mb-2 opacity-50" />
              <p className="text-sm font-medium">No deletions yet</p>
              <p className="text-xs mt-1">Cleaned duplicates and bulk deletions appear here.</p>
            </div>
          ) : (
            <div className="divide-y divide-slate-800/70">
              {stats.recentAudit.map((entry) => (
                <div key={entry.id} className="flex items-center gap-3 py-2.5">
                  <div
                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                      entry.status === 'error'
                        ? 'bg-rose-500/15 text-rose-300'
                        : entry.dryRun
                          ? 'bg-amber-500/15 text-amber-300'
                          : 'bg-emerald-500/15 text-emerald-300'
                    }`}
                  >
                    <Trash2 className="h-4 w-4" />
                  </div>
                  <div className="min-w-0 flex-1">
                    <div className="truncate text-xs font-semibold text-white">
                      {entry.title}
                    </div>
                    <div className="text-[11px] text-slate-400">
                      {entry.dryRun ? 'Dry run · ' : ''}
                      {formatTimestamp(entry.timestamp)}
                    </div>
                  </div>
                  <div className="shrink-0 text-xs font-semibold text-slate-300">
                    {formatBytes(entry.size)}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
