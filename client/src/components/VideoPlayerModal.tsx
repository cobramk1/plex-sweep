import { useEffect, useState } from 'react';
import {
  AlertTriangle,
  ExternalLink,
  FlaskConical,
  Play,
  RefreshCw,
  X,
} from 'lucide-react';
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

function defaultStreamMode(target: PlayTarget): 'direct' | 'transcode' {
  const path = (target.filePath || '').toLowerCase();
  const ext = (target.container || '').toLowerCase();
  const isBrowserFriendly =
    path.endsWith('.mp4') ||
    path.endsWith('.m4v') ||
    path.endsWith('.webm') ||
    ext === 'mp4' ||
    ext === 'webm';
  return isBrowserFriendly ? 'direct' : 'transcode';
}

export function VideoPlayerModal({
  target,
  demoMode,
  machineIdentifier,
  onClose,
}: VideoPlayerModalProps) {
  const [mode, setMode] = useState<'direct' | 'transcode'>('direct');
  const [mediaError, setMediaError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!target) return;
    setMode(defaultStreamMode(target));
    setMediaError(null);
    setNonce((n) => n + 1);
  }, [target]);

  useEffect(() => {
    if (!target) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [target, onClose]);

  if (!target) return null;

  const params = new URLSearchParams({
    ratingKey: target.ratingKey,
    mode,
    _t: String(nonce),
  });
  if (target.mediaId) params.set('mediaId', target.mediaId);
  const streamUrl = `/api/plex/stream?${params.toString()}`;

  const plexWebUrl = machineIdentifier
    ? `https://app.plex.tv/desktop/#!/server/${encodeURIComponent(machineIdentifier)}/details?key=${encodeURIComponent(`/library/metadata/${target.ratingKey}`)}`
    : null;

  const switchMode = (next: 'direct' | 'transcode') => {
    setMediaError(null);
    setMode(next);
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
              {target.container && (
                <span className="rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase text-slate-300">
                  {target.container}
                </span>
              )}
            </div>
            {(target.filePath || target.subtitle) && (
              <div className="mt-0.5 truncate font-mono text-[11px] text-slate-400">
                {target.filePath || target.subtitle}
              </div>
            )}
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
                  Transcode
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
                Connect a live Plex server to stream and verify real video playback directly inside PlexSweep using Direct Play or Plex Transcode.
              </p>
            </div>
          ) : (
            <video
              key={streamUrl}
              src={streamUrl}
              controls
              autoPlay
              playsInline
              className="w-full max-h-[68vh] bg-black"
              onError={(e) => {
                const err = e.currentTarget.error;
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
                {mode === 'direct' ? 'Try Transcode' : 'Try Direct Play'}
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
