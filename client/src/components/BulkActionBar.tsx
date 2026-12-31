import { Trash2, X } from 'lucide-react';
import { useSelection } from '../context/SelectionContext';
import { formatBytes } from '../lib/format';

export function BulkActionBar() {
  const { count, breakdown, clear, openReview } = useSelection();

  if (count === 0) return null;

  const parts: string[] = [];
  if (breakdown.movies > 0) parts.push(`${breakdown.movies} movie${breakdown.movies === 1 ? '' : 's'}`);
  if (breakdown.shows > 0) parts.push(`${breakdown.shows} show${breakdown.shows === 1 ? '' : 's'}`);
  if (breakdown.episodes > 0) parts.push(`${breakdown.episodes} episode${breakdown.episodes === 1 ? '' : 's'}`);
  if (breakdown.files > 0) parts.push(`${breakdown.files} file${breakdown.files === 1 ? '' : 's'}`);

  return (
    <div className="fixed bottom-5 left-1/2 z-40 w-[calc(100%-2rem)] max-w-3xl -translate-x-1/2">
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl border border-indigo-500/35 bg-slate-900/95 px-5 py-3.5 shadow-2xl shadow-black/60">
        <div className="flex items-center gap-3">
          <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-500/20 text-rose-300 border border-rose-500/30 font-bold text-sm">
            {count}
          </div>
          <div>
            <div className="text-sm font-semibold text-white">
              {count} item{count === 1 ? '' : 's'} selected
            </div>
            <div className="text-xs text-slate-400">
              {parts.join(' · ')} • Free{' '}
              <span className="font-semibold text-emerald-300">
                {formatBytes(breakdown.totalBytes)}
              </span>
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={clear}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800/80 px-3.5 py-2 text-xs font-semibold text-slate-200 transition hover:bg-slate-700"
          >
            <X className="h-3.5 w-3.5" />
            Clear
          </button>
          <button
            onClick={openReview}
            className="inline-flex items-center gap-2 rounded-xl bg-gradient-to-r from-rose-600 to-red-600 px-4 py-2 text-xs font-bold text-white shadow-lg shadow-rose-600/25 transition hover:from-rose-500 hover:to-red-500"
          >
            <Trash2 className="h-3.5 w-3.5" />
            Review &amp; Delete
          </button>
        </div>
      </div>
    </div>
  );
}
