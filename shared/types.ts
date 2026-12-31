export type MediaType = 'movie' | 'show' | 'episode';

export type DuplicateKeepRule =
  | 'keep_best_quality'
  | 'keep_largest'
  | 'keep_smallest'
  | 'keep_newest';

export interface MediaPart {
  id: string;
  key?: string;
  file: string;
  size: number;
  container?: string;
  exists?: boolean;
  accessible?: boolean;
  duration?: number;
}

export interface MediaVersion {
  id: string;
  ratingKey: string;
  videoResolution: string;
  width?: number;
  height?: number;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  bitrate?: number;
  container?: string;
  duration?: number;
  size: number;
  filePath: string;
  parts: MediaPart[];
  addedAt?: number;
  libraryKey: string;
  libraryTitle: string;
  itemTitle: string;
  qualityScore: number;
}

export type LibraryScanStage =
  | 'idle'
  | 'connecting'
  | 'scanning_library'
  | 'analyzing'
  | 'complete'
  | 'error';

export interface LibraryScanProgress {
  scanning: boolean;
  stage: LibraryScanStage;
  percent: number;
  message: string;
  currentLibrary?: string;
  libraryIndex: number;
  totalLibraries: number;
  fetchedItems: number;
  totalItems?: number;
  startedAt?: string;
  updatedAt: string;
  error?: string;
}

export interface LibrarySection {
  key: string;
  title: string;
  type: 'movie' | 'show';
  itemCount: number;
  totalSize: number;
}

export interface MediaItem {
  ratingKey: string;
  type: 'movie' | 'show';
  title: string;
  originalTitle?: string;
  year?: number;
  thumb?: string;
  art?: string;
  summary?: string;
  rating?: number;
  duration?: number;
  addedAt?: number;
  lastViewedAt?: number;
  viewCount: number;
  viewedLeafCount?: number;
  leafCount?: number;
  childCount?: number;
  genres: string[];
  guids: string[];
  libraryKey: string;
  libraryTitle: string;
  totalSize: number;
  highestResolution: string;
  mediaCount: number;
  hasDuplicates: boolean;
  duplicateEpisodeCount?: number;
  media: MediaVersion[];
}

export interface EpisodeItem {
  ratingKey: string;
  showRatingKey: string;
  showTitle: string;
  showYear?: number;
  showThumb?: string;
  seasonRatingKey?: string;
  seasonNumber: number;
  episodeNumber: number;
  title: string;
  summary?: string;
  thumb?: string;
  duration?: number;
  addedAt?: number;
  viewCount: number;
  libraryKey: string;
  libraryTitle: string;
  totalSize: number;
  highestResolution: string;
  hasDuplicates: boolean;
  guids: string[];
  media: MediaVersion[];
}

export interface SeasonGroup {
  seasonNumber: number;
  title: string;
  episodeCount: number;
  totalSize: number;
  duplicateCount: number;
  episodes: EpisodeItem[];
}

export interface MediaItemDetail extends MediaItem {
  seasons?: SeasonGroup[];
  duplicateGroups?: DuplicateGroup[];
}

export interface DuplicateEntry {
  id: string;
  kind: 'media' | 'item';
  ratingKey: string;
  mediaId?: string;
  mediaType: MediaType;
  title: string;
  subtitle?: string;
  year?: number;
  thumb?: string;
  libraryKey: string;
  libraryTitle: string;
  filePath: string;
  size: number;
  videoResolution: string;
  videoCodec?: string;
  audioCodec?: string;
  audioChannels?: number;
  bitrate?: number;
  container?: string;
  addedAt?: number;
  qualityScore: number;
  isRecommendedKeep: boolean;
}

export interface DuplicateGroup {
  groupId: string;
  kind: 'multi-version' | 'split-item';
  mediaType: MediaType;
  title: string;
  showTitle?: string;
  seasonNumber?: number;
  episodeNumber?: number;
  year?: number;
  thumb?: string;
  reason: string;
  entries: DuplicateEntry[];
  totalSize: number;
  reclaimableSize: number;
}

export interface DeleteTarget {
  kind: 'media' | 'item';
  ratingKey: string;
  mediaId?: string;
  mediaType: MediaType;
  title: string;
  subtitle?: string;
  libraryTitle: string;
  filePath?: string;
  size: number;
  thumb?: string;
  groupId?: string;
}

export interface DeleteResultItem {
  target: DeleteTarget;
  success: boolean;
  dryRun: boolean;
  freedBytes: number;
  error?: string;
}

export interface DeleteResponse {
  dryRun: boolean;
  requested: number;
  succeeded: number;
  failed: number;
  freedBytes: number;
  results: DeleteResultItem[];
}

export interface AuditEntry {
  id: string;
  timestamp: string;
  dryRun: boolean;
  kind: 'media' | 'item';
  mediaType: MediaType;
  ratingKey: string;
  mediaId?: string;
  title: string;
  subtitle?: string;
  libraryTitle: string;
  filePath?: string;
  size: number;
  status: 'success' | 'error';
  error?: string;
}

export interface AppSettingsPublic {
  configured: boolean;
  plexUrl: string;
  hasToken: boolean;
  tokenPreview: string;
  serverName: string;
  serverVersion: string;
  machineIdentifier: string;
  enabledLibraryKeys: string[];
  driveLabels: Record<string, string>;
  dryRun: boolean;
  demoMode: boolean;
  clientId: string;
}

export interface AppSettingsUpdate {
  plexUrl?: string;
  plexToken?: string;
  clearToken?: boolean;
  serverName?: string;
  serverVersion?: string;
  machineIdentifier?: string;
  enabledLibraryKeys?: string[];
  driveLabels?: Record<string, string>;
  dryRun?: boolean;
  demoMode?: boolean;
}

export interface PlexConnectionCandidate {
  uri: string;
  local: boolean;
  relay: boolean;
  protocol: string;
}

export interface PlexServerResource {
  name: string;
  clientIdentifier: string;
  productVersion: string;
  owned: boolean;
  accessToken?: string;
  connections: PlexConnectionCandidate[];
}

export interface PlexTestResult {
  ok: boolean;
  serverName: string;
  version: string;
  machineIdentifier: string;
  libraries: LibrarySection[];
  allowMediaDeletion?: boolean | null;
  error?: string;
  diagnostics?: string;
}

export interface DriveStorageBreakdown {
  driveRoot: string;
  label: string;
  customLabel?: string;
  plexBytes: number;
  movieBytes: number;
  showBytes: number;
  reclaimableBytes: number;
  fileCount: number;
  movieFileCount: number;
  episodeFileCount: number;
  duplicateFileCount: number;
  libraries: string[];
  diskTotalBytes?: number;
  diskUsedBytes?: number;
  diskFreeBytes?: number;
  diskStatsSource?: 'host' | 'demo';
}

export type ErrorLogLevel = 'error' | 'warn';
export type ErrorLogSource = 'plex' | 'delete' | 'scan' | 'auth' | 'image' | 'api' | 'system';

export interface ErrorLogEntry {
  id: string;
  timestamp: string;
  level: ErrorLogLevel;
  source: ErrorLogSource;
  message: string;
  statusCode?: number;
  endpoint?: string;
  details?: string;
}

export interface ErrorLogsResponse {
  entries: ErrorLogEntry[];
  total: number;
  errorCount: number;
  warnCount: number;
}

export type PlaybackIssueSeverity = 'unplayable' | 'warning';

export type PlaybackIssueCode =
  | 'missing_file'
  | 'inaccessible'
  | 'empty_file'
  | 'corrupt_header'
  | 'invalid_container'
  | 'stream_error'
  | 'transcode_rejected'
  | 'unanalyzed'
  | 'unsupported_format'
  | 'no_media'
  | 'runtime_mismatch';

export interface PlaybackIssue {
  id: string;
  kind: 'item' | 'media';
  ratingKey: string;
  mediaId?: string;
  mediaType: 'movie' | 'episode';
  title: string;
  subtitle?: string;
  year?: number;
  thumb?: string;
  libraryKey: string;
  libraryTitle: string;
  filePath: string;
  size: number;
  videoResolution: string;
  videoCodec?: string;
  container?: string;
  fileDurationMs?: number;
  expectedDurationMs?: number;
  severity: PlaybackIssueSeverity;
  code: PlaybackIssueCode;
  reason: string;
  checkedBy: 'metadata' | 'deep-probe';
  checkedAt: string;
}

export interface PlaybackCheckStatus {
  running: boolean;
  scope: 'all' | 'movie' | 'episode';
  libraryKey: string;
  includeDecision: boolean;
  startedAt?: string;
  finishedAt?: string;
  total: number;
  scanned: number;
  healthy: number;
  unplayableCount: number;
  warningCount: number;
  currentTitle?: string;
  cancelled?: boolean;
  lastError?: string;
  issues: PlaybackIssue[];
  dismissedKeys?: string[];
  dismissedCount?: number;
}

export interface DashboardStats {
  configured: boolean;
  demoMode: boolean;
  dryRun: boolean;
  allowMediaDeletion?: boolean | null;
  serverName: string;
  totalMovies: number;
  totalShows: number;
  totalEpisodes: number;
  totalStorageBytes: number;
  duplicateMovieGroups: number;
  duplicateShowGroups: number;
  duplicateEpisodeGroups: number;
  duplicateGroupCount: number;
  duplicateFileCount: number;
  reclaimableBytes: number;
  totalReclaimedBytes: number;
  unplayableCount: number;
  errorCount: number;
  libraries: LibrarySection[];
  drives: DriveStorageBreakdown[];
  topLargestItems: MediaItem[];
  recentAudit: AuditEntry[];
  lastScannedAt: string;
}

export interface LibraryFacets {
  resolutions: string[];
  genres: string[];
  libraries: LibrarySection[];
  drives?: Array<{
    driveRoot: string;
    label: string;
    movieFileCount: number;
    episodeFileCount: number;
  }>;
}

export interface LibraryItemsResponse {
  items: MediaItem[];
  total: number;
  page: number;
  limit: number;
  totalPages: number;
  facets: LibraryFacets;
}

export interface DuplicatesResponse {
  groups: DuplicateGroup[];
  totalGroups: number;
  totalFiles: number;
  totalReclaimableBytes: number;
  counts: {
    all: number;
    movie: number;
    show: number;
    episode: number;
  };
  libraries: LibrarySection[];
}
