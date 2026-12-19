import type { TrackItem } from '../../types/music.js';
import { resolveArchive, searchArchive, suggestArchive } from './archiveCatalog.js';
import { ProviderBudget, ProviderTimeout } from '../providerBudget.js';
import { nonSong } from './musicSearchFilter.js';

export interface OpenCatalogOptions {
  openverseToken?: string;
}

const commons = 'https://commons.wikimedia.org';
const audius = 'https://api.audius.co/v1/tracks';
const openverse = 'https://api.openverse.org/v1/audio/';
const freeToUse = 'https://api.freetouse.com/v3/music/tracks';
const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const userAgent = 'M14U/1.0 (https://github.com/devsanthoshmk/m14u-workers-v4)';
const commonsHeaders = { 'Api-User-Agent': userAgent };
const numericId = /^[1-9]\d{0,11}$/;
const audiusId = /^[A-Za-z0-9]{1,24}$/;

const FEATURED_OPEN_PICKS = [
  'freetouse:db409ac0-930a-4f4f-bff3-a63278673a6f',
  'audius:ng9rl',
  'archive:intheheartofthedivide_20250214:01_Divide.mp3',
  'openverse:1a799f3d-527d-47f8-b222-33d4c619f94c',
  'freetouse:4174a3ca-c40c-41a7-8bfa-67c259eac7c1',
  'audius:abkvg',
  'archive:sputnikrecords051:01%20-%20%D0%A1%D0%BF%D1%83%D1%82%D0%BD%D0%B8%D0%BA%20-%20%D0%B2%D0%BE%D0%BB%D0%BA.MP3',
  'openverse:7d573956-f2f0-457a-9ed6-3b2de0280c4e',
  'freetouse:7c153ab0-cf52-4ae2-8402-b0f96eddc0f3',
  'freetouse:fc95e0bb-e942-4c4b-874b-a194fd200cf3',
];

function openverseHeaders(token?: string): Record<string, string> {
  const headers: Record<string, string> = {
    Accept: 'application/json',
    'User-Agent': userAgent,
  };
  const trimmed = token?.trim();
  if (trimmed) headers.Authorization = `Bearer ${trimmed}`;
  return headers;
}
type OpenTrack = TrackItem & { sourceUrl: string };
type Recording = OpenTrack & { url: string; mime: string; encoding: string };

function recordingMetadata(track: Recording): OpenTrack {
  const metadata: OpenTrack & Partial<Pick<Recording, 'url' | 'mime' | 'encoding'>> = { ...track };
  delete metadata.url;
  delete metadata.mime;
  delete metadata.encoding;
  return metadata;
}

type IndexedAudio = { id: string; title: string; creator: string; category: string; source: string; url: string;
  duration: number; license_url?: string; foreign_landing_url?: string; tags?: { name?: string }[] };
type FreeTrack = { id: string; title: string; genre?: string; status: number; is_premium: boolean; duration: number;
  artists?: [number, { name: string }][]; files?: { mp3?: string }; thumbnails?: { md?: string } };

function mp3(id: string, title: string, author: string, duration: number, url: string, sourceUrl: string,
  attribution: { licenseUrl?: string; licenseLabel?: string; img?: string; tags?: string[] }): Recording | null {
  if (!title?.trim() || !author?.trim() || !Number.isFinite(duration) || duration < 60 || nonSong.test(`${title} ${author}`)) return null;
  const seconds = Math.floor(duration);
  return { id, title, author, authorId: '', type: 'song', durationSec: seconds,
    duration: `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`,
    url, sourceUrl, mime: 'audio/mpeg', encoding: 'mp3', ...attribution };
}

function indexedTrack(track: IndexedAudio): Recording | null {
  const license = licenseUrl(track?.license_url);
  // Only use the known full-track Jamendo URLs, not sound-effect previews or arbitrary index links.
  if (!license || track.category !== 'music' || track.source !== 'jamendo' || !uuid.test(track.id) ||
      !/^https:\/\/prod-\d+\.storage\.jamendo\.com\/\?trackid=\d+&format=mp32$/.test(track.url)) return null;
  const sourceUrl = track.foreign_landing_url;
  if (!sourceUrl || !/^https:\/\/(?:www\.)?jamendo\.com\/track\/\d+(?:\/[^?#]*)?$/.test(sourceUrl)) return null;
  return mp3(`openverse:${track.id}`, track.title, track.creator, track.duration / 1000, track.url, sourceUrl, {
    licenseUrl: license,
    tags: tags(Array.isArray(track.tags) ? track.tags.slice(0, 16).map(tag => tag?.name) : []),
  });
}

function freeTrack(track: FreeTrack): Recording | null {
  const url = track?.files?.mp3;
  if (!track || !uuid.test(track.id) || track.status !== 1 || track.is_premium !== false ||
      !url?.startsWith('https://eu.data.freetouse.com/music/tracks/')) return null;
  return mp3(`freetouse:${track.id}`, track.title, track.artists?.map(([, artist]) => artist.name).join(', ') ?? '',
    track.duration, url, 'https://freetouse.com/music', {
      licenseUrl: 'https://freetouse.com/license', licenseLabel: 'Free To Use (noncommercial)', tags: tags([track.genre]),
      img: track.thumbnails?.md?.startsWith('https://eu.data.freetouse.com/') ? track.thumbnails.md : undefined,
    });
}

async function json<T>(budget: ProviderBudget, url: string, headers?: Record<string, string>): Promise<T | null> {
  const response = await budget.fetch(url, { headers });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error('Open music provider unavailable');
  return await response.json() as T;
}

function licenseUrl(url?: string) {
  const value = url?.replace(/^http:/, 'https:').replace(/\/$/, '');
  return value && /^https:\/\/creativecommons\.org\/(?:licenses\/(?:by|by-sa)\/[1-4]\.0|publicdomain\/(?:zero|mark)\/1\.0)$/.test(value) ? `${value}/` : null;
}

type CommonsPage = {
  pageid: number; index?: number; title: string;
  imageinfo?: { url: string; mime: string; extmetadata?: Record<string, { value?: string }> }[];
};

async function commonsTracks(budget: ProviderBudget, query: Record<string, string>): Promise<Recording[]> {
  const params = new URLSearchParams({ action: 'query', format: 'json', formatversion: '2', prop: 'imageinfo',
    iiprop: 'url|mime|extmetadata', iiextmetadatafilter: 'LicenseUrl|Artist', ...query });
  const result = await json<{ query?: { pages?: CommonsPage[] }; error?: unknown }>(budget, `${commons}/w/api.php?${params}`, commonsHeaders);
  if (result?.error) throw new Error('Commons query failed');
  return (result?.query?.pages ?? []).sort((a, b) => (a.index ?? 0) - (b.index ?? 0)).flatMap(page => {
    const file = page.imageinfo?.[0];
    const license = licenseUrl(file?.extmetadata?.LicenseUrl?.value);
    if (!file || !license || !numericId.test(String(page.pageid)) || !file.url?.startsWith('https://upload.wikimedia.org/') || !page.title?.startsWith('File:')) return [];
    const ogg = ['audio/ogg', 'application/ogg'].includes(file.mime) && /\.(?:ogg|oga|opus)$/i.test(page.title);
    if (file.mime !== 'audio/mpeg' && !ogg) return [];
    return [{ id: `commons:${page.pageid}`, type: 'song', title: page.title.slice(5).replace(/\.[^.]+$/, ''),
      author: file.extmetadata?.Artist?.value?.replace(/<[^>]*>/g, '').trim() || 'Wikimedia Commons', authorId: '', duration: '',
      sourceUrl: `${commons}/?curid=${page.pageid}`, licenseUrl: license,
      url: file.url, mime: ogg ? 'audio/ogg' : 'audio/mpeg', encoding: ogg ? 'ogg' : 'mp3' }];
  });
}

type AudiusTrack = { id: string; title: string; permalink?: string; duration?: number; license?: string; is_streamable?: boolean;
  genre?: string; mood?: string; tags?: string; access?: { stream?: boolean }; user?: { id?: string; name?: string };
  artwork?: { '150x150'?: string; '480x480'?: string } };

function audiusTrack(track: AudiusTrack): Recording | null {
  if (!track?.is_streamable || track.access?.stream !== true || !audiusId.test(track.id) || !track.title) return null;
  // Audius labels do not specify a CC version. Use their canonical track page
  // for the exact terms rather than inventing a versioned license URL.
  if (!['Attribution CC BY', 'Attribution-ShareAlike CC BY-SA', 'CC0'].includes(track.license ?? '')) return null;
  if (!track.permalink || !/^\/[\w.-]+\/[^/?#\\]+$/.test(track.permalink)) return null;
  const sourceUrl = `https://audius.co${track.permalink}`;
  const art = track.artwork?.['480x480'] ?? track.artwork?.['150x150'];
  const seconds = Number.isFinite(track.duration) && track.duration! > 0 ? Math.floor(track.duration!) : null;
  return { id: `audius:${track.id}`, type: 'song', title: track.title, author: track.user?.name || 'Audius', authorId: '',
    duration: seconds ? `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}` : '', durationSec: seconds,
    img: art?.startsWith('https://') ? art : undefined, sourceUrl, licenseLabel: track.license,
    tags: tags([...(typeof track.tags === 'string' ? track.tags.split(',').slice(0, 16) : []), track.genre, track.mood]),
    url: `${audius}/${track.id}/stream`, mime: 'audio/mpeg', encoding: 'mp3' };
}

function searchSongProviders(budget: ProviderBudget, q: string, options?: OpenCatalogOptions) {
  const ovHeaders = openverseHeaders(options?.openverseToken);
  return [
    json<{ data?: AudiusTrack[] }>(budget, `${audius}/search?${new URLSearchParams({ query: q, limit: '30' })}`)
      .then(result => (result?.data ?? []).flatMap(track => audiusTrack(track) ?? [])),
    json<{ results?: IndexedAudio[] }>(budget, `${openverse}?${new URLSearchParams({ q, category: 'music', source: 'jamendo', license: 'by,by-sa,cc0,pdm', page_size: '12', format: 'json' })}`, ovHeaders)
      .then(result => (result?.results ?? []).flatMap(track => indexedTrack(track) ?? [])),
    json<{ data?: FreeTrack[] }>(budget, `${freeToUse}/search?${new URLSearchParams({ query: q, limit: '12' })}`)
      .then(result => (result?.data ?? []).flatMap(track => freeTrack(track) ?? [])),
  ];
}

const normalize = (value: string) => value.normalize('NFKC').trim().toLowerCase();
const tags = (values: unknown[]) => [...new Set(values.flatMap(value => {
  if (typeof value !== 'string') return [];
  const tag = normalize(value);
  return tag.length >= 3 && tag.length <= 40 && !['music', 'audio', 'song', 'original', 'other', 'unknown'].includes(tag) ? [tag] : [];
}))];

type Candidate = { track: Recording; tags: string[]; artistId?: string; relation?: boolean };
function audiusCandidate(raw: AudiusTrack): Candidate[] {
  const track = audiusTrack(raw);
  return track ? [{ track, artistId: raw.user?.id, tags: track.tags ?? [] }] : [];
}

function indexedCandidate(raw: IndexedAudio): Candidate[] {
  const track = indexedTrack(raw);
  return track ? [{ track, tags: track.tags ?? [] }] : [];
}

export async function recommendOpen(budget: ProviderBudget, id: string, options?: OpenCatalogOptions): Promise<TrackItem[]> {
  const [provider, key, extra] = id.split(':');
  if (!key || extra !== undefined) return [];
  const audiusSeed = provider === 'audius' && audiusId.test(key);
  const indexedSeed = provider === 'openverse' && uuid.test(key);
  if (!audiusSeed && !indexedSeed) return [];
  const ovHeaders = openverseHeaders(options?.openverseToken);

  async function optional<T>(lookup: Promise<T>): Promise<T | undefined> {
    try { return await lookup; } catch { budget.markDegraded(); }
  }

  const seed = audiusSeed
    ? (await optional(json<{ data?: AudiusTrack }>(budget, `${audius}/${key}`)))?.data
    : await optional(json<IndexedAudio>(budget, `${openverse}${key}/?format=json`, ovHeaders));
  if (!seed) return [];
  const [anchor] = 'creator' in seed ? indexedCandidate(seed) : audiusCandidate(seed);
  if (!anchor || anchor.track.id !== id) return [];

  const lookups: (() => Promise<Candidate[]>)[] = [];
  if (audiusSeed) {
    lookups.push(async () => ((await optional(json<{ data?: { tracks?: AudiusTrack[] } }>(budget,
      `${audius}/${key}/remixes?limit=12`)))?.data?.tracks ?? []).flatMap(audiusCandidate).map(item => ({ ...item, relation: true })));
    lookups.push(async () => ((await optional(json<{ data?: AudiusTrack[] }>(budget,
      `${audius}/${key}/remixing`)))?.data ?? []).flatMap(audiusCandidate).map(item => ({ ...item, relation: true })));
    const artistId = anchor.artistId;
    if (artistId && audiusId.test(artistId)) lookups.push(async () => ((await optional(json<{ data?: AudiusTrack[] }>(budget,
      `https://api.audius.co/v1/users/${artistId}/tracks?limit=12`)))?.data ?? []).flatMap(audiusCandidate));
  }
  const tag = anchor.tags[0];
  const secondaryTag = anchor.tags[1];
  const indexedQuery = (filter: Record<string, string>) => async () => ((await optional(json<{ results?: IndexedAudio[] }>(budget,
    `${openverse}?${new URLSearchParams({ category: 'music', source: 'jamendo', license: 'by,by-sa,cc0,pdm', page_size: '12', format: 'json', ...filter })}`,
    ovHeaders)))?.results ?? []).flatMap(indexedCandidate);
  if (indexedSeed) lookups.push(indexedQuery({ creator: anchor.track.author.slice(0, 100) }));
  if (tag) {
    lookups.push(indexedQuery({ tags: tag }));
    lookups.push(indexedQuery({ q: tag }));
    lookups.push(async () => ((await optional(json<{ data?: AudiusTrack[] }>(budget,
      `${audius}/search?${new URLSearchParams({ query: tag, limit: '12' })}`)))?.data ?? []).flatMap(audiusCandidate));
  }
  if (secondaryTag) {
    lookups.push(indexedQuery({ tags: secondaryTag }));
  }

  const candidates = (await budget.map(lookups, lookup => optional(lookup()))).flatMap(group => group ?? []);
  const author = normalize(anchor.track.author);
  const seen = new Set([id]);
  const artistCounts = new Map<string, number>();
  return candidates.flatMap(candidate => {
    const { track } = candidate;
    if (nonSong.test(`${track.title} ${track.author}`)) return [];
    const sameArtist = audiusSeed ? Boolean(anchor.artistId && anchor.artistId === candidate.artistId)
      : track.id.startsWith('openverse:') && author === normalize(track.author);
    const shared = candidate.tags.filter(value => anchor.tags.includes(value)).length;
    const score = (candidate.relation ? 100 : 0) + (sameArtist ? 20 : 0) + Math.min(shared, 4) * 4;
    return score ? [{ track, score }] : [];
  }).sort((a, b) => b.score - a.score).flatMap(({ track }) => {
    const artist = normalize(track.author);
    const count = artistCounts.get(artist) ?? 0;
    if (seen.has(track.id) || count >= 3) return [];
    seen.add(track.id);
    artistCounts.set(artist, count + 1);
    return [recordingMetadata(track)];
  }).slice(0, 5);
}

export async function searchOpen(budget: ProviderBudget, q: string, options?: OpenCatalogOptions): Promise<TrackItem[]> {
  const results = await Promise.allSettled(searchSongProviders(budget, q, options));
  if (results.some(result => result.status === 'rejected')) budget.markDegraded();
  budget.checkDeadline();
  const groups = results.map(result => result.status === 'fulfilled' ? result.value : []);
  const tracks = new Map<string, TrackItem>();
  for (let i = 0; i < Math.max(...groups.map(group => group.length)); i++) {
    for (const group of groups) {
      const track = group[i];
      if (!track || tracks.has(track.id) || nonSong.test(`${track.title} ${track.author}`)) continue;
      // Do not expose direct audio URLs in search results.
      tracks.set(track.id, recordingMetadata(track));
    }
  }
  if (tracks.size > 0) return [...tracks.values()].slice(0, 36);
  // Fall back to Internet Archive only when primary Open Audio search yields no tracks.
  return searchArchive(budget, q);
}

export async function suggestOpen(budget: ProviderBudget, q: string, options?: OpenCatalogOptions) {
  const results = await Promise.allSettled(searchSongProviders(budget, q, options));
  if (results.some(result => result.status === 'rejected')) budget.markDegraded();
  budget.checkDeadline();
  const titles = [...new Set(results.flatMap(result => result.status === 'fulfilled'
    ? result.value.map(entry => entry.title) : []))]
    .filter(title => !nonSong.test(title)).slice(0, 12);
  if (titles.length > 0) return titles;
  return suggestArchive(budget, q);
}

export async function resolveOpen(budget: ProviderBudget, id: string, options?: OpenCatalogOptions) {
  if (id.startsWith('archive:')) return resolveArchive(budget, id);
  const [provider, key, extra] = id.split(':');
  if (!key || extra !== undefined) return null;
  let recording: Recording | null | undefined;
  if (provider === 'commons' && numericId.test(key)) {
    [recording] = await commonsTracks(budget, { pageids: key });
  } else if (provider === 'audius' && audiusId.test(key)) {
    const result = await json<{ data?: AudiusTrack }>(budget, `${audius}/${key}`);
    if (result?.data?.id === key) recording = audiusTrack(result.data);
  } else if (provider === 'openverse' && uuid.test(key)) {
    const result = await json<IndexedAudio>(budget, `${openverse}${key}/?format=json`, openverseHeaders(options?.openverseToken));
    if (result) recording = indexedTrack(result);
  } else if (provider === 'freetouse' && uuid.test(key)) {
    const result = await json<{ data?: FreeTrack }>(budget, `${freeToUse}/${key}`);
    if (result?.data) recording = freeTrack(result.data);
  }
  if (!recording || recording.id !== id) return null;
  const { url, mime, encoding, ...metadata } = recording;
  return { ...metadata, adaptiveFormats: [{ url, type: mime, encoding, bitrate: '0' }] };
}

export async function featuredOpen(budget: ProviderBudget, options?: OpenCatalogOptions): Promise<TrackItem[]> {
  const resolved = await budget.map(FEATURED_OPEN_PICKS, async id => {
    try {
      const item = await resolveOpen(budget, id, options);
      if (!item) {
        budget.markDegraded();
        return null;
      }
      const track: TrackItem & { adaptiveFormats?: unknown } = { ...item };
      delete track.adaptiveFormats;
      return track;
    } catch (err) {
      if (err instanceof ProviderTimeout || budget.expired) throw err;
      budget.markDegraded();
      return null;
    }
  });
  return resolved.filter((track): track is TrackItem => track !== null);
}
