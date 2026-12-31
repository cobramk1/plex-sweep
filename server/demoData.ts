import type { EpisodeItem, LibrarySection, MediaItem, MediaVersion } from '../shared/types';
import { computeQualityScore, resolutionRank } from './duplicateEngine';

const GB = 1024 * 1024 * 1024;
const MB = 1024 * 1024;

export interface DemoStore {
  libraries: LibrarySection[];
  movies: MediaItem[];
  shows: MediaItem[];
  episodes: EpisodeItem[];
}

interface Palette {
  bg1: string;
  bg2: string;
  accent: string;
}

const PALETTES: Record<string, Palette> = {
  dune2: { bg1: '#3b1d0f', bg2: '#0f172a', accent: '#f59e0b' },
  br2049: { bg1: '#0e3a4c', bg2: '#1b1124', accent: '#f97316' },
  interstellar: { bg1: '#101d3b', bg2: '#090d1a', accent: '#60a5fa' },
  inception: { bg1: '#1e293b', bg2: '#0f172a', accent: '#818cf8' },
  darkknight: { bg1: '#111827', bg2: '#030712', accent: '#38bdf8' },
  oppenheimer: { bg1: '#4c1d0f', bg2: '#0c0a09', accent: '#fb923c' },
  arrival: { bg1: '#1f2937', bg2: '#0f172a', accent: '#94a3b8' },
  matrix: { bg1: '#063020', bg2: '#050b09', accent: '#10b981' },
  spiderverse: { bg1: '#4a1040', bg2: '#111827', accent: '#ec4899' },
  madmax: { bg1: '#59250b', bg2: '#1c1008', accent: '#facc15' },
  parasite: { bg1: '#172554', bg2: '#090d16', accent: '#a78bfa' },
  exmachina: { bg1: '#2e1065', bg2: '#0b1120', accent: '#c084fc' },
  severance: { bg1: '#0c2d48', bg2: '#0f172a', accent: '#22d3ee' },
  breakingbad: { bg1: '#1a2e05', bg2: '#090f0a', accent: '#84cc16' },
  lastofus: { bg1: '#292524', bg2: '#0c0a09', accent: '#eab308' },
  andor: { bg1: '#3b1518', bg2: '#0f172a', accent: '#f43f5e' },
  dark: { bg1: '#1e1b4b', bg2: '#090a14', accent: '#6366f1' },
  silo: { bg1: '#1f2937', bg2: '#0b0f17', accent: '#34d399' },
  tenet: { bg1: '#0f2a3d', bg2: '#1f1024', accent: '#38bdf8' },
  odyssey: { bg1: '#1c1917', bg2: '#020617', accent: '#ef4444' },
};

function makeVersion(params: {
  id: string;
  ratingKey: string;
  libraryKey: string;
  libraryTitle: string;
  itemTitle: string;
  res: string;
  width: number;
  height: number;
  vCodec: string;
  aCodec: string;
  channels: number;
  bitrate: number;
  container: string;
  size: number;
  filePath: string;
  addedAt: number;
  duration: number;
  exists?: boolean;
  accessible?: boolean;
}): MediaVersion {
  const base = {
    videoResolution: params.res,
    height: params.height,
    bitrate: params.bitrate,
    audioChannels: params.channels,
    videoCodec: params.vCodec,
    size: params.size,
  };
  return {
    id: params.id,
    ratingKey: params.ratingKey,
    videoResolution: params.res,
    width: params.width,
    height: params.height,
    videoCodec: params.vCodec,
    audioCodec: params.aCodec,
    audioChannels: params.channels,
    bitrate: params.bitrate,
    container: params.container,
    duration: params.duration,
    size: params.size,
    filePath: params.filePath,
    parts: [
      {
        id: `p-${params.id}`,
        key: `/library/parts/${params.id}/file.${params.container || 'mkv'}`,
        file: params.filePath,
        size: params.size,
        container: params.container,
        exists: params.exists,
        accessible: params.accessible,
      },
    ],
    addedAt: params.addedAt,
    libraryKey: params.libraryKey,
    libraryTitle: params.libraryTitle,
    itemTitle: params.itemTitle,
    qualityScore: computeQualityScore(base),
  };
}

function nowMinusDays(days: number): number {
  return Math.floor(Date.now() / 1000) - days * 86400;
}

function makeDemoArtworkUrl(id: string, kind: 'poster' | 'art', title: string, year?: number): string {
  const params = new URLSearchParams({
    demo: id,
    kind,
    title,
    year: year ? String(year) : '',
  });
  return `/api/plex/image?${params.toString()}`;
}

function createMovie(params: {
  ratingKey: string;
  artId: string;
  title: string;
  year: number;
  summary: string;
  rating: number;
  durationMin: number;
  addedDaysAgo: number;
  viewCount: number;
  genres: string[];
  guids: string[];
  libraryKey: string;
  libraryTitle: string;
  versions: Array<{
    id: string;
    res: string;
    width: number;
    height: number;
    vCodec: string;
    aCodec: string;
    channels: number;
    bitrate: number;
    container: string;
    size: number;
    filePath: string;
    addedDaysAgo?: number;
    exists?: boolean;
    accessible?: boolean;
  }>;
}): MediaItem {
  const duration = params.durationMin * 60 * 1000;
  const media = params.versions.map((v) =>
    makeVersion({
      id: v.id,
      ratingKey: params.ratingKey,
      libraryKey: params.libraryKey,
      libraryTitle: params.libraryTitle,
      itemTitle: params.title,
      res: v.res,
      width: v.width,
      height: v.height,
      vCodec: v.vCodec,
      aCodec: v.aCodec,
      channels: v.channels,
      bitrate: v.bitrate,
      container: v.container,
      size: v.size,
      filePath: v.filePath,
      addedAt: nowMinusDays(v.addedDaysAgo ?? params.addedDaysAgo),
      duration,
      exists: v.exists,
      accessible: v.accessible,
    })
  );

  const best = [...media].sort((a, b) => resolutionRank(b.videoResolution) - resolutionRank(a.videoResolution))[0];

  return {
    ratingKey: params.ratingKey,
    type: 'movie',
    title: params.title,
    year: params.year,
    thumb: makeDemoArtworkUrl(params.artId, 'poster', params.title, params.year),
    art: makeDemoArtworkUrl(params.artId, 'art', params.title, params.year),
    summary: params.summary,
    rating: params.rating,
    duration,
    addedAt: nowMinusDays(params.addedDaysAgo),
    lastViewedAt: params.viewCount > 0 ? nowMinusDays(Math.max(1, params.addedDaysAgo - 10)) : undefined,
    viewCount: params.viewCount,
    genres: params.genres,
    guids: params.guids,
    libraryKey: params.libraryKey,
    libraryTitle: params.libraryTitle,
    totalSize: media.reduce((sum, m) => sum + m.size, 0),
    highestResolution: best?.videoResolution || 'Unknown',
    mediaCount: media.length,
    hasDuplicates: media.length > 1,
    media,
  };
}

function buildInitialDemoStore(): DemoStore {
  const libraries: LibrarySection[] = [
    { key: '1', title: 'Movies', type: 'movie', itemCount: 0, totalSize: 0 },
    { key: '2', title: '4K Movies', type: 'movie', itemCount: 0, totalSize: 0 },
    { key: '3', title: 'TV Shows', type: 'show', itemCount: 0, totalSize: 0 },
  ];

  const movies: MediaItem[] = [
    createMovie({
      ratingKey: 'm-101',
      artId: 'dune2',
      title: 'Dune: Part Two',
      year: 2024,
      summary: 'Paul Atreides unites with Chani and the Fremen while seeking revenge against the conspirators who destroyed his family.',
      rating: 8.8,
      durationMin: 166,
      addedDaysAgo: 18,
      viewCount: 2,
      genres: ['Sci-Fi', 'Adventure', 'Drama'],
      guids: ['tmdb://693134', 'imdb://tt15239678'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-101-a',
          res: '4K',
          width: 3840,
          height: 1608,
          vCodec: 'hevc',
          aCodec: 'truehd',
          channels: 8,
          bitrate: 52400,
          container: 'mkv',
          size: Math.round(58.4 * GB),
          filePath: '/media/4k-movies/Dune Part Two (2024)/Dune.Part.Two.2024.2160p.UHD.BluRay.REMUX.HEVC.TrueHD.Atmos.mkv',
          addedDaysAgo: 18,
        },
        {
          id: 'mv-101-b',
          res: '1080p',
          width: 1920,
          height: 804,
          vCodec: 'h264',
          aCodec: 'eac3',
          channels: 6,
          bitrate: 11200,
          container: 'mkv',
          size: Math.round(11.2 * GB),
          filePath: '/media/movies/Dune Part Two (2024)/Dune.Part.Two.2024.1080p.BluRay.x264.mkv',
          addedDaysAgo: 65,
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-102',
      artId: 'br2049',
      title: 'Blade Runner 2049',
      year: 2017,
      summary: 'Young Blade Runner K unearths a long-buried secret that leads him on a quest to find former Blade Runner Rick Deckard.',
      rating: 8.1,
      durationMin: 164,
      addedDaysAgo: 42,
      viewCount: 3,
      genres: ['Sci-Fi', 'Thriller', 'Mystery'],
      guids: ['tmdb://335984', 'imdb://tt1856101'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-102-a',
          res: '4K',
          width: 3840,
          height: 1600,
          vCodec: 'hevc',
          aCodec: 'truehd',
          channels: 8,
          bitrate: 46800,
          container: 'mkv',
          size: Math.round(49.1 * GB),
          filePath: '/media/4k-movies/Blade Runner 2049 (2017)/Blade.Runner.2049.2017.2160p.REMUX.mkv',
          addedDaysAgo: 42,
        },
        {
          id: 'mv-102-b',
          res: '1080p',
          width: 1920,
          height: 800,
          vCodec: 'hevc',
          aCodec: 'aac',
          channels: 6,
          bitrate: 8400,
          container: 'mp4',
          size: Math.round(9.6 * GB),
          filePath: '/media/movies/Blade Runner 2049 (2017)/Blade.Runner.2049.1080p.WEB-DL.mp4',
          addedDaysAgo: 180,
        },
        {
          id: 'mv-102-c',
          res: '720p',
          width: 1280,
          height: 534,
          vCodec: 'h264',
          aCodec: 'aac',
          channels: 2,
          bitrate: 2900,
          container: 'mp4',
          size: Math.round(2.4 * GB),
          filePath: '/media/movies/Blade Runner 2049 (2017)/Blade.Runner.2049.720p.old.mp4',
          addedDaysAgo: 420,
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-103',
      artId: 'interstellar',
      title: 'Interstellar',
      year: 2014,
      summary: 'A team of explorers travel through a wormhole in space in an attempt to ensure humanity’s survival.',
      rating: 8.7,
      durationMin: 169,
      addedDaysAgo: 90,
      viewCount: 4,
      genres: ['Sci-Fi', 'Adventure', 'Drama'],
      guids: ['tmdb://157336', 'imdb://tt0816692'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-103-a',
          res: '4K',
          width: 3840,
          height: 2160,
          vCodec: 'hevc',
          aCodec: 'dts',
          channels: 6,
          bitrate: 41200,
          container: 'mkv',
          size: Math.round(44.8 * GB),
          filePath: '/media/4k-movies/Interstellar (2014)/Interstellar.2014.IMAX.2160p.HEVC.mkv',
          addedDaysAgo: 90,
        },
        {
          id: 'mv-103-b',
          res: '1080p',
          width: 1920,
          height: 1080,
          vCodec: 'h264',
          aCodec: 'ac3',
          channels: 6,
          bitrate: 10500,
          container: 'mkv',
          size: Math.round(13.1 * GB),
          filePath: '/media/movies/Interstellar (2014)/Interstellar.2014.1080p.BluRay.mkv',
          addedDaysAgo: 310,
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-104',
      artId: 'darkknight',
      title: 'The Dark Knight',
      year: 2008,
      summary: 'Batman raises the stakes in his war on crime against the Joker, a criminal mastermind plunging Gotham City into anarchy.',
      rating: 9.0,
      durationMin: 152,
      addedDaysAgo: 120,
      viewCount: 5,
      genres: ['Action', 'Crime', 'Drama'],
      guids: ['tmdb://155', 'imdb://tt0468569'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-104-a',
          res: '1080p',
          width: 1920,
          height: 1080,
          vCodec: 'h264',
          aCodec: 'truehd',
          channels: 6,
          bitrate: 24500,
          container: 'mkv',
          size: Math.round(28.7 * GB),
          filePath: '/media/movies/The Dark Knight (2008)/The.Dark.Knight.2008.1080p.REMUX.mkv',
          addedDaysAgo: 120,
        },
        {
          id: 'mv-104-b',
          res: '1080p',
          width: 1920,
          height: 800,
          vCodec: 'hevc',
          aCodec: 'aac',
          channels: 6,
          bitrate: 5200,
          container: 'mp4',
          size: Math.round(4.9 * GB),
          filePath: '/media/movies/The Dark Knight (2008)/The.Dark.Knight.2008.1080p.x265.mp4',
          addedDaysAgo: 500,
        },
      ],
    }),
    // Split/unmerged duplicate across Movies and 4K Movies
    createMovie({
      ratingKey: 'm-105a',
      artId: 'inception',
      title: 'Inception',
      year: 2010,
      summary: 'A thief who steals corporate secrets through dream-sharing technology is tasked with planting an idea into the mind of a CEO.',
      rating: 8.8,
      durationMin: 148,
      addedDaysAgo: 200,
      viewCount: 2,
      genres: ['Sci-Fi', 'Action', 'Thriller'],
      guids: ['tmdb://27205', 'imdb://tt1375666'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-105a-a',
          res: '1080p',
          width: 1920,
          height: 800,
          vCodec: 'h264',
          aCodec: 'dts',
          channels: 6,
          bitrate: 12000,
          container: 'mkv',
          size: Math.round(12.6 * GB),
          filePath: '/media/movies/Inception (2010)/Inception.2010.1080p.BluRay.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-105b',
      artId: 'inception',
      title: 'Inception',
      year: 2010,
      summary: 'A thief who steals corporate secrets through dream-sharing technology is tasked with planting an idea into the mind of a CEO.',
      rating: 8.8,
      durationMin: 148,
      addedDaysAgo: 35,
      viewCount: 1,
      genres: ['Sci-Fi', 'Action', 'Thriller'],
      guids: ['tmdb://27205', 'imdb://tt1375666'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-105b-a',
          res: '4K',
          width: 3840,
          height: 1600,
          vCodec: 'hevc',
          aCodec: 'dts',
          channels: 6,
          bitrate: 38400,
          container: 'mkv',
          size: Math.round(37.2 * GB),
          filePath: '/media/4k-movies/Inception (2010)/Inception.2010.2160p.UHD.BluRay.HEVC.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-106',
      artId: 'oppenheimer',
      title: 'Oppenheimer',
      year: 2023,
      summary: 'The story of American scientist J. Robert Oppenheimer and his role in the development of the atomic bomb.',
      rating: 8.4,
      durationMin: 180,
      addedDaysAgo: 55,
      viewCount: 1,
      genres: ['Drama', 'History'],
      guids: ['tmdb://872585', 'imdb://tt15398776'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-106-a',
          res: '4K',
          width: 3840,
          height: 2160,
          vCodec: 'hevc',
          aCodec: 'dts',
          channels: 6,
          bitrate: 49100,
          container: 'mkv',
          size: Math.round(62.8 * GB),
          filePath: '/media/4k-movies/Oppenheimer (2023)/Oppenheimer.2023.2160p.UHD.REMUX.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-107',
      artId: 'arrival',
      title: 'Arrival',
      year: 2016,
      summary: 'A linguist works with the military to communicate with alien lifeforms after twelve mysterious spacecraft appear around the world.',
      rating: 7.9,
      durationMin: 116,
      addedDaysAgo: 210,
      viewCount: 1,
      genres: ['Sci-Fi', 'Drama', 'Mystery'],
      guids: ['tmdb://329865', 'imdb://tt2543164'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-107-a',
          res: '1080p',
          width: 1920,
          height: 808,
          vCodec: 'hevc',
          aCodec: 'eac3',
          channels: 6,
          bitrate: 8100,
          container: 'mkv',
          size: Math.round(7.4 * GB),
          filePath: '/media/movies/Arrival (2016)/Arrival.2016.1080p.BluRay.HEVC.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-108',
      artId: 'matrix',
      title: 'The Matrix',
      year: 1999,
      summary: 'A computer hacker learns about the true nature of his reality and his role in the war against its controllers.',
      rating: 8.7,
      durationMin: 136,
      addedDaysAgo: 300,
      viewCount: 6,
      genres: ['Sci-Fi', 'Action'],
      guids: ['tmdb://603', 'imdb://tt0133093'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-108-a',
          res: '4K',
          width: 3840,
          height: 1600,
          vCodec: 'hevc',
          aCodec: 'truehd',
          channels: 8,
          bitrate: 36500,
          container: 'mkv',
          size: Math.round(32.5 * GB),
          filePath: '/media/4k-movies/The Matrix (1999)/The.Matrix.1999.2160p.DV.HEVC.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-109',
      artId: 'spiderverse',
      title: 'Spider-Man: Across the Spider-Verse',
      year: 2023,
      summary: 'Miles Morales catapults across the Multiverse, where he encounters a team of Spider-People charged with protecting its existence.',
      rating: 8.6,
      durationMin: 140,
      addedDaysAgo: 70,
      viewCount: 0,
      genres: ['Animation', 'Action', 'Adventure'],
      guids: ['tmdb://569094', 'imdb://tt9362722'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-109-a',
          res: '4K',
          width: 3840,
          height: 1608,
          vCodec: 'hevc',
          aCodec: 'truehd',
          channels: 8,
          bitrate: 31200,
          container: 'mkv',
          size: Math.round(28.3 * GB),
          filePath: '/media/4k-movies/Across the Spider-Verse (2023)/Spider-Verse.2023.2160p.HEVC.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-110',
      artId: 'madmax',
      title: 'Mad Max: Fury Road',
      year: 2015,
      summary: 'In a post-apocalyptic wasteland, a woman rebels against a tyrannical ruler with the aid of a drifter named Max.',
      rating: 8.1,
      durationMin: 120,
      addedDaysAgo: 150,
      viewCount: 2,
      genres: ['Action', 'Adventure', 'Sci-Fi'],
      guids: ['tmdb://76341', 'imdb://tt1392190'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-110-a',
          res: '1080p',
          width: 1920,
          height: 800,
          vCodec: 'h264',
          aCodec: 'dts',
          channels: 6,
          bitrate: 13500,
          container: 'mkv',
          size: Math.round(11.9 * GB),
          filePath: '/media/movies/Mad Max Fury Road (2015)/Mad.Max.Fury.Road.2015.1080p.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-111',
      artId: 'parasite',
      title: 'Parasite',
      year: 2019,
      summary: 'Greed and class discrimination threaten the newly formed symbiotic relationship between the wealthy Park family and the destitute Kim clan.',
      rating: 8.5,
      durationMin: 132,
      addedDaysAgo: 260,
      viewCount: 0,
      genres: ['Thriller', 'Drama', 'Comedy'],
      guids: ['tmdb://496243', 'imdb://tt6751668'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-111-a',
          res: '1080p',
          width: 1920,
          height: 804,
          vCodec: 'hevc',
          aCodec: 'aac',
          channels: 6,
          bitrate: 6400,
          container: 'mkv',
          size: Math.round(5.8 * GB),
          filePath: '/media/movies/Parasite (2019)/Parasite.2019.1080p.BluRay.x265.mkv',
        },
      ],
    }),
    createMovie({
      ratingKey: 'm-112',
      artId: 'exmachina',
      title: 'Ex Machina',
      year: 2014,
      summary: 'A young programmer is selected to participate in a ground-breaking experiment in synthetic intelligence.',
      rating: 7.7,
      durationMin: 108,
      addedDaysAgo: 380,
      viewCount: 0,
      genres: ['Sci-Fi', 'Drama', 'Thriller'],
      guids: ['tmdb://264660', 'imdb://tt0470752'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-112-a',
          res: '720p',
          width: 1280,
          height: 536,
          vCodec: 'h264',
          aCodec: 'aac',
          channels: 2,
          bitrate: 3200,
          container: 'mp4',
          size: Math.round(2.9 * GB),
          filePath: '/media/movies/Ex Machina (2014)/Ex.Machina.2014.720p.WEB-DL.mp4',
        },
      ],
    }),
    // Demo unplayable movie: Plex marks file as missing/unavailable (detected immediately by metadata audit)
    createMovie({
      ratingKey: 'm-113',
      artId: 'tenet',
      title: 'Tenet',
      year: 2020,
      summary: 'Armed with only one word, a secret agent fights for the survival of the entire world.',
      rating: 7.3,
      durationMin: 150,
      addedDaysAgo: 210,
      viewCount: 0,
      genres: ['Action', 'Sci-Fi', 'Thriller'],
      guids: ['tmdb://577922', 'imdb://tt6723592'],
      libraryKey: '1',
      libraryTitle: 'Movies',
      versions: [
        {
          id: 'mv-113-a',
          res: '1080p',
          width: 1920,
          height: 1080,
          vCodec: 'h264',
          aCodec: 'eac3',
          channels: 6,
          bitrate: 9600,
          container: 'mkv',
          size: Math.round(10.4 * GB),
          filePath: '/media/movies/Tenet (2020)/Tenet.2020.1080p.MISSING.mkv',
          exists: false,
        },
      ],
    }),
    // Demo unplayable movie: metadata looks fine, detected by Deep Playback Scan as corrupt header
    createMovie({
      ratingKey: 'm-114',
      artId: 'odyssey',
      title: '2001: A Space Odyssey',
      year: 1968,
      summary: 'After uncovering a mysterious artifact buried beneath the Lunar surface, a spacecraft is sent to Jupiter.',
      rating: 8.3,
      durationMin: 149,
      addedDaysAgo: 340,
      viewCount: 0,
      genres: ['Sci-Fi', 'Mystery', 'Adventure'],
      guids: ['tmdb://62', 'imdb://tt0062622'],
      libraryKey: '2',
      libraryTitle: '4K Movies',
      versions: [
        {
          id: 'mv-114-a',
          res: '4K',
          width: 3840,
          height: 1746,
          vCodec: 'hevc',
          aCodec: 'dts',
          channels: 6,
          bitrate: 38000,
          container: 'mkv',
          size: Math.round(31.6 * GB),
          filePath: '/media/4k-movies/2001 A Space Odyssey (1968)/2001.2160p.CORRUPT.mkv',
        },
      ],
    }),
  ];

  // Build TV shows + episodes
  const shows: MediaItem[] = [
    {
      ratingKey: 's-201',
      type: 'show',
      title: 'Severance',
      year: 2022,
      thumb: makeDemoArtworkUrl('severance', 'poster', 'Severance', 2022),
      art: makeDemoArtworkUrl('severance', 'art', 'Severance', 2022),
      summary: 'Mark leads a team of office workers whose memories have been surgically divided between their work and personal lives.',
      rating: 8.7,
      addedAt: nowMinusDays(40),
      viewCount: 1,
      viewedLeafCount: 4,
      leafCount: 4,
      childCount: 1,
      genres: ['Drama', 'Mystery', 'Sci-Fi'],
      guids: ['tmdb://95396', 'tvdb://371980'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '4K',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    {
      ratingKey: 's-202',
      type: 'show',
      title: 'Breaking Bad',
      year: 2008,
      thumb: makeDemoArtworkUrl('breakingbad', 'poster', 'Breaking Bad', 2008),
      art: makeDemoArtworkUrl('breakingbad', 'art', 'Breaking Bad', 2008),
      summary: 'A chemistry teacher diagnosed with inoperable lung cancer turns to manufacturing and selling methamphetamine.',
      rating: 9.5,
      addedAt: nowMinusDays(240),
      viewCount: 1,
      viewedLeafCount: 3,
      leafCount: 3,
      childCount: 1,
      genres: ['Crime', 'Drama', 'Thriller'],
      guids: ['tmdb://1396', 'tvdb://81189'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '4K',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    {
      ratingKey: 's-203',
      type: 'show',
      title: 'The Last of Us',
      year: 2023,
      thumb: makeDemoArtworkUrl('lastofus', 'poster', 'The Last of Us', 2023),
      art: makeDemoArtworkUrl('lastofus', 'art', 'The Last of Us', 2023),
      summary: 'Joel and Ellie navigate a brutal post-pandemic America where hope and survival are hard-won.',
      rating: 8.8,
      addedAt: nowMinusDays(110),
      viewCount: 0,
      viewedLeafCount: 0,
      leafCount: 3,
      childCount: 1,
      genres: ['Drama', 'Sci-Fi', 'Adventure'],
      guids: ['tmdb://100088', 'tvdb://392256'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '4K',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    // Split duplicate show entries for Andor
    {
      ratingKey: 's-204a',
      type: 'show',
      title: 'Andor',
      year: 2022,
      thumb: makeDemoArtworkUrl('andor', 'poster', 'Andor', 2022),
      art: makeDemoArtworkUrl('andor', 'art', 'Andor', 2022),
      summary: 'In an era filled with danger, deception and intrigue, Cassian Andor embarks on a path destined to turn him into a rebel hero.',
      rating: 8.4,
      addedAt: nowMinusDays(85),
      viewCount: 1,
      viewedLeafCount: 3,
      leafCount: 3,
      childCount: 1,
      genres: ['Sci-Fi', 'Action', 'Thriller'],
      guids: ['tmdb://83867', 'tvdb://393189'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '4K',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    {
      ratingKey: 's-204b',
      type: 'show',
      title: 'Andor',
      year: 2022,
      thumb: makeDemoArtworkUrl('andor', 'poster', 'Andor', 2022),
      art: makeDemoArtworkUrl('andor', 'art', 'Andor', 2022),
      summary: 'Older unmerged duplicate folder of Andor season 1.',
      rating: 8.4,
      addedAt: nowMinusDays(320),
      viewCount: 0,
      viewedLeafCount: 0,
      leafCount: 2,
      childCount: 1,
      genres: ['Sci-Fi', 'Action', 'Thriller'],
      guids: ['tmdb://83867', 'tvdb://393189'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '1080p',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    {
      ratingKey: 's-205',
      type: 'show',
      title: 'Dark',
      year: 2017,
      thumb: makeDemoArtworkUrl('dark', 'poster', 'Dark', 2017),
      art: makeDemoArtworkUrl('dark', 'art', 'Dark', 2017),
      summary: 'A family saga with a supernatural twist, set in a German town where the disappearance of two young children exposes double lives.',
      rating: 8.8,
      addedAt: nowMinusDays(290),
      viewCount: 1,
      viewedLeafCount: 3,
      leafCount: 3,
      childCount: 1,
      genres: ['Mystery', 'Sci-Fi', 'Thriller'],
      guids: ['tmdb://70523', 'tvdb://334824'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '1080p',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
    {
      ratingKey: 's-206',
      type: 'show',
      title: 'Silo',
      year: 2023,
      thumb: makeDemoArtworkUrl('silo', 'poster', 'Silo', 2023),
      art: makeDemoArtworkUrl('silo', 'art', 'Silo', 2023),
      summary: 'Men and women live in a giant silo underground with several regulations which they believe are in place to protect them.',
      rating: 8.1,
      addedAt: nowMinusDays(60),
      viewCount: 0,
      viewedLeafCount: 0,
      leafCount: 2,
      childCount: 1,
      genres: ['Sci-Fi', 'Drama', 'Mystery'],
      guids: ['tmdb://125988', 'tvdb://403245'],
      libraryKey: '3',
      libraryTitle: 'TV Shows',
      totalSize: 0,
      highestResolution: '4K',
      mediaCount: 0,
      hasDuplicates: false,
      media: [],
    },
  ];

  const createEp = (
    show: MediaItem,
    ratingKey: string,
    season: number,
    epNum: number,
    title: string,
    versions: Array<{ id: string; res: string; width: number; height: number; vCodec: string; bitrate: number; size: number; file: string; addedDaysAgo: number }>
  ): EpisodeItem => {
    const media = versions.map((v) =>
      makeVersion({
        id: v.id,
        ratingKey,
        libraryKey: show.libraryKey,
        libraryTitle: show.libraryTitle,
        itemTitle: `${show.title} S${String(season).padStart(2, '0')}E${String(epNum).padStart(2, '0')} ${title}`,
        res: v.res,
        width: v.width,
        height: v.height,
        vCodec: v.vCodec,
        aCodec: v.res === '4K' ? 'eac3' : 'aac',
        channels: 6,
        bitrate: v.bitrate,
        container: 'mkv',
        size: v.size,
        filePath: v.file,
        addedAt: nowMinusDays(v.addedDaysAgo),
        duration: 52 * 60 * 1000,
      })
    );
    const best = [...media].sort((a, b) => resolutionRank(b.videoResolution) - resolutionRank(a.videoResolution))[0];
    return {
      ratingKey,
      showRatingKey: show.ratingKey,
      showTitle: show.title,
      showYear: show.year,
      showThumb: show.thumb,
      seasonNumber: season,
      episodeNumber: epNum,
      title,
      duration: 52 * 60 * 1000,
      addedAt: nowMinusDays(versions[0].addedDaysAgo),
      viewCount: show.viewCount,
      libraryKey: show.libraryKey,
      libraryTitle: show.libraryTitle,
      totalSize: media.reduce((sum, m) => sum + m.size, 0),
      highestResolution: best?.videoResolution || 'Unknown',
      hasDuplicates: media.length > 1,
      guids: [],
      media,
    };
  };

  const [severance, breakingBad, lastOfUs, andorA, andorB, dark, silo] = shows;

  const episodes: EpisodeItem[] = [
    // Severance with 2 duplicate episodes
    createEp(severance, 'e-201-1', 1, 1, 'Good News About Hell', [
      { id: 'ev-201-1a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 24000, size: Math.round(9.4 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E01.2160p.ATVP.mkv', addedDaysAgo: 40 },
      { id: 'ev-201-1b', res: '1080p', width: 1920, height: 1080, vCodec: 'h264', bitrate: 8200, size: Math.round(3.2 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E01.1080p.WEB-DL.mkv', addedDaysAgo: 120 },
    ]),
    createEp(severance, 'e-201-2', 1, 2, 'Half Loop', [
      { id: 'ev-201-2a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 23500, size: Math.round(8.9 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E02.2160p.ATVP.mkv', addedDaysAgo: 40 },
      { id: 'ev-201-2b', res: '1080p', width: 1920, height: 1080, vCodec: 'h264', bitrate: 7900, size: Math.round(3.0 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E02.1080p.WEB-DL.mkv', addedDaysAgo: 120 },
    ]),
    createEp(severance, 'e-201-3', 1, 3, 'In Perpetuity', [
      { id: 'ev-201-3a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 24200, size: Math.round(9.1 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E03.2160p.ATVP.mkv', addedDaysAgo: 38 },
    ]),
    createEp(severance, 'e-201-4', 1, 4, 'The You You Are', [
      { id: 'ev-201-4a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 23800, size: Math.round(8.7 * GB), file: '/media/tv/Severance/Season 01/Severance.S01E04.2160p.ATVP.mkv', addedDaysAgo: 35 },
    ]),

    // Breaking Bad with duplicate finale
    createEp(breakingBad, 'e-202-1', 5, 13, "To'hajiilee", [
      { id: 'ev-202-1a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 19500, size: Math.round(7.4 * GB), file: '/media/tv/Breaking Bad/Season 05/Breaking.Bad.S05E13.2160p.mkv', addedDaysAgo: 240 },
    ]),
    createEp(breakingBad, 'e-202-2', 5, 14, 'Ozymandias', [
      { id: 'ev-202-2a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 22000, size: Math.round(8.5 * GB), file: '/media/tv/Breaking Bad/Season 05/Breaking.Bad.S05E14.2160p.mkv', addedDaysAgo: 180 },
      { id: 'ev-202-2b', res: '1080p', width: 1920, height: 1080, vCodec: 'h264', bitrate: 9800, size: Math.round(3.8 * GB), file: '/media/tv/Breaking Bad/Season 05/Breaking.Bad.S05E14.1080p.BluRay.mkv', addedDaysAgo: 400 },
    ]),
    createEp(breakingBad, 'e-202-3', 5, 16, 'Felina', [
      { id: 'ev-202-3a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 21200, size: Math.round(9.2 * GB), file: '/media/tv/Breaking Bad/Season 05/Breaking.Bad.S05E16.2160p.mkv', addedDaysAgo: 240 },
    ]),

    // The Last of Us
    createEp(lastOfUs, 'e-203-1', 1, 1, "When You're Lost in the Darkness", [
      { id: 'ev-203-1a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 26000, size: Math.round(11.8 * GB), file: '/media/tv/The Last of Us/Season 01/TLOU.S01E01.2160p.mkv', addedDaysAgo: 110 },
    ]),
    createEp(lastOfUs, 'e-203-2', 1, 2, 'Infected', [
      { id: 'ev-203-2a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 24100, size: Math.round(8.4 * GB), file: '/media/tv/The Last of Us/Season 01/TLOU.S01E02.2160p.mkv', addedDaysAgo: 108 },
    ]),
    createEp(lastOfUs, 'e-203-3', 1, 3, 'Long, Long Time', [
      { id: 'ev-203-3a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 25400, size: Math.round(10.6 * GB), file: '/media/tv/The Last of Us/Season 01/TLOU.S01E03.2160p.mkv', addedDaysAgo: 105 },
    ]),

    // Andor (Split show entry creates duplicate episodes as well)
    createEp(andorA, 'e-204a-1', 1, 1, 'Kassa', [
      { id: 'ev-204a-1a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 22100, size: Math.round(7.6 * GB), file: '/media/tv/Andor (2022)/Season 01/Andor.S01E01.2160p.DSNP.mkv', addedDaysAgo: 85 },
    ]),
    createEp(andorA, 'e-204a-2', 1, 2, 'That Would Be Me', [
      { id: 'ev-204a-2a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 21500, size: Math.round(6.8 * GB), file: '/media/tv/Andor (2022)/Season 01/Andor.S01E02.2160p.DSNP.mkv', addedDaysAgo: 85 },
    ]),
    createEp(andorA, 'e-204a-3', 1, 3, 'Reckoning', [
      { id: 'ev-204a-3a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 22900, size: Math.round(7.9 * GB), file: '/media/tv/Andor (2022)/Season 01/Andor.S01E03.2160p.DSNP.mkv', addedDaysAgo: 84 },
    ]),
    createEp(andorB, 'e-204b-1', 1, 1, 'Kassa', [
      { id: 'ev-204b-1a', res: '1080p', width: 1920, height: 1080, vCodec: 'h264', bitrate: 7400, size: Math.round(2.5 * GB), file: '/media/tv/Andor-Old/Season 01/Andor.S01E01.1080p.WEB.mkv', addedDaysAgo: 320 },
    ]),
    createEp(andorB, 'e-204b-2', 1, 2, 'That Would Be Me', [
      { id: 'ev-204b-2a', res: '1080p', width: 1920, height: 1080, vCodec: 'h264', bitrate: 7100, size: Math.round(2.2 * GB), file: '/media/tv/Andor-Old/Season 01/Andor.S01E02.1080p.WEB.mkv', addedDaysAgo: 320 },
    ]),

    // Dark
    createEp(dark, 'e-205-1', 1, 1, 'Secrets', [
      { id: 'ev-205-1a', res: '1080p', width: 1920, height: 1080, vCodec: 'hevc', bitrate: 6800, size: Math.round(2.8 * GB), file: '/media/tv/Dark/Season 01/Dark.S01E01.1080p.NF.mkv', addedDaysAgo: 290 },
    ]),
    createEp(dark, 'e-205-2', 1, 2, 'Lies', [
      { id: 'ev-205-2a', res: '1080p', width: 1920, height: 1080, vCodec: 'hevc', bitrate: 6500, size: Math.round(2.4 * GB), file: '/media/tv/Dark/Season 01/Dark.S01E02.1080p.NF.mkv', addedDaysAgo: 290 },
    ]),
    createEp(dark, 'e-205-3', 1, 3, 'Past and Present', [
      { id: 'ev-205-3a', res: '1080p', width: 1920, height: 1080, vCodec: 'hevc', bitrate: 6900, size: Math.round(2.7 * GB), file: '/media/tv/Dark/Season 01/Dark.S01E03.1080p.NF.mkv', addedDaysAgo: 288 },
    ]),

    // Silo
    createEp(silo, 'e-206-1', 1, 1, 'Freedom Day', [
      { id: 'ev-206-1a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 21800, size: Math.round(8.1 * GB), file: '/media/tv/Silo/Season 01/Silo.S01E01.2160p.ATVP.mkv', addedDaysAgo: 60 },
    ]),
    createEp(silo, 'e-206-2', 1, 2, 'Holston’s Pick', [
      { id: 'ev-206-2a', res: '4K', width: 3840, height: 2160, vCodec: 'hevc', bitrate: 20400, size: Math.round(7.4 * GB), file: '/media/tv/Silo/Season 01/Silo.S01E02.2160p.ATVP.mkv', addedDaysAgo: 58 },
    ]),
  ];

  // Aggregate show sizes
  recomputeShowAggregates(shows, episodes);

  // Silence unused warning check for MB
  void MB;

  return { libraries, movies, shows, episodes };
}

function recomputeShowAggregates(shows: MediaItem[], episodes: EpisodeItem[]): void {
  for (const show of shows) {
    const showEps = episodes.filter((e) => e.showRatingKey === show.ratingKey);
    show.leafCount = showEps.length;
    show.totalSize = showEps.reduce((sum, e) => sum + e.totalSize, 0);
    show.duplicateEpisodeCount = showEps.filter((e) => e.media.length > 1).length;
    const best = showEps
      .map((e) => e.highestResolution)
      .sort((a, b) => resolutionRank(b) - resolutionRank(a))[0];
    if (best) {
      show.highestResolution = best;
    }
  }
}

let activeStore: DemoStore = buildInitialDemoStore();

const DEMO_CORRUPT_RATING_KEYS = new Set(['m-114']);

export function isDemoCorruptRatingKey(ratingKey: string): boolean {
  return DEMO_CORRUPT_RATING_KEYS.has(ratingKey);
}

export function getDemoStore(): DemoStore {
  return activeStore;
}

export function resetDemoStore(): DemoStore {
  activeStore = buildInitialDemoStore();
  return activeStore;
}

export function deleteDemoMediaVersion(ratingKey: string, mediaId: string): { deletedSize: number } {
  const store = getDemoStore();

  const movie = store.movies.find((m) => m.ratingKey === ratingKey);
  if (movie) {
    const idx = movie.media.findIndex((v) => v.id === mediaId);
    if (idx === -1) throw new Error('Demo media version not found');
    const [removed] = movie.media.splice(idx, 1);
    movie.totalSize = movie.media.reduce((sum, v) => sum + v.size, 0);
    movie.mediaCount = movie.media.length;
    movie.hasDuplicates = movie.media.length > 1;
    const best = [...movie.media].sort((a, b) => resolutionRank(b.videoResolution) - resolutionRank(a.videoResolution))[0];
    movie.highestResolution = best?.videoResolution || 'Unknown';
    if (movie.media.length === 0) {
      store.movies = store.movies.filter((m) => m.ratingKey !== ratingKey);
    }
    return { deletedSize: removed.size };
  }

  const ep = store.episodes.find((e) => e.ratingKey === ratingKey);
  if (ep) {
    const idx = ep.media.findIndex((v) => v.id === mediaId);
    if (idx === -1) throw new Error('Demo episode media version not found');
    const [removed] = ep.media.splice(idx, 1);
    ep.totalSize = ep.media.reduce((sum, v) => sum + v.size, 0);
    ep.hasDuplicates = ep.media.length > 1;
    const best = [...ep.media].sort((a, b) => resolutionRank(b.videoResolution) - resolutionRank(a.videoResolution))[0];
    ep.highestResolution = best?.videoResolution || 'Unknown';
    if (ep.media.length === 0) {
      store.episodes = store.episodes.filter((e) => e.ratingKey !== ratingKey);
    }
    recomputeShowAggregates(store.shows, store.episodes);
    return { deletedSize: removed.size };
  }

  throw new Error('Demo item not found');
}

export function deleteDemoMetadataItem(ratingKey: string): { deletedSize: number } {
  const store = getDemoStore();

  const movieIdx = store.movies.findIndex((m) => m.ratingKey === ratingKey);
  if (movieIdx !== -1) {
    const [removed] = store.movies.splice(movieIdx, 1);
    return { deletedSize: removed.totalSize };
  }

  const showIdx = store.shows.findIndex((s) => s.ratingKey === ratingKey);
  if (showIdx !== -1) {
    const [removed] = store.shows.splice(showIdx, 1);
    store.episodes = store.episodes.filter((e) => e.showRatingKey !== ratingKey);
    return { deletedSize: removed.totalSize };
  }

  const epIdx = store.episodes.findIndex((e) => e.ratingKey === ratingKey);
  if (epIdx !== -1) {
    const [removed] = store.episodes.splice(epIdx, 1);
    recomputeShowAggregates(store.shows, store.episodes);
    return { deletedSize: removed.totalSize };
  }

  throw new Error('Demo item not found');
}

function escapeXml(str: string): string {
  return str
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;');
}

function wrapTitleLines(title: string, maxChars = 16): string[] {
  const words = title.split(/\s+/);
  const lines: string[] = [];
  let current = '';
  for (const word of words) {
    if (!current) {
      current = word;
    } else if (`${current} ${word}`.length <= maxChars) {
      current += ` ${word}`;
    } else {
      lines.push(current);
      current = word;
    }
  }
  if (current) lines.push(current);
  return lines.slice(0, 3);
}

export function generateDemoArtworkSvg(
  demoId: string,
  kind: 'poster' | 'art',
  title: string,
  year?: string
): string {
  const palette = PALETTES[demoId] || { bg1: '#1e1b4b', bg2: '#0f172a', accent: '#6366f1' };
  const safeTitle = title || 'PlexSweep Demo';
  const safeYear = year || '';

  if (kind === 'art') {
    return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1280 720" width="1280" height="720">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0%" stop-color="${palette.bg1}"/>
      <stop offset="100%" stop-color="${palette.bg2}"/>
    </linearGradient>
    <radialGradient id="glow" cx="75%" cy="30%" r="55%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.38"/>
      <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
    </radialGradient>
  </defs>
  <rect width="1280" height="720" fill="url(#g)"/>
  <rect width="1280" height="720" fill="url(#glow)"/>
  <circle cx="980" cy="220" r="240" fill="none" stroke="${palette.accent}" stroke-opacity="0.18" stroke-width="2"/>
  <circle cx="980" cy="220" r="160" fill="none" stroke="${palette.accent}" stroke-opacity="0.12" stroke-width="2"/>
  <path d="M0 580 Q 320 460 640 560 T 1280 510 L 1280 720 L 0 720 Z" fill="#020617" fill-opacity="0.45"/>
</svg>`;
  }

  const lines = wrapTitleLines(safeTitle, 14);
  const startY = 390 - (lines.length - 1) * 26;
  const textEls = lines
    .map(
      (line, i) =>
        `<text x="40" y="${startY + i * 48}" fill="#f8fafc" font-family="system-ui, -apple-system, sans-serif" font-weight="800" font-size="40" letter-spacing="-0.5">${escapeXml(line)}</text>`
    )
    .join('\n  ');

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 600" width="400" height="600">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0.8" y2="1">
      <stop offset="0%" stop-color="${palette.bg1}"/>
      <stop offset="100%" stop-color="${palette.bg2}"/>
    </linearGradient>
    <radialGradient id="orb" cx="72%" cy="24%" r="60%">
      <stop offset="0%" stop-color="${palette.accent}" stop-opacity="0.48"/>
      <stop offset="100%" stop-color="${palette.accent}" stop-opacity="0"/>
    </radialGradient>
    <linearGradient id="fade" x1="0" y1="0" x2="0" y2="1">
      <stop offset="40%" stop-color="#020617" stop-opacity="0"/>
      <stop offset="100%" stop-color="#020617" stop-opacity="0.88"/>
    </linearGradient>
  </defs>
  <rect width="400" height="600" fill="url(#bg)"/>
  <rect width="400" height="600" fill="url(#orb)"/>
  <circle cx="290" cy="145" r="115" fill="none" stroke="${palette.accent}" stroke-opacity="0.24" stroke-width="2"/>
  <circle cx="290" cy="145" r="72" fill="${palette.accent}" fill-opacity="0.1"/>
  <rect width="400" height="600" fill="url(#fade)"/>
  <rect x="40" y="${startY - 62}" width="54" height="5" rx="2.5" fill="${palette.accent}"/>
  ${textEls}
  ${
    safeYear
      ? `<text x="40" y="${startY + lines.length * 48 + 8}" fill="#cbd5e1" font-family="system-ui, -apple-system, sans-serif" font-weight="600" font-size="22" opacity="0.8">${escapeXml(safeYear)}</text>`
      : ''
  }
</svg>`;
}
