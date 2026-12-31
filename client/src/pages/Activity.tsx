import { useCallback, useEffect, useMemo, useState } from 'react';
import { CheckCircle2, History, Search, Trash2, XCircle } from 'lucide-react';
import type { AuditEntry } from '@shared/types';
import { api } from '../lib/api';
import { formatBytes, formatTimestamp } from '../lib/format';

interface ActivityProps {
  refreshNonce: number;
}

export function Activity({ refreshNonce }: ActivityProps) {
  const [entries, setEntries] = useState<AuditEntry[]>([]);
  const [totalReclaimed, setTotalReclaimed] = useState(0);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getAudit();
      setEntries(data.entries);
      setTotalReclaimed(data.totalReclaimedBytes);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, refreshNonce]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return entries;
    return entries.filter(
      (e) =>
        e.title.toLowerCase().includes(q) ||
        e.libraryTitle.toLowerCase().includes(q) ||
        (e.filePath && e.filePath.toLowerCase().includes(q))
    );
  }, [entries, search]);

  const handleClear = async () => {
    if (!window.confirm('Clear the entire deletion activity log?')) return;
    await api.clearAudit();
    await load();
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Activity Log
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            History of deleted media and dry-run simulations · Total space reclaimed:{' '}
            <strong className="text-emerald-300">{formatBytes(totalReclaimed)}</strong>
          </p>
        </div>

        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search log..."
              className="rounded-xl border border-slate-700 bg-slate-900/80 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
          {entries.length > 0 && (
            <button
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-rose-500/40 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Log
            </button>
          )}
        </div>
      </div>

      {!loading && filtered.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-2xl py-20 text-center text-slate-400">
          <History className="h-10 w-10 mb-3 opacity-40" />
          <div className="text-base font-bold text-white">No activity recorded</div>
          <div className="text-xs mt-1">
            Any duplicate cleanup or bulk deletion will be logged here for auditability.
          </div>
        </div>
      ) : (
        <div className="glass-panel overflow-x-auto rounded-2xl">
          <table className="w-full min-w-[720px] text-left text-sm">
            <thead className="border-b border-slate-800 bg-slate-900/80 text-xs font-semibold uppercase tracking-wider text-slate-400">
              <tr>
                <th className="px-4 py-3">Status</th>
                <th className="px-3 py-3">Item</th>
                <th className="px-3 py-3">Type</th>
                <th className="px-3 py-3">Library</th>
                <th className="px-3 py-3">Time</th>
                <th className="px-4 py-3 text-right">Size</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70">
              {filtered.map((entry) => (
                <tr key={entry.id} className="hover:bg-slate-800/35">
                  <td className="px-4 py-3">
                    {entry.status === 'success' ? (
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[11px] font-bold ${
                          entry.dryRun
                            ? 'border-amber-400/35 bg-amber-500/15 text-amber-300'
                            : 'border-emerald-400/35 bg-emerald-500/15 text-emerald-300'
                        }`}
                      >
                        <CheckCircle2 className="h-3 w-3" />
                        {entry.dryRun ? 'Dry Run' : 'Deleted'}
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 rounded-full border border-rose-400/35 bg-rose-500/15 px-2 py-0.5 text-[11px] font-bold text-rose-300">
                        <XCircle className="h-3 w-3" />
                        Failed
                      </span>
                    )}
                  </td>
                  <td className="px-3 py-3">
                    <div className="font-semibold text-white">{entry.title}</div>
                    <div className="max-w-md truncate font-mono text-[11px] text-slate-400">
                      {entry.error || entry.filePath || entry.subtitle || '—'}
                    </div>
                  </td>
                  <td className="px-3 py-3 text-xs capitalize text-slate-300">
                    {entry.kind === 'media' ? 'File copy' : entry.mediaType}
                  </td>
                  <td className="px-3 py-3 text-xs text-slate-300">{entry.libraryTitle}</td>
                  <td className="px-3 py-3 text-xs text-slate-400">
                    {formatTimestamp(entry.timestamp)}
                  </td>
                  <td className="px-4 py-3 text-right text-xs font-bold text-slate-200">
                    {formatBytes(entry.size)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
