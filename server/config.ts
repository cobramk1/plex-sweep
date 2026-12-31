import crypto from 'crypto';
import fs from 'fs';
import path from 'path';
import type {
  AppSettingsPublic,
  AppSettingsUpdate,
  AuditEntry,
  ErrorLogEntry,
  PlaybackCheckStatus,
} from '../shared/types';

export interface AppSettingsStored {
  plexUrl: string;
  plexToken: string;
  serverName: string;
  serverVersion: string;
  machineIdentifier: string;
  enabledLibraryKeys: string[];
  driveLabels: Record<string, string>;
  dryRun: boolean;
  demoMode: boolean;
  clientId: string;
}

function parseDriveLabelsEnv(raw?: string): Record<string, string> {
  const out: Record<string, string> = {};
  if (!raw) return out;
  for (const pair of raw.split(',')) {
    const idx = pair.indexOf('=');
    if (idx === -1) continue;
    const key = pair.slice(0, idx).trim();
    const val = pair.slice(idx + 1).trim();
    if (key && val) out[key] = val;
  }
  return out;
}

function sanitizeDriveLabels(input: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (!input || typeof input !== 'object') return out;
  for (const [key, val] of Object.entries(input as Record<string, unknown>)) {
    const cleanKey = key.trim();
    const cleanVal = typeof val === 'string' ? val.trim() : '';
    if (cleanKey && cleanVal) {
      out[cleanKey] = cleanVal;
    }
  }
  return out;
}

const MAX_AUDIT_ENTRIES = 500;
const MAX_ERROR_LOG_ENTRIES = 500;

export function getConfigDir(): string {
  const configured = process.env.CONFIG_DIR;
  return configured ? path.resolve(configured) : path.resolve(process.cwd(), 'config');
}

function getSettingsPath(): string {
  return path.join(getConfigDir(), 'settings.json');
}

function getAuditPath(): string {
  return path.join(getConfigDir(), 'audit.json');
}

function getErrorLogPath(): string {
  return path.join(getConfigDir(), 'errors.json');
}

function getHealthCheckPath(): string {
  return path.join(getConfigDir(), 'health-check.json');
}

export function sanitizeLogText(input?: string): string | undefined {
  if (!input) return undefined;
  return input
    .replace(/([?&]X-Plex-Token=)[^&\s"']+/gi, '$1[REDACTED]')
    .replace(/(X-Plex-Token["']?\s*[:=]\s*["']?)[^\s"',;]+/gi, '$1[REDACTED]')
    .replace(/(Bearer\s+)[A-Za-z0-9\-._~+/]+=*/gi, '$1[REDACTED]');
}

export function sanitizeWithActiveToken(input?: string): string | undefined {
  const base = sanitizeLogText(input);
  if (!base) return base;
  try {
    const token = loadSettings().plexToken;
    if (token && token.length >= 6) {
      return base.split(token).join('[REDACTED]');
    }
  } catch {
    // Ignore settings read errors during sanitization
  }
  return base;
}

function ensureConfigDir(): void {
  const dir = getConfigDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

function atomicWriteJson(filePath: string, data: unknown, mode = 0o600): void {
  ensureConfigDir();
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), { encoding: 'utf8', mode });
  fs.renameSync(tmpPath, filePath);
  try {
    fs.chmodSync(filePath, mode);
  } catch {
    // Ignore chmod errors on filesystems that don't support POSIX modes
  }
}

export function normalizePlexUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  const withScheme = /^https?:\/\//i.test(trimmed) ? trimmed : `http://${trimmed}`;
  try {
    const parsed = new URL(withScheme);
    const cleanedPath = parsed.pathname
      .replace(/\/(library|web|status|identity|video)(\/.*)?$/i, '')
      .replace(/\/+$/, '');
    return `${parsed.origin}${cleanedPath}`;
  } catch {
    return withScheme;
  }
}

function defaultSettings(): AppSettingsStored {
  const envUrl = process.env.PLEX_URL ? normalizePlexUrl(process.env.PLEX_URL) : '';
  const envToken = process.env.PLEX_TOKEN?.trim() || '';
  const envDemo = /^true|1|yes$/i.test(process.env.DEMO_MODE || '');

  return {
    plexUrl: envUrl,
    plexToken: envToken,
    serverName: envDemo ? 'Demo Media Server' : envUrl ? 'Plex Media Server' : '',
    serverVersion: envDemo ? '1.41.5-demo' : '',
    machineIdentifier: envDemo ? 'demo-plexsweep-server' : '',
    enabledLibraryKeys: [],
    driveLabels: parseDriveLabelsEnv(process.env.DRIVE_LABELS),
    dryRun: false,
    demoMode: envDemo,
    clientId: crypto.randomUUID(),
  };
}

export function loadSettings(): AppSettingsStored {
  const settingsPath = getSettingsPath();
  try {
    if (fs.existsSync(settingsPath)) {
      const raw = fs.readFileSync(settingsPath, 'utf8');
      const parsed = JSON.parse(raw) as Partial<AppSettingsStored>;
      const clientId =
        typeof parsed.clientId === 'string' && parsed.clientId.trim()
          ? parsed.clientId.trim()
          : crypto.randomUUID();
      return {
        plexUrl: typeof parsed.plexUrl === 'string' ? normalizePlexUrl(parsed.plexUrl) : '',
        plexToken: typeof parsed.plexToken === 'string' ? parsed.plexToken.trim() : '',
        serverName: typeof parsed.serverName === 'string' ? parsed.serverName : '',
        serverVersion: typeof parsed.serverVersion === 'string' ? parsed.serverVersion : '',
        machineIdentifier: typeof parsed.machineIdentifier === 'string' ? parsed.machineIdentifier : '',
        enabledLibraryKeys: Array.isArray(parsed.enabledLibraryKeys)
          ? parsed.enabledLibraryKeys.filter((k): k is string => typeof k === 'string')
          : [],
        driveLabels: sanitizeDriveLabels(parsed.driveLabels),
        dryRun: Boolean(parsed.dryRun),
        demoMode: Boolean(parsed.demoMode),
        clientId,
      };
    }
  } catch (err) {
    console.error('[config] Failed to read settings.json, falling back to defaults:', err);
  }

  const defaults = defaultSettings();
  atomicWriteJson(settingsPath, defaults, 0o600);
  return defaults;
}

export function saveSettings(settings: AppSettingsStored): AppSettingsStored {
  atomicWriteJson(getSettingsPath(), settings, 0o600);
  return settings;
}

export function updateSettings(patch: AppSettingsUpdate): AppSettingsStored {
  const current = loadSettings();
  const next: AppSettingsStored = { ...current };

  if (patch.plexUrl !== undefined) {
    next.plexUrl = normalizePlexUrl(patch.plexUrl);
  }
  if (patch.clearToken) {
    next.plexToken = '';
  } else if (patch.plexToken !== undefined && patch.plexToken.trim() !== '') {
    next.plexToken = patch.plexToken.trim();
  }
  if (patch.serverName !== undefined) {
    next.serverName = patch.serverName.trim();
  }
  if (patch.serverVersion !== undefined) {
    next.serverVersion = patch.serverVersion.trim();
  }
  if (patch.machineIdentifier !== undefined) {
    next.machineIdentifier = patch.machineIdentifier.trim();
  }
  if (Array.isArray(patch.enabledLibraryKeys)) {
    next.enabledLibraryKeys = patch.enabledLibraryKeys.filter((k) => typeof k === 'string');
  }
  if (patch.driveLabels && typeof patch.driveLabels === 'object') {
    next.driveLabels = sanitizeDriveLabels(patch.driveLabels);
  }
  if (patch.dryRun !== undefined) {
    next.dryRun = Boolean(patch.dryRun);
  }
  if (patch.demoMode !== undefined) {
    next.demoMode = Boolean(patch.demoMode);
    if (next.demoMode && !next.serverName) {
      next.serverName = 'Demo Media Server';
      next.serverVersion = '1.41.5-demo';
    }
  }

  return saveSettings(next);
}

export function maskToken(token: string): string {
  if (!token) return '';
  if (token.length <= 4) return '••••';
  return `••••${token.slice(-4)}`;
}

export function getPublicSettings(settings: AppSettingsStored = loadSettings()): AppSettingsPublic {
  const hasToken = Boolean(settings.plexToken);
  const configured = settings.demoMode || Boolean(settings.plexUrl && hasToken);

  return {
    configured,
    plexUrl: settings.plexUrl,
    hasToken,
    tokenPreview: maskToken(settings.plexToken),
    serverName: settings.demoMode ? 'Demo Media Server' : settings.serverName,
    serverVersion: settings.demoMode ? '1.41.5-demo' : settings.serverVersion,
    machineIdentifier: settings.demoMode ? 'demo-plexsweep-server' : settings.machineIdentifier,
    enabledLibraryKeys: settings.enabledLibraryKeys,
    driveLabels: settings.driveLabels,
    dryRun: settings.dryRun,
    demoMode: settings.demoMode,
    clientId: settings.clientId,
  };
}

export function loadAuditLog(): AuditEntry[] {
  const auditPath = getAuditPath();
  try {
    if (fs.existsSync(auditPath)) {
      const raw = fs.readFileSync(auditPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as AuditEntry[]) : [];
    }
  } catch (err) {
    console.error('[config] Failed to read audit.json:', err);
  }
  return [];
}

export function appendAuditEntries(newEntries: AuditEntry[]): AuditEntry[] {
  if (newEntries.length === 0) return loadAuditLog();
  const existing = loadAuditLog();
  const combined = [...newEntries, ...existing].slice(0, MAX_AUDIT_ENTRIES);
  atomicWriteJson(getAuditPath(), combined, 0o600);
  return combined;
}

export function clearAuditLog(): void {
  atomicWriteJson(getAuditPath(), [], 0o600);
}

export function loadErrorLog(): ErrorLogEntry[] {
  const errPath = getErrorLogPath();
  try {
    if (fs.existsSync(errPath)) {
      const raw = fs.readFileSync(errPath, 'utf8');
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? (parsed as ErrorLogEntry[]) : [];
    }
  } catch (err) {
    console.error('[config] Failed to read errors.json:', err);
  }
  return [];
}

export function recordErrorLog(
  entry: Omit<ErrorLogEntry, 'id' | 'timestamp'>
): ErrorLogEntry {
  const fullEntry: ErrorLogEntry = {
    id: crypto.randomUUID(),
    timestamp: new Date().toISOString(),
    level: entry.level,
    source: entry.source,
    message: sanitizeLogText(entry.message) || 'Unknown error',
    statusCode: entry.statusCode,
    endpoint: sanitizeLogText(entry.endpoint),
    details: sanitizeLogText(entry.details),
  };
  try {
    const existing = loadErrorLog();
    const combined = [fullEntry, ...existing].slice(0, MAX_ERROR_LOG_ENTRIES);
    atomicWriteJson(getErrorLogPath(), combined, 0o600);
  } catch (err) {
    console.error('[config] Failed to persist errors.json:', err);
  }
  return fullEntry;
}

export function clearErrorLog(): void {
  atomicWriteJson(getErrorLogPath(), [], 0o600);
}

export function loadHealthCheckState(): PlaybackCheckStatus | null {
  const hcPath = getHealthCheckPath();
  try {
    if (fs.existsSync(hcPath)) {
      const raw = fs.readFileSync(hcPath, 'utf8');
      const parsed = JSON.parse(raw) as PlaybackCheckStatus;
      if (parsed && typeof parsed === 'object' && Array.isArray(parsed.issues)) {
        return { ...parsed, running: false };
      }
    }
  } catch (err) {
    console.error('[config] Failed to read health-check.json:', err);
  }
  return null;
}

export function saveHealthCheckState(state: PlaybackCheckStatus): void {
  try {
    atomicWriteJson(getHealthCheckPath(), state, 0o600);
  } catch (err) {
    console.error('[config] Failed to persist health-check.json:', err);
  }
}
