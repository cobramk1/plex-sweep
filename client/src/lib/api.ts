import type {
  AppSettingsPublic,
  AppSettingsUpdate,
  AuditEntry,
  DashboardStats,
  DeleteResponse,
  DeleteTarget,
  DuplicatesResponse,
  ErrorLogsResponse,
  LibraryItemsResponse,
  LibraryScanProgress,
  MediaItemDetail,
  PlaybackCheckStatus,
  PlaybackIssue,
  PlexServerResource,
  PlexTestResult,
} from '@shared/types';

async function requestJson<T>(url: string, options?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    ...options,
    headers: {
      'Content-Type': 'application/json',
      ...(options?.headers || {}),
    },
  });

  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const api = {
  getSettings: () => requestJson<AppSettingsPublic>('/api/settings'),
  updateSettings: (patch: AppSettingsUpdate) =>
    requestJson<AppSettingsPublic>('/api/settings', {
      method: 'PUT',
      body: JSON.stringify(patch),
    }),
  testPlex: (plexUrl: string, plexToken?: string) =>
    fetch('/api/plex/test', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ plexUrl, plexToken }),
    }).then((r) => r.json() as Promise<PlexTestResult>),
  createOAuthPin: () =>
    requestJson<{ id: number; code: string; authUrl: string }>('/api/plex/auth/pin', {
      method: 'POST',
    }),
  checkOAuthPin: (pinId: number) =>
    requestJson<{
      authenticated: boolean;
      authToken?: string;
      servers: PlexServerResource[];
      settings: AppSettingsPublic;
    }>(`/api/plex/auth/pin/${pinId}`),
  getDashboard: () => requestJson<DashboardStats>('/api/dashboard'),
  getLibraryItems: (params: {
    type: 'movie' | 'show';
    search?: string;
    libraryKey?: string;
    driveRoot?: string;
    resolution?: string;
    watched?: string;
    duplicatesOnly?: boolean;
    genre?: string;
    sort?: string;
    order?: 'asc' | 'desc';
    page?: number;
    limit?: number;
  }) => {
    const qs = new URLSearchParams();
    qs.set('type', params.type);
    if (params.search) qs.set('search', params.search);
    if (params.libraryKey && params.libraryKey !== 'all') qs.set('libraryKey', params.libraryKey);
    if (params.driveRoot && params.driveRoot !== 'all') qs.set('driveRoot', params.driveRoot);
    if (params.resolution && params.resolution !== 'all') qs.set('resolution', params.resolution);
    if (params.watched && params.watched !== 'all') qs.set('watched', params.watched);
    if (params.duplicatesOnly) qs.set('duplicatesOnly', 'true');
    if (params.genre && params.genre !== 'all') qs.set('genre', params.genre);
    if (params.sort) qs.set('sort', params.sort);
    if (params.order) qs.set('order', params.order);
    if (params.page) qs.set('page', String(params.page));
    if (params.limit) qs.set('limit', String(params.limit));
    return requestJson<LibraryItemsResponse>(`/api/library/items?${qs.toString()}`);
  },
  getItemDetail: (ratingKey: string) =>
    requestJson<MediaItemDetail>(`/api/library/items/${encodeURIComponent(ratingKey)}`),
  getScanProgress: () => requestJson<LibraryScanProgress>('/api/library/progress'),
  refreshLibrary: () =>
    requestJson<{
      ok: boolean;
      scannedAt: string;
      movies: number;
      shows: number;
      duplicateGroups: number;
    }>('/api/library/refresh', { method: 'POST' }),
  getDuplicates: (params?: { type?: string; libraryKey?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.type && params.type !== 'all') qs.set('type', params.type);
    if (params?.libraryKey && params.libraryKey !== 'all') qs.set('libraryKey', params.libraryKey);
    if (params?.search) qs.set('search', params.search);
    const query = qs.toString();
    return requestJson<DuplicatesResponse>(`/api/duplicates${query ? `?${query}` : ''}`);
  },
  deleteTargets: (targets: DeleteTarget[], dryRun?: boolean) =>
    requestJson<DeleteResponse>('/api/delete', {
      method: 'POST',
      body: JSON.stringify({ targets, dryRun }),
    }),
  getAudit: () =>
    requestJson<{ entries: AuditEntry[]; totalReclaimedBytes: number }>('/api/audit'),
  clearAudit: () => requestJson<{ ok: boolean }>('/api/audit', { method: 'DELETE' }),
  getLogs: (params?: { level?: string; source?: string; search?: string }) => {
    const qs = new URLSearchParams();
    if (params?.level && params.level !== 'all') qs.set('level', params.level);
    if (params?.source && params.source !== 'all') qs.set('source', params.source);
    if (params?.search) qs.set('search', params.search);
    const query = qs.toString();
    return requestJson<ErrorLogsResponse>(`/api/logs${query ? `?${query}` : ''}`);
  },
  clearLogs: () => requestJson<{ ok: boolean }>('/api/logs', { method: 'DELETE' }),
  getLogsExportText: async () => {
    const res = await fetch('/api/logs/export?format=txt&inline=1');
    if (!res.ok) throw new Error(`Failed to export error report (${res.status})`);
    return res.text();
  },
  getHealthCheck: () => requestJson<PlaybackCheckStatus>('/api/health-check'),
  startHealthCheck: (params: {
    scope?: 'all' | 'movie' | 'episode';
    libraryKey?: string;
    includeDecision?: boolean;
  }) =>
    requestJson<PlaybackCheckStatus>('/api/health-check/start', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  cancelHealthCheck: () =>
    requestJson<PlaybackCheckStatus>('/api/health-check/cancel', { method: 'POST' }),
  checkItemPlayback: (ratingKey: string, mediaId?: string) =>
    requestJson<{ ok: boolean; issues: PlaybackIssue[]; checkedAt: string }>(
      '/api/health-check/item',
      {
        method: 'POST',
        body: JSON.stringify({ ratingKey, mediaId }),
      }
    ),
  dismissHealthCheckIssue: (params: {
    kind?: 'item' | 'media';
    ratingKey: string;
    mediaId?: string;
  }) =>
    requestJson<PlaybackCheckStatus>('/api/health-check/dismiss', {
      method: 'POST',
      body: JSON.stringify(params),
    }),
  restoreDismissedHealthCheckIssues: () =>
    requestJson<PlaybackCheckStatus>('/api/health-check/dismiss', { method: 'DELETE' }),
  resetDemo: () => requestJson<{ ok: boolean }>('/api/demo/reset', { method: 'POST' }),
};
