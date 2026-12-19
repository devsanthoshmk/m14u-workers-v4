import { buildDownloadLinks } from './des.mjs';

const HTML_ENTITIES = Object.freeze({
  '&amp;': '&',
  '&quot;': '"',
  '&#039;': "'",
  '&#39;': "'",
  '&lt;': '<',
  '&gt;': '>',
});

const HTML_ENTITY_RE = /&(?:amp|quot|#0?39|lt|gt);/g;

/** Decode JioSaavn HTML entities in a single pass without double-decoding. */
export function decodeEntities(value) {
  if (typeof value !== 'string' || !value) return '';
  return value.replace(HTML_ENTITY_RE, (entity) => HTML_ENTITIES[entity] ?? entity);
}

/** Decode legacy ODSkyler JioSaavn HTML entities (&amp;, &#039;, &quot;) sequentially. */
export function decodeLegacyEntities(value) {
  if (typeof value !== 'string' || !value) return '';
  return value
    .replace(/&amp;/g, '&')
    .replace(/&#039;/g, "'")
    .replace(/&quot;/g, '"');
}

function maybeDecode(value, decode) {
  if (typeof value !== 'string') return '';
  return decode ? decodeEntities(value) : value;
}

function maybeDecodeNullable(value, decode) {
  if (value === null || value === undefined || value === '') return null;
  const text = String(value);
  return decode ? decodeEntities(text) : text;
}

function safeJsonParse(raw) {
  if (typeof raw !== 'string' || !raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function normalizeOptionalLanguage(value) {
  if (typeof value !== 'string') return null;
  const normalized = value.trim().toLowerCase();
  return normalized || null;
}

function normalizeLanguageField(value, trimLanguage, fallbackLanguage = '') {
  if (typeof value !== 'string') return fallbackLanguage || '';
  if (!trimLanguage) return value;
  const trimmed = value.trim();
  return trimmed || fallbackLanguage || '';
}

function normalizeArtistGroups(artistMap, { decode = false, omitMissingArtists = !decode } = {}) {
  const source = artistMap && typeof artistMap === 'object' ? artistMap : {};
  const groups = {};
  const groupKeys = [
    ['primary', 'primary_artists'],
    ['featured', 'featured_artists'],
    ['all', 'artists'],
  ];
  for (const [outKey, srcKey] of groupKeys) {
    if (Array.isArray(source[srcKey])) {
      groups[outKey] = source[srcKey].map((a) => normalizeArtistMap(a, { decode }));
    } else if (!omitMissingArtists) {
      groups[outKey] = [];
    }
  }
  return groups;
}

/** Build 50x50, 150x150, 500x500 HTTPS image variants matching sumitkolhe format. */
export function createImageLinks(link) {
  if (Array.isArray(link)) return link;
  if (typeof link !== 'string' || !link) return [];
  const qualities = ['50x50', '150x150', '500x500'];
  return qualities.map((quality) => ({
    quality,
    url: link.replace(/150x150|50x50/, quality).replace(/^http:\/\//, 'https://'),
  }));
}

export function normalizeArtistMap(artist, { decode = false } = {}) {
  return {
    id: artist?.id ?? '',
    name: maybeDecode(artist?.name ?? '', decode),
    role: artist?.role ?? '',
    image: createImageLinks(artist?.image),
    type: artist?.type ?? 'artist',
    url: artist?.perma_url ?? artist?.url ?? '',
  };
}

export function normalizeSong(
  song,
  { decode = false, fallbackLanguage = null, omitMissingArtists = !decode, trimLanguage = decode } = {},
) {
  const more = song?.more_info && typeof song.more_info === 'object' ? song.more_info : {};
  const language = normalizeLanguageField(song?.language, trimLanguage, fallbackLanguage);
  const artists = normalizeArtistGroups(more.artistMap, { decode, omitMissingArtists });

  return {
    id: song?.id ?? '',
    name: maybeDecode(song?.title ?? song?.name ?? '', decode),
    type: song?.type ?? 'song',
    year: song?.year || null,
    releaseDate: more.release_date || null,
    duration: more.duration !== undefined && more.duration !== null && more.duration !== '' ? Number(more.duration) : null,
    label: maybeDecodeNullable(more.label, decode),
    explicitContent: song?.explicit_content === '1' || song?.explicit_content === true,
    playCount: song?.play_count !== undefined && song?.play_count !== null && song?.play_count !== '' ? Number(song.play_count) : null,
    language,
    hasLyrics: more.has_lyrics === 'true',
    lyricsId: more.lyrics_id || null,
    url: song?.perma_url ?? song?.url ?? '',
    copyright: maybeDecodeNullable(more.copyright_text, decode),
    album: {
      id: more.album_id || null,
      name: maybeDecodeNullable(more.album, decode),
      url: more.album_url || null,
    },
    artists,
    image: createImageLinks(song?.image),
    downloadUrl: more.encrypted_media_url
      ? buildDownloadLinks(more.encrypted_media_url)
      : Array.isArray(song?.downloadUrl)
        ? song.downloadUrl
        : [],
  };
}

export function normalizeAlbum(
  album,
  { decode = false, omitMissingArtists = !decode, trimLanguage = decode } = {},
) {
  const more = album?.more_info && typeof album.more_info === 'object' ? album.more_info : {};

  return {
    id: album?.id ?? '',
    name: maybeDecode(album?.title ?? '', decode),
    description: maybeDecode(album?.header_desc ?? '', decode),
    type: album?.type ?? 'album',
    year: album?.year ? Number(album.year) : null,
    playCount: album?.play_count ? Number(album.play_count) : null,
    language: normalizeLanguageField(album?.language, trimLanguage),
    explicitContent: album?.explicit_content === '1',
    url: album?.perma_url ?? '',
    songCount: more.song_count ? Number(more.song_count) : null,
    artists: normalizeArtistGroups(more.artistMap, { decode, omitMissingArtists }),
    image: createImageLinks(album?.image),
    songs: Array.isArray(album?.list) ? album.list.map((s) => normalizeSong(s, { decode })) : null,
  };
}

export function parseProviderCount(value) {
  if (typeof value === 'string' && /^\d+$/.test(value.trim())) {
    value = Number(value);
  }
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

export function normalizePlaylist(playlist, { decode = false, trimLanguage = decode } = {}) {
  const more = playlist?.more_info && typeof playlist.more_info === 'object' ? playlist.more_info : {};
  return {
    id: playlist?.id ?? '',
    name: maybeDecode(playlist?.title ?? '', decode),
    description:
      playlist?.header_desc !== undefined && playlist?.header_desc !== null
        ? maybeDecode(playlist.header_desc, decode)
        : null,
    type: playlist?.type ?? 'playlist',
    year: playlist?.year ? Number(playlist.year) : null,
    playCount: playlist?.play_count ? Number(playlist.play_count) : null,
    language: normalizeLanguageField(playlist?.language, trimLanguage),
    explicitContent: playlist?.explicit_content === '1',
    url: playlist?.perma_url ?? '',
    songCount: parseProviderCount(playlist?.list_count),
    artists: Array.isArray(more.artists) ? more.artists.map((a) => normalizeArtistMap(a, { decode })) : null,
    image: createImageLinks(playlist?.image),
    songs: Array.isArray(playlist?.list) ? playlist.list.map((s) => normalizeSong(s, { decode })) : null,
  };
}

export function normalizeArtist(artist, { decode = false } = {}) {
  return {
    id: artist?.artistId || artist?.id || '',
    name: maybeDecode(artist?.name ?? '', decode),
    url: artist?.urls?.overview || artist?.perma_url || '',
    type: artist?.type ?? 'artist',
    followerCount: artist?.follower_count ? Number(artist.follower_count) : null,
    fanCount: artist?.fan_count || null,
    isVerified: artist?.isVerified ?? null,
    dominantLanguage: artist?.dominantLanguage || null,
    dominantType: artist?.dominantType || null,
    bio: artist?.bio ? safeJsonParse(artist.bio) : null,
    dob: artist?.dob || null,
    fb: artist?.fb || null,
    twitter: artist?.twitter || null,
    wiki: artist?.wiki || null,
    availableLanguages: Array.isArray(artist?.availableLanguages) ? artist.availableLanguages : [],
    isRadioPresent: artist?.isRadioPresent ?? null,
    image: createImageLinks(artist?.image),
    topSongs: Array.isArray(artist?.topSongs) ? artist.topSongs.map((s) => normalizeSong(s, { decode })) : null,
    topAlbums: Array.isArray(artist?.topAlbums) ? artist.topAlbums.map((a) => normalizeAlbum(a, { decode })) : null,
    singles: Array.isArray(artist?.singles) ? artist.singles.map((s) => normalizeSong(s, { decode })) : null,
    similarArtists: Array.isArray(artist?.similarArtists)
      ? artist.similarArtists.map((similar) => ({
          id: similar?.id ?? '',
          name: maybeDecode(similar?.name ?? '', decode),
          url: similar?.perma_url ?? '',
          image: createImageLinks(similar?.image_url),
          languages: similar?.languages ? safeJsonParse(similar.languages) : null,
          wiki: similar?.wiki ?? '',
          dob: similar?.dob ?? '',
          fb: similar?.fb ?? '',
          twitter: similar?.twitter ?? '',
          isRadioPresent: Boolean(similar?.isRadioPresent),
          type: similar?.type ?? 'artist',
          dominantType: similar?.dominantType ?? '',
          aka: similar?.aka ?? '',
          bio: similar?.bio ? safeJsonParse(similar.bio) : null,
          similarArtists: similar?.similar ? safeJsonParse(similar.similar) : null,
        }))
      : null,
  };
}

export function normalizeSearch(search, { decode = false, trimLanguage = decode } = {}) {
  const mapTopOrSong = (item) => ({
    id: item?.id ?? '',
    title: maybeDecode(item?.title ?? '', decode),
    image: createImageLinks(item?.image),
    album: maybeDecode(item?.more_info?.album ?? '', decode),
    url: item?.perma_url ?? '',
    type: item?.type ?? '',
    language: normalizeLanguageField(item?.more_info?.language, trimLanguage),
    description: maybeDecode(item?.description ?? '', decode),
    primaryArtists: maybeDecode(item?.more_info?.primary_artists ?? '', decode),
    singers: maybeDecode(item?.more_info?.singers ?? '', decode),
  });

  return {
    topQuery: {
      results: Array.isArray(search?.topquery?.data) ? search.topquery.data.map(mapTopOrSong) : [],
      position: search?.topquery?.position ?? 0,
    },
    songs: {
      results: Array.isArray(search?.songs?.data) ? search.songs.data.map(mapTopOrSong) : [],
      position: search?.songs?.position ?? 0,
    },
    albums: {
      results: Array.isArray(search?.albums?.data)
        ? search.albums.data.map((album) => ({
            id: album?.id ?? '',
            title: maybeDecode(album?.title ?? '', decode),
            image: createImageLinks(album?.image),
            artist: maybeDecode(album?.more_info?.music ?? '', decode),
            url: album?.perma_url ?? '',
            type: album?.type ?? 'album',
            description: maybeDecode(album?.description ?? '', decode),
            year: album?.more_info?.year ?? '',
            songIds: album?.more_info?.song_pids ?? '',
            language: normalizeLanguageField(album?.more_info?.language, trimLanguage),
          }))
        : [],
      position: search?.albums?.position ?? 0,
    },
    artists: {
      results: Array.isArray(search?.artists?.data)
        ? search.artists.data.map((artist) => ({
            id: artist?.id ?? '',
            title: maybeDecode(artist?.title ?? '', decode),
            image: createImageLinks(artist?.image),
            type: artist?.type ?? 'artist',
            description: maybeDecode(artist?.description ?? '', decode),
            position: artist?.position ?? 0,
          }))
        : [],
      position: search?.artists?.position ?? 0,
    },
    playlists: {
      results: Array.isArray(search?.playlists?.data)
        ? search.playlists.data.map((playlist) => ({
            id: playlist?.id ?? '',
            title: maybeDecode(playlist?.title ?? '', decode),
            image: createImageLinks(playlist?.image),
            url: playlist?.perma_url ?? '',
            type: playlist?.type ?? 'playlist',
            language: normalizeLanguageField(playlist?.more_info?.language, trimLanguage),
            description: maybeDecode(playlist?.description ?? '', decode),
          }))
        : [],
      position: search?.playlists?.position ?? 0,
    },
  };
}

function formatLegacyVercelArtist(artist) {
  const permaUrl = artist?.perma_url || '';
  const artistToken = permaUrl.split('/').pop() || '';
  return {
    id: artist?.id,
    artist_token: artistToken,
    name: decodeLegacyEntities(artist?.name || ''),
    image: artist?.image || '',
    perma_url: permaUrl,
  };
}

/** Format `/api/search/songs` results with exact legacy ODSkyler + Vercel parity. */
export function normalizeLegacyVercelSearchSongs(payload, limit) {
  const results = Array.isArray(payload?.results)
    ? payload.results
        .filter((item) => item && typeof item === 'object' && item.type === 'song')
        .slice(0, limit)
        .map((song) => {
          const more = song?.more_info && typeof song.more_info === 'object' ? song.more_info : {};
          const duration = more.duration || '';
          const primaryArtists = Array.isArray(more.artistMap?.primary_artists)
            ? more.artistMap.primary_artists.map(formatLegacyVercelArtist)
            : [];
          return {
            id: song.id,
            name: decodeLegacyEntities(song.title ?? ''),
            duration,
            language: song.language,
            url: song.perma_url || '',
            image: typeof song.image === 'string' ? [{ url: song.image }] : [],
            artists: { primary: primaryArtists },
            album: { name: decodeLegacyEntities(more.album || '') },
          };
        })
    : [];
  return { results };
}

function normalizeSearchStart(rawStart, preserveTotals = false) {
  const num = Number(rawStart || 0);
  if (!Number.isFinite(num) || num < 0) return 0;
  return preserveTotals && rawStart !== undefined ? rawStart : num;
}

export function normalizeSearchSongs(payload, limit, { decode = false, preserveTotals = false } = {}) {
  const results = Array.isArray(payload?.results)
    ? payload.results
        .filter((item) => item && typeof item === 'object' && (!decode || !item.type || item.type === 'song'))
        .slice(0, limit)
        .map((song) => normalizeSong(song, { decode }))
    : [];
  return {
    total: preserveTotals ? payload?.total : Number(payload?.total || 0),
    start: normalizeSearchStart(payload?.start, preserveTotals),
    results,
  };
}

export function normalizeSearchAlbums(
  payload,
  limit,
  { decode = false, omitMissingArtists = !decode, trimLanguage = decode } = {},
) {
  const results = Array.isArray(payload?.results)
    ? payload.results.slice(0, limit).map((item) => ({
        id: item?.id ?? '',
        name: maybeDecode(item?.title ?? '', decode),
        description: maybeDecode(item?.header_desc ?? '', decode),
        url: item?.perma_url ?? '',
        year: item?.year ? Number(item.year) : null,
        type: item?.type ?? 'album',
        playCount: item?.play_count ? Number(item.play_count) : null,
        language: normalizeLanguageField(item?.language, trimLanguage),
        explicitContent: item?.explicit_content === '1',
        artists: normalizeArtistGroups(item?.more_info?.artistMap, { decode, omitMissingArtists }),
        image: createImageLinks(item?.image),
      }))
    : [];
  return {
    total: Number(payload?.total || 0),
    start: normalizeSearchStart(payload?.start),
    results,
  };
}

export function normalizeSearchArtists(payload, limit, { decode = false, preserveTotals = !decode } = {}) {
  const results = Array.isArray(payload?.results)
    ? payload.results.slice(0, limit).map((artist) => normalizeArtistMap(artist, { decode }))
    : [];
  return {
    total: preserveTotals && payload?.total !== undefined ? payload.total : Number(payload?.total || 0),
    start: normalizeSearchStart(payload?.start, preserveTotals),
    results,
  };
}

export function normalizeSearchPlaylists(payload, limit, { decode = false, trimLanguage = decode } = {}) {
  const results = Array.isArray(payload?.results)
    ? payload.results.slice(0, limit).map((item) => ({
        id: item?.id ?? '',
        name: maybeDecode(item?.title ?? '', decode),
        type: item?.type ?? 'playlist',
        image: createImageLinks(item?.image),
        url: item?.perma_url ?? '',
        songCount: item?.more_info?.song_count ? Number(item.more_info.song_count) : null,
        language: normalizeLanguageField(item?.more_info?.language, trimLanguage),
        explicitContent: item?.explicit_content === '1',
      }))
    : [];
  return {
    total: Number(payload?.total || 0),
    start: normalizeSearchStart(payload?.start),
    results,
  };
}

export function normalizePlaylistSummary(item, { decode = true, fallbackLanguage = null } = {}) {
  const rawLang = item?.language ?? item?.more_info?.language ?? fallbackLanguage;
  const id = typeof item?.id === 'string' ? item.id : typeof item?.listid === 'string' ? item.listid : '';
  return {
    id,
    name: maybeDecode(item?.title ?? item?.name ?? item?.listname ?? '', decode),
    url: typeof item?.perma_url === 'string' ? item.perma_url : typeof item?.url === 'string' ? item.url : '',
    image: createImageLinks(item?.image),
    language: normalizeOptionalLanguage(rawLang),
  };
}

export function normalizeAlbumSummary(item, { decode = true, fallbackLanguage = null } = {}) {
  const rawLang = item?.language ?? item?.more_info?.language ?? fallbackLanguage;
  const id = typeof item?.id === 'string' ? item.id : typeof item?.albumid === 'string' ? item.albumid : '';
  return {
    id,
    name: maybeDecode(item?.title ?? item?.name ?? '', decode),
    url: typeof item?.perma_url === 'string' ? item.perma_url : typeof item?.url === 'string' ? item.url : '',
    image: createImageLinks(item?.image),
    language: normalizeOptionalLanguage(rawLang),
  };
}

function dedupeById(items) {
  const seen = new Set();
  const out = [];
  for (const item of items) {
    if (!item?.id || seen.has(item.id)) continue;
    seen.add(item.id);
    out.push(item);
  }
  return out;
}

function isPlainObject(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function isValidDiscoveryItem(item) {
  if (!isPlainObject(item)) return false;
  if (typeof item.id !== 'string' || item.id.trim().length === 0) return false;
  const rawTitle = item.title ?? item.name;
  return typeof rawTitle === 'string';
}

const BROWSE_MODULE_KEYS = [
  'charts',
  'new_trending',
  'new_albums',
  'browse_discover',
  'top_playlists',
  'promo:vx:data:76',
];

export function isValidTrendingPayload(payload) {
  if (Array.isArray(payload)) {
    return payload.every(isValidDiscoveryItem);
  }
  if (!isPlainObject(payload)) return false;
  const arrayKeys = ['data', 'songs', 'playlists', 'albums'];
  let hasValidArray = false;
  for (const key of arrayKeys) {
    if (payload[key] !== undefined && payload[key] !== null) {
      if (!Array.isArray(payload[key]) || !payload[key].every(isValidDiscoveryItem)) return false;
      hasValidArray = true;
    }
  }
  return hasValidArray;
}

export function isValidBrowseModulePayload(payload) {
  if (!isPlainObject(payload)) return false;
  let hasKnownArray = false;
  for (const key of BROWSE_MODULE_KEYS) {
    if (payload[key] !== undefined && payload[key] !== null) {
      if (!Array.isArray(payload[key]) || !payload[key].every(isValidDiscoveryItem)) return false;
      hasKnownArray = true;
    }
  }
  return hasKnownArray;
}

export function isValidBrowseChartsPayload(payload) {
  if (Array.isArray(payload)) return payload.every(isValidDiscoveryItem);
  if (!isPlainObject(payload)) return false;
  if (payload.charts !== undefined && payload.charts !== null) {
    return Array.isArray(payload.charts) && payload.charts.every(isValidDiscoveryItem);
  }
  if (payload.data !== undefined && payload.data !== null) {
    return Array.isArray(payload.data) && payload.data.every(isValidDiscoveryItem);
  }
  return false;
}

function extractTrendingEntries(payload) {
  if (Array.isArray(payload)) return payload;
  if (Array.isArray(payload?.data)) return payload.data;
  const combined = [];
  if (Array.isArray(payload?.songs)) combined.push(...payload.songs);
  if (Array.isArray(payload?.playlists)) combined.push(...payload.playlists);
  if (Array.isArray(payload?.albums)) combined.push(...payload.albums);
  return combined;
}

function extractItemLanguages(item) {
  const raw = item?.language ?? item?.more_info?.language ?? null;
  if (typeof raw !== 'string') return [];
  return raw
    .split(',')
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
}

export function isContradictingTrendingItem(item, queryLanguage) {
  const expectedLang = normalizeOptionalLanguage(queryLanguage);
  if (!expectedLang || !item || typeof item !== 'object') return false;
  const itemLangs = extractItemLanguages(item);
  if (itemLangs.length === 0) return false;
  return !itemLangs.includes(expectedLang);
}

export function hasOnlyContradictingTrendingItems(payload, queryLanguage) {
  const expectedLang = normalizeOptionalLanguage(queryLanguage);
  if (!expectedLang) return false;
  const entries = extractTrendingEntries(payload);
  if (entries.length === 0) return false;
  return entries.every((item) => isContradictingTrendingItem(item, expectedLang));
}

export function normalizeTrendingResponse({
  trendingPayloads = [],
  launchData = null,
  languages = [],
  requestedLanguages = languages,
  failedLanguages = [],
  type = null,
} = {}) {
  const songs = [];
  const playlists = [];
  const albums = [];
  const allowedLangSet = new Set(
    (Array.isArray(languages) ? languages : [])
      .map((l) => normalizeOptionalLanguage(l))
      .filter(Boolean),
  );

  const isAllowedForQuery = (item, queryLanguage) => {
    if (queryLanguage) {
      return !isContradictingTrendingItem(item, queryLanguage);
    }
    if (allowedLangSet.size === 0) return true;
    const itemLangs = extractItemLanguages(item);
    if (itemLangs.length === 0) return true;
    return itemLangs.some((lang) => allowedLangSet.has(lang));
  };

  const addItem = (item, queryLanguage = null) => {
    if (!item || typeof item !== 'object') return;
    if (!isAllowedForQuery(item, queryLanguage)) return;
    const itemType = String(item.type || '').toLowerCase();
    if (itemType === 'song') {
      songs.push(normalizeSong(item, { decode: true, fallbackLanguage: null }));
    } else if (itemType === 'playlist') {
      playlists.push(normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null }));
    } else if (itemType === 'album') {
      albums.push(normalizeAlbumSummary(item, { decode: true, fallbackLanguage: null }));
    }
  };

  for (const entry of trendingPayloads) {
    const entryLanguage = entry?.language ?? null;
    for (const item of extractTrendingEntries(entry?.payload)) {
      addItem(item, entryLanguage);
    }
  }

  if (launchData !== null && launchData !== undefined) {
    if (!isPlainObject(launchData)) {
      throw new TypeError('Malformed launchData payload');
    }
    for (const key of ['new_trending', 'top_playlists', 'new_albums']) {
      if (launchData[key] !== undefined && launchData[key] !== null) {
        if (!Array.isArray(launchData[key]) || !launchData[key].every(isValidDiscoveryItem)) {
          throw new TypeError(`Malformed launchData.${key} payload`);
        }
      }
    }
    for (const item of Array.isArray(launchData.new_trending) ? launchData.new_trending : []) {
      addItem(item, null);
    }
    for (const item of Array.isArray(launchData.top_playlists) ? launchData.top_playlists : []) {
      if (isAllowedForQuery(item, null)) {
        playlists.push(normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null }));
      }
    }
    for (const item of Array.isArray(launchData.new_albums) ? launchData.new_albums : []) {
      if (isAllowedForQuery(item, null)) {
        albums.push(normalizeAlbumSummary(item, { decode: true, fallbackLanguage: null }));
      }
    }
  }

  return {
    languages,
    requestedLanguages,
    failedLanguages,
    partial: failedLanguages.length > 0,
    songs: type && type !== 'songs' ? [] : dedupeById(songs),
    playlists: type && type !== 'playlists' ? [] : dedupeById(playlists),
    albums: type && type !== 'albums' ? [] : dedupeById(albums),
  };
}

function classifyBrowseChannel(channel) {
  const subType = String(channel?.more_info?.sub_type || channel?.sub_type || '').toLowerCase();
  if (subType === 'music_plus') return 'music_plus';
  const tags = channel?.more_info?.tags;
  if (subType === 'mood' || (Array.isArray(tags?.mood) && tags.mood.length > 0)) return 'mood';
  if (subType === 'genre' || (Array.isArray(tags?.genre) && tags.genre.length > 0)) return 'genre';
  return null;
}

function collectChannelTags(channel, kind) {
  const values = [];
  const rawTags = channel?.more_info?.tags?.[kind];
  if (Array.isArray(rawTags)) {
    for (const tag of rawTags) {
      if (typeof tag === 'string' && tag.trim()) values.push(tag.trim().toLowerCase());
    }
  }
  if (typeof channel?.title === 'string' && channel.title.trim()) {
    values.push(decodeEntities(channel.title).trim().toLowerCase());
  }
  return new Set(values);
}

function itemMatchesChannel(item, tagSet, kind) {
  const tags = item?.more_info?.tags?.[kind];
  if (Array.isArray(tags)) {
    for (const tag of tags) {
      if (typeof tag === 'string' && tagSet.has(tag.trim().toLowerCase())) return true;
    }
  }
  const subType = String(item?.more_info?.sub_type || '').toLowerCase();
  if (subType === kind && typeof item?.subtitle === 'string') {
    if (tagSet.has(item.subtitle.trim().toLowerCase())) return true;
  }
  return false;
}

export function normalizeBrowseResponse({
  launchData = null,
  browseModules = null,
  chartsData = null,
  languages = [],
  type = null,
} = {}) {
  const rawCharts = Array.isArray(chartsData)
    ? chartsData
    : Array.isArray(chartsData?.charts)
      ? chartsData.charts
      : Array.isArray(chartsData?.data)
        ? chartsData.data
        : Array.isArray(launchData?.charts)
          ? launchData.charts
          : [];

  const charts = type && type !== 'charts'
    ? []
    : dedupeById(rawCharts.map((item) => normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null })));

  const rawFeatured = [
    ...(Array.isArray(launchData?.top_playlists) ? launchData.top_playlists : []),
    ...(Array.isArray(browseModules?.top_playlists) ? browseModules.top_playlists : []),
  ];
  const featuredPlaylists = type && type !== 'featuredPlaylists'
    ? []
    : dedupeById(rawFeatured.map((item) => normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null })));

  const promoPlaylists = [
    ...(Array.isArray(launchData?.['promo:vx:data:76']) ? launchData['promo:vx:data:76'] : []),
    ...(Array.isArray(browseModules?.['promo:vx:data:76']) ? browseModules['promo:vx:data:76'] : []),
  ].filter((item) => item && typeof item === 'object' && (!item.type || item.type === 'playlist'));

  const discoverChannels = [
    ...(Array.isArray(launchData?.browse_discover) ? launchData.browse_discover : []),
    ...(Array.isArray(browseModules?.browse_discover) ? browseModules.browse_discover : []),
  ];

  const moods = [];
  const genres = [];
  const usedPromoIds = new Set();

  for (const channel of discoverChannels) {
    const kind = classifyBrowseChannel(channel);
    if (kind !== 'mood' && kind !== 'genre') continue;
    const tagSet = collectChannelTags(channel, kind);
    const embedded = Array.isArray(channel?.items)
      ? channel.items
      : Array.isArray(channel?.list)
        ? channel.list
        : [];
    const matchedPromo = promoPlaylists.filter((item) => itemMatchesChannel(item, tagSet, kind));
    for (const p of matchedPromo) {
      if (p?.id) usedPromoIds.add(p.id);
    }
    const items = dedupeById(
      [...embedded, ...matchedPromo].map((item) =>
        normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null }),
      ),
    );
    const moduleObj = {
      id: String(channel?.id ?? ''),
      name: decodeEntities(channel?.title ?? channel?.name ?? ''),
      items,
    };
    if (!moduleObj.id || !moduleObj.name) continue;
    if (kind === 'mood') moods.push(moduleObj);
    else genres.push(moduleObj);
  }

  // Group any tagged promo:vx:data:76 playlists that were not matched to a channel
  const extraMoodItems = [];
  const extraGenreItems = [];
  for (const item of promoPlaylists) {
    if (!item?.id || usedPromoIds.has(item.id)) continue;
    const subType = String(item?.more_info?.sub_type || '').toLowerCase();
    const hasMoodTags = Array.isArray(item?.more_info?.tags?.mood) && item.more_info.tags.mood.length > 0;
    const hasGenreTags = Array.isArray(item?.more_info?.tags?.genre) && item.more_info.tags.genre.length > 0;
    if (subType === 'mood' || hasMoodTags) {
      extraMoodItems.push(normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null }));
    } else if (subType === 'genre' || hasGenreTags) {
      extraGenreItems.push(normalizePlaylistSummary(item, { decode: true, fallbackLanguage: null }));
    }
  }
  if (extraMoodItems.length > 0) {
    moods.push({ id: 'promo-moods', name: 'Moods', items: dedupeById(extraMoodItems) });
  }
  if (extraGenreItems.length > 0) {
    genres.push({ id: 'promo-genres', name: 'Genres', items: dedupeById(extraGenreItems) });
  }

  return {
    languages,
    charts,
    moods: type && type !== 'moods' ? [] : dedupeById(moods),
    genres: type && type !== 'genres' ? [] : dedupeById(genres),
    featuredPlaylists,
  };
}
