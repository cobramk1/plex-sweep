export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  const units = ['B', 'KB', 'MB', 'GB', 'TB', 'PB'];
  const exp = Math.min(Math.floor(Math.log(bytes) / Math.log(1024)), units.length - 1);
  const value = bytes / Math.pow(1024, exp);
  return `${value >= 100 || exp === 0 ? value.toFixed(0) : value >= 10 ? value.toFixed(1) : value.toFixed(2)} ${units[exp]}`;
}

export function formatBitrate(kbps?: number): string {
  if (!kbps || kbps <= 0) return '—';
  if (kbps >= 1000) return `${(kbps / 1000).toFixed(1)} Mbps`;
  return `${Math.round(kbps)} kbps`;
}

export function formatDuration(ms?: number): string {
  if (!ms || ms <= 0) return '—';
  const totalMinutes = Math.round(ms / 60000);
  const hours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export function formatRelativeDate(epochSeconds?: number): string {
  if (!epochSeconds) return '—';
  const diffMs = Date.now() - epochSeconds * 1000;
  const days = Math.floor(diffMs / 86400000);
  if (days <= 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days < 30) return `${days}d ago`;
  const months = Math.floor(days / 30);
  if (months < 12) return `${months}mo ago`;
  const years = Math.floor(days / 365);
  return `${years}y ago`;
}

export function formatTimestamp(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString(undefined, {
    month: 'short',
    day: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
}

export function formatAudioChannels(channels?: number): string {
  if (!channels) return '';
  if (channels >= 8) return '7.1';
  if (channels === 6) return '5.1';
  if (channels === 3) return '2.1';
  if (channels === 2) return '2.0';
  return `${channels}.0`;
}

export function getArtworkUrl(
  pathOrUrl?: string,
  width = 400,
  height = 600
): string | undefined {
  if (!pathOrUrl) return undefined;
  if (pathOrUrl.startsWith('/api/plex/image')) return pathOrUrl;
  return `/api/plex/image?path=${encodeURIComponent(pathOrUrl)}&width=${width}&height=${height}`;
}

export function resolutionBadgeClasses(res?: string): string {
  const r = (res || '').toLowerCase();
  if (r.includes('4k') || r.includes('2160')) {
    return 'bg-amber-500/20 text-amber-300 border-amber-400/35';
  }
  if (r.includes('1080')) {
    return 'bg-indigo-500/20 text-indigo-300 border-indigo-400/35';
  }
  if (r.includes('720')) {
    return 'bg-sky-500/20 text-sky-300 border-sky-400/35';
  }
  if (r === 'series') {
    return 'bg-purple-500/20 text-purple-300 border-purple-400/35';
  }
  return 'bg-slate-600/30 text-slate-300 border-slate-500/35';
}
