import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  CheckCircle2,
  ExternalLink,
  FlaskConical,
  Loader2,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
import { getBrowserPlaybackPlan } from '@shared/codecs';
import { resolutionBadgeClasses } from '../lib/format';

export interface PlayTarget {
  ratingKey: string;
  mediaId?: string;
  title: string;
  subtitle?: string;
  filePath?: string;
  videoResolution?: string;
  videoCodec?: string;
  audioCodec?: string;
  container?: string;
  expectedDurationMs?: number;
  onMarkVerified?: () => Promise<void> | void;
}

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

type PlaybackMode = 'direct' | 'hls' | 'mp4-transcode';

interface VideoPlayerModalProps {
  target: PlayTarget | null;
  demoMode: boolean;
  machineIdentifier?: string;
  onClose: () => void;
}

function stopTranscodeSession(sessionId: string): void {
  if (!sessionId) return;
  try {
    void fetch('/api/plex/hls/stop', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: sessionId }),
      keepalive: true,
    });
  } catch {
    // Best-effort cleanup
  }
}

export function VideoPlayerModal({
  target,
  demoMode,
  machineIdentifier,
  onClose,
}: VideoPlayerModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const hlsRef = useRef<Hls | null>(null);
  const activeSessionRef = useRef<string>('');
  const triedMp4FallbackRef = useRef(false);

  const [modeOverride, setModeOverride] = useState<{
    key: string;
    mode: PlaybackMode;
  } | null>(null);
  const [hevcOverride, setHevcOverride] = useState<{
    key: string;
    enabled: boolean;
  } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [isBuffering, setIsBuffering] = useState(false);
  const [verifying, setVerifying] = useState(false);
  const [actualDurationMs, setActualDurationMs] = useState<number | undefined>(undefined);
  const [nonce, setNonce] = useState(0);

  const capabilities = useMemo(() => {
    if (typeof document === 'undefined') {
      return {
        browserSupportsHevc: false,
        browserSupportsAv1: true,
        supportsNativeHls: false,
      };
    }
    const probe = document.createElement('video');
    const browserSupportsHevc = Boolean(
      probe.canPlayType('video/mp4; codecs="hvc1.1.6.L93.B0"') ||
        probe.canPlayType('video/mp4; codecs="hev1.1.6.L93.B0"')
    );
    const browserSupportsAv1 = Boolean(
      probe.canPlayType('video/mp4; codecs="av01.0.08M.08"')
    );
    const supportsNativeHls = probe.canPlayType('application/vnd.apple.mpegurl') !== '';
    return { browserSupportsHevc, browserSupportsAv1, supportsNativeHls };
  }, []);

  const targetKey = target ? `${target.ratingKey}:${target.mediaId ?? ''}` : '';

  const plan = useMemo(
    () =>
      target
        ? getBrowserPlaybackPlan({
            container: target.container,
            filePath: target.filePath,
            videoCodec: target.videoCodec,
            audioCodec: target.audioCodec,
            browserSupportsHevc: capabilities.browserSupportsHevc,
            browserSupportsAv1: capabilities.browserSupportsAv1,
          })
        : null,
    [target, capabilities.browserSupportsHevc, capabilities.browserSupportsAv1]
  );

  const defaultMode: PlaybackMode =
    plan?.recommendedMode === 'direct' ? 'direct' : 'hls';

  const mode: PlaybackMode =
    modeOverride && modeOverride.key === targetKey ? modeOverride.mode : defaultMode;

  const allowHevcHls: boolean =
    hevcOverride && hevcOverride.key === targetKey
      ? hevcOverride.enabled
      : Boolean(plan?.preferHevcHls);

  useEffect(() => {
    setMediaError(null);
    setActualDurationMs(undefined);
    triedMp4FallbackRef.current = false;
  }, [targetKey]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  // Attach Direct Play, Safari Native HLS / hls.js, or progressive MP4 transcode
  useEffect(() => {
    if (!target || demoMode) return;
    const video = videoRef.current;
    if (!video) return;

    // Clean up any previous HLS session
    if (hlsRef.current) {
      hlsRef.current.destroy();
      hlsRef.current = null;
    }
    if (activeSessionRef.current) {
      stopTranscodeSession(activeSessionRef.current);
      activeSessionRef.current = '';
    }
    setMediaError(null);
    setIsBuffering(true);

    if (mode === 'direct') {
      const params = new URLSearchParams({
        ratingKey: target.ratingKey,
        mode: 'direct',
        _t: String(nonce),
      });
      if (target.mediaId) params.set('mediaId', target.mediaId);
      video.src = `/api/plex/stream?${params.toString()}`;
      video.load();
      void video.play().catch(() => {});
      return () => {
        video.removeAttribute('src');
        video.load();
      };
    }

    if (mode === 'mp4-transcode') {
      const params = new URLSearchParams({
        ratingKey: target.ratingKey,
        mode: 'transcode',
        _t: String(nonce),
      });
      if (target.mediaId) params.set('mediaId', target.mediaId);
      video.src = `/api/plex/stream?${params.toString()}`;
      video.load();
      void video.play().catch(() => {});
      return () => {
        video.removeAttribute('src');
        video.load();
      };
    }

    // HLS mode (supports HEVC fMP4 direct-stream on capable browsers, or H.264/AAC MPEG-TS fallback)
    const sessionId = `plexsweep-${target.ratingKey}-${Date.now()}`;
    activeSessionRef.current = sessionId;
    const hlsParams = new URLSearchParams({
      ratingKey: target.ratingKey,
      session: sessionId,
      hevc: allowHevcHls ? '1' : '0',
      _t: String(nonce),
    });
    if (target.mediaId) hlsParams.set('mediaId', target.mediaId);
    const hlsUrl = `/api/plex/hls/start.m3u8?${hlsParams.toString()}`;

    // Prefer Safari's native HLS engine first (avoids ManagedMediaSource + hls.js black-screen bugs)
    if (capabilities.supportsNativeHls) {
      video.src = hlsUrl;
      video.load();
      void video.play().catch(() => {});
      return () => {
        if (activeSessionRef.current) {
          stopTranscodeSession(activeSessionRef.current);
          activeSessionRef.current = '';
        }
        video.removeAttribute('src');
        video.load();
      };
    }

    if (Hls.isSupported()) {
      const hls = new Hls({
        enableWorker: true,
        lowLatencyMode: false,
      });
      hlsRef.current = hls;
      hls.loadSource(hlsUrl);
      hls.attachMedia(video);
      hls.on(Hls.Events.MANIFEST_PARSED, () => {
        void video.play().catch(() => {});
      });
      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (data.fatal) {
          hls.destroy();
          hlsRef.current = null;
          if (activeSessionRef.current) {
            stopTranscodeSession(activeSessionRef.current);
            activeSessionRef.current = '';
          }
          if (allowHevcHls) {
            setHevcOverride({ key: targetKey, enabled: false });
            setNonce((n) => n + 1);
            return;
          }
          if (!triedMp4FallbackRef.current) {
            triedMp4FallbackRef.current = true;
            setModeOverride({ key: targetKey, mode: 'mp4-transcode' });
            setNonce((n) => n + 1);
            return;
          }
          const httpCode = data.response?.code;
          const codeInfo = httpCode ? `HTTP ${httpCode} — ` : '';
          setIsBuffering(false);
          setMediaError(
            `HLS transcode error (${codeInfo}${data.type}: ${data.details}). Plex may have failed to start transcoding or the file is corrupt.`
          );
        }
      });
    } else if (!triedMp4FallbackRef.current) {
      triedMp4FallbackRef.current = true;
      setModeOverride({ key: targetKey, mode: 'mp4-transcode' });
      setNonce((n) => n + 1);
    } else {
      setIsBuffering(false);
      setMediaError('This browser does not support HLS playback.');
    }

    return () => {
      if (hlsRef.current) {
        hlsRef.current.destroy();
        hlsRef.current = null;
      }
      if (activeSessionRef.current) {
        stopTranscodeSession(activeSessionRef.current);
        activeSessionRef.current = '';
      }
      video.removeAttribute('src');
      video.load();
    };
  }, [target, targetKey, demoMode, mode, allowHevcHls, capabilities.supportsNativeHls, nonce]);

  if (!target) return null;

  const plexWebUrl = machineIdentifier
    ? `https://app.plex.tv/desktop/#!/server/${encodeURIComponent(machineIdentifier)}/details?key=${encodeURIComponent(`/library/metadata/${target.ratingKey}`)}`
    : null;

  const switchMode = (next: PlaybackMode) => {
    setMediaError(null);
    setModeOverride({ key: targetKey, mode: next });
    if (next === 'hls') {
      triedMp4FallbackRef.current = false;
    }
    setNonce((n) => n + 1);
  };

  return (
    <div
      className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/90 p-3 sm:p-6 backdrop-blur-sm"
      onClick={onClose}
    >
      <div
        className="flex w-full max-w-5xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0b1120] shadow-2xl"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-800 px-5 py-3.5">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <Play className="h-4 w-4 shrink-0 text-indigo-400 fill-indigo-400" />
              <h2 className="truncate text-base font-bold text-white">{target.title}</h2>
              {target.videoResolution && (
                <span
                  className={`rounded-md border px-1.5 py-0.5 text-[10px] font-bold ${resolutionBadgeClasses(
                    target.videoResolution
                  )}`}
                >
                  {target.videoResolution}
                </span>
              )}
              {plan && plan.videoLabel !== 'Unknown' && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-indigo-200">
                  {plan.videoLabel}
                </span>
              )}
              {plan && plan.audioLabel !== 'Unknown' && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-purple-200">
                  {plan.audioLabel}
                </span>
              )}
              {plan && plan.containerLabel !== 'Unknown' && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold text-slate-300">
                  {plan.containerLabel}
                </span>
              )}
              {(actualDurationMs || target.expectedDurationMs) && (() => {
                const isShort = Boolean(
                  actualDurationMs &&
                    target.expectedDurationMs &&
                    actualDurationMs < target.expectedDurationMs * 0.75 &&
                    target.expectedDurationMs - actualDurationMs >= 10 * 60_000
                );
                return (
                  <span
                    className={`rounded border px-1.5 py-0.5 text-[10px] font-semibold ${
                      isShort
                        ? 'border-amber-400/35 bg-amber-500/20 text-amber-200'
                        : 'border-slate-700 bg-slate-800 text-slate-300'
                    }`}
                  >
                    {actualDurationMs ? `Play ${formatRuntimeShort(actualDurationMs)}` : ''}
                    {actualDurationMs && target.expectedDurationMs ? ' / ' : ''}
                    {target.expectedDurationMs
                      ? `Poster ${formatRuntimeShort(target.expectedDurationMs)}`
                      : ''}
                  </span>
                );
              })()}
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              {mode === 'hls' && allowHevcHls && (
                <span className="text-emerald-300">HEVC fMP4 HLS</span>
              )}
              {mode === 'hls' && !allowHevcHls && plan && (
                <span className="text-slate-300">{plan.reason}</span>
              )}
              {mode === 'mp4-transcode' && (
                <span className="text-indigo-300">Progressive MP4 Transcode (H.264/AAC)</span>
              )}
              {mode === 'direct' && plan && (
                <span className="text-slate-300">{plan.reason}</span>
              )}
              {(target.filePath || target.subtitle) && (
                <span className="truncate font-mono text-slate-500">
                  • {target.filePath || target.subtitle}
                </span>
              )}
            </div>
          </div>

          <div className="flex items-center gap-2">
            {!demoMode && (
              <div className="flex items-center rounded-xl border border-slate-700 bg-slate-900 p-0.5 text-[11px] font-semibold">
                <button
                  onClick={() => switchMode('direct')}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    mode === 'direct'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  Direct Play
                </button>
                <button
                  onClick={() => switchMode('hls')}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    mode === 'hls'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  HLS
                </button>
                <button
                  onClick={() => switchMode('mp4-transcode')}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    mode === 'mp4-transcode'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  MP4 Transcode
                </button>
              </div>
            )}

            {target.onMarkVerified && !demoMode && (
              <button
                type="button"
                disabled={verifying}
                onClick={async () => {
                  setVerifying(true);
                  try {
                    await target.onMarkVerified!();
                    onClose();
                  } finally {
                    setVerifying(false);
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-xl border border-emerald-400/40 bg-emerald-500/20 px-3 py-1.5 text-xs font-semibold text-emerald-200 transition hover:bg-emerald-500/30 disabled:opacity-50"
                title="Confirm this video plays properly and clear it from Playback Check"
              >
                {verifying ? (
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                ) : (
                  <CheckCircle2 className="h-3.5 w-3.5" />
                )}
                <span>Plays OK — Clear</span>
              </button>
            )}

            {plexWebUrl && !demoMode && (
              <a
                href={plexWebUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1 rounded-xl border border-amber-400/35 bg-amber-500/15 px-3 py-1.5 text-xs font-semibold text-amber-200 hover:bg-amber-500/25"
              >
                <ExternalLink className="h-3.5 w-3.5" />
                <span className="hidden sm:inline">Open in Plex</span>
              </a>
            )}

            <button
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
              aria-label="Close video player"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Player Body */}
        <div className="relative bg-black min-h-[260px]">
          {demoMode ? (
            <div className="flex flex-col items-center justify-center px-6 py-20 text-center space-y-3">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-500/15 text-amber-300">
                <FlaskConical className="h-7 w-7" />
              </div>
              <div className="text-lg font-bold text-white">Demo Mode Preview</div>
              <p className="max-w-md text-sm text-slate-400">
                Connect a live Plex server to stream any Plex codec via Direct Play, HLS, or MP4 Transcode (H.264/AAC).
              </p>
            </div>
          ) : (
            <>
              <video
                ref={videoRef}
                controls
                playsInline
                className="w-full max-h-[68vh] bg-black"
                onLoadedMetadata={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setActualDurationMs(d * 1000);
                }}
                onDurationChange={(e) => {
                  const d = e.currentTarget.duration;
                  if (Number.isFinite(d) && d > 0) setActualDurationMs(d * 1000);
                }}
                onCanPlay={() => setIsBuffering(false)}
                onPlaying={() => {
                  setIsBuffering(false);
                  setMediaError(null);
                }}
                onWaiting={() => setIsBuffering(true)}
                onError={(e) => {
                  if (mode === 'hls' && hlsRef.current) return;
                  const err = e.currentTarget.error;

                  if (mode === 'direct') {
                    const userForcedDirect = Boolean(
                      modeOverride &&
                        modeOverride.key === targetKey &&
                        modeOverride.mode === 'direct'
                    );
                    if (!userForcedDirect && (err?.code === 3 || err?.code === 4)) {
                      setMediaError(null);
                      setModeOverride({ key: targetKey, mode: 'hls' });
                      setNonce((n) => n + 1);
                      return;
                    }
                  }

                  if (mode === 'hls') {
                    if (allowHevcHls) {
                      setMediaError(null);
                      setHevcOverride({ key: targetKey, enabled: false });
                      setNonce((n) => n + 1);
                      return;
                    }
                    if (!triedMp4FallbackRef.current) {
                      triedMp4FallbackRef.current = true;
                      setMediaError(null);
                      setModeOverride({ key: targetKey, mode: 'mp4-transcode' });
                      setNonce((n) => n + 1);
                      return;
                    }
                  }

                  setIsBuffering(false);
                  const reason =
                    err?.code === 2
                      ? 'Network error while streaming from Plex.'
                      : err?.code === 3
                        ? 'Video decoding failed — file may be corrupt or codec unsupported.'
                        : err?.code === 4
                          ? 'Format/codec not supported in this browser.'
                          : 'Browser could not play this video stream.';
                  setMediaError(reason);
                }}
              />
              {isBuffering && !mediaError && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center bg-black/45">
                  <div className="flex items-center gap-2.5 rounded-xl border border-white/15 bg-slate-950/80 px-4 py-2.5 text-xs font-semibold text-slate-100 backdrop-blur-sm">
                    <Loader2 className="h-4 w-4 animate-spin text-indigo-400" />
                    <span>Starting Plex stream / transcode...</span>
                  </div>
                </div>
              )}
            </>
          )}
        </div>

        {/* Error Recovery Bar */}
        {mediaError && !demoMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rose-500/35 bg-rose-950/50 px-5 py-3 text-xs text-rose-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
              <span>{mediaError}</span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {mode !== 'hls' && (
                <button
                  onClick={() => switchMode('hls')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try HLS
                </button>
              )}
              {mode !== 'mp4-transcode' && (
                <button
                  onClick={() => switchMode('mp4-transcode')}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-purple-600 px-3 py-1.5 font-semibold text-white hover:bg-purple-500"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  Try MP4 Transcode
                </button>
              )}
              {plexWebUrl && (
                <a
                  href={plexWebUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1 rounded-lg border border-slate-600 bg-slate-800 px-3 py-1.5 font-semibold text-slate-200 hover:bg-slate-700"
                >
                  Open in Plex
                </a>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
