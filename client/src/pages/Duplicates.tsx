import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Copy,
  Film,
  HardDrive,
  Play,
  Search,
  Sparkles,
  Tv,
  Wand2,
} from 'lucide-react';
import type {
  DeleteTarget,
  DuplicateEntry,
  DuplicateGroup,
  DuplicateKeepRule,
} from '@shared/types';
import type { PlayTarget } from '../components/VideoPlayerModal';
import { targetKey, useSelection } from '../context/SelectionContext';
import {
  formatAudioChannels,
  formatBitrate,
  formatBytes,
  formatRelativeDate,
  getArtworkUrl,
  resolutionBadgeClasses,
} from '../lib/format';

interface DuplicatesProps {
  groups: DuplicateGroup[];
  globalSearch: string;
  onPlay: (target: PlayTarget) => void;
}

function entryToTarget(entry: DuplicateEntry, groupId: string): DeleteTarget {
  return {
    kind: entry.kind,
    ratingKey: entry.ratingKey,
    mediaId: entry.mediaId,
    mediaType: entry.mediaType,
    title: `${entry.title}${entry.videoResolution && entry.mediaType !== 'show' ? ` (${entry.videoResolution})` : ''}`,
    subtitle: entry.subtitle || entry.libraryTitle,
    libraryTitle: entry.libraryTitle,
    filePath: entry.filePath,
    size: entry.size,
    thumb: entry.thumb,
    groupId,
  };
}

function selectRedundantEntries(
  groups: DuplicateGroup[],
  rule: DuplicateKeepRule
): DeleteTarget[] {
  const results: DeleteTarget[] = [];
  for (const group of groups) {
    if (group.entries.length <= 1) continue;
    const sorted = [...group.entries].sort((a, b) => {
      switch (rule) {
        case 'keep_best_quality':
          if (b.qualityScore !== a.qualityScore) return b.qualityScore - a.qualityScore;
          return b.size - a.size;
        case 'keep_largest':
          if (b.size !== a.size) return b.size - a.size;
          return b.qualityScore - a.qualityScore;
        case 'keep_smallest':
          if (a.size !== b.size) return a.size - b.size;
          return b.qualityScore - a.qualityScore;
        case 'keep_newest':
          if ((b.addedAt || 0) !== (a.addedAt || 0)) return (b.addedAt || 0) - (a.addedAt || 0);
          return b.qualityScore - a.qualityScore;
      }
    });
    for (let i = 1; i < sorted.length; i++) {
      results.push(entryToTarget(sorted[i], group.groupId));
    }
  }
  return results;
}

export function Duplicates({ groups, globalSearch, onPlay }: DuplicatesProps) {
  const { isSelected, toggle, selectMany, deselectMany } = useSelection();
  const [typeFilter, setTypeFilter] = useState<'all' | 'movie' | 'tv'>('all');
  const [libraryFilter, setLibraryFilter] = useState<string>('all');
  const [localSearch, setLocalSearch] = useState('');
  const [rule, setRule] = useState<DuplicateKeepRule>('keep_best_quality');

  const libraries = useMemo(() => {
    const map = new Map<string, string>();
    for (const g of groups) {
      for (const e of g.entries) {
        map.set(e.libraryKey, e.libraryTitle);
      }
    }
    return Array.from(map.entries()).map(([key, title]) => ({ key, title }));
  }, [groups]);

  const counts = useMemo(
    () => ({
      all: groups.length,
      movie: groups.filter((g) => g.mediaType === 'movie').length,
      tv: groups.filter((g) => g.mediaType === 'show' || g.mediaType === 'episode').length,
    }),
    [groups]
  );

  const filteredGroups = useMemo(() => {
    const q = (localSearch || globalSearch).trim().toLowerCase();
    return groups.filter((g) => {
      if (typeFilter === 'movie' && g.mediaType !== 'movie') return false;
      if (typeFilter === 'tv' && g.mediaType !== 'show' && g.mediaType !== 'episode') return false;
      if (libraryFilter !== 'all' && !g.entries.some((e) => e.libraryKey === libraryFilter)) {
        return false;
      }
      if (q) {
        const hit =
          g.title.toLowerCase().includes(q) ||
          (g.showTitle && g.showTitle.toLowerCase().includes(q)) ||
          g.entries.some((e) => e.filePath.toLowerCase().includes(q));
        if (!hit) return false;
      }
      return true;
    });
  }, [groups, typeFilter, libraryFilter, localSearch, globalSearch]);

  const reclaimableTotal = useMemo(
    () => filteredGroups.reduce((sum, g) => sum + g.reclaimableSize, 0),
    [filteredGroups]
  );

  const handleSmartSelect = (selectedRule: DuplicateKeepRule) => {
    // Clear existing entries belonging to visible groups first so switching rules is crisp
    const visibleKeys: string[] = [];
    for (const g of filteredGroups) {
      for (const e of g.entries) {
        visibleKeys.push(targetKey(entryToTarget(e, g.groupId)));
      }
    }
    deselectMany(visibleKeys);
    const targets = selectRedundantEntries(filteredGroups, selectedRule);
    selectMany(targets);
  };

  const handleClearVisible = () => {
    const visibleKeys: string[] = [];
    for (const g of filteredGroups) {
      for (const e of g.entries) {
        visibleKeys.push(targetKey(entryToTarget(e, g.groupId)));
      }
    }
    deselectMany(visibleKeys);
  };

  return (
    <div className="space-y-6">
      {/* Heading */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Duplicates
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {filteredGroups.length} group{filteredGroups.length === 1 ? '' : 's'} found · Up to{' '}
            <span className="font-semibold text-emerald-300">{formatBytes(reclaimableTotal)}</span>{' '}
            reclaimable while keeping one copy of each title.
          </p>
        </div>
      </div>

      {/* Filter & Smart Select Toolbar */}
      <div className="glass-panel rounded-2xl p-4 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          {/* Tabs */}
          <div className="flex flex-wrap items-center gap-1.5 rounded-xl bg-slate-900/90 p-1 border border-slate-800">
            {[
              { id: 'all' as const, label: 'All', count: counts.all },
              { id: 'movie' as const, label: 'Movies', count: counts.movie },
              { id: 'tv' as const, label: 'TV Shows & Episodes', count: counts.tv },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setTypeFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  typeFilter === tab.id
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}{' '}
                <span className={typeFilter === tab.id ? 'text-indigo-200' : 'text-slate-500'}>
                  ({tab.count})
                </span>
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
              <input
                type="text"
                value={localSearch}
                onChange={(e) => setLocalSearch(e.target.value)}
                placeholder="Filter duplicates..."
                className="rounded-xl border border-slate-700 bg-slate-900/80 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
            </div>
            {libraries.length > 1 && (
              <select
                value={libraryFilter}
                onChange={(e) => setLibraryFilter(e.target.value)}
                className="rounded-xl border border-slate-700 bg-slate-900/80 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
              >
                <option value="all">All Libraries</option>
                {libraries.map((lib) => (
                  <option key={lib.key} value={lib.key}>
                    {lib.title}
                  </option>
                ))}
              </select>
            )}
          </div>
        </div>

        {/* Smart Auto-Select Row */}
        {filteredGroups.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center gap-2">
              <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-indigo-300">
                <Wand2 className="h-3.5 w-3.5" />
                Smart Select:
              </span>
              <select
                value={rule}
                onChange={(e) => setRule(e.target.value as DuplicateKeepRule)}
                className="rounded-xl border border-slate-700 bg-slate-900 px-3 py-1.5 text-xs font-medium text-white focus:border-indigo-500 focus:outline-none"
              >
                <option value="keep_best_quality">Keep Best Quality (recommended)</option>
                <option value="keep_largest">Keep Largest File</option>
                <option value="keep_smallest">Keep Smallest File</option>
                <option value="keep_newest">Keep Newest Added</option>
              </select>
              <button
                onClick={() => handleSmartSelect(rule)}
                className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white transition hover:bg-indigo-500"
              >
                <Sparkles className="h-3.5 w-3.5" />
                Select Extra Copies
              </button>
            </div>
            <button
              onClick={handleClearVisible}
              className="rounded-xl border border-slate-700 bg-slate-800/70 px-3 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-700"
            >
              Unselect Visible
            </button>
          </div>
        )}
      </div>

      {/* Empty State */}
      {filteredGroups.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-2xl py-20 px-6 text-center">
          <div className="flex h-14 w-14 items-center justify-center rounded-2xl bg-emerald-500/15 text-emerald-300 border border-emerald-400/25 mb-4">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <h2 className="text-xl font-bold text-white">No duplicates found</h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            {groups.length === 0
              ? 'Your Plex libraries look spotless — no multi-version files or split duplicate entries were detected.'
              : 'No duplicate groups match your current filter.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {filteredGroups.map((group) => {
            const poster = getArtworkUrl(group.thumb, 140, 210);
            const selectedCountInGroup = group.entries.filter((e) =>
              isSelected(targetKey(entryToTarget(e, group.groupId)))
            ).length;
            const allSelected = selectedCountInGroup === group.entries.length;

            return (
              <div
                key={group.groupId}
                className="glass-panel overflow-hidden rounded-2xl border border-slate-800/90"
              >
                {/* Group Header */}
                <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-800/80 bg-slate-900/60 px-5 py-4">
                  <div className="flex items-center gap-3.5 min-w-0">
                    <div className="h-14 w-10 shrink-0 overflow-hidden rounded-lg bg-slate-800 flex items-center justify-center border border-white/10">
                      {poster ? (
                        <img src={poster} alt={group.title} className="h-full w-full object-cover" />
                      ) : group.mediaType === 'movie' ? (
                        <Film className="h-5 w-5 text-slate-500" />
                      ) : (
                        <Tv className="h-5 w-5 text-slate-500" />
                      )}
                    </div>
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <h3 className="truncate text-base font-bold text-white">
                          {group.title}
                        </h3>
                        {group.year && (
                          <span className="text-xs font-medium text-slate-400">({group.year})</span>
                        )}
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                            group.kind === 'split-item'
                              ? 'border-purple-400/35 bg-purple-500/15 text-purple-200'
                              : 'border-amber-400/35 bg-amber-500/15 text-amber-200'
                          }`}
                        >
                          {group.kind === 'split-item'
                            ? group.mediaType === 'show'
                              ? 'Split Show'
                              : 'Split Entry'
                            : 'Multi-Version'}
                        </span>
                      </div>
                      <div className="mt-0.5 flex flex-wrap items-center gap-2 text-xs text-slate-400">
                        <span className="inline-flex items-center gap-1">
                          <Copy className="h-3 w-3" />
                          {group.reason}
                        </span>
                        <span>•</span>
                        <span>{group.entries.length} copies</span>
                      </div>
                    </div>
                  </div>

                  <div className="flex items-center gap-4">
                    <div className="text-right">
                      <div className="text-xs text-slate-400">Reclaimable</div>
                      <div className="inline-flex items-center gap-1 text-sm font-extrabold text-emerald-300">
                        <HardDrive className="h-3.5 w-3.5" />
                        {formatBytes(group.reclaimableSize)}
                      </div>
                    </div>
                    <button
                      onClick={() => {
                        const targets = selectRedundantEntries([group], rule);
                        const keys = group.entries.map((e) =>
                          targetKey(entryToTarget(e, group.groupId))
                        );
                        deselectMany(keys);
                        selectMany(targets);
                      }}
                      className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-indigo-500/50 hover:text-white"
                    >
                      Auto-pick
                    </button>
                  </div>
                </div>

                {allSelected && (
                  <div className="flex items-center gap-2 border-b border-amber-500/30 bg-amber-500/10 px-5 py-2 text-xs font-medium text-amber-200">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300" />
                    All copies are selected — deleting these will completely remove this title from Plex.
                  </div>
                )}

                {/* Copy Rows */}
                <div className="divide-y divide-slate-800/70">
                  {group.entries.map((entry) => {
                    const target = entryToTarget(entry, group.groupId);
                    const selected = isSelected(targetKey(target));
                    return (
                      <label
                        key={entry.id}
                        className={`flex cursor-pointer flex-wrap lg:flex-nowrap items-center justify-between gap-4 px-5 py-3.5 transition ${
                          selected
                            ? 'bg-rose-500/10 hover:bg-rose-500/15'
                            : entry.isRecommendedKeep
                              ? 'bg-emerald-500/[0.04] hover:bg-emerald-500/[0.08]'
                              : 'hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-start gap-3.5 min-w-0 flex-1">
                          <input
                            type="checkbox"
                            checked={selected}
                            onChange={() => toggle(target)}
                            className="mt-1 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-rose-500"
                          />
                          <div className="min-w-0 flex-1 space-y-1.5">
                            <div className="flex flex-wrap items-center gap-2">
                              <span
                                className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${resolutionBadgeClasses(
                                  entry.videoResolution
                                )}`}
                              >
                                {entry.videoResolution}
                              </span>
                              {entry.videoCodec && (
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium uppercase text-slate-300">
                                  {entry.videoCodec}
                                </span>
                              )}
                              {entry.audioCodec && (
                                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] font-medium uppercase text-slate-300">
                                  {entry.audioCodec} {formatAudioChannels(entry.audioChannels)}
                                </span>
                              )}
                              {entry.bitrate && (
                                <span className="text-xs text-slate-400">
                                  {formatBitrate(entry.bitrate)}
                                </span>
                              )}
                              <span className="rounded bg-slate-800/80 px-2 py-0.5 text-[11px] text-slate-300">
                                {entry.libraryTitle}
                              </span>
                              {entry.isRecommendedKeep && (
                                <span className="inline-flex items-center gap-1 rounded-full border border-emerald-400/35 bg-emerald-500/15 px-2.5 py-0.5 text-[11px] font-bold text-emerald-300">
                                  <CheckCircle2 className="h-3 w-3" />
                                  Recommended Keep
                                </span>
                              )}
                              {selected && (
                                <span className="rounded-full border border-rose-400/40 bg-rose-500/20 px-2.5 py-0.5 text-[11px] font-bold text-rose-200">
                                  Marked to Delete
                                </span>
                              )}
                            </div>
                            <div className="break-all font-mono text-[11px] text-slate-400">
                              {entry.filePath || entry.subtitle || 'No path metadata'}
                            </div>
                          </div>
                        </div>

                        <div className="ml-7 lg:ml-0 flex shrink-0 items-center gap-4 text-right">
                          {entry.mediaType !== 'show' && (
                            <button
                              type="button"
                              onClick={(e) => {
                                e.preventDefault();
                                e.stopPropagation();
                                onPlay({
                                  ratingKey: entry.ratingKey,
                                  mediaId: entry.mediaId,
                                  title: entry.title,
                                  subtitle: entry.subtitle || entry.libraryTitle,
                                  filePath: entry.filePath,
                                  videoResolution: entry.videoResolution,
                                  videoCodec: entry.videoCodec,
                                  audioCodec: entry.audioCodec,
                                  container: entry.container,
                                });
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-2.5 py-1.5 text-[11px] font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                              title="Play this copy"
                            >
                              <Play className="h-3 w-3 fill-current" />
                              Play
                            </button>
                          )}
                          <div className="hidden sm:block">
                            <div className="text-[10px] uppercase tracking-wider text-slate-500">
                              Added
                            </div>
                            <div className="text-xs text-slate-300">
                              {formatRelativeDate(entry.addedAt)}
                            </div>
                          </div>
                          <div className="w-24">
                            <div className="text-[10px] uppercase tracking-wider text-slate-500">
                              Size
                            </div>
                            <div className="text-sm font-bold text-white">
                              {formatBytes(entry.size)}
                            </div>
                          </div>
                        </div>
                      </label>
                    );
                  })}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
