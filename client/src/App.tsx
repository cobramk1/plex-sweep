import { useCallback, useEffect, useState } from 'react';
import type {
  AppSettingsPublic,
  DashboardStats,
  DeleteResponse,
  DriveStorageBreakdown,
  DuplicateGroup,
  LibraryScanProgress,
} from '@shared/types';
import { BulkActionBar } from './components/BulkActionBar';
import { DeleteConfirmModal } from './components/DeleteConfirmModal';
import { Layout, type NavTab } from './components/Layout';
import { LoadingProgressCard } from './components/LoadingProgress';
import { MediaDetailModal } from './components/MediaDetailModal';
import { Onboarding } from './components/Onboarding';
import { VideoPlayerModal, type PlayTarget } from './components/VideoPlayerModal';
import { SelectionProvider, useSelection } from './context/SelectionContext';
import { api } from './lib/api';
import { Activity } from './pages/Activity';
import { Dashboard } from './pages/Dashboard';
import { Duplicates } from './pages/Duplicates';
import { Library } from './pages/Library';
import { Logs } from './pages/Logs';
import { PlaybackCheck } from './pages/PlaybackCheck';
import { Settings } from './pages/Settings';

function PlexSweepShell() {
  const { clear } = useSelection();
  const [settings, setSettings] = useState<AppSettingsPublic | null>(null);
  const [stats, setStats] = useState<DashboardStats | null>(null);
  const [duplicateGroups, setDuplicateGroups] = useState<DuplicateGroup[]>([]);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [scanProgress, setScanProgress] = useState<LibraryScanProgress | null>(null);
  const [refreshNonce, setRefreshNonce] = useState(0);
  const [error, setError] = useState<string | null>(null);

  const [activeTab, setActiveTab] = useState<NavTab>('dashboard');
  const [selectedDriveRoot, setSelectedDriveRoot] = useState<string>('all');
  const [globalSearch, setGlobalSearch] = useState('');
  const [detailRatingKey, setDetailRatingKey] = useState<string | null>(null);
  const [playTarget, setPlayTarget] = useState<PlayTarget | null>(null);

  const loadOverview = useCallback(async () => {
    try {
      setError(null);
      const s = await api.getSettings();
      setSettings(s);
      if (s.configured) {
        const [dash, dup] = await Promise.all([api.getDashboard(), api.getDuplicates()]);
        setStats(dash);
        setDuplicateGroups(dup.groups);
      } else {
        setStats(null);
        setDuplicateGroups([]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to load PlexSweep data.');
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (!loading && !refreshing) {
      setScanProgress(null);
      return;
    }

    let cancelled = false;
    const poll = async () => {
      try {
        const progress = await api.getScanProgress();
        if (!cancelled) {
          setScanProgress(progress);
        }
      } catch {
        // Ignore transient polling failures
      }
    };

    void poll();
    const timer = window.setInterval(poll, 500);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [loading, refreshing]);

  const handleRefresh = async () => {
    setRefreshing(true);
    setError(null);
    try {
      await api.refreshLibrary();
      await loadOverview();
      setRefreshNonce((n) => n + 1);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to refresh Plex library.');
    } finally {
      setRefreshing(false);
    }
  };

  const handleResetDemo = async () => {
    setRefreshing(true);
    try {
      await api.resetDemo();
      clear();
      await loadOverview();
      setRefreshNonce((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  };

  const handleSettingsUpdated = async (next: AppSettingsPublic) => {
    setSettings(next);
    clear();
    setRefreshing(true);
    try {
      await loadOverview();
      setRefreshNonce((n) => n + 1);
    } finally {
      setRefreshing(false);
    }
  };

  const handleDeleteCompleted = async (response: DeleteResponse) => {
    if (!response.dryRun && response.succeeded > 0) {
      setRefreshing(true);
      try {
        await loadOverview();
        setRefreshNonce((n) => n + 1);
      } finally {
        setRefreshing(false);
      }
    } else {
      // Reload dashboard/activity so dry-run entries appear
      const dash = await api.getDashboard();
      setStats(dash);
      setRefreshNonce((n) => n + 1);
    }
  };

  if (loading || !settings) {
    return (
      <LoadingProgressCard
        fullScreen
        progress={scanProgress}
        title={settings?.serverName ? `Loading ${settings.serverName}...` : 'Loading PlexSweep...'}
      />
    );
  }

  if (!settings.configured) {
    return (
      <Onboarding
        onConfigured={async (next) => {
          setActiveTab('dashboard');
          setLoading(true);
          await handleSettingsUpdated(next);
        }}
      />
    );
  }

  const handleSidebarNavigate = (tab: NavTab) => {
    setActiveTab(tab);
    setSelectedDriveRoot('all');
  };

  const handleOpenDrive = (drive: DriveStorageBreakdown, preferredType?: 'movie' | 'show') => {
    setSelectedDriveRoot(drive.driveRoot);
    const nextTab: NavTab =
      preferredType === 'movie'
        ? 'movies'
        : preferredType === 'show'
          ? 'shows'
          : drive.movieFileCount > 0 || drive.episodeFileCount === 0
            ? 'movies'
            : 'shows';
    setActiveTab(nextTab);
  };

  return (
    <Layout
      activeTab={activeTab}
      onNavigate={handleSidebarNavigate}
      settings={settings}
      duplicateCount={stats?.duplicateGroupCount ?? duplicateGroups.length}
      unplayableCount={stats?.unplayableCount ?? 0}
      errorCount={stats?.errorCount ?? 0}
      globalSearch={globalSearch}
      onGlobalSearchChange={setGlobalSearch}
      onGlobalSearchSubmit={() => {
        if (
          activeTab === 'dashboard' ||
          activeTab === 'playback' ||
          activeTab === 'activity' ||
          activeTab === 'logs' ||
          activeTab === 'settings'
        ) {
          setActiveTab('movies');
        }
      }}
      refreshing={refreshing}
      scanProgress={scanProgress}
      onRefresh={handleRefresh}
      onResetDemo={handleResetDemo}
    >
      {error && (
        <div className="mb-5 rounded-xl border border-rose-500/40 bg-rose-500/15 px-4 py-3 text-sm text-rose-200">
          {error}
        </div>
      )}

      {activeTab === 'dashboard' && stats && (
        <Dashboard
          stats={stats}
          onNavigate={handleSidebarNavigate}
          onOpenDrive={handleOpenDrive}
          onOpenDetail={setDetailRatingKey}
          onSaveDriveLabel={async (driveRoot, label) => {
            const nextLabels = { ...(settings.driveLabels || {}) };
            const trimmed = label.trim();
            if (trimmed) {
              nextLabels[driveRoot] = trimmed;
            } else {
              delete nextLabels[driveRoot];
            }
            const updated = await api.updateSettings({ driveLabels: nextLabels });
            setSettings(updated);
            await loadOverview();
          }}
        />
      )}

      {activeTab === 'duplicates' && (
        <Duplicates
          groups={duplicateGroups}
          globalSearch={globalSearch}
          onPlay={setPlayTarget}
        />
      )}

      {activeTab === 'movies' && (
        <Library
          mediaType="movie"
          globalSearch={globalSearch}
          refreshNonce={refreshNonce}
          scanProgress={scanProgress}
          driveRoot={selectedDriveRoot}
          onDriveRootChange={setSelectedDriveRoot}
          drives={stats?.drives || []}
          onSwitchMediaType={(t) => setActiveTab(t === 'movie' ? 'movies' : 'shows')}
          onOpenDetail={setDetailRatingKey}
          onPlay={setPlayTarget}
        />
      )}

      {activeTab === 'shows' && (
        <Library
          mediaType="show"
          globalSearch={globalSearch}
          refreshNonce={refreshNonce}
          scanProgress={scanProgress}
          driveRoot={selectedDriveRoot}
          onDriveRootChange={setSelectedDriveRoot}
          drives={stats?.drives || []}
          onSwitchMediaType={(t) => setActiveTab(t === 'movie' ? 'movies' : 'shows')}
          onOpenDetail={setDetailRatingKey}
          onPlay={setPlayTarget}
        />
      )}

      {activeTab === 'playback' && (
        <PlaybackCheck
          libraries={stats?.libraries || []}
          refreshNonce={refreshNonce}
          onUpdated={loadOverview}
          onPlay={setPlayTarget}
        />
      )}

      {activeTab === 'activity' && <Activity refreshNonce={refreshNonce} />}

      {activeTab === 'logs' && <Logs refreshNonce={refreshNonce} onChanged={loadOverview} />}

      {activeTab === 'settings' && (
        <Settings
          settings={settings}
          libraries={stats?.libraries || []}
          onSettingsUpdated={handleSettingsUpdated}
          onResetDemo={handleResetDemo}
        />
      )}

      <BulkActionBar />
      <DeleteConfirmModal
        dryRun={settings.dryRun}
        demoMode={settings.demoMode}
        allowMediaDeletion={stats?.allowMediaDeletion ?? null}
        duplicateGroups={duplicateGroups}
        onCompleted={handleDeleteCompleted}
      />
      <MediaDetailModal
        ratingKey={detailRatingKey}
        onClose={() => setDetailRatingKey(null)}
        onPlay={setPlayTarget}
      />
      <VideoPlayerModal
        target={playTarget}
        demoMode={settings.demoMode}
        machineIdentifier={settings.machineIdentifier}
        onClose={() => setPlayTarget(null)}
      />
    </Layout>
  );
}

export default function App() {
  return (
    <SelectionProvider>
      <PlexSweepShell />
    </SelectionProvider>
  );
}
