import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Check,
  CheckSquare,
  ChevronLeft,
  ChevronRight,
  Copy,
  Eye,
  Film,
  HardDrive,
  LayoutGrid,
  List,
  Play,
  Square,
  Star,
  Tv,
  X,
} from 'lucide-react';
import type {
  DeleteTarget,
  DriveStorageBreakdown,
  LibraryItemsResponse,
  LibraryScanProgress,
  MediaItem,
} from '@shared/types';
import { LoadingProgressCard } from '../components/LoadingProgress';
import type { PlayTarget } from '../components/VideoPlayerModal';
import { targetKey, useSelection } from '../context/SelectionContext';
import { api } from '../lib/api';
import { formatBytes, getArtworkUrl, resolutionBadgeClasses } from '../lib/format';

interface LibraryProps {
  mediaType: 'movie' | 'show';
  globalSearch: string;
  refreshNonce: number;
  scanProgress?: LibraryScanProgress | null;
  driveRoot: string;
  onDriveRootChange: (driveRoot: string) => void;
  drives: DriveStorageBreakdown[];
  onSwitchMediaType: (type: 'movie' | 'show') => void;
  onOpenDetail: (ratingKey: string) => void;
  onPlay: (target: PlayTarget) => void;
}

function itemToTarget(item: MediaItem): DeleteTarget {
  return {
    kind: 'item',
    ratingKey: item.ratingKey,
    mediaType: item.type,
    title: item.title,
    subtitle: item.year ? `${item.year} • ${item.libraryTitle}` : item.libraryTitle,
    libraryTitle: item.libraryTitle,
    filePath: item.media[0]?.filePath,
    size: item.totalSize,
    thumb: item.thumb,
  };
}

export function Library({
  mediaType,
  globalSearch,
  refreshNonce,
  scanProgress,
  driveRoot,
  onDriveRootChange,
  drives,
  onSwitchMediaType,
  onOpenDetail,
  onPlay,
}: LibraryProps) {
  const { isSelected, toggleWithRange, selectMany, deselectMany } = useSelection();
  const [data, setData] = useState<LibraryItemsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [viewMode, setViewMode] = useState<'grid' | 'table'>('grid');
  const [selectMode, setSelectMode] = useState(false);

  const [libraryKey, setLibraryKey] = useState('all');
  const [resolution, setResolution] = useState('all');
  const [watched, setWatched] = useState('all');
  const [genre, setGenre] = useState('all');
  const [duplicatesOnly, setDuplicatesOnly] = useState(false);
  const [sort, setSort] = useState('title');
  const [order, setOrder] = useState<'asc' | 'desc'>('asc');
  const [page, setPage] = useState(1);

  // Reset filters when switching Movies <-> TV Shows
  useEffect(() => {
    setLibraryKey('all');
    setResolution('all');
    setWatched('all');
    setGenre('all');
    setDuplicatesOnly(false);
    setPage(1);
  }, [mediaType]);

  // Reset page when drive filter changes
  useEffect(() => {
    setPage(1);
  }, [driveRoot]);

  const fetchItems = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await api.getLibraryItems({
        type: mediaType,
        search: globalSearch || undefined,
        libraryKey,
        driveRoot,
        resolution,
        watched,
        duplicatesOnly,
        genre,
        sort,
        order,
        page,
        limit: 24,
      });
      setData(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load library.');
    } finally {
      setLoading(false);
    }
  }, [mediaType, globalSearch, libraryKey, driveRoot, resolution, watched, duplicatesOnly, genre, sort, order, page]);

  useEffect(() => {
    fetchItems();
  }, [fetchItems, refreshNonce]);

  const orderedTargets = useMemo(
    () => (data?.items || []).map(itemToTarget),
    [data]
  );

  const allPageSelected = useMemo(() => {
    if (orderedTargets.length === 0) return false;
    return orderedTargets.every((t) => isSelected(targetKey(t)));
  }, [orderedTargets, isSelected]);

  const handleToggleAllPage = () => {
    if (allPageSelected) {
      deselectMany(orderedTargets.map((t) => targetKey(t)));
    } else {
      selectMany(orderedTargets);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            {mediaType === 'movie' ? 'Movies' : 'TV Shows'}
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            {data ? `${data.total} ${mediaType === 'movie' ? 'movie' : 'show'}${data.total === 1 ? '' : 's'}` : 'Loading...'}{' '}
            · Hold <kbd className="rounded bg-slate-800 px-1.5 py-0.5 text-[11px] text-slate-300">Shift</kbd> to range-select multiple titles.
          </p>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => setSelectMode((v) => !v)}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
              selectMode
                ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700 bg-slate-800/80 text-slate-200 hover:bg-slate-800'
            }`}
          >
            {selectMode ? <CheckSquare className="h-3.5 w-3.5" /> : <Square className="h-3.5 w-3.5" />}
            Select Mode
          </button>

          <button
            onClick={handleToggleAllPage}
            disabled={orderedTargets.length === 0}
            className="rounded-xl border border-slate-700 bg-slate-800/80 px-3 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700 disabled:opacity-50"
          >
            {allPageSelected ? 'Unselect Page' : 'Select Page'}
          </button>

          <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900/90 p-0.5">
            <button
              onClick={() => setViewMode('grid')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'grid' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
              aria-label="Poster grid view"
            >
              <LayoutGrid className="h-4 w-4" />
            </button>
            <button
              onClick={() => setViewMode('table')}
              className={`rounded-lg p-1.5 transition ${
                viewMode === 'table' ? 'bg-indigo-600 text-white' : 'text-slate-400 hover:text-white'
              }`}
              aria-label="Table view"
            >
              <List className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* Active Drive Banner */}
      {driveRoot !== 'all' && (() => {
        const activeDrive = drives.find((d) => d.driveRoot === driveRoot);
        const facetDrive = data?.facets.drives?.find((d) => d.driveRoot === driveRoot);
        const label = activeDrive?.label || facetDrive?.label || driveRoot;
        const hasCap = Boolean(activeDrive?.diskTotalBytes && activeDrive.diskTotalBytes > 0);
        const freePct = hasCap
          ? Math.max(
              0,
              Math.min(
                100,
                Math.round(((activeDrive!.diskFreeBytes ?? 0) / activeDrive!.diskTotalBytes!) * 100)
              )
            )
          : 0;
        const movieCount = activeDrive?.movieFileCount ?? facetDrive?.movieFileCount ?? 0;
        const episodeCount = activeDrive?.episodeFileCount ?? facetDrive?.episodeFileCount ?? 0;
        return (
          <div className="glass-panel flex flex-wrap items-center justify-between gap-4 rounded-2xl border border-indigo-500/35 bg-gradient-to-r from-indigo-950/60 via-slate-900/80 to-slate-900/80 px-4 py-3.5">
            <div className="flex min-w-0 items-center gap-3">
              <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-indigo-400/30 bg-indigo-500/20 text-indigo-300">
                <HardDrive className="h-5 w-5" />
              </div>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="truncate text-sm font-bold text-white">{label}</span>
                  {hasCap ? (
                    <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                      {freePct}% left · {formatBytes(activeDrive!.diskFreeBytes ?? 0)} free /{' '}
                      {formatBytes(activeDrive!.diskTotalBytes!)}
                    </span>
                  ) : activeDrive ? (
                    <span className="rounded-full border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-semibold text-slate-300">
                      Plex media: {formatBytes(activeDrive.plexBytes)}
                    </span>
                  ) : null}
                </div>
                <div className="truncate font-mono text-[10px] text-slate-400">{driveRoot}</div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900/90 p-0.5 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => onSwitchMediaType('movie')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                    mediaType === 'movie'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Film className="h-3.5 w-3.5" />
                  Movies
                  {movieCount > 0 && (
                    <span className="text-[10px] opacity-80">({movieCount})</span>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => onSwitchMediaType('show')}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-2.5 py-1 transition ${
                    mediaType === 'show'
                      ? 'bg-purple-600 text-white'
                      : 'text-slate-300 hover:text-white'
                  }`}
                >
                  <Tv className="h-3.5 w-3.5" />
                  TV Shows
                  {episodeCount > 0 && (
                    <span className="text-[10px] opacity-80">({episodeCount} ep)</span>
                  )}
                </button>
              </div>

              <button
                type="button"
                onClick={() => onDriveRootChange('all')}
                className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800/80 px-2.5 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                <X className="h-3.5 w-3.5" />
                All Drives
              </button>
            </div>
          </div>
        );
      })()}

      {/* Filters */}
      <div className="glass-panel flex flex-wrap items-center gap-2.5 rounded-2xl p-3.5">
        {(drives.length > 0 || (data?.facets.drives?.length ?? 0) > 0) && (
          <select
            value={driveRoot}
            onChange={(e) => {
              onDriveRootChange(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Drives</option>
            {(drives.length > 0 ? drives : data?.facets.drives || []).map((d) => (
              <option key={d.driveRoot} value={d.driveRoot}>
                {d.label}
              </option>
            ))}
          </select>
        )}

        {data && data.facets.libraries.length > 1 && (
          <select
            value={libraryKey}
            onChange={(e) => {
              setLibraryKey(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Libraries</option>
            {data.facets.libraries.map((lib) => (
              <option key={lib.key} value={lib.key}>
                {lib.title}
              </option>
            ))}
          </select>
        )}

        {mediaType === 'movie' && data && data.facets.resolutions.length > 0 && (
          <select
            value={resolution}
            onChange={(e) => {
              setResolution(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Resolutions</option>
            {data.facets.resolutions.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
        )}

        <select
          value={watched}
          onChange={(e) => {
            setWatched(e.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
        >
          <option value="all">Any Watch Status</option>
          <option value="watched">Watched</option>
          <option value="unwatched">Unwatched</option>
        </select>

        {data && data.facets.genres.length > 0 && (
          <select
            value={genre}
            onChange={(e) => {
              setGenre(e.target.value);
              setPage(1);
            }}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Genres</option>
            {data.facets.genres.map((g) => (
              <option key={g} value={g}>
                {g}
              </option>
            ))}
          </select>
        )}

        <button
          onClick={() => {
            setDuplicatesOnly((v) => !v);
            setPage(1);
          }}
          className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
            duplicatesOnly
              ? 'border-amber-400/50 bg-amber-500/20 text-amber-200'
              : 'border-slate-700 bg-slate-900/90 text-slate-300 hover:border-amber-500/40'
          }`}
        >
          <Copy className="h-3.5 w-3.5" />
          Duplicates Only
        </button>

        <div className="ml-auto flex items-center gap-2">
          <select
            value={sort}
            onChange={(e) => {
              const nextSort = e.target.value;
              setSort(nextSort);
              setOrder(nextSort === 'title' ? 'asc' : 'desc');
              setPage(1);
            }}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="title">Sort: Title</option>
            <option value="year">Sort: Year</option>
            <option value="size">Sort: Size</option>
            <option value="addedAt">Sort: Date Added</option>
            <option value="rating">Sort: Rating</option>
          </select>
          <button
            onClick={() => setOrder((o) => (o === 'asc' ? 'desc' : 'asc'))}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-2.5 py-1.5 text-xs font-semibold text-slate-300 hover:bg-slate-800"
            title="Toggle sort direction"
          >
            {order === 'asc' ? '↑ Asc' : '↓ Desc'}
          </button>
        </div>
      </div>

      {/* Inline loading bar when filtering or paging existing results */}
      {loading && data && (
        <div
          className="h-1 w-full overflow-hidden rounded-full bg-slate-800/80"
          role="progressbar"
          aria-label="Updating library view"
        >
          <div className="animate-progress-indeterminate h-full w-1/3 rounded-full bg-gradient-to-r from-indigo-500 via-purple-500 to-emerald-400" />
        </div>
      )}

      {/* Content */}
      {loading && !data ? (
        <LoadingProgressCard
          progress={scanProgress}
          title={mediaType === 'movie' ? 'Loading Movies...' : 'Loading TV Shows...'}
        />
      ) : error ? (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 p-5 text-sm text-rose-200">
          {error}
        </div>
      ) : data && data.items.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-2xl py-20 text-center text-slate-400">
          {mediaType === 'movie' ? (
            <Film className="h-10 w-10 mb-3 opacity-40" />
          ) : (
            <Tv className="h-10 w-10 mb-3 opacity-40" />
          )}
          <div className="text-base font-bold text-white">No matching items</div>
          <div className="text-xs mt-1">Try adjusting your filters or search query.</div>
        </div>
      ) : viewMode === 'grid' && data ? (
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 md:grid-cols-4 lg:grid-cols-5 xl:grid-cols-6">
          {data.items.map((item) => {
            const target = itemToTarget(item);
            const selected = isSelected(targetKey(target));
            const poster = getArtworkUrl(item.thumb, 360, 540);
            const isWatched =
              item.type === 'show'
                ? (item.leafCount ?? 0) > 0 && (item.viewedLeafCount ?? 0) >= (item.leafCount ?? 0)
                : item.viewCount > 0;

            return (
              <div
                key={item.ratingKey}
                onClick={(e) => {
                  if (selectMode || e.shiftKey) {
                    toggleWithRange(target, orderedTargets, e.shiftKey);
                  } else {
                    onOpenDetail(item.ratingKey);
                  }
                }}
                className={`poster-card group relative cursor-pointer overflow-hidden rounded-2xl border bg-slate-900 shadow-lg ${
                  selected
                    ? 'border-indigo-400 ring-2 ring-indigo-500/60 shadow-indigo-500/20'
                    : 'border-slate-800/90 hover:border-indigo-500/50 hover:shadow-black/60'
                }`}
              >
                <div className="relative aspect-[2/3] overflow-hidden bg-slate-800">
                  {poster ? (
                    <img
                      src={poster}
                      alt={item.title}
                      loading="lazy"
                      className="h-full w-full object-cover transition duration-300 group-hover:scale-105"
                    />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-600">
                      {item.type === 'movie' ? (
                        <Film className="h-10 w-10" />
                      ) : (
                        <Tv className="h-10 w-10" />
                      )}
                    </div>
                  )}

                  {/* Top gradient overlay */}
                  <div className="absolute inset-x-0 top-0 h-20 bg-gradient-to-b from-slate-950/75 to-transparent" />
                  {/* Bottom gradient overlay */}
                  <div className="absolute inset-x-0 bottom-0 h-28 bg-gradient-to-t from-slate-950/95 via-slate-950/60 to-transparent" />

                  {/* Checkbox */}
                  <button
                    type="button"
                    onClick={(e) => {
                      e.stopPropagation();
                      toggleWithRange(target, orderedTargets, e.shiftKey);
                    }}
                    aria-label={`Select ${item.title}`}
                    className={`absolute left-2.5 top-2.5 z-10 flex h-7 w-7 items-center justify-center rounded-lg border transition ${
                      selected
                        ? 'border-indigo-400 bg-indigo-600 text-white shadow-md'
                        : 'border-white/30 bg-slate-950/60 text-transparent backdrop-blur-sm hover:border-white/70 group-hover:text-white/50'
                    }`}
                  >
                    <Check className="h-4 w-4 stroke-[3]" />
                  </button>

                  {/* Hover Play button for Movies */}
                  {item.type === 'movie' && (
                    <button
                      type="button"
                      onClick={(e) => {
                        e.stopPropagation();
                        onPlay({
                          ratingKey: item.ratingKey,
                          title: item.title,
                          subtitle: item.libraryTitle,
                          filePath: item.media[0]?.filePath,
                          videoResolution: item.highestResolution,
                          videoCodec: item.media[0]?.videoCodec,
                          audioCodec: item.media[0]?.audioCodec,
                          container: item.media[0]?.container,
                          expectedDurationMs: item.duration,
                        });
                      }}
                      aria-label={`Play ${item.title}`}
                      className="absolute left-1/2 top-1/2 z-10 flex h-12 w-12 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border border-white/25 bg-indigo-600/90 text-white opacity-0 shadow-xl backdrop-blur-sm transition duration-200 hover:scale-105 hover:bg-indigo-500 group-hover:opacity-100"
                    >
                      <Play className="h-5 w-5 fill-current ml-0.5" />
                    </button>
                  )}

                  {/* Resolution & Duplicate badges */}
                  <div className="absolute right-2.5 top-2.5 flex flex-col items-end gap-1">
                    <span
                      className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold backdrop-blur-sm ${resolutionBadgeClasses(
                        item.highestResolution
                      )}`}
                    >
                      {item.highestResolution}
                    </span>
                    {item.hasDuplicates && (
                      <span className="inline-flex items-center gap-0.5 rounded-md border border-amber-400/50 bg-amber-500/85 px-1.5 py-0.5 text-[10px] font-extrabold text-slate-950 shadow">
                        <Copy className="h-2.5 w-2.5" />
                        DUP
                      </span>
                    )}
                  </div>

                  {/* Bottom metadata */}
                  <div className="absolute inset-x-0 bottom-0 p-3">
                    <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-slate-300">
                      <span>{item.year || '—'}</span>
                      <span className="font-bold text-slate-100">{formatBytes(item.totalSize)}</span>
                    </div>
                    <h3 className="mt-0.5 truncate text-sm font-bold text-white leading-snug">
                      {item.title}
                    </h3>
                    <div className="mt-1 flex items-center justify-between text-[11px] text-slate-400">
                      <span className="truncate">{item.libraryTitle}</span>
                      <div className="flex items-center gap-1.5 shrink-0">
                        {isWatched && <Eye className="h-3 w-3 text-emerald-400" />}
                        {item.rating && (
                          <span className="inline-flex items-center gap-0.5 text-amber-300">
                            <Star className="h-2.5 w-2.5 fill-amber-300" />
                            {item.rating.toFixed(1)}
                          </span>
                        )}
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        data && (
          <div className="glass-panel overflow-x-auto rounded-2xl">
            <table className="w-full min-w-[700px] text-left text-sm">
              <thead className="border-b border-slate-800 bg-slate-900/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
                <tr>
                  <th className="w-10 px-4 py-3">
                    <input
                      type="checkbox"
                      checked={allPageSelected}
                      onChange={handleToggleAllPage}
                      className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-indigo-500"
                    />
                  </th>
                  <th className="px-3 py-3">Title</th>
                  <th className="px-3 py-3">Library</th>
                  <th className="px-3 py-3">Quality</th>
                  <th className="px-3 py-3">Year</th>
                  <th className="px-3 py-3">Status</th>
                  <th className="px-4 py-3 text-right">Size</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800/70">
                {data.items.map((item) => {
                  const target = itemToTarget(item);
                  const selected = isSelected(targetKey(target));
                  const poster = getArtworkUrl(item.thumb, 80, 120);
                  return (
                    <tr
                      key={item.ratingKey}
                      onClick={(e) => {
                        if (selectMode || e.shiftKey) {
                          toggleWithRange(target, orderedTargets, e.shiftKey);
                        } else {
                          onOpenDetail(item.ratingKey);
                        }
                      }}
                      className={`cursor-pointer transition ${
                        selected ? 'bg-indigo-500/15' : 'hover:bg-slate-800/45'
                      }`}
                    >
                      <td
                        className="px-4 py-2.5"
                        onClick={(e) => {
                          e.stopPropagation();
                          toggleWithRange(target, orderedTargets, e.shiftKey);
                        }}
                      >
                        <input
                          type="checkbox"
                          checked={selected}
                          onChange={() => {}}
                          className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-indigo-500"
                        />
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-3">
                          <div className="h-11 w-7 shrink-0 overflow-hidden rounded bg-slate-800">
                            {poster && (
                              <img src={poster} alt="" className="h-full w-full object-cover" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="font-semibold text-white">{item.title}</span>
                              {item.hasDuplicates && (
                                <span className="rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                  DUP
                                </span>
                              )}
                              {item.type === 'movie' && (
                                <button
                                  type="button"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    onPlay({
                                      ratingKey: item.ratingKey,
                                      title: item.title,
                                      subtitle: item.libraryTitle,
                                      filePath: item.media[0]?.filePath,
                                      videoResolution: item.highestResolution,
                                      videoCodec: item.media[0]?.videoCodec,
                                      audioCodec: item.media[0]?.audioCodec,
                                      container: item.media[0]?.container,
                                      expectedDurationMs: item.duration,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 rounded-md border border-indigo-400/30 bg-indigo-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200 hover:bg-indigo-500/25"
                                >
                                  <Play className="h-2.5 w-2.5 fill-current" />
                                  Play
                                </button>
                              )}
                            </div>
                            {item.type === 'show' && (
                              <div className="text-xs text-slate-400">
                                {item.leafCount ?? 0} episodes
                              </div>
                            )}
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-300">{item.libraryTitle}</td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${resolutionBadgeClasses(
                            item.highestResolution
                          )}`}
                        >
                          {item.highestResolution}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-xs text-slate-300">{item.year || '—'}</td>
                      <td className="px-3 py-2.5 text-xs text-slate-300">
                        {item.type === 'show'
                          ? `${item.viewedLeafCount ?? 0}/${item.leafCount ?? 0}`
                          : item.viewCount > 0
                            ? 'Watched'
                            : 'Unwatched'}
                      </td>
                      <td className="px-4 py-2.5 text-right text-xs font-bold text-white">
                        {formatBytes(item.totalSize)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )
      )}

      {/* Pagination */}
      {data && data.totalPages > 1 && (
        <div className="flex items-center justify-between pt-2">
          <div className="text-xs text-slate-400">
            Page {data.page} of {data.totalPages} ({data.total} items)
          </div>
          <div className="flex items-center gap-2">
            <button
              disabled={page <= 1}
              onClick={() => setPage((p) => Math.max(1, p - 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              <ChevronLeft className="h-3.5 w-3.5" />
              Prev
            </button>
            <button
              disabled={page >= data.totalPages}
              onClick={() => setPage((p) => Math.min(data.totalPages, p + 1))}
              className="inline-flex items-center gap-1 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700 disabled:opacity-40"
            >
              Next
              <ChevronRight className="h-3.5 w-3.5" />
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
