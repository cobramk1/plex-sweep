import { useEffect, useRef, useState } from 'react';
import {
  Check,
  CheckCircle2,
  Copy,
  ExternalLink,
  Eye,
  EyeOff,
  FlaskConical,
  KeyRound,
  Loader2,
  Server,
  Sparkles,
} from 'lucide-react';
import type { AppSettingsPublic, PlexServerResource } from '@shared/types';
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

interface OnboardingProps {
  onConfigured: (settings: AppSettingsPublic) => void;
}

export function Onboarding({ onConfigured }: OnboardingProps) {
  const [plexUrl, setPlexUrl] = useState('');
  const [plexToken, setPlexToken] = useState('');
  const [testing, setTesting] = useState(false);
  const [savingDemo, setSavingDemo] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [oauthPinId, setOauthPinId] = useState<number | null>(null);
  const [oauthAuthUrl, setOauthAuthUrl] = useState('');
  const [oauthToken, setOauthToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [copiedToken, setCopiedToken] = useState(false);
  const [oauthServers, setOauthServers] = useState<PlexServerResource[]>([]);
  const [oauthPolling, setOauthPolling] = useState(false);
  const pollRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (pollRef.current) window.clearInterval(pollRef.current);
    };
  }, []);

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
    setError(null);
    try {
      const pin = await api.createOAuthPin();
      setOauthPinId(pin.id);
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
            if (check.servers.length === 0) {
              setError('Signed in with Plex and pulled your X-Plex-Token, but no owned servers were returned. Enter your server URL manually below.');
            }
          }
        } catch {
          // Keep polling quietly while user finishes login
        }
      }, 2500);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to start Plex sign-in.');
      setOauthPolling(false);
    }
  };

  const handleSelectServer = async (server: PlexServerResource, uri: string) => {
    setTesting(true);
    setError(null);
    try {
      const token = server.accessToken || oauthToken || plexToken || undefined;
      setPlexUrl(uri);
      if (token) setPlexToken(token);
      const test = await api.testPlex(uri, token);
      if (!test.ok) {
        setError(test.error || 'Could not reach that server connection URL.');
        return;
      }
      const updated = await api.updateSettings({
        plexUrl: uri,
        plexToken: token,
        serverName: test.serverName,
        serverVersion: test.version,
        machineIdentifier: test.machineIdentifier,
        demoMode: false,
      });
      onConfigured(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to selected server.');
    } finally {
      setTesting(false);
    }
  };

  const handleManualConnect = async (e: React.FormEvent) => {
    e.preventDefault();
    setTesting(true);
    setError(null);
    try {
      const test = await api.testPlex(plexUrl, plexToken);
      if (!test.ok) {
        setError(test.error || 'Connection test failed.');
        return;
      }
      const updated = await api.updateSettings({
        plexUrl,
        plexToken,
        serverName: test.serverName,
        serverVersion: test.version,
        machineIdentifier: test.machineIdentifier,
        demoMode: false,
      });
      onConfigured(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to connect to Plex.');
    } finally {
      setTesting(false);
    }
  };

  const handleDemoMode = async () => {
    setSavingDemo(true);
    setError(null);
    try {
      const updated = await api.updateSettings({ demoMode: true });
      onConfigured(updated);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not enable Demo Mode.');
    } finally {
      setSavingDemo(false);
    }
  };

  return (
    <div className="min-h-screen flex items-center justify-center p-4 sm:p-8">
      <div className="w-full max-w-4xl space-y-8">
        <div className="text-center space-y-3">
          <div className="mx-auto flex h-16 w-16 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-purple-600 shadow-2xl shadow-indigo-500/30">
            <Sparkles className="h-8 w-8 text-white" />
          </div>
          <h1 className="text-3xl sm:text-4xl font-extrabold tracking-tight text-white">
            Welcome to Plex<span className="text-indigo-400">Sweep</span>
          </h1>
          <p className="mx-auto max-w-xl text-sm sm:text-base text-slate-400">
            A Seerr-style dashboard to spot duplicate movies, TV shows, and episodes across your Plex libraries — and safely bulk-delete them with one click.
          </p>
        </div>

        {error && (
          <div className="rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm text-rose-200">
            {error}
          </div>
        )}

        <div className="grid gap-5 md:grid-cols-3">
          {/* Option 1: Plex OAuth */}
          <div className="glass-panel flex flex-col rounded-2xl p-6 space-y-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-amber-500/15 text-amber-300 border border-amber-400/25">
              <KeyRound className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Sign in with Plex</h2>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Authenticate via Plex OAuth and automatically pick your Plex Media Server.
              </p>
            </div>
            <div className="flex-1 space-y-2">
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
              {oauthServers.map((server) => (
                <div
                  key={server.clientIdentifier}
                  className="rounded-xl border border-slate-700/70 bg-slate-900/70 p-2.5 space-y-1.5"
                >
                  <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-300">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    {server.name}
                  </div>
                  <div className="max-h-40 overflow-y-auto space-y-1.5 pr-1">
                    {server.connections.map((conn) => (
                      <button
                        key={conn.uri}
                        disabled={testing}
                        onClick={() => handleSelectServer(server, conn.uri)}
                        className="block w-full truncate rounded-lg border border-slate-700 bg-slate-800 px-2.5 py-1.5 text-left text-[11px] font-mono text-slate-200 hover:border-indigo-500 hover:bg-slate-700"
                      >
                        {conn.uri} {conn.local ? '(local)' : conn.relay ? '(relay)' : ''}
                      </button>
                    ))}
                  </div>
                </div>
              ))}
            </div>
            <button
              onClick={handleStartOAuth}
              disabled={oauthPolling}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-amber-500 px-4 py-2.5 text-sm font-bold text-slate-950 transition hover:bg-amber-400 disabled:opacity-60"
            >
              {oauthPolling ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Waiting for Plex (#{oauthPinId})...
                </>
              ) : (
                <>
                  <ExternalLink className="h-4 w-4" />
                  Sign in with Plex
                </>
              )}
            </button>
          </div>

          {/* Option 2: Manual URL + Token */}
          <form onSubmit={handleManualConnect} className="glass-panel flex flex-col rounded-2xl p-6 space-y-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-300 border border-indigo-400/25">
              <Server className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Connect Manually</h2>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Enter your Plex server URL and <code className="text-indigo-300">X-Plex-Token</code>.
              </p>
            </div>
            <div className="flex-1 space-y-3">
              <div>
                <label className="mb-1 block text-xs font-medium text-slate-300">Server URL</label>
                <input
                  type="text"
                  value={plexUrl}
                  onChange={(e) => setPlexUrl(e.target.value)}
                  placeholder="http://192.168.1.10:32400"
                  required
                  className="w-full rounded-xl border border-slate-700 bg-slate-900/90 px-3 py-2 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                />
                <p className="mt-1 text-[11px] text-slate-400">
                  In Docker, use your server&apos;s LAN IP (not localhost).
                </p>
              </div>
              <div>
                <label className="mb-1 flex items-center justify-between text-xs font-medium text-slate-300">
                  <span>X-Plex-Token</span>
                  {oauthToken && (
                    <span className="rounded-full border border-emerald-400/30 bg-emerald-500/15 px-2 py-0.5 text-[10px] font-semibold text-emerald-300">
                      Pulled from Plex
                    </span>
                  )}
                </label>
                <div className="relative">
                  <input
                    type={showToken ? 'text' : 'password'}
                    value={plexToken}
                    onChange={(e) => setPlexToken(e.target.value)}
                    placeholder="Paste your token"
                    required
                    className="w-full rounded-xl border border-slate-700 bg-slate-900/90 py-2 pl-3 pr-16 text-sm text-white placeholder-slate-500 focus:border-indigo-500 focus:outline-none"
                  />
                  {plexToken && (
                    <div className="absolute right-1.5 top-1/2 flex -translate-y-1/2 items-center gap-1">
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
            <button
              type="submit"
              disabled={testing}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-indigo-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-indigo-500 disabled:opacity-60"
            >
              {testing ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Testing...
                </>
              ) : (
                'Test & Connect'
              )}
            </button>
          </form>

          {/* Option 3: Demo Mode */}
          <div className="glass-panel flex flex-col rounded-2xl p-6 space-y-4">
            <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-300 border border-emerald-400/25">
              <FlaskConical className="h-5 w-5" />
            </div>
            <div>
              <h2 className="text-lg font-bold text-white">Try Demo Mode</h2>
              <p className="mt-1 text-xs text-slate-400 leading-relaxed">
                Explore PlexSweep instantly with a realistic sample library containing duplicate 4K/1080p movies, split entries, and TV episodes.
              </p>
            </div>
            <div className="flex-1 rounded-xl border border-slate-800 bg-slate-900/60 p-3 text-xs text-slate-400 space-y-1">
              <div>• 13 sample movies (multi-version &amp; split)</div>
              <div>• 7 TV shows with duplicate episodes</div>
              <div>• Full bulk-delete &amp; activity log preview</div>
            </div>
            <button
              onClick={handleDemoMode}
              disabled={savingDemo}
              className="inline-flex w-full items-center justify-center gap-2 rounded-xl bg-emerald-600 px-4 py-2.5 text-sm font-bold text-white transition hover:bg-emerald-500 disabled:opacity-60"
            >
              {savingDemo ? (
                <>
                  <Loader2 className="h-4 w-4 animate-spin" />
                  Starting Demo...
                </>
              ) : (
                'Launch Demo Library'
              )}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
