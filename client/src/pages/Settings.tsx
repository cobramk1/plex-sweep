import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  Info,
  KeyRound,
  Loader2,
  RotateCcw,
  Save,
  Server,
  ShieldAlert,
} from 'lucide-react';
import type { AppSettingsPublic, LibrarySection, PlexServerResource } from '@shared/types';
import { api } from '../lib/api';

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

interface SettingsProps {
  settings: AppSettingsPublic;
  libraries: LibrarySection[];
  onSettingsUpdated: (next: AppSettingsPublic) => void;
  onResetDemo: () => void;
}

export function Settings({ settings, libraries, onSettingsUpdated, onResetDemo }: SettingsProps) {
  const [plexUrl, setPlexUrl] = useState(settings.plexUrl || '');
  const [plexToken, setPlexToken] = useState('');
  const [dryRun, setDryRun] = useState(settings.dryRun);
  const [demoMode, setDemoMode] = useState(settings.demoMode);
  const [enabledKeys, setEnabledKeys] = useState<string[]>(settings.enabledLibraryKeys);

  const [testing, setTesting] = useState(false);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [discoveredLibs, setDiscoveredLibs] = useState<LibrarySection[]>(libraries);

  const [oauthPolling, setOauthPolling] = useState(false);
  const [oauthAuthUrl, setOauthAuthUrl] = useState('');
  const [oauthToken, setOauthToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [oauthServers, setOauthServers] = useState<PlexServerResource[]>([]);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    setPlexUrl(settings.plexUrl || '');
    setDryRun(settings.dryRun);
    setDemoMode(settings.demoMode);
    setEnabledKeys(settings.enabledLibraryKeys);
  }, [settings]);

  useEffect(() => {
    setDiscoveredLibs(libraries);
  }, [libraries]);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

  const handleTest = async () => {
    setTesting(true);
    setMessage(null);
    try {
      const result = await api.testPlex(plexUrl, plexToken || undefined);
      if (!result.ok) {
        setMessage({ type: 'err', text: result.error || 'Connection failed.' });
        return;
      }
      setDiscoveredLibs(result.libraries);
      if (result.allowMediaDeletion === false) {
        setMessage({
          type: 'err',
          text: `Connected to "${result.serverName}" (v${result.version}) with ${result.libraries.length} libraries, but "Allow media deletion" is currently DISABLED in Plex. Enable it under Plex Web → Settings → Library before deleting items.`,
        });
      } else {
        setMessage({
          type: 'ok',
          text: `Connected to "${result.serverName}" (v${result.version}) — found ${result.libraries.length} movie/TV libraries.`,
        });
      }
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Unable to reach Plex server.',
      });
    } finally {
      setTesting(false);
    }
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setMessage(null);
    try {
      const updated = await api.updateSettings({
        plexUrl,
        plexToken: plexToken.trim() || undefined,
        dryRun,
        demoMode,
        enabledLibraryKeys: enabledKeys,
      });
      setPlexToken('');
      onSettingsUpdated(updated);
      setMessage({ type: 'ok', text: 'Settings saved successfully.' });
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Failed to save settings.',
      });
    } finally {
      setSaving(false);
    }
  };

  const handleCopyToken = async () => {
    if (!plexToken) return;
    let ok = false;
    if (navigator.clipboard?.writeText) {
      try {
        await navigator.clipboard.writeText(plexToken);
        ok = true;
      } catch {
        ok = copyTextFallback(plexToken);
      }
    } else {
      ok = copyTextFallback(plexToken);
    }
    if (ok) {
      setCopiedToken(true);
      window.setTimeout(() => setCopiedToken(false), 1800);
    }
  };

  const handleStartOAuth = async () => {
    setMessage(null);
    try {
      const pin = await api.createOAuthPin();
      setOauthAuthUrl(pin.authUrl);
      setOauthPolling(true);
      window.open(pin.authUrl, '_blank', 'noopener,noreferrer,width=600,height=720');
      if (pollRef.current) window.clearInterval(pollRef.current);
      pollRef.current = window.setInterval(async () => {
        try {
          const check = await api.checkOAuthPin(pin.id);
          if (check.authenticated) {
            if (pollRef.current) window.clearInterval(pollRef.current);
            setOauthPolling(false);
            setOauthServers(check.servers);
            const pulledToken =
              check.servers.find((s) => s.owned && s.accessToken)?.accessToken ||
              check.servers[0]?.accessToken ||
              check.authToken ||
              '';
            if (pulledToken) {
              setOauthToken(pulledToken);
              setPlexToken(pulledToken);
            }
            if (!plexUrl && check.servers[0]?.connections[0]?.uri) {
              setPlexUrl(check.servers[0].connections[0].uri);
            }
            setMessage({
              type: 'ok',
              text: 'Signed in with Plex and pulled your X-Plex-Token! Pick a server connection below or click Test Connection / Save Settings.',
            });
          }
        } catch {
          // keep polling
        }
      }, 2500);
    } catch (err) {
      setMessage({
        type: 'err',
        text: err instanceof Error ? err.message : 'Could not start Plex OAuth flow.',
      });
      setOauthPolling(false);
    }
  };

  const toggleLibraryKey = (key: string) => {
    setEnabledKeys((prev) =>
      prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]
    );
  };

  return (
    <form onSubmit={handleSave} className="max-w-3xl space-y-6">
      <div>
        <h1 className="text-2xl sm:text-3xl font-extrabold tracking-tight text-white">
          Settings
        </h1>
        <p className="mt-1 text-sm text-slate-400">
          Configure your Plex Media Server connection, safety defaults, and visible libraries.
        </p>
      </div>

      {message && (
        <div
          className={`rounded-xl border px-4 py-3 text-sm ${
            message.type === 'ok'
              ? 'border-emerald-500/40 bg-emerald-500/15 text-emerald-200'
              : 'border-rose-500/40 bg-rose-500/15 text-rose-200'
          }`}
        >
          {message.text}
        </div>
      )}

      {/* Plex Connection */}
      <div className="glass-panel rounded-2xl p-6 space-y-5">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2.5">
            <Server className="h-5 w-5 text-indigo-400" />
            <h2 className="text-lg font-bold text-white">Plex Server Connection</h2>
          </div>
          <button
            type="button"
            onClick={handleStartOAuth}
            disabled={oauthPolling}
            className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2 text-xs font-bold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60"
          >
            {oauthPolling ? (
              <Loader2 className="h-3.5 w-3.5 animate-spin" />
            ) : (
              <ExternalLink className="h-3.5 w-3.5" />
            )}
            {oauthPolling ? 'Waiting for Plex...' : 'Sign in with Plex'}
          </button>
        </div>

        {oauthPolling && oauthAuthUrl && (
          <a
            href={oauthAuthUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex items-center gap-1.5 text-xs font-semibold text-amber-300 underline decoration-amber-400/50 underline-offset-2 hover:text-amber-200"
          >
            <ExternalLink className="h-3.5 w-3.5" />
            Open Plex sign-in page
          </a>
        )}

        {oauthServers.length > 0 && (
          <div className="rounded-xl border border-slate-700 bg-slate-900/70 p-3 space-y-2">
            <div className="text-xs font-semibold text-emerald-300 flex items-center gap-1.5">
              <CheckCircle2 className="h-3.5 w-3.5" />
              Discovered Plex Servers
            </div>
            {oauthServers.map((s) => (
              <div key={s.clientIdentifier} className="space-y-1">
                <div className="text-xs font-bold text-white">{s.name}</div>
                <div className="flex flex-wrap gap-1.5">
                  {s.connections.map((c) => (
                    <button
                      type="button"
                      key={c.uri}
                      onClick={() => {
                        setPlexUrl(c.uri);
                        const tok = s.accessToken || oauthToken;
                        if (tok) setPlexToken(tok);
                      }}
                      className="rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 font-mono text-[11px] text-slate-200 hover:border-indigo-500"
                    >
                      {c.uri}
                    </button>
                  ))}
                </div>
              </div>
            ))}
          </div>
        )}

        <div className="grid gap-4 sm:grid-cols-2">
          <div className="sm:col-span-2">
            <label className="mb-1.5 block text-xs font-semibold text-slate-300">
              Plex Server URL
            </label>
            <input
              type="text"
              value={plexUrl}
              onChange={(e) => setPlexUrl(e.target.value)}
              placeholder="http://192.168.1.10:32400"
              className="w-full rounded-xl border border-slate-700 bg-slate-900/90 px-3.5 py-2.5 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
            />
            <p className="mt-1 text-[11px] text-slate-400">
              In Docker, use your server&apos;s LAN IP rather than localhost.
            </p>
          </div>

          <div className="sm:col-span-2">
            <label className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs font-semibold text-slate-300">
              <span className="inline-flex items-center gap-1.5">
                <KeyRound className="h-3.5 w-3.5 text-slate-400" />
                X-Plex-Token
              </span>
              <span className="inline-flex items-center gap-2">
                {oauthToken && (
                  <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                    Pulled from Plex
                  </span>
                )}
                {settings.hasToken && (
                  <span className="font-mono text-[11px] text-emerald-300">
                    Saved ({settings.tokenPreview})
                  </span>
                )}
              </span>
            </label>
            <div className="relative">
              <input
                type={showToken ? 'text' : 'password'}
                value={plexToken}
                onChange={(e) => setPlexToken(e.target.value)}
                placeholder={settings.hasToken ? 'Leave blank to keep existing token' : 'Paste your Plex token'}
                className="w-full rounded-xl border border-slate-700 bg-slate-900/90 py-2.5 pl-3.5 pr-16 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
              />
              {plexToken && (
                <div className="absolute right-2 top-1/2 flex -translate-y-1/2 items-center gap-1">
                  <button
                    type="button"
                    onClick={() => setShowToken((v) => !v)}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title={showToken ? 'Hide token' : 'Show token'}
                    aria-label={showToken ? 'Hide token' : 'Show token'}
                  >
                    {showToken ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                  </button>
                  <button
                    type="button"
                    onClick={handleCopyToken}
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-800 hover:text-white"
                    title="Copy X-Plex-Token"
                    aria-label="Copy X-Plex-Token"
                  >
                    {copiedToken ? (
                      <Check className="h-3.5 w-3.5 text-emerald-400" />
                    ) : (
                      <Copy className="h-3.5 w-3.5" />
                    )}
                  </button>
                </div>
              )}
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <button
            type="button"
            onClick={handleTest}
            disabled={testing || !plexUrl}
            className="inline-flex items-center gap-2 rounded-xl border border-slate-700 bg-slate-800 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-700 disabled:opacity-50"
          >
            {testing && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            Test Connection
          </button>
          <span className="text-xs text-slate-400">
            Tokens are stored server-side in <code className="text-slate-300">/app/config/settings.json</code> and never exposed to the browser.
          </span>
        </div>

        <div className="flex items-start gap-2.5 rounded-xl border border-indigo-400/25 bg-indigo-500/10 p-3.5 text-xs text-indigo-200">
          <Info className="h-4 w-4 shrink-0 text-indigo-300 mt-0.5" />
          <div>
            <strong>Required for deleting files:</strong> In Plex Web, go to{' '}
            <em>Settings → Library</em> and enable{' '}
            <strong>&ldquo;Allow media deletion&rdquo;</strong>. Otherwise Plex will return a{' '}
            <code>400 Bad Request</code> (or <code>403</code>) error when deleting items.
          </div>
        </div>
      </div>

      {/* Libraries Filter */}
      {discoveredLibs.length > 0 && (
        <div className="glass-panel rounded-2xl p-6 space-y-3">
          <h2 className="text-lg font-bold text-white">Included Libraries</h2>
          <p className="text-xs text-slate-400">
            Leave all unchecked to include every Movie and TV Show library.
          </p>
          <div className="grid gap-2.5 sm:grid-cols-2">
            {discoveredLibs.map((lib) => {
              const checked = enabledKeys.includes(lib.key);
              return (
                <label
                  key={lib.key}
                  className={`flex cursor-pointer items-center justify-between rounded-xl border p-3 transition ${
                    checked
                      ? 'border-indigo-500/50 bg-indigo-500/10'
                      : 'border-slate-800 bg-slate-900/60 hover:border-slate-700'
                  }`}
                >
                  <div className="flex items-center gap-2.5">
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleLibraryKey(lib.key)}
                      className="h-4 w-4 rounded accent-indigo-500"
                    />
                    <span className="text-sm font-semibold text-white">{lib.title}</span>
                  </div>
                  <span className="text-[11px] uppercase text-slate-400">{lib.type}</span>
                </label>
              );
            })}
          </div>
        </div>
      )}

      {/* Safety & Demo */}
      <div className="glass-panel rounded-2xl p-6 space-y-4">
        <h2 className="text-lg font-bold text-white">Safety &amp; Sandbox</h2>

        <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <div className="flex items-start gap-3">
            <ShieldAlert className="h-5 w-5 shrink-0 text-amber-400 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-white">Dry Run Mode</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Simulate deletions without removing any files from Plex. Great for double-checking rules first.
              </div>
            </div>
          </div>
          <input
            type="checkbox"
            checked={dryRun}
            onChange={(e) => setDryRun(e.target.checked)}
            className="mt-1 h-4 w-4 rounded accent-amber-500"
          />
        </label>

        <div className="flex flex-wrap items-start justify-between gap-4 rounded-xl border border-slate-800 bg-slate-900/60 p-4">
          <label className="flex cursor-pointer items-start gap-3 flex-1">
            <FlaskConical className="h-5 w-5 shrink-0 text-emerald-400 mt-0.5" />
            <div>
              <div className="text-sm font-semibold text-white">Demo Mode</div>
              <div className="text-xs text-slate-400 mt-0.5">
                Use a built-in sample library with duplicate movies, split shows, and duplicate episodes.
              </div>
            </div>
          </label>
          <div className="flex items-center gap-3">
            {settings.demoMode && (
              <button
                type="button"
                onClick={onResetDemo}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1 text-xs font-semibold text-slate-200 hover:bg-slate-700"
              >
                <RotateCcw className="h-3 w-3" />
                Reset Data
              </button>
            )}
            <input
              type="checkbox"
              checked={demoMode}
              onChange={(e) => setDemoMode(e.target.checked)}
              className="h-4 w-4 rounded accent-emerald-500"
            />
          </div>
        </div>
      </div>

      <div className="flex justify-end">
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-6 py-2.5 text-sm font-bold text-white shadow-lg shadow-indigo-600/25 transition hover:bg-indigo-500 disabled:opacity-60"
        >
          {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
          Save Settings
        </button>
      </div>
    </form>
  );
}
