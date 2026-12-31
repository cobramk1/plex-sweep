import { useEffect, useState } from 'react';
import {
  Check,
  ChevronDown,
  ChevronRight,
  Clock,
  Copy,
  Eye,
  Film,
  HardDrive,
  Loader2,
  Play,
  Star,
  Trash2,
  Tv,
  X,
} from 'lucide-react';
import type { DeleteTarget, EpisodeItem, MediaItemDetail, PlaybackIssue } from '@shared/types';
import type { PlayTarget } from './VideoPlayerModal';
import { targetKey, useSelection } from '../context/SelectionContext';
import { api } from '../lib/api';
import {
  formatAudioChannels,
  formatBitrate,
  formatBytes,
  formatDuration,
  getArtworkUrl,
  resolutionBadgeClasses,
} from '../lib/format';

interface MediaDetailModalProps {
  ratingKey: string | null;
  onClose: () => void;
  onPlay: (target: PlayTarget) => void;
}

export function MediaDetailModal({ ratingKey, onClose, onPlay }: MediaDetailModalProps) {
  const { isSelected, toggle, openReview } = useSelection();
  const [detail, setDetail] = useState<MediaItemDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [expandedSeasons, setExpandedSeasons] = useState<Set<number>>(new Set());
  const [testingPlayback, setTestingPlayback] = useState(false);
  const [playbackResult, setPlaybackResult] = useState<{ ok: boolean; issues: PlaybackIssue[] } | null>(null);

  useEffect(() => {
    setPlaybackResult(null);
    if (!ratingKey) {
      setDetail(null);
      return;
    }
    let cancelled = false;
    setLoading(true);
    setError(null);
    api
      .getItemDetail(ratingKey)
      .then((data) => {
        if (cancelled) return;
        setDetail(data);
        if (data.seasons && data.seasons.length > 0) {
          setExpandedSeasons(new Set([data.seasons[0].seasonNumber]));
        }
      })
      .catch((err) => {
        if (!cancelled) setError(err instanceof Error ? err.message : 'Failed to load details.');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [ratingKey]);

  if (!ratingKey) return null;

  const toggleSeason = (num: number) => {
    setExpandedSeasons((prev) => {
      const next = new Set(prev);
      if (next.has(num)) next.delete(num);
      else next.add(num);
      return next;
    });
  };

  const makeItemTarget = (item: MediaItemDetail): DeleteTarget => ({
    kind: 'item',
    ratingKey: item.ratingKey,
    mediaType: item.type,
    title: item.title,
    subtitle: item.year ? `${item.year} • ${item.libraryTitle}` : item.libraryTitle,
    libraryTitle: item.libraryTitle,
    filePath: item.media[0]?.filePath,
    size: item.totalSize,
    thumb: item.thumb,
  });

  const makeEpisodeTarget = (ep: EpisodeItem): DeleteTarget => ({
    kind: 'item',
    ratingKey: ep.ratingKey,
    mediaType: 'episode',
    title: `${ep.showTitle} — S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')} ${ep.title}`,
    subtitle: ep.libraryTitle,
    libraryTitle: ep.libraryTitle,
    filePath: ep.media[0]?.filePath,
    size: ep.totalSize,
    thumb: ep.showThumb || ep.thumb,
  });

  const poster = detail ? getArtworkUrl(detail.thumb, 400, 600) : undefined;
  const backdrop = detail ? getArtworkUrl(detail.art || detail.thumb, 1280, 720) : undefined;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-3 sm:p-6 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex max-h-[90vh] w-full max-w-4xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0f172a] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {loading && (
          <div className="flex h-80 items-center justify-center gap-3 text-slate-400">
            <Loader2 className="h-6 w-6 animate-spin text-indigo-400" />
            <span>Loading details...</span>
          </div>
        )}

        {error && (
          <div className="p-8 text-center">
            <p className="text-sm text-rose-300">{error}</p>
            <button
              onClick={onClose}
              className="mt-4 rounded-xl bg-slate-800 px-4 py-2 text-xs font-semibold text-white"
            >
              Close
            </button>
          </div>
        )}

        {detail && !loading && (
          <>
            {/* Hero Backdrop */}
            <div className="relative shrink-0 overflow-hidden bg-slate-900">
              {backdrop && (
                <img
                  src={backdrop}
                  alt=""
                  className="absolute inset-0 h-full w-full object-cover opacity-40"
                />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-[#0f172a] via-[#0f172a]/70 to-transparent" />
              <button
                onClick={onClose}
                className="absolute right-4 top-4 z-10 rounded-full bg-slate-950/70 p-2 text-slate-200 hover:bg-slate-800"
                aria-label="Close"
              >
                <X className="h-5 w-5" />
              </button>

              <div className="relative flex flex-col sm:flex-row gap-5 p-6 pt-10">
                <div className="h-44 w-28 sm:h-52 sm:w-36 shrink-0 overflow-hidden rounded-xl border border-white/10 bg-slate-800 shadow-xl">
                  {poster ? (
                    <img src={poster} alt={detail.title} className="h-full w-full object-cover" />
                  ) : (
                    <div className="flex h-full w-full items-center justify-center text-slate-500">
                      {detail.type === 'movie' ? <Film className="h-10 w-10" /> : <Tv className="h-10 w-10" />}
                    </div>
                  )}
                </div>

                <div className="flex flex-1 flex-col justify-end min-w-0">
                  <div className="flex flex-wrap items-center gap-2 mb-2">
                    <span className="rounded-md bg-indigo-500/20 border border-indigo-400/35 px-2 py-0.5 text-[11px] font-bold uppercase text-indigo-200">
                      {detail.libraryTitle}
                    </span>
                    <span
                      className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${resolutionBadgeClasses(
                        detail.highestResolution
                      )}`}
                    >
                      {detail.highestResolution}
                    </span>
                    {detail.hasDuplicates && (
                      <span className="inline-flex items-center gap-1 rounded-md border border-amber-400/40 bg-amber-500/20 px-2 py-0.5 text-[11px] font-bold text-amber-200">
                        <Copy className="h-3 w-3" />
                        Duplicates Detected
                      </span>
                    )}
                  </div>

                  <h2 className="text-2xl sm:text-3xl font-extrabold text-white tracking-tight">
                    {detail.title}
                    {detail.year && (
                      <span className="ml-2 font-normal text-slate-400">({detail.year})</span>
                    )}
                  </h2>

                  <div className="mt-2 flex flex-wrap items-center gap-4 text-xs text-slate-300">
                    {detail.rating && (
                      <span className="inline-flex items-center gap-1 text-amber-300 font-semibold">
                        <Star className="h-3.5 w-3.5 fill-amber-300" />
                        {detail.rating.toFixed(1)}
                      </span>
                    )}
                    {detail.duration && (
                      <span className="inline-flex items-center gap-1">
                        <Clock className="h-3.5 w-3.5 text-slate-400" />
                        {formatDuration(detail.duration)}
                      </span>
                    )}
                    <span className="inline-flex items-center gap-1">
                      <HardDrive className="h-3.5 w-3.5 text-slate-400" />
                      {formatBytes(detail.totalSize)}
                    </span>
                    <span className="inline-flex items-center gap-1">
                      <Eye className="h-3.5 w-3.5 text-slate-400" />
                      {detail.type === 'show'
                        ? `${detail.viewedLeafCount ?? 0}/${detail.leafCount ?? 0} watched`
                        : detail.viewCount > 0
                          ? `Watched (${detail.viewCount}x)`
                          : 'Unwatched'}
                    </span>
                  </div>

                  {detail.summary && (
                    <p className="mt-3 line-clamp-3 text-sm text-slate-300/90 leading-relaxed">
                      {detail.summary}
                    </p>
                  )}

                  {detail.genres.length > 0 && (
                    <div className="mt-3 flex flex-wrap gap-1.5">
                      {detail.genres.map((g) => (
                        <span
                          key={g}
                          className="rounded-full bg-slate-800/90 border border-slate-700/70 px-2.5 py-0.5 text-[11px] font-medium text-slate-300"
                        >
                          {g}
                        </span>
                      ))}
                    </div>
                  )}
                </div>
              </div>
            </div>

            {/* Scrollable body */}
            <div className="flex-1 overflow-y-auto px-6 pb-6 space-y-5">
              {/* Actions bar */}
              <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-slate-800 bg-slate-900/70 p-3.5">
                <div className="text-xs text-slate-400">
                  {detail.type === 'movie'
                    ? `${detail.media.length} media file${detail.media.length === 1 ? '' : 's'} attached to this movie.`
                    : `${detail.leafCount ?? 0} episodes across ${detail.seasons?.length ?? 0} season${detail.seasons?.length === 1 ? '' : 's'}.`}
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {detail.type === 'movie' && (
                    <button
                      disabled={testingPlayback}
                      onClick={async () => {
                        setTestingPlayback(true);
                        try {
                          const res = await api.checkItemPlayback(detail.ratingKey);
                          setPlaybackResult({ ok: res.ok, issues: res.issues });
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Playback test failed.');
                        } finally {
                          setTestingPlayback(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-2 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25 disabled:opacity-50"
                    >
                      {testingPlayback ? (
                        <Loader2 className="h-3.5 w-3.5 animate-spin" />
                      ) : (
                        <Play className="h-3.5 w-3.5 fill-current" />
                      )}
                      Test Playback
                    </button>
                  )}
                  {(() => {
                    const wholeTarget = makeItemTarget(detail);
                    const wholeSelected = isSelected(targetKey(wholeTarget));
                    return (
                      <>
                        <button
                          onClick={() => toggle(wholeTarget)}
                          className={`inline-flex items-center gap-1.5 rounded-xl border px-3.5 py-2 text-xs font-semibold transition ${
                            wholeSelected
                              ? 'border-rose-400/50 bg-rose-500/20 text-rose-200'
                              : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-rose-500/40 hover:text-rose-200'
                          }`}
                        >
                          {wholeSelected ? (
                            <Check className="h-3.5 w-3.5" />
                          ) : (
                            <Trash2 className="h-3.5 w-3.5" />
                          )}
                          {wholeSelected
                            ? `Selected Entire ${detail.type === 'movie' ? 'Movie' : 'Show'}`
                            : `Select Entire ${detail.type === 'movie' ? 'Movie' : 'Show'}`}
                        </button>
                        <button
                          onClick={() => {
                            if (!wholeSelected) toggle(wholeTarget);
                            onClose();
                            openReview();
                          }}
                          className="inline-flex items-center gap-1.5 rounded-xl bg-rose-600 px-3.5 py-2 text-xs font-bold text-white hover:bg-rose-500"
                        >
                          Delete Now
                        </button>
                      </>
                    );
                  })()}
                </div>
              </div>

              {playbackResult && (
                <div
                  className={`rounded-xl border px-4 py-3 text-xs ${
                    playbackResult.ok
                      ? 'border-emerald-500/35 bg-emerald-500/10 text-emerald-200'
                      : 'border-rose-500/40 bg-rose-500/15 text-rose-200'
                  }`}
                >
                  {playbackResult.ok ? (
                    <span className="font-semibold">
                      Playback OK — Plex stream header and decision check passed.
                    </span>
                  ) : (
                    <div className="space-y-1">
                      <div className="font-bold">Playback issue detected:</div>
                      {playbackResult.issues.map((i) => (
                        <div key={i.id}>• {i.reason}</div>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Movie Files */}
              {detail.type === 'movie' && (
                <div>
                  <h3 className="mb-3 text-sm font-bold uppercase tracking-wider text-slate-400">
                    Media Files
                  </h3>
                  <div className="space-y-2.5">
                    {detail.media.map((version, idx) => {
                      const canDeleteVersion = detail.media.length > 1;
                      const fileTarget: DeleteTarget = canDeleteVersion
                        ? {
                            kind: 'media',
                            ratingKey: detail.ratingKey,
                            mediaId: version.id,
                            mediaType: 'movie',
                            title: `${detail.title} (${version.videoResolution})`,
                            subtitle: detail.libraryTitle,
                            libraryTitle: detail.libraryTitle,
                            filePath: version.filePath,
                            size: version.size,
                            thumb: detail.thumb,
                          }
                        : makeItemTarget(detail);
                      const selected = isSelected(targetKey(fileTarget));
                      return (
                        <div
                          key={version.id}
                          className={`rounded-xl border p-4 transition ${
                            selected
                              ? 'border-rose-500/60 bg-rose-500/10'
                              : 'border-slate-800 bg-slate-900/60'
                          }`}
                        >
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div className="min-w-0 flex-1 space-y-1.5">
                              <div className="flex flex-wrap items-center gap-2">
                                <span
                                  className={`rounded-md border px-2 py-0.5 text-[11px] font-bold ${resolutionBadgeClasses(
                                    version.videoResolution
                                  )}`}
                                >
                                  {version.videoResolution}
                                </span>
                                {version.videoCodec && (
                                  <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-300">
                                    {version.videoCodec}
                                  </span>
                                )}
                                {version.audioCodec && (
                                  <span className="rounded bg-slate-800 px-2 py-0.5 text-[11px] font-medium uppercase text-slate-300">
                                    {version.audioCodec} {formatAudioChannels(version.audioChannels)}
                                  </span>
                                )}
                                {version.bitrate && (
                                  <span className="text-xs text-slate-400">
                                    {formatBitrate(version.bitrate)}
                                  </span>
                                )}
                                {idx === 0 && detail.media.length > 1 && (
                                  <span className="rounded-full bg-emerald-500/15 border border-emerald-400/35 px-2 py-0.5 text-[10px] font-bold text-emerald-300">
                                    Copy #{idx + 1}
                                  </span>
                                )}
                              </div>
                              <div className="break-all font-mono text-xs text-slate-400">
                                {version.filePath || 'Unknown file path'}
                              </div>
                            </div>

                            <div className="flex items-center gap-2.5 shrink-0">
                              <span className="text-sm font-bold text-white">
                                {formatBytes(version.size)}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  onPlay({
                                    ratingKey: detail.ratingKey,
                                    mediaId: version.id,
                                    title: `${detail.title} (${version.videoResolution})`,
                                    subtitle: detail.libraryTitle,
                                    filePath: version.filePath,
                                    videoResolution: version.videoResolution,
                                    videoCodec: version.videoCodec,
                                    audioCodec: version.audioCodec,
                                    container: version.container,
                                  })
                                }
                                className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
                              >
                                <Play className="h-3.5 w-3.5 fill-current" />
                                Play
                              </button>
                              <button
                                onClick={() => toggle(fileTarget)}
                                className={`inline-flex items-center gap-1.5 rounded-lg border px-3 py-1.5 text-xs font-semibold transition ${
                                  selected
                                    ? 'border-rose-400/60 bg-rose-500/25 text-rose-100'
                                    : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-rose-500/50 hover:text-rose-200'
                                }`}
                              >
                                {selected ? (
                                  <>
                                    <Check className="h-3.5 w-3.5" />
                                    Selected
                                  </>
                                ) : (
                                  <>
                                    <Trash2 className="h-3.5 w-3.5" />
                                    {canDeleteVersion ? 'Select Copy' : 'Select Movie'}
                                  </>
                                )}
                              </button>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                </div>
              )}

              {/* TV Seasons & Episodes */}
              {detail.type === 'show' && detail.seasons && (
                <div className="space-y-3">
                  <h3 className="text-sm font-bold uppercase tracking-wider text-slate-400">
                    Seasons &amp; Episodes
                  </h3>
                  {detail.seasons.map((season) => {
                    const expanded = expandedSeasons.has(season.seasonNumber);
                    return (
                      <div
                        key={season.seasonNumber}
                        className="overflow-hidden rounded-xl border border-slate-800 bg-slate-900/50"
                      >
                        <button
                          onClick={() => toggleSeason(season.seasonNumber)}
                          className="flex w-full items-center justify-between px-4 py-3 text-left hover:bg-slate-800/50"
                        >
                          <div className="flex items-center gap-2.5">
                            {expanded ? (
                              <ChevronDown className="h-4 w-4 text-slate-400" />
                            ) : (
                              <ChevronRight className="h-4 w-4 text-slate-400" />
                            )}
                            <span className="font-semibold text-white">{season.title}</span>
                            <span className="text-xs text-slate-400">
                              {season.episodeCount} ep{season.episodeCount === 1 ? '' : 's'}
                            </span>
                            {season.duplicateCount > 0 && (
                              <span className="rounded-full bg-amber-500/20 border border-amber-400/35 px-2 py-0.5 text-[10px] font-bold text-amber-300">
                                {season.duplicateCount} duplicate{season.duplicateCount === 1 ? '' : 's'}
                              </span>
                            )}
                          </div>
                          <span className="text-xs font-semibold text-slate-300">
                            {formatBytes(season.totalSize)}
                          </span>
                        </button>

                        {expanded && (
                          <div className="divide-y divide-slate-800/80 border-t border-slate-800">
                            {season.episodes.map((ep) => {
                              const epTarget = makeEpisodeTarget(ep);
                              const epSelected = isSelected(targetKey(epTarget));
                              return (
                                <div key={ep.ratingKey} className="p-3.5 space-y-2">
                                  <div className="flex items-center justify-between gap-3">
                                    <div className="flex items-center gap-2.5 min-w-0">
                                      <input
                                        type="checkbox"
                                        checked={epSelected}
                                        onChange={() => toggle(epTarget)}
                                        className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-indigo-500"
                                      />
                                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[11px] font-bold text-indigo-300">
                                        E{String(ep.episodeNumber).padStart(2, '0')}
                                      </span>
                                      <span className="truncate text-sm font-medium text-white">
                                        {ep.title}
                                      </span>
                                      {ep.hasDuplicates && (
                                        <span className="shrink-0 rounded bg-amber-500/20 px-1.5 py-0.5 text-[10px] font-bold text-amber-300">
                                          {ep.media.length} copies
                                        </span>
                                      )}
                                    </div>
                                    <div className="flex shrink-0 items-center gap-2">
                                      <button
                                        type="button"
                                        onClick={() =>
                                          onPlay({
                                            ratingKey: ep.ratingKey,
                                            mediaId: ep.media[0]?.id,
                                            title: `${ep.showTitle} — S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')} ${ep.title}`,
                                            subtitle: ep.libraryTitle,
                                            filePath: ep.media[0]?.filePath,
                                            videoResolution: ep.highestResolution,
                                            videoCodec: ep.media[0]?.videoCodec,
                                            audioCodec: ep.media[0]?.audioCodec,
                                            container: ep.media[0]?.container,
                                          })
                                        }
                                        className="inline-flex items-center gap-1 rounded-lg border border-indigo-400/30 bg-indigo-500/15 px-2 py-1 text-[11px] font-semibold text-indigo-200 hover:bg-indigo-500/25"
                                        title="Play episode"
                                      >
                                        <Play className="h-3 w-3 fill-current" />
                                        Play
                                      </button>
                                      <span className="shrink-0 text-xs font-semibold text-slate-300">
                                        {formatBytes(ep.totalSize)}
                                      </span>
                                    </div>
                                  </div>

                                  {ep.media.length > 1 && (
                                    <div className="ml-7 space-y-1.5">
                                      {ep.media.map((v) => {
                                        const vTarget: DeleteTarget = {
                                          kind: 'media',
                                          ratingKey: ep.ratingKey,
                                          mediaId: v.id,
                                          mediaType: 'episode',
                                          title: `${ep.showTitle} S${String(ep.seasonNumber).padStart(2, '0')}E${String(ep.episodeNumber).padStart(2, '0')} (${v.videoResolution})`,
                                          subtitle: ep.libraryTitle,
                                          libraryTitle: ep.libraryTitle,
                                          filePath: v.filePath,
                                          size: v.size,
                                          thumb: ep.showThumb || ep.thumb,
                                        };
                                        const vSel = isSelected(targetKey(vTarget));
                                        return (
                                          <div
                                            key={v.id}
                                            className={`flex items-center justify-between gap-2 rounded-lg border px-3 py-1.5 text-xs ${
                                              vSel
                                                ? 'border-rose-500/50 bg-rose-500/10'
                                                : 'border-slate-800 bg-slate-950/50'
                                            }`}
                                          >
                                            <label className="flex items-center gap-2 min-w-0 flex-1 cursor-pointer">
                                              <input
                                                type="checkbox"
                                                checked={vSel}
                                                onChange={() => toggle(vTarget)}
                                                className="h-3.5 w-3.5 accent-rose-500"
                                              />
                                              <span
                                                className={`shrink-0 rounded border px-1.5 py-0.2 text-[10px] font-bold ${resolutionBadgeClasses(
                                                  v.videoResolution
                                                )}`}
                                              >
                                                {v.videoResolution}
                                              </span>
                                              <span className="truncate font-mono text-[11px] text-slate-400">
                                                {v.filePath}
                                              </span>
                                            </label>
                                            <span className="shrink-0 font-semibold text-slate-300">
                                              {formatBytes(v.size)}
                                            </span>
                                          </div>
                                        );
                                      })}
                                    </div>
                                  )}
                                </div>
                              );
                            })}
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
