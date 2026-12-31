import { useEffect, useMemo, useRef, useState } from 'react';
import Hls from 'hls.js';
import {
  AlertTriangle,
  ExternalLink,
  FlaskConical,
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
}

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
  const nativeHlsFallbackRef = useRef(false);

  const [modeOverride, setModeOverride] = useState<{
    key: string;
    mode: 'direct' | 'transcode';
  } | null>(null);
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const targetKey = target ? `${target.ratingKey}:${target.mediaId ?? ''}` : '';

  const plan = useMemo(
    () =>
      target
        ? getBrowserPlaybackPlan({
            container: target.container,
            filePath: target.filePath,
            videoCodec: target.videoCodec,
            audioCodec: target.audioCodec,
          })
        : null,
    [target]
  );

  const mode: 'direct' | 'transcode' =
    modeOverride && modeOverride.key === targetKey
      ? modeOverride.mode
      : (plan?.recommendedMode ?? 'transcode');

  useEffect(() => {
    setMediaError(null);
  }, [targetKey]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  // Attach HLS.js (or native HLS / Direct Play) whenever target, mode, or nonce changes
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
    nativeHlsFallbackRef.current = false;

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

    // HLS Transcode mode supporting all Plex video, audio & container codecs
    const sessionId = `plexsweep-${target.ratingKey}-${Date.now()}`;
    activeSessionRef.current = sessionId;
    const hlsParams = new URLSearchParams({
      ratingKey: target.ratingKey,
      session: sessionId,
      _t: String(nonce),
    });
    if (target.mediaId) hlsParams.set('mediaId', target.mediaId);
    const hlsUrl = `/api/plex/hls/start.m3u8?${hlsParams.toString()}`;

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
          if (
            !nativeHlsFallbackRef.current &&
            video.canPlayType('application/vnd.apple.mpegurl')
          ) {
            nativeHlsFallbackRef.current = true;
            hls.destroy();
            hlsRef.current = null;
            video.src = hlsUrl;
            video.load();
            void video.play().catch(() => {});
            return;
          }
          const httpCode = data.response?.code;
          const codeInfo = httpCode ? `HTTP ${httpCode} — ` : '';
          setMediaError(
            `HLS transcode error (${codeInfo}${data.type}: ${data.details}). Plex may have failed to start transcoding or the file is corrupt.`
          );
          hls.destroy();
          hlsRef.current = null;
        }
      });
    } else if (video.canPlayType('application/vnd.apple.mpegurl')) {
      // Native HLS (Safari / iOS)
      video.src = hlsUrl;
      video.load();
      void video.play().catch(() => {});
    } else {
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
  }, [target, demoMode, mode, nonce]);

  if (!target) return null;

  const plexWebUrl = machineIdentifier
    ? `https://app.plex.tv/desktop/#!/server/${encodeURIComponent(machineIdentifier)}/details?key=${encodeURIComponent(`/library/metadata/${target.ratingKey}`)}`
    : null;

  const switchMode = (next: 'direct' | 'transcode') => {
    setMediaError(null);
    setModeOverride({ key: targetKey, mode: next });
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
            </div>
            <div className="mt-0.5 flex flex-wrap items-center gap-2 text-[11px] text-slate-400">
              {plan && <span className="text-slate-300">{plan.reason}</span>}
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
                  onClick={() => switchMode('transcode')}
                  className={`rounded-lg px-2.5 py-1 transition ${
                    mode === 'transcode'
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  HLS Transcode
                </button>
              </div>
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
        <div className="relative bg-black">
          {demoMode ? (
            <div className="flex flex-col items-center justify-center px-6 py-20 text-center space-y-3">
              <div className="flex h-14 w-14 items-center justify-center rounded-2xl border border-amber-400/30 bg-amber-500/15 text-amber-300">
                <FlaskConical className="h-7 w-7" />
              </div>
              <div className="text-lg font-bold text-white">Demo Mode Preview</div>
              <p className="max-w-md text-sm text-slate-400">
                Connect a live Plex server to stream any Plex codec via Direct Play or Universal HLS Transcode (H.264/AAC).
              </p>
            </div>
          ) : (
            <video
              ref={videoRef}
              controls
              playsInline
              className="w-full max-h-[68vh] bg-black"
              onError={(e) => {
                if (mode === 'transcode' && hlsRef.current) return;
                const err = e.currentTarget.error;
                const userForcedDirect = Boolean(
                  modeOverride && modeOverride.key === targetKey && modeOverride.mode === 'direct'
                );
                if (
                  mode === 'direct' &&
                  !userForcedDirect &&
                  (err?.code === 3 || err?.code === 4)
                ) {
                  setMediaError(null);
                  setModeOverride({ key: targetKey, mode: 'transcode' });
                  setNonce((n) => n + 1);
                  return;
                }
                const reason =
                  err?.code === 2
                    ? 'Network error while streaming from Plex.'
                    : err?.code === 3
                      ? 'Video decoding failed — file may be corrupt or codec unsupported.'
                      : err?.code === 4
                        ? 'Format/codec not supported for Direct Play in this browser.'
                        : 'Browser could not play this video stream.';
                setMediaError(reason);
              }}
            />
          )}
        </div>

        {/* Error Recovery Bar */}
        {mediaError && !demoMode && (
          <div className="flex flex-wrap items-center justify-between gap-3 border-t border-rose-500/35 bg-rose-950/50 px-5 py-3 text-xs text-rose-100">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300" />
              <span>{mediaError}</span>
            </div>
            <div className="flex items-center gap-2">
              <button
                onClick={() => switchMode(mode === 'direct' ? 'transcode' : 'direct')}
                className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3 py-1.5 font-semibold text-white hover:bg-indigo-500"
              >
                <RefreshCw className="h-3.5 w-3.5" />
                {mode === 'direct' ? 'Try HLS Transcode' : 'Try Direct Play'}
              </button>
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
