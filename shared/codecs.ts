export interface CodecInfo {
  label: string;
  browserDirectPlay: boolean;
}

export const PLEX_VIDEO_CODECS: Record<string, CodecInfo> = {
  h264: { label: 'H.264', browserDirectPlay: true },
  avc: { label: 'H.264', browserDirectPlay: true },
  hevc: { label: 'HEVC (H.265)', browserDirectPlay: false },
  h265: { label: 'HEVC (H.265)', browserDirectPlay: false },
  av1: { label: 'AV1', browserDirectPlay: true },
  vp9: { label: 'VP9', browserDirectPlay: true },
  vp8: { label: 'VP8', browserDirectPlay: true },
  mpeg2video: { label: 'MPEG-2', browserDirectPlay: false },
  mpeg2: { label: 'MPEG-2', browserDirectPlay: false },
  vc1: { label: 'VC-1', browserDirectPlay: false },
  mpeg4: { label: 'MPEG-4', browserDirectPlay: false },
  xvid: { label: 'Xvid', browserDirectPlay: false },
  divx: { label: 'DivX', browserDirectPlay: false },
  mpeg1video: { label: 'MPEG-1', browserDirectPlay: false },
  msmpeg4v3: { label: 'MS-MPEG4 v3', browserDirectPlay: false },
  msmpeg4v2: { label: 'MS-MPEG4 v2', browserDirectPlay: false },
  wmv3: { label: 'WMV3', browserDirectPlay: false },
  wmv2: { label: 'WMV2', browserDirectPlay: false },
  wmv1: { label: 'WMV1', browserDirectPlay: false },
  h263: { label: 'H.263', browserDirectPlay: false },
  mjpeg: { label: 'MJPEG', browserDirectPlay: false },
  theora: { label: 'Theora', browserDirectPlay: false },
  flv1: { label: 'FLV1', browserDirectPlay: false },
  rv40: { label: 'RealVideo 4', browserDirectPlay: false },
  rv30: { label: 'RealVideo 3', browserDirectPlay: false },
};

export const PLEX_AUDIO_CODECS: Record<string, CodecInfo> = {
  truehd: { label: 'TrueHD', browserDirectPlay: false },
  dca: { label: 'DTS', browserDirectPlay: false },
  dts: { label: 'DTS', browserDirectPlay: false },
  'dca-ma': { label: 'DTS-HD MA', browserDirectPlay: false },
  flac: { label: 'FLAC', browserDirectPlay: true },
  alac: { label: 'ALAC', browserDirectPlay: false },
  pcm: { label: 'PCM', browserDirectPlay: false },
  pcm_s16le: { label: 'PCM 16-bit', browserDirectPlay: false },
  pcm_s24le: { label: 'PCM 24-bit', browserDirectPlay: false },
  pcm_bluray: { label: 'PCM Blu-ray', browserDirectPlay: false },
  eac3: { label: 'EAC3 (DD+)', browserDirectPlay: false },
  ac3: { label: 'AC3 (DD)', browserDirectPlay: false },
  aac: { label: 'AAC', browserDirectPlay: true },
  opus: { label: 'Opus', browserDirectPlay: true },
  vorbis: { label: 'Vorbis', browserDirectPlay: true },
  mp3: { label: 'MP3', browserDirectPlay: true },
  mp2: { label: 'MP2', browserDirectPlay: false },
  wmapro: { label: 'WMA Pro', browserDirectPlay: false },
  wmav2: { label: 'WMA v2', browserDirectPlay: false },
  wmav1: { label: 'WMA v1', browserDirectPlay: false },
};

export const PLEX_CONTAINERS: Record<string, CodecInfo> = {
  mkv: { label: 'MKV', browserDirectPlay: false },
  matroska: { label: 'MKV', browserDirectPlay: false },
  mp4: { label: 'MP4', browserDirectPlay: true },
  mov: { label: 'MOV', browserDirectPlay: false },
  m4v: { label: 'M4V', browserDirectPlay: true },
  webm: { label: 'WebM', browserDirectPlay: true },
  avi: { label: 'AVI', browserDirectPlay: false },
  mpegts: { label: 'MPEG-TS', browserDirectPlay: false },
  ts: { label: 'MPEG-TS', browserDirectPlay: false },
  m2ts: { label: 'M2TS', browserDirectPlay: false },
  mpeg: { label: 'MPEG', browserDirectPlay: false },
  mpg: { label: 'MPEG', browserDirectPlay: false },
  vob: { label: 'VOB', browserDirectPlay: false },
  asf: { label: 'ASF/WMV', browserDirectPlay: false },
  wmv: { label: 'WMV', browserDirectPlay: false },
  flv: { label: 'FLV', browserDirectPlay: false },
  ogg: { label: 'OGG', browserDirectPlay: false },
  ogm: { label: 'OGM', browserDirectPlay: false },
  wtv: { label: 'WTV', browserDirectPlay: false },
  '3gp': { label: '3GP', browserDirectPlay: false },
  rm: { label: 'RM', browserDirectPlay: false },
  rmvb: { label: 'RMVB', browserDirectPlay: false },
};

function norm(value?: string): string {
  return (value || '').trim().toLowerCase();
}

function extFromPath(filePath?: string): string {
  if (!filePath) return '';
  const match = filePath.toLowerCase().match(/\.([a-z0-9]{2,5})$/);
  return match ? match[1] : '';
}

export function formatVideoCodec(codec?: string): string {
  const key = norm(codec);
  if (!key) return 'Unknown';
  return PLEX_VIDEO_CODECS[key]?.label || codec!.toUpperCase();
}

export function formatAudioCodec(codec?: string): string {
  const key = norm(codec);
  if (!key) return 'Unknown';
  return PLEX_AUDIO_CODECS[key]?.label || codec!.toUpperCase();
}

export function formatContainer(container?: string, filePath?: string): string {
  const key = norm(container) || extFromPath(filePath);
  if (!key) return 'Unknown';
  return PLEX_CONTAINERS[key]?.label || key.toUpperCase();
}

export interface BrowserPlaybackPlan {
  recommendedMode: 'direct' | 'transcode';
  preferHevcHls: boolean;
  reason: string;
  videoLabel: string;
  audioLabel: string;
  containerLabel: string;
}

export function getBrowserPlaybackPlan(input: {
  container?: string;
  filePath?: string;
  videoCodec?: string;
  audioCodec?: string;
  browserSupportsHevc?: boolean;
  browserSupportsAv1?: boolean;
}): BrowserPlaybackPlan {
  const cKey = norm(input.container) || extFromPath(input.filePath);
  const vKey = norm(input.videoCodec);
  const aKey = norm(input.audioCodec);

  const containerInfo = cKey ? PLEX_CONTAINERS[cKey] : undefined;
  const videoInfo = vKey ? PLEX_VIDEO_CODECS[vKey] : undefined;
  const audioInfo = aKey ? PLEX_AUDIO_CODECS[aKey] : undefined;

  const containerLabel = containerInfo?.label || (cKey ? cKey.toUpperCase() : 'Unknown');
  const videoLabel = videoInfo?.label || (vKey ? input.videoCodec!.toUpperCase() : 'Unknown');
  const audioLabel = audioInfo?.label || (aKey ? input.audioCodec!.toUpperCase() : 'Unknown');

  const isHevc = vKey === 'hevc' || vKey === 'h265';
  const isAv1 = vKey === 'av1';
  const hevcOk = isHevc && input.browserSupportsHevc === true;
  const av1Supported = input.browserSupportsAv1 !== false;
  const videoSupported = hevcOk
    ? true
    : isAv1
      ? av1Supported
      : Boolean(videoInfo?.browserDirectPlay);

  const reasons: string[] = [];
  if (!containerInfo?.browserDirectPlay) {
    reasons.push(containerLabel);
  }
  if (vKey && !videoSupported) {
    reasons.push(videoLabel);
  }
  if (aKey && !audioInfo?.browserDirectPlay) {
    reasons.push(audioLabel);
  }

  if (reasons.length === 0 && containerInfo?.browserDirectPlay) {
    return {
      recommendedMode: 'direct',
      preferHevcHls: false,
      reason: `Direct Play ready (${containerLabel}${vKey ? ` · ${videoLabel}` : ''}${aKey ? ` · ${audioLabel}` : ''})`,
      videoLabel,
      audioLabel,
      containerLabel,
    };
  }

  if (hevcOk) {
    return {
      recommendedMode: 'transcode',
      preferHevcHls: true,
      reason: 'Direct-streaming HEVC (H.265) → fMP4 HLS (transcoding container/audio)',
      videoLabel,
      audioLabel,
      containerLabel,
    };
  }

  return {
    recommendedMode: 'transcode',
    preferHevcHls: false,
    reason: `Transcoding ${reasons.join(' + ') || 'stream'} → HLS H.264/AAC`,
    videoLabel,
    audioLabel,
    containerLabel,
  };
}
