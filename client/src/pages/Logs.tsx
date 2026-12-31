import { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  Check,
  CheckCircle2,
  ClipboardCopy,
  Code2,
  Download,
  RefreshCw,
  Search,
  Trash2,
  XCircle,
} from 'lucide-react';
import type { ErrorLogEntry } from '@shared/types';
import { api } from '../lib/api';
import { formatTimestamp } from '../lib/format';

interface LogsProps {
  refreshNonce: number;
  onChanged: () => void;
}

const SOURCE_LABELS: Record<string, string> = {
  all: 'All Sources',
  delete: 'Delete',
  plex: 'Plex',
  scan: 'Scan',
  auth: 'OAuth',
  image: 'Artwork',
  api: 'API',
  system: 'System',
};

function copyTextFallback(text: string): boolean {
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.style.position = 'fixed';
  textarea.style.opacity = '0';
  document.body.appendChild(textarea);
  textarea.focus();
  textarea.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  document.body.removeChild(textarea);
  return ok;
}

export function Logs({ refreshNonce, onChanged }: LogsProps) {
  const [entries, setEntries] = useState<ErrorLogEntry[]>([]);
  const [errorCount, setErrorCount] = useState(0);
  const [warnCount, setWarnCount] = useState(0);
  const [total, setTotal] = useState(0);

  const [level, setLevel] = useState<'all' | 'error' | 'warn'>('all');
  const [source, setSource] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [copied, setCopied] = useState(false);

  const [showRaw, setShowRaw] = useState(false);
  const [rawText, setRawText] = useState('');
  const [loadingRaw, setLoadingRaw] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const data = await api.getLogs({ level, source, search: search.trim() || undefined });
      setEntries(data.entries);
      setTotal(data.total);
      setErrorCount(data.errorCount);
      setWarnCount(data.warnCount);
    } finally {
      setLoading(false);
    }
  }, [level, source, search]);

  useEffect(() => {
    load();
  }, [load, refreshNonce]);

  const loadRawReport = useCallback(async () => {
    setLoadingRaw(true);
    try {
      const text = await api.getLogsExportText();
      setRawText(text);
      return text;
    } finally {
      setLoadingRaw(false);
    }
  }, []);

  const handleToggleRaw = async () => {
    if (!showRaw) {
      setShowRaw(true);
      await loadRawReport();
    } else {
      setShowRaw(false);
    }
  };

  const handleClear = async () => {
    if (!window.confirm('Clear all saved error logs?')) return;
    await api.clearLogs();
    setRawText('');
    await load();
    onChanged();
  };

  const handleCopyAll = async () => {
    let text = rawText;
    try {
      if (!text) text = await loadRawReport();
    } catch {
      text = entries
        .map(
          (e) =>
            `[${e.timestamp}] [${e.level.toUpperCase()}] [${e.source.toUpperCase()}]${
              e.statusCode ? ` (${e.statusCode})` : ''
            } ${e.message}${e.endpoint ? `\n  Endpoint: ${e.endpoint}` : ''}${
              e.details ? `\n  Details: ${e.details}` : ''
            }`
        )
        .join('\n\n');
    }

    let success = false;
    try {
      if (navigator.clipboard && window.isSecureContext) {
        await navigator.clipboard.writeText(text);
        success = true;
      }
    } catch {
      success = false;
    }
    if (!success) {
      success = copyTextFallback(text);
    }
    if (success) {
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } else {
      setShowRaw(true);
      setRawText(text);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
            Error Logs
          </h1>
          <p className="mt-1 text-sm text-slate-400">
            Recent Plex, deletion, scan, and API errors (tokens are automatically redacted) ·{' '}
            <strong className="text-rose-300">{errorCount}</strong> error
            {errorCount === 1 ? '' : 's'},{' '}
            <strong className="text-amber-300">{warnCount}</strong> warning
            {warnCount === 1 ? '' : 's'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <a
            href="/api/logs/export?format=txt"
            download
            className="inline-flex items-center gap-1.5 rounded-xl bg-indigo-600 px-3.5 py-1.5 text-xs font-bold text-white shadow-lg shadow-indigo-600/20 transition hover:bg-indigo-500"
          >
            <Download className="h-3.5 w-3.5" />
            Download .txt
          </a>
          <a
            href="/api/logs/export?format=json"
            download
            className="inline-flex items-center gap-1.5 rounded-xl border border-indigo-400/35 bg-indigo-500/15 px-3 py-1.5 text-xs font-semibold text-indigo-200 transition hover:bg-indigo-500/25"
          >
            <Download className="h-3.5 w-3.5" />
            Download .json
          </a>
          <button
            onClick={handleCopyAll}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-indigo-500/50"
          >
            {copied ? (
              <>
                <Check className="h-3.5 w-3.5 text-emerald-400" />
                Copied!
              </>
            ) : (
              <>
                <ClipboardCopy className="h-3.5 w-3.5" />
                Copy All
              </>
            )}
          </button>
          <button
            onClick={handleToggleRaw}
            className={`inline-flex items-center gap-1.5 rounded-xl border px-3 py-1.5 text-xs font-semibold transition ${
              showRaw
                ? 'border-indigo-400/50 bg-indigo-500/20 text-indigo-200'
                : 'border-slate-700 bg-slate-800 text-slate-200 hover:border-indigo-500/50'
            }`}
          >
            <Code2 className="h-3.5 w-3.5" />
            Raw Output
          </button>
          <button
            onClick={() => {
              void load();
              if (showRaw) void loadRawReport();
            }}
            className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:bg-slate-700"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {total > 0 && (
            <button
              onClick={handleClear}
              className="inline-flex items-center gap-1.5 rounded-xl border border-slate-700 bg-slate-800 px-3 py-1.5 text-xs font-semibold text-slate-200 hover:border-rose-500/40 hover:text-rose-200"
            >
              <Trash2 className="h-3.5 w-3.5" />
              Clear Logs
            </button>
          )}
        </div>
      </div>

      {/* Raw Diagnostic Output */}
      {showRaw && (
        <div className="glass-panel rounded-2xl border border-indigo-500/30 p-4 space-y-2.5">
          <div className="flex items-center justify-between text-xs">
            <span className="font-bold uppercase tracking-wider text-indigo-300">
              Full Diagnostic Report (Safe to Upload — Tokens Redacted)
            </span>
            {loadingRaw && <span className="text-slate-400">Loading...</span>}
          </div>
          <pre className="max-h-96 overflow-auto rounded-xl border border-slate-800 bg-slate-950/90 p-3.5 font-mono text-[11px] leading-relaxed text-slate-200 whitespace-pre-wrap break-all select-all">
            {rawText || 'Loading report...'}
          </pre>
        </div>
      )}

      {/* Filter Bar */}
      <div className="glass-panel flex flex-wrap items-center justify-between gap-3 rounded-2xl p-3.5">
        <div className="flex items-center gap-1.5 rounded-xl border border-slate-800 bg-slate-900/90 p-1">
          {[
            { id: 'all' as const, label: `All (${total})` },
            { id: 'error' as const, label: `Errors (${errorCount})` },
            { id: 'warn' as const, label: `Warnings (${warnCount})` },
          ].map((tab) => (
            <button
              key={tab.id}
              onClick={() => setLevel(tab.id)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                level === tab.id
                  ? 'bg-indigo-600 text-white shadow'
                  : 'text-slate-400 hover:text-white'
              }`}
            >
              {tab.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <select
            value={source}
            onChange={(e) => setSource(e.target.value)}
            className="rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-1.5 text-xs text-slate-200 focus:border-indigo-500 focus:outline-none"
          >
            {Object.entries(SOURCE_LABELS).map(([val, label]) => (
              <option key={val} value={val}>
                {label}
              </option>
            ))}
          </select>

          <div className="relative">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search errors..."
              className="rounded-xl border border-slate-700 bg-slate-900/80 py-1.5 pl-8 pr-3 text-xs text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
          </div>
        </div>
      </div>

      {!loading && entries.length === 0 ? (
        <div className="glass-panel flex flex-col items-center justify-center rounded-2xl py-20 px-6 text-center">
          <div className="mb-4 flex h-14 w-14 items-center justify-center rounded-2xl border border-emerald-400/25 bg-emerald-500/15 text-emerald-300">
            <CheckCircle2 className="h-7 w-7" />
          </div>
          <h2 className="text-xl font-bold text-white">No errors logged</h2>
          <p className="mt-1.5 max-w-md text-sm text-slate-400">
            {total === 0
              ? 'Everything is running smoothly. Any Plex connection, scan, or deletion errors will appear here. You can still download the report above to share playback issues or system details.'
              : 'No log entries match your current filters.'}
          </p>
        </div>
      ) : (
        <div className="space-y-3">
          {entries.map((entry) => {
            const isError = entry.level === 'error';
            return (
              <div
                key={entry.id}
                className={`glass-panel rounded-2xl border p-4 space-y-2 ${
                  isError ? 'border-rose-500/25' : 'border-amber-500/25'
                }`}
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                        isError
                          ? 'border-rose-400/35 bg-rose-500/15 text-rose-300'
                          : 'border-amber-400/35 bg-amber-500/15 text-amber-300'
                      }`}
                    >
                      {isError ? (
                        <XCircle className="h-3 w-3" />
                      ) : (
                        <AlertTriangle className="h-3 w-3" />
                      )}
                      {entry.level}
                    </span>
                    <span className="rounded-md border border-slate-700 bg-slate-800 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wider text-slate-300">
                      {SOURCE_LABELS[entry.source] || entry.source}
                    </span>
                    {entry.statusCode && (
                      <span className="rounded bg-slate-800 px-1.5 py-0.5 font-mono text-[10px] font-semibold text-slate-300">
                        HTTP {entry.statusCode}
                      </span>
                    )}
                  </div>
                  <span className="text-[11px] text-slate-400">
                    {formatTimestamp(entry.timestamp)}
                  </span>
                </div>

                <p className="text-sm font-medium text-white leading-relaxed break-words">
                  {entry.message}
                </p>

                {(entry.endpoint || entry.details) && (
                  <div className="rounded-xl border border-slate-800 bg-slate-950/60 px-3 py-2 font-mono text-[11px] text-slate-400 space-y-1 break-all whitespace-pre-wrap">
                    {entry.endpoint && (
                      <div>
                        <span className="text-slate-500">Endpoint: </span>
                        {entry.endpoint}
                      </div>
                    )}
                    {entry.details && (
                      <div>
                        <span className="text-slate-500">Details: </span>
                        {entry.details}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
