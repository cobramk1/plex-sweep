import { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Film,
  HardDrive,
  Loader2,
  ShieldAlert,
  Trash2,
  Tv,
  X,
  XCircle,
} from 'lucide-react';
import type { DeleteResponse, DuplicateGroup } from '@shared/types';
import { targetKey, useSelection } from '../context/SelectionContext';
import { api } from '../lib/api';
import { formatBytes, getArtworkUrl } from '../lib/format';

interface DeleteConfirmModalProps {
  dryRun: boolean;
  demoMode: boolean;
  allowMediaDeletion?: boolean | null;
  duplicateGroups: DuplicateGroup[];
  onCompleted: (response: DeleteResponse) => void;
}

export function DeleteConfirmModal({
  dryRun,
  demoMode,
  allowMediaDeletion,
  duplicateGroups,
  onCompleted,
}: DeleteConfirmModalProps) {
  const { items, reviewOpen, closeReview, clear } = useSelection();
  const [confirmed, setConfirmed] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [result, setResult] = useState<DeleteResponse | null>(null);
  const [error, setError] = useState<string | null>(null);

  const totalBytes = useMemo(
    () => items.reduce((sum, item) => sum + (item.size || 0), 0),
    [items]
  );

  // Warn if user selected ALL copies in any duplicate group
  const fullyDeletedGroups = useMemo(() => {
    const selectedKeys = new Set(items.map((i) => targetKey(i)));
    return duplicateGroups.filter(
      (g) =>
        g.entries.length > 0 &&
        g.entries.every((e) => selectedKeys.has(`${e.kind}:${e.ratingKey}:${e.mediaId ?? ''}`))
    );
  }, [items, duplicateGroups]);

  if (!reviewOpen) return null;

  const handleClose = () => {
    if (submitting) return;
    if (result) {
      clear();
      setResult(null);
      setConfirmed(false);
      setError(null);
      return;
    }
    setConfirmed(false);
    setError(null);
    closeReview();
  };

  const handleDelete = async () => {
    setSubmitting(true);
    setError(null);
    try {
      const response = await api.deleteTargets(items, dryRun);
      setResult(response);
      onCompleted(response);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to execute deletion.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/80 p-4 backdrop-blur-sm">
      <div className="glass-panel flex max-h-[88vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-700/80 bg-[#0f172a] shadow-2xl">
        {/* Header */}
        <div className="flex items-center justify-between border-b border-slate-800 px-6 py-4">
          <div className="flex items-center gap-3">
            <div
              className={`flex h-10 w-10 items-center justify-center rounded-xl ${
                result
                  ? result.failed > 0
                    ? 'bg-amber-500/20 text-amber-300'
                    : 'bg-emerald-500/20 text-emerald-300'
                  : 'bg-rose-500/20 text-rose-300'
              }`}
            >
              {result ? (
                result.failed > 0 ? (
                  <AlertTriangle className="h-5 w-5" />
                ) : (
                  <CheckCircle2 className="h-5 w-5" />
                )
              ) : (
                <Trash2 className="h-5 w-5" />
              )}
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">
                {result
                  ? result.dryRun
                    ? 'Dry Run Complete'
                    : 'Deletion Summary'
                  : dryRun
                    ? 'Review Simulated Deletion'
                    : 'Confirm Permanent Deletion'}
              </h2>
              <p className="text-xs text-slate-400">
                {result
                  ? `${result.succeeded} succeeded · ${result.failed} failed`
                  : `${items.length} item${items.length === 1 ? '' : 's'} · ${formatBytes(totalBytes)}`}
              </p>
            </div>
          </div>
          <button
            onClick={handleClose}
            disabled={submitting}
            className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-800 hover:text-white"
            aria-label="Close modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-4">
          {!result && (
            <>
              {dryRun && (
                <div className="flex items-start gap-3 rounded-xl border border-amber-400/35 bg-amber-500/10 p-3.5 text-sm text-amber-200">
                  <ShieldAlert className="h-5 w-5 shrink-0 text-amber-300 mt-0.5" />
                  <div>
                    <div className="font-semibold">Dry Run Mode is ON</div>
                    <p className="text-xs text-amber-200/80 mt-0.5">
                      No media files will actually be deleted from Plex. The action will be logged in Activity as a simulation.
                    </p>
                  </div>
                </div>
              )}

              {!dryRun && !demoMode && allowMediaDeletion === false && (
                <div className="flex items-start gap-3 rounded-xl border border-amber-400/40 bg-amber-500/15 p-3.5 text-sm text-amber-100">
                  <ShieldAlert className="h-5 w-5 shrink-0 text-amber-300 mt-0.5" />
                  <div>
                    <div className="font-semibold">&ldquo;Allow media deletion&rdquo; is disabled in Plex</div>
                    <p className="text-xs text-amber-100/85 mt-0.5">
                      Plex will reject delete requests with <code>400 Bad Request</code> until you enable it. Open{' '}
                      <strong>Plex Web → Settings → Library</strong>, check{' '}
                      <strong>Allow media deletion</strong>, and save changes.
                    </p>
                  </div>
                </div>
              )}

              {!dryRun && !demoMode && (
                <div className="flex items-start gap-3 rounded-xl border border-rose-500/35 bg-rose-500/10 p-3.5 text-sm text-rose-200">
                  <AlertTriangle className="h-5 w-5 shrink-0 text-rose-400 mt-0.5" />
                  <div>
                    <div className="font-semibold">Permanent Action</div>
                    <p className="text-xs text-rose-200/80 mt-0.5">
                      Plex will permanently delete the selected entries and underlying files from disk. Make sure you have verified each item below.
                    </p>
                  </div>
                </div>
              )}

              {demoMode && !dryRun && (
                <div className="flex items-start gap-3 rounded-xl border border-indigo-400/35 bg-indigo-500/10 p-3.5 text-xs text-indigo-200">
                  <HardDrive className="h-4 w-4 shrink-0 text-indigo-300 mt-0.5" />
                  <span>
                    Demo Mode is active. Deletions update the simulated in-memory library only — you can restore everything anytime with <strong>Reset Demo</strong>.
                  </span>
                </div>
              )}

              {fullyDeletedGroups.length > 0 && (
                <div className="rounded-xl border border-amber-500/40 bg-amber-500/10 p-3.5 text-xs text-amber-200">
                  <div className="font-semibold flex items-center gap-1.5">
                    <AlertTriangle className="h-4 w-4 text-amber-300" />
                    All copies selected for {fullyDeletedGroups.length} duplicate group
                    {fullyDeletedGroups.length === 1 ? '' : 's'}
                  </div>
                  <p className="mt-1 text-amber-200/80">
                    The following title{fullyDeletedGroups.length === 1 ? '' : 's'} will be completely removed from your library:{' '}
                    {fullyDeletedGroups.map((g) => g.title).join(', ')}.
                  </p>
                </div>
              )}

              <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/60">
                {items.map((item) => {
                  const thumb = getArtworkUrl(item.thumb, 120, 180);
                  return (
                    <div key={targetKey(item)} className="flex items-center gap-3 p-3">
                      <div className="h-12 w-8 shrink-0 overflow-hidden rounded bg-slate-800 flex items-center justify-center">
                        {thumb ? (
                          <img src={thumb} alt={item.title} className="h-full w-full object-cover" />
                        ) : item.mediaType === 'movie' ? (
                          <Film className="h-4 w-4 text-slate-500" />
                        ) : (
                          <Tv className="h-4 w-4 text-slate-500" />
                        )}
                      </div>
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-2">
                          <span className="truncate text-sm font-semibold text-white">
                            {item.title}
                          </span>
                          <span className="shrink-0 rounded bg-slate-800 px-1.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide text-slate-300">
                            {item.kind === 'media' ? 'File Copy' : item.mediaType}
                          </span>
                        </div>
                        <div className="truncate text-xs text-slate-400">
                          {item.filePath || `${item.libraryTitle}${item.subtitle ? ` • ${item.subtitle}` : ''}`}
                        </div>
                      </div>
                      <div className="shrink-0 text-right text-xs font-semibold text-slate-200">
                        {formatBytes(item.size)}
                      </div>
                    </div>
                  );
                })}
              </div>

              {error && (
                <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-xs text-rose-200">
                  {error}
                </div>
              )}

              <label className="flex cursor-pointer items-center gap-3 rounded-xl border border-slate-700/80 bg-slate-800/50 p-3.5 text-sm text-slate-200 hover:bg-slate-800">
                <input
                  type="checkbox"
                  checked={confirmed}
                  onChange={(e) => setConfirmed(e.target.checked)}
                  className="h-4 w-4 rounded border-slate-600 bg-slate-900 accent-rose-500"
                />
                <span>
                  {dryRun
                    ? `I understand this will simulate deleting ${items.length} selected item${items.length === 1 ? '' : 's'}.`
                    : `I confirm I want to permanently delete these ${items.length} item${items.length === 1 ? '' : 's'} (${formatBytes(totalBytes)}).`}
                </span>
              </label>
            </>
          )}

          {result && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 gap-3">
                <div className="rounded-xl border border-emerald-500/25 bg-emerald-500/10 p-3 text-center">
                  <div className="text-2xl font-extrabold text-emerald-300">{result.succeeded}</div>
                  <div className="text-xs text-emerald-200/80">
                    {result.dryRun ? 'Simulated' : 'Deleted'}
                  </div>
                </div>
                <div className="rounded-xl border border-rose-500/25 bg-rose-500/10 p-3 text-center">
                  <div className="text-2xl font-extrabold text-rose-300">{result.failed}</div>
                  <div className="text-xs text-rose-200/80">Failed</div>
                </div>
                <div className="rounded-xl border border-indigo-500/25 bg-indigo-500/10 p-3 text-center">
                  <div className="text-2xl font-extrabold text-indigo-300">
                    {formatBytes(result.freedBytes)}
                  </div>
                  <div className="text-xs text-indigo-200/80">
                    {result.dryRun ? 'Would Free' : 'Reclaimed'}
                  </div>
                </div>
              </div>

              <div className="divide-y divide-slate-800/80 rounded-xl border border-slate-800 bg-slate-900/60">
                {result.results.map((r) => (
                  <div key={targetKey(r.target)} className="flex items-start gap-3 p-3">
                    {r.success ? (
                      <CheckCircle2 className="h-4 w-4 shrink-0 text-emerald-400 mt-0.5" />
                    ) : (
                      <XCircle className="h-4 w-4 shrink-0 text-rose-400 mt-0.5" />
                    )}
                    <div className="min-w-0 flex-1">
                      <div className="truncate text-sm font-medium text-white">
                        {r.target.title}
                      </div>
                      {r.error ? (
                        <div className="text-xs text-rose-300 mt-0.5">{r.error}</div>
                      ) : (
                        <div className="truncate text-xs text-slate-400">
                          {r.target.filePath || r.target.libraryTitle}
                        </div>
                      )}
                    </div>
                    <div className="shrink-0 text-xs font-semibold text-slate-300">
                      {r.success ? formatBytes(r.freedBytes) : '—'}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Footer */}
        <div className="flex items-center justify-end gap-2.5 border-t border-slate-800 bg-slate-900/60 px-6 py-4">
          {!result ? (
            <>
              <button
                onClick={handleClose}
                disabled={submitting}
                className="rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-sm font-semibold text-slate-200 transition hover:bg-slate-700"
              >
                Cancel
              </button>
              <button
                onClick={handleDelete}
                disabled={!confirmed || submitting}
                className={`inline-flex items-center gap-2 rounded-xl px-5 py-2 text-sm font-bold text-white shadow-lg transition disabled:cursor-not-allowed disabled:opacity-45 ${
                  dryRun
                    ? 'bg-amber-600 hover:bg-amber-500 shadow-amber-600/20'
                    : 'bg-rose-600 hover:bg-rose-500 shadow-rose-600/20'
                }`}
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Deleting...
                  </>
                ) : (
                  <>
                    <Trash2 className="h-4 w-4" />
                    {dryRun ? 'Run Dry Delete' : `Delete ${items.length} Item${items.length === 1 ? '' : 's'}`}
                  </>
                )}
              </button>
            </>
          ) : (
            <button
              onClick={handleClose}
              className="rounded-xl bg-indigo-600 px-5 py-2 text-sm font-bold text-white transition hover:bg-indigo-500"
            >
              Done
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
