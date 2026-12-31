import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Film,
  Loader2,
  Play,
  RefreshCw,
  RotateCcw,
  Search,
  Square,
  Tv,
  VideoOff,
  XCircle,
} from 'lucide-react';
import type {
  DeleteTarget,
  LibrarySection,
  PlaybackCheckStatus,
  PlaybackIssue,
  PlaybackIssueCode,
} from '@shared/types';
import { formatContainer, formatVideoCodec } from '@shared/codecs';
import type { PlayTarget } from '../components/VideoPlayerModal';
import { targetKey, useSelection } from '../context/SelectionContext';
import { api } from '../lib/api';
import { formatBytes, formatTimestamp, getArtworkUrl, resolutionBadgeClasses } from '../lib/format';

interface PlaybackCheckProps {
  libraries: LibrarySection[];
  refreshNonce: number;
  onUpdated: () => void;
  onPlay: (target: PlayTarget) => void;
}

const CODE_LABELS: Record<PlaybackIssueCode, string> = {
  missing_file: 'Missing File',
  inaccessible: 'Inaccessible',
  empty_file: '0-Byte File',
  corrupt_header: 'Corrupt Header',
  invalid_container: 'Invalid Container',
  stream_error: 'Stream Error',
  transcode_rejected: 'Transcoder Rejected',
  unanalyzed: 'Unanalyzed',
  unsupported_format: 'Unsupported Format',
  no_media: 'No Media Attached',
  runtime_mismatch: 'Runtime Mismatch',
};

function formatRuntimeShort(ms: number): string {
  const totalSec = Math.max(0, Math.round(ms / 1000));
  const h = Math.floor(totalSec / 3600);
  const m = Math.floor((totalSec % 3600) / 60);
  const s = totalSec % 60;
  if (h > 0) return `${h}h ${String(m).padStart(2, '0')}m`;
  if (m >= 10) return `${m}m`;
  if (m > 0) return `${m}m ${String(s).padStart(2, '0')}s`;
  return `${s}s`;
}

function issueToTarget(issue: PlaybackIssue): DeleteTarget {
  return {
    kind: issue.kind,
    ratingKey: issue.ratingKey,
    mediaId: issue.mediaId,
    mediaType: issue.mediaType,
    title: issue.title,
    subtitle: `${CODE_LABELS[issue.code] || issue.code} • ${issue.libraryTitle}`,
    libraryTitle: issue.libraryTitle,
    filePath: issue.filePath,
    size: issue.size,
    thumb: issue.thumb,
  };
}

export function PlaybackCheck({ libraries, refreshNonce, onUpdated, onPlay }: PlaybackCheckProps) {
  const { isSelected, toggle, selectMany, deselectMany } = useSelection();
  const [status, setStatus] = useState<PlaybackCheckStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [scope, setScope] = useState<'all' | 'movie' | 'episode'>('all');
  const [libraryKey, setLibraryKey] = useState('all');
  const [includeDecision, setIncludeDecision] = useState(false);

  const [severityFilter, setSeverityFilter] = useState<'all' | 'unplayable' | 'warning'>('all');
  const [typeFilter, setTypeFilter] = useState<'all' | 'movie' | 'episode'>('all');
  const [search, setSearch] = useState('');
  const [testingKey, setTestingKey] = useState<string | null>(null);
  const [clearingKey, setClearingKey] = useState<string | null>(null);
  const [restoring, setRestoring] = useState(false);

  const loadStatus = useCallback(async () => {
    try {
      const next = await api.getHealthCheck();
      setStatus(next);
      return next;
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load playback check status.');
      return null;
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadStatus();
  }, [loadStatus, refreshNonce]);

  // Poll while a deep playback scan is running
  useEffect(() => {
    if (!status?.running) return;
    const timer = window.setInterval(async () => {
      const next = await loadStatus();
      if (next && !next.running) {
        onUpdated();
      }
    }, 1200);
    return () => window.clearInterval(timer);
  }, [status?.running, loadStatus, onUpdated]);

  const handleStart = async () => {
    setError(null);
    try {
      const next = await api.startHealthCheck({ scope, libraryKey, includeDecision });
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not start playback scan.');
    }
  };

  const handleCancel = async () => {
    try {
      const next = await api.cancelHealthCheck();
      setStatus(next);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not cancel scan.');
    }
  };

  const handleRetest = async (issue: PlaybackIssue) => {
    setTestingKey(issue.id);
    setError(null);
    try {
      await api.checkItemPlayback(issue.ratingKey, issue.mediaId);
      await loadStatus();
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Re-test failed.');
    } finally {
      setTestingKey(null);
    }
  };

  const handleDismiss = async (issue: PlaybackIssue) => {
    setClearingKey(issue.id);
    setError(null);
    try {
      const next = await api.dismissHealthCheckIssue({
        kind: issue.kind,
        ratingKey: issue.ratingKey,
        mediaId: issue.mediaId,
      });
      setStatus(next);
      deselectMany([targetKey(issueToTarget(issue))]);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not clear item from list.');
    } finally {
      setClearingKey(null);
    }
  };

  const handleRestoreDismissed = async () => {
    setRestoring(true);
    setError(null);
    try {
      const next = await api.restoreDismissedHealthCheckIssues();
      setStatus(next);
      onUpdated();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not restore cleared items.');
    } finally {
      setRestoring(false);
    }
  };

  const matchingByTypeAndSearch = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (status?.issues || []).filter((issue) => {
      if (typeFilter !== 'all' && issue.mediaType !== typeFilter) return false;
      if (q) {
        const hit =
          issue.title.toLowerCase().includes(q) ||
          issue.reason.toLowerCase().includes(q) ||
          issue.filePath.toLowerCase().includes(q) ||
          (CODE_LABELS[issue.code] || issue.code).toLowerCase().includes(q);
        if (!hit) return false;
      }
      return true;
    });
  }, [status?.issues, typeFilter, search]);

  const filteredIssues = useMemo(() => {
    if (severityFilter === 'all') return matchingByTypeAndSearch;
    return matchingByTypeAndSearch.filter((issue) => issue.severity === severityFilter);
  }, [matchingByTypeAndSearch, severityFilter]);

  const unplayableMatching = useMemo(
    () => matchingByTypeAndSearch.filter((i) => i.severity === 'unplayable'),
    [matchingByTypeAndSearch]
  );

  const selectedVisibleCount = useMemo(
    () => filteredIssues.filter((i) => isSelected(targetKey(issueToTarget(i)))).length,
    [filteredIssues, isSelected]
  );

  const allUnplayableSelected = useMemo(
    () =>
      unplayableMatching.length > 0 &&
      unplayableMatching.every((i) => isSelected(targetKey(issueToTarget(i)))),
    [unplayableMatching, isSelected]
  );

  const allVisibleSelected = useMemo(
    () => filteredIssues.length > 0 && selectedVisibleCount === filteredIssues.length,
    [filteredIssues.length, selectedVisibleCount]
  );

  const handleSelectUnplayable = () => {
    if (unplayableMatching.length === 0) return;
    if (severityFilter === 'warning') {
      setSeverityFilter('unplayable');
    }
    selectMany(unplayableMatching.map(issueToTarget));
  };

  const handleSelectAllVisible = () => {
    if (filteredIssues.length === 0) return;
    selectMany(filteredIssues.map(issueToTarget));
  };

  const handleUnselectVisible = () => {
    deselectMany(filteredIssues.map((i) => targetKey(issueToTarget(i))));
  };

  const pct =
    status && status.total > 0 ? Math.min(100, Math.round((status.scanned / status.total) * 100)) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Playback Check
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Find videos that won&apos;t play in Plex — instant metadata audit plus optional deep stream header probe.
          </p>
        </div>
        {status && (
          <div className="flex flex-wrap items-center gap-2 text-xs text-slate-400">
            <span>
              <strong className="text-rose-300">{status.unplayableCount}</strong> unplayable ·{' '}
              <strong className="text-amber-300">{status.warningCount}</strong> warning
              {status.warningCount === 1 ? '' : 's'}
            </span>
            {(status.dismissedCount ?? 0) > 0 && (
              <>
                <span>·</span>
                <span className="text-emerald-300">
                  <strong>{status.dismissedCount}</strong> cleared
                </span>
                <button
                  type="button"
                  onClick={handleRestoreDismissed}
                  disabled={restoring}
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2 py-0.5 text-[11px] font-semibold text-slate-200 transition hover:border-indigo-500/50 hover:text-white disabled:opacity-50"
                >
                  {restoring ? (
                    <Loader2 className="h-3 w-3 animate-spin" />
                  ) : (
                    <RotateCcw className="h-3 w-3" />
                  )}
                  Restore
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {error && (
        <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {/* Scan Controls */}
      <div className="glass-panel rounded-2xl p-5 space-y-4">
        <div className="flex flex-wrap items-center gap-3">
          <select
            value={scope}
            onChange={(e) => setScope(e.target.value as 'all' | 'movie' | 'episode')}
            disabled={status?.running}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2 text-xs font-medium text-slate-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
          >
            <option value="all">All Videos (Movies + TV)</option>
            <option value="movie">Movies Only</option>
            <option value="episode">TV Episodes Only</option>
          </select>

          {libraries.length > 0 && (
            <select
              value={libraryKey}
              onChange={(e) => setLibraryKey(e.target.value)}
              disabled={status?.running}
              className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2 text-xs font-medium text-slate-200 focus:border-indigo-500 focus:outline-none disabled:opacity-50"
            >
              <option value="all">All Libraries</option>
              {libraries.map((lib) => (
                <option key={lib.key} value={lib.key}>
                  {lib.title}
                </option>
              ))}
            </select>
          )}

          <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-slate-800 bg-slate-900/60 px-3 py-2 text-xs text-slate-300">
            <input
              type="checkbox"
              checked={includeDecision}
              onChange={(e) => setIncludeDecision(e.target.checked)}
              disabled={status?.running}
              className="h-3.5 w-3.5 rounded accent-indigo-500"
            />
            Also check Plex transcoder decision (slower)
          </label>

          <div className="ml-auto flex items-center gap-2">
            {status?.running ? (
              <button
                onClick={handleCancel}
                className="inline-flex items-center gap-2 rounded-xl bg-rose-600 px-4 py-2 text-xs font-bold text-white transition hover:bg-rose-500"
              >
                <Square className="h-3.5 w-3.5 fill-current" />
                Stop Scan
              </button>
            ) : (
              <button
                onClick={handleStart}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500"
              >
                <Play className="h-3.5 w-3.5 fill-current" />
                Run Deep Playback Scan
              </button>
            )}
          </div>
        </div>

        {/* Live Progress */}
        {status && (status.running || status.finishedAt) && (
          <div className="space-y-2 border-t border-slate-800/80 pt-3">
            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
              <div className="flex items-center gap-2 text-slate-200">
                {status.running ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin text-indigo-400" />
                    <span>
                      Scanning <strong>{status.scanned}</strong> / {status.total}
                      {status.currentTitle ? ` — ${status.currentTitle}` : ''}
                    </span>
                  </>
                ) : (
                  <span>
                    Last deep scan {status.cancelled ? 'cancelled' : 'completed'}{' '}
                    {status.finishedAt ? formatTimestamp(status.finishedAt) : ''} · Checked{' '}
                    <strong>{status.scanned}</strong> / {status.total} files ({status.healthy} healthy)
                  </span>
                )}
              </div>
              <span className="font-mono font-bold text-indigo-300">{pct}%</span>
            </div>
            <div className="h-2 overflow-hidden rounded-full bg-slate-800">
              <div
                className={`h-full rounded-full transition-all duration-300 ${
                  status.cancelled
                    ? 'bg-amber-500'
                    : 'bg-gradient-to-r from-indigo-500 to-emerald-400'
                }`}
                style={{ width: `${pct}%` }}
              />
            </div>
          </div>
        )}
      </div>

      {/* Filter & Bulk Actions */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <div className="flex flex-wrap items-center gap-2">
          <div className="flex items-center gap-1 rounded-xl border border-slate-800 bg-slate-900/90 p-1">
            {[
              { id: 'all' as const, label: `All (${status?.issues.length ?? 0})` },
              { id: 'unplayable' as const, label: `Unplayable (${status?.unplayableCount ?? 0})` },
              { id: 'warning' as const, label: `Warnings (${status?.warningCount ?? 0})` },
            ].map((tab) => (
              <button
                key={tab.id}
                onClick={() => setSeverityFilter(tab.id)}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  severityFilter === tab.id
                    ? 'bg-indigo-600 text-white shadow'
                    : 'text-slate-400 hover:text-white'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          <select
            value={typeFilter}
            onChange={(e) => setTypeFilter(e.target.value as 'all' | 'movie' | 'episode')}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            <option value="all">All Types</option>
            <option value="movie">Movies</option>
            <option value="episode">Episodes</option>
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Filter issues..."
              className="rounded-xl border border-slate-700 bg-slate-900/80 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>

        {(filteredIssues.length > 0 || unplayableMatching.length > 0) && (
          <div className="flex flex-wrap items-center gap-2">
            {unplayableMatching.length > 0 && (
              <button
                type="button"
                onClick={handleSelectUnplayable}
                className="rounded-xl bg-rose-600/90 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-rose-500"
              >
                {allUnplayableSelected
                  ? `All Unplayable Selected (${unplayableMatching.length})`
                  : `Select All Unplayable (${unplayableMatching.length})`}
              </button>
            )}
            {(severityFilter === 'warning' ||
              (severityFilter === 'all' &&
                filteredIssues.length > unplayableMatching.length)) &&
              filteredIssues.length > 0 && (
                <button
                  type="button"
                  onClick={handleSelectAllVisible}
                  className="rounded-xl border border-amber-500/40 bg-amber-500/15 px-3 py-1.5 text-xs font-bold text-amber-200 transition hover:bg-amber-500/25"
                >
                  {allVisibleSelected
                    ? `All ${severityFilter === 'warning' ? 'Warnings' : 'Visible'} Selected (${filteredIssues.length})`
                    : severityFilter === 'warning'
                      ? `Select All Warnings (${filteredIssues.length})`
                      : `Select All Visible (${filteredIssues.length})`}
                </button>
              )}
            <button
              type="button"
              onClick={handleUnselectVisible}
              disabled={selectedVisibleCount === 0}
              className="rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-300 transition hover:bg-slate-700 disabled:cursor-not-allowed disabled:opacity-45"
            >
              Unselect Visible{selectedVisibleCount > 0 ? ` (${selectedVisibleCount})` : ''}
            </button>
          </div>
        )}
      </div>

      {/* Results */}
      {loading && !status ? (
        <div className="flex h-64 items-center justify-center gap-3 text-slate-400">
          <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
          <span>Checking playback health...</span>
        </div>
      ) : filteredIssues.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-2xl py-20 px-6 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-400/25 bg-emerald-500/15 text-emerald-300">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <h2 className="text-xl font-bold text-white">No playback issues detected</h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            {(status?.issues.length ?? 0) === 0
              ? 'All indexed videos passed the instant metadata health check. Click "Run Deep Playback Scan" above to probe the first 64 KB of every video stream for corrupt headers.'
              : 'No issues match your current filters.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {filteredIssues.map((issue) => {
            const target = issueToTarget(issue);
            const selected = isSelected(targetKey(target));
            const poster = getArtworkUrl(issue.thumb, 120, 180);
            const isUnplayable = issue.severity === 'unplayable';

            return (
              <div
                key={issue.id}
                className={`glass-panel flex flex-wrap lg:flex-nowrap items-start justify-between gap-4 rounded-2xl border p-4 transition ${
                  selected
                    ? 'border-rose-500/60 bg-rose-500/10'
                    : isUnplayable
                      ? 'border-rose-500/25 hover:border-rose-500/45'
                      : 'border-amber-500/25 hover:border-amber-500/45'
                }`}
              >
                <div className="flex items-start gap-3.5 min-w-0 flex-1">
                  <input
                    type="checkbox"
                    checked={selected}
                    onChange={() => toggle(target)}
                    className="mt-2 h-4 w-4 shrink-0 rounded border-slate-600 bg-slate-900 accent-rose-500"
                    aria-label={`Select ${issue.title}`}
                  />
                  <div className="h-16 w-11 shrink-0 overflow-hidden rounded-lg border border-white/10 bg-slate-800 flex items-center justify-center">
                    {poster ? (
                      <img src={poster} alt={issue.title} className="h-full w-full object-cover" />
                    ) : issue.mediaType === 'movie' ? (
                      <Film className="h-5 w-5 text-slate-500" />
                    ) : (
                      <Tv className="h-5 w-5 text-slate-500" />
                    )}
                  </div>
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="truncate text-sm font-bold text-white">
                        {issue.title}
                        {issue.year ? (
                          <span className="ml-1.5 font-normal text-slate-400">({issue.year})</span>
                        ) : null}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase ${
                          isUnplayable
                            ? 'border-rose-400/35 bg-rose-500/15 text-rose-300'
                            : 'border-amber-400/35 bg-amber-500/15 text-amber-300'
                        }`}
                      >
                        {isUnplayable ? (
                          <XCircle className="h-3 w-3" />
                        ) : (
                          <AlertTriangle className="h-3 w-3" />
                        )}
                        {CODE_LABELS[issue.code]}
                      </span>
                      <span
                        className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${resolutionBadgeClasses(
                          issue.videoResolution
                        )}`}
                      >
                        {issue.videoResolution}
                      </span>
                      {(issue.videoCodec || issue.container) && (
                        <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                          {[
                            issue.videoCodec ? formatVideoCodec(issue.videoCodec) : '',
                            issue.container ? formatContainer(issue.container, issue.filePath) : '',
                          ]
                            .filter(Boolean)
                            .join(' · ')}
                        </span>
                      )}
                      {(issue.fileDurationMs || issue.expectedDurationMs) && (
                        <span className="rounded border border-amber-400/30 bg-amber-500/15 px-1.5 py-0.5 text-[10px] font-semibold text-amber-200">
                          {issue.fileDurationMs ? `Play ${formatRuntimeShort(issue.fileDurationMs)}` : ''}
                          {issue.fileDurationMs && issue.expectedDurationMs ? ' · ' : ''}
                          {issue.expectedDurationMs ? `Poster ${formatRuntimeShort(issue.expectedDurationMs)}` : ''}
                        </span>
                      )}
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-400">
                        {issue.checkedBy === 'deep-probe' ? 'Deep Probe' : 'Metadata'}
                      </span>
                    </div>

                    <p className="text-xs text-slate-200">{issue.reason}</p>

                    <div className="break-all font-mono text-[11px] text-slate-400">
                      {issue.filePath || issue.libraryTitle}
                    </div>
                  </div>
                </div>

                <div className="ml-7 lg:ml-0 flex shrink-0 items-center gap-2.5">
                  <div className="text-right mr-1">
                    <div className="text-xs font-bold text-white">{formatBytes(issue.size)}</div>
                    <div className="text-[11px] text-slate-400">{issue.libraryTitle}</div>
                  </div>
                  <button
                    onClick={() =>
                      onPlay({
                        ratingKey: issue.ratingKey,
                        mediaId: issue.mediaId,
                        title: issue.title,
                        subtitle: issue.libraryTitle,
                        filePath: issue.filePath,
                        videoResolution: issue.videoResolution,
                        videoCodec: issue.videoCodec,
                        container: issue.container,
                        expectedDurationMs: issue.expectedDurationMs,
                        onMarkVerified: () => handleDismiss(issue),
                      })
                    }
                    className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                    title="Play video to check playback"
                  >
                    <Play className="h-3.5 w-3.5 fill-current" />
                    Play
                  </button>
                  <button
                    onClick={() => handleDismiss(issue)}
                    disabled={clearingKey === issue.id}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/35 bg-emerald-500/15 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/25 disabled:opacity-50"
                    title="Mark playback verified and clear from list"
                  >
                    {clearingKey === issue.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <CheckCircle2 className="h-3.5 w-3.5" />
                    )}
                    Clear
                  </button>
                  <button
                    onClick={() => handleRetest(issue)}
                    disabled={testingKey === issue.id}
                    className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 transition hover:border-indigo-500/50 hover:text-white disabled:opacity-50"
                  >
                    {testingKey === issue.id ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <RefreshCw className="h-3.5 w-3.5" />
                    )}
                    Re-test
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Quick explainer */}
      <div className="flex items-start gap-2.5 rounded-xl border border-slate-800 bg-slate-900/50 p-3.5 text-xs text-slate-400">
        <VideoOff className="h-4 w-4 shrink-0 text-slate-400 mt-0.5" />
        <span>
          <strong className="text-slate-300">How it works:</strong> Metadata checks catch missing/unavailable files, 0-byte files, unsupported archives/ISOs, and unanalyzed videos instantly. Deep Playback Scan requests only the first <strong>64 KB</strong> of each video stream from Plex to verify real MKV/MP4/AVI/TS headers (and optionally queries Plex&apos;s transcoder decision endpoint) without downloading full movies.
        </span>
      </div>
    </div>
  );
}
