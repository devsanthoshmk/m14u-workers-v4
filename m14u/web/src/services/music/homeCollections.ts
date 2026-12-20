import { resolveCatalogSearchRoute, type CatalogSearchRoute } from '@/services/catalog/policy';
import { readJioSaavnTrackArtists } from '@/services/jiosaavn/jiosaavn';
import type { TrackItem } from '@/types/music';
import { appMusic, appUserPlaylists, getAppMusicCollections, getHomeBrowseCollections } from './appCollections';
import { appSongRef, toPlayerTrack } from './appAdapters';
import { collectionArtwork, entityArtwork, type ArtworkDescriptor } from './artwork';
import type { EntityRef, PresentedEntity, TrackCollectionRef, UserPlaylist } from './collections';
import { fail, ok, refKey, validId, type Album, type ArtistGallery, type ChannelRef, type MusicError, type Page, type Provider, type Ref, type Result, type Song } from './domain';
import { searchHomeCategories, type HomeCategory } from './homeCategorySearch';
import { normalizeEntity } from './normalize';

export interface HomeItems {
  songs: PresentedEntity<'song'>;
  artists: PresentedEntity<'artist'>;
  albums: PresentedEntity<'album'>;
  providerPlaylists: PresentedEntity<'playlist'>;
  userPlaylists: UserPlaylist;
  charts: PresentedEntity<'playlist'>;
  moods: HomeCategory;
  genres: HomeCategory;
  mixes: HomeMix;
}
export type HomeSectionKey = keyof HomeItems;
export type ArtistGalleryTarget = { kind: 'artistGallery'; refs: readonly Ref<'artist'>[] };
export type HomeTarget = { kind: 'provider'; ref: EntityRef | ChannelRef; fromGallery?: true } | ArtistGalleryTarget |
  { kind: 'local'; id: string } | { kind: 'mix'; id: string };

export function homeTargetKey(target: HomeTarget): string {
  if (target.kind === 'provider') return target.ref.kind === 'channel'
    ? `provider:youtube:channel:${target.ref.id}` : `provider:${refKey(target.ref)}`;
  if (target.kind === 'artistGallery') return `artistGallery:${target.refs.map(refKey).join(',')}`;
  return `${target.kind}:${target.id}`;
}
export interface HomeMix {
  id: string;
  name: string;
  tracks: Song[];
  cover: ArtworkDescriptor;
  generated: true;
}

export type BrowseSectionKey = 'providerPlaylists' | 'charts' | 'moods' | 'genres';
export const browseSectionKeys: BrowseSectionKey[] = ['providerPlaylists', 'charts', 'moods', 'genres'];
export function isBrowseSection(key: HomeSectionKey): key is BrowseSectionKey {
  return browseSectionKeys.some(section => section === key);
}

export function homeSongRef(track: TrackItem): Ref<'song'> | null {
  if (typeof track?.id !== 'string') return null;
  const ref = appSongRef(track.id);
  return ref?.provider === getAppMusicCollections().provider ? ref : null;
}

const typedTracks = (tracks: TrackItem[], provider: Song['ref']['provider']): PresentedEntity<'song'>[] =>
  tracks.flatMap(track => {
    const credits = provider === 'jiosaavn' ? readJioSaavnTrackArtists(track) : [];
    const entity = normalizeEntity(provider, 'song', {
      ...track,
      id: provider === 'jiosaavn' ? track.id.replace(/^jiosaavn:/, '') : track.id,
      ...(credits.length > 0 && { artists: { primary: credits } }),
    });
    return entity ? [{ entity, cover: entityArtwork(entity) }] : [];
  }).slice(0, 12);

export const homeSectionLoaders: {
  [K in HomeSectionKey]: (languages: string[], signal: AbortSignal) => Promise<Result<HomeItems[K][]>>
} = {
  async songs(languages, signal) {
    const route = resolveCatalogSearchRoute().kind;
    if (route === 'web-jiosaavn') {
      const rows = await appMusic.home.topTracks(languages[0], signal);
      return signal.aborted ? fail('cancelled', 'Home songs cancelled') : ok(typedTracks(rows, 'jiosaavn'));
    }
    const gateway = getAppMusicCollections();
    const result = await gateway.discoverSongs({ languages }, signal);
    return result.ok ? ok(result.data.items.map(entity => ({ entity, cover: entityArtwork(entity) })), result.warnings) : result;
  },
  artists: (languages, signal) => loadArtistsLane(languages, signal),
  albums: (languages, signal) => searchLane('album', languages, signal),
  providerPlaylists: async (languages, signal) => (await loadHomeBrowseSections(languages, signal)).providerPlaylists,
  charts: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false, 'charts')).charts,
  moods: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false, 'moods')).moods,
  genres: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false, 'genres')).genres,
  userPlaylists: () => appUserPlaylists.list(),
  mixes: (_languages, signal) => generateHomeMixes(signal),
};

export async function loadHomeBrowseSections(
  languages: string[], signal: AbortSignal, withFeatured = true, section?: 'charts' | 'moods' | 'genres',
  onPlaylistLane?: (key: 'charts' | 'providerPlaylists', result: Result<PresentedEntity<'playlist'>[]>) => void,
) {
  const gateway = getAppMusicCollections();
  const result = await getHomeBrowseCollections(languages, signal, gateway);
  const data = result.ok ? result.data : null;
  const unique = new Map([...(data?.featuredPlaylists ?? []), ...(data?.charts ?? [])]
    .map(item => [refKey(item.entity.ref), item]));
  const unavailable = !result.ok ? result : { ok: false as const, error: {
    code: 'unavailable' as const, message: 'Home browse categories unavailable',
  } };
  const canDiscover = withFeatured && !signal.aborted && (result.ok || result.error.code !== 'unsupported');
  const categoryLanes = (['moods', 'genres'] as const).filter(lane =>
    (!section || section === lane) && !data?.[lane].length);
  const canSearch = !signal.aborted && gateway.provider !== 'open-audio' && categoryLanes.length > 0;
  const canSearchCharts = data && !data.charts.length && gateway.provider === 'jiosaavn'
    && !signal.aborted && (!section || section === 'charts');
  const chartRequest = data?.chartError ? { ok: false as const, error: data.chartError }
    : canSearchCharts ? searchChartPlaylists(gateway, languages, signal)
      : data ? ok(data.charts.slice(0, 12)) : unavailable;
  const featuredRequest = unique.size ? ok([...unique.values()].slice(0, 12))
    : canDiscover ? discoverFeaturedPlaylists(gateway, languages, signal) : unavailable;
  const publish = async (lane: 'charts' | 'providerPlaylists', request: Result<PresentedEntity<'playlist'>[]> | Promise<Result<PresentedEntity<'playlist'>[]>>) => {
    const rows = await request;
    onPlaylistLane?.(lane, rows);
    return rows;
  };
  const [charts, featured, categories] = await Promise.all([
    publish('charts', chartRequest),
    publish('providerPlaylists', featuredRequest),
    canSearch ? searchHomeCategories(gateway.search, categoryLanes, languages, signal) : null,
  ]);
  const category = (lane: 'moods' | 'genres') => {
    if (signal.aborted) return fail<HomeCategory[]>('cancelled', 'Home categories cancelled');
    const groups = data?.[lane];
    if (groups?.length) return ok<HomeCategory[]>(groups.slice(0, 8)
      .map(group => ({ ...group, items: group.items.slice(0, 12) })));
    return categories && categoryLanes.includes(lane) ? categories[lane] : data ? ok([]) : unavailable;
  };
  return {
    providerPlaylists: featured,
    charts,
    moods: category('moods'),
    genres: category('genres'),
  };
}

async function searchChartPlaylists(
  gateway: ReturnType<typeof getAppMusicCollections>, languages: string[], signal: AbortSignal,
): Promise<Result<PresentedEntity<'playlist'>[]>> {
  const query = [languages[0], 'top charts'].filter(Boolean).join(' ');
  const result = await gateway.search({ kind: 'playlist', query, limit: 12 }, { signal });
  return result.ok ? ok(result.data.items.filter(({ entity }) =>
    /\bcharts?\b/i.test(entity.name)).slice(0, 12), result.warnings) : result;
}

async function discoverFeaturedPlaylists(
  gateway: ReturnType<typeof getAppMusicCollections>, languages: string[], signal: AbortSignal,
) {
  const result = await gateway.discoverPlaylists({ languages }, signal);
  return result.ok
    ? ok(result.data.items.map(entity => ({ entity, cover: entityArtwork(entity) })), result.warnings)
    : result;
}

async function generateHomeMixes(signal?: AbortSignal): Promise<Result<HomeMix[]>> {
  if (signal?.aborted) return fail('cancelled', 'Home mixes cancelled');
  const { usePlayerStore } = await import('@/stores/playerStore');
  const candidates = usePlayerStore.getState().listeningHistory.slice(0, 100).flatMap(entry => {
    const ref = homeSongRef(entry.song);
    const song = ref && normalizeEntity(ref.provider, 'song', { ...entry.song, id: ref.id });
    return song ? [song] : [];
  });
  if (signal?.aborted) return fail('cancelled', 'Home mixes cancelled');
  if (candidates.length === 0) return ok([]);
  const result = await getAppMusicCollections().mix(candidates, {}, 25);
  if (signal?.aborted) return fail('cancelled', 'Home mixes cancelled');
  if (!result.ok) return result;
  return ok([{
    id: 'recent-listens', name: 'Recent listens mix', tracks: result.data,
    cover: collectionArtwork(result.data, 'empty'), generated: true,
  }]);
}

interface DerivedArtistCredit {
  id: string;
  name: string;
  image?: string;
}

function collectSaavnArtistCredits(tracks: readonly TrackItem[]): DerivedArtistCredit[] {
  const seen = new Set<string>();
  const credits: DerivedArtistCredit[] = [];
  const push = (credit: DerivedArtistCredit) => {
    if (!credit.name || !validId('jiosaavn', 'artist', credit.id) || seen.has(credit.id)) return;
    seen.add(credit.id);
    credits.push(credit);
  };
  for (const track of tracks) {
    const linked = readJioSaavnTrackArtists(track);
    if (linked.length > 0) {
      for (const credit of linked) push(credit);
      continue;
    }
    const fallbackId = track.artist?.artistId || track.authorId;
    const fallbackName = track.artist?.name || track.author?.split(',')[0]?.trim() || '';
    if (fallbackId && fallbackName) push({ id: fallbackId, name: fallbackName });
  }
  return credits;
}

function collectSongArtistCredits(songs: readonly Song[], provider: Provider): DerivedArtistCredit[] {
  const seen = new Set<string>();
  const credits: DerivedArtistCredit[] = [];
  for (const song of songs) {
    for (const credit of song.artists) {
      if (!credit.ref || credit.ref.provider !== provider || seen.has(credit.ref.id)) continue;
      seen.add(credit.ref.id);
      credits.push({ id: credit.ref.id, name: credit.name });
    }
  }
  return credits;
}

async function resolveDerivedArtists(
  provider: Provider,
  credits: readonly DerivedArtistCredit[],
  gateway: ReturnType<typeof getAppMusicCollections>,
  signal: AbortSignal,
): Promise<Result<PresentedEntity<'artist'>[]>> {
  const unique = credits.slice(0, 12);
  const resolved: (PresentedEntity<'artist'> | null)[] = new Array(unique.length).fill(null);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < unique.length) {
      if (signal.aborted) return;
      const i = nextIndex++;
      const credit = unique[i];
      const detail = await gateway.details({ provider, kind: 'artist', id: credit.id }, {}, { signal });
      if (signal.aborted) return;
      if (detail.ok && detail.data.entity.kind === 'artist') {
        resolved[i] = { entity: detail.data.entity, cover: detail.data.cover };
      } else {
        const fallback = normalizeEntity(provider, 'artist', {
          id: credit.id,
          name: credit.name,
          ...(credit.image && { image: credit.image }),
        });
        if (fallback) resolved[i] = { entity: fallback, cover: entityArtwork(fallback) };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(3, unique.length) }, () => worker()));
  if (signal.aborted) return fail('cancelled', 'Home artists cancelled');
  return ok(resolved.filter((item): item is PresentedEntity<'artist'> => item !== null));
}

async function loadArtistsLane(languages: string[], signal: AbortSignal): Promise<Result<PresentedEntity<'artist'>[]>> {
  if (signal.aborted) return fail('cancelled', 'Home artists cancelled');
  const gateway = getAppMusicCollections();
  if (gateway.provider === 'open-audio') {
    return fail('unsupported', 'Open Audio does not expose artist pages');
  }

  let credits: DerivedArtistCredit[] = [];
  try {
    if (gateway.provider === 'jiosaavn') {
      const shelfTracks = languages.length > 0
        ? (await appMusic.home.languageShelves(languages, signal)).flatMap(shelf => shelf.tracks)
        : [];
      const tracks = shelfTracks.length > 0
        ? shelfTracks
        : await appMusic.home.topTracks(languages[0], signal);
      if (signal.aborted) return fail('cancelled', 'Home artists cancelled');
      credits = collectSaavnArtistCredits(tracks);
    } else {
      const songsResult = await gateway.discoverSongs({ languages }, signal);
      if (signal.aborted) return fail('cancelled', 'Home artists cancelled');
      if (songsResult.ok) {
        credits = collectSongArtistCredits(songsResult.data.items, gateway.provider);
      }
    }
  } catch {
    if (signal.aborted) return fail('cancelled', 'Home artists cancelled');
    credits = [];
  }

  if (credits.length > 0) {
    const resolved = await resolveDerivedArtists(gateway.provider, credits, gateway, signal);
    if (!resolved.ok || resolved.data.length > 0) return resolved;
  }

  return searchLane('artist', languages, signal);
}

async function searchLane<K extends 'song' | 'album' | 'artist' | 'playlist'>(kind: K, languages: string[], signal: AbortSignal) {
  const language = languages[0] ?? '';
  const query = `${language} top ${kind}s`;
  const result = await getAppMusicCollections().search({ kind, query: query.trim(), limit: 12 }, { signal });
  return result.ok ? ok(result.data.items.slice(0, 12), result.warnings) : result;
}

export async function hydrateHomeCover(ref: RefForCover, signal?: AbortSignal) {
  if (ref?.kind !== 'album' && ref?.kind !== 'playlist') return fail<ArtworkDescriptor>('invalid-input', 'Select an album or playlist cover');
  const collections = getAppMusicCollections();
  const request = ref.kind === 'playlist' ? { limit: 4 } : {};
  let first: Result<Page<Song>>;
  if (ref.provider === 'youtube' && ref.kind === 'playlist') {
    const detail = await collections.details(ref, request, { signal });
    if (!detail.ok) return detail;
    if (detail.data.cover.kind === 'image') return ok(detail.data.cover, detail.warnings);
    const entity = detail.data.entity;
    if (entity.kind !== 'playlist' || !entity.tracks) {
      return fail<ArtworkDescriptor>('invalid-response', 'Provider did not return playlist tracks');
    }
    first = ok(entity.tracks, detail.warnings);
  } else {
    first = await collections.tracks(ref, request, { signal });
  }
  if (!first.ok) return first;
  const { items, nextCursor, completeness } = first.data;
  if (first.warnings.includes('rows-omitted')) return ok(collectionArtwork([], 'unknown'));
  if (items.length >= 4 || !nextCursor) {
    return ok(collectionArtwork(items, completeness === 'complete' ? 'empty' : 'unknown'));
  }
  const second = await collections.tracks(ref, { ...request, cursor: nextCursor }, { signal });
  if (!second.ok) return second;
  if (second.warnings.includes('rows-omitted')) return ok(collectionArtwork(items, 'unknown'));
  const remaining = second.data.completeness === 'complete' ? 'empty' : 'unknown';
  return ok(collectionArtwork([...items, ...second.data.items], remaining));
}

type RefForCover = Exclude<TrackCollectionRef, { kind: 'artist' }>;

export function canPlayHomeProvider(provider: Provider, route: CatalogSearchRoute['kind']): boolean {
  switch (provider) {
    case 'youtube': return route.startsWith('android-');
    case 'jiosaavn': return route !== 'android-youtube';
    case 'open-audio': return route.startsWith('web-');
  }
}

/** Queue the selected loaded rows in their existing order using the normal player. */
export async function playHomeTracks(songs: readonly Song[], index = 0): Promise<Result<void>> {
  if (!Array.isArray(songs) || !Number.isInteger(index) || !songs[index]) return fail('invalid-input', 'Select a loaded track to play');
  const route = resolveCatalogSearchRoute().kind;
  if (songs.some(song => !canPlayHomeProvider(song.ref.provider, route))) {
    return fail('unsupported', 'This selection contains tracks unavailable on this device or catalog');
  }
  try {
    const { usePlayerStore } = await import('@/stores/playerStore');
    if (resolveCatalogSearchRoute().kind !== route) return fail('cancelled', 'Playback catalog changed');
    const request = usePlayerStore.getState().setQueue(songs.map(toPlayerTrack), index);
    const started = usePlayerStore.getState();
    const row = started.queue[started.queueIndex]?.queueId;
    await request;
    const current = usePlayerStore.getState();
    if (row && current.queue[current.queueIndex]?.queueId !== row) return fail('cancelled', 'Playback selection changed');
    return current.error ? fail('unavailable', current.error) : ok(undefined);
  } catch {
    return fail('unavailable', 'Could not start playback');
  }
}

export function getHomeDetailCollections(target: Extract<HomeTarget, { kind: 'provider' }>) {
  return target.fromGallery && target.ref.provider === 'youtube' ? appMusic.youtubeDetails : getAppMusicCollections();
}

export async function loadHomeSelection(target: HomeTarget, signal?: AbortSignal) {
  if (signal?.aborted) return fail<HomeDetail>('cancelled', 'Home selection cancelled');
  if (target?.kind !== 'local' && target?.kind !== 'provider' && target?.kind !== 'mix' && target?.kind !== 'artistGallery') return fail<HomeDetail>('invalid-input', 'Invalid Home selection');
  if (target.kind === 'mix') {
    const result = await generateHomeMixes(signal);
    if (!result.ok) return result;
    const mix = result.data.find(item => item.id === target.id);
    return mix ? ok<HomeDetail>({
      name: mix.name, cover: mix.cover, tracks: mix.tracks, albums: [], occurrences: [],
      nextCursor: null, completeness: 'complete', trackError: null, rowsOmitted: false,
    }) : fail<HomeDetail>('not-found', 'Generated mix is unavailable');
  }
  if (target.kind === 'local') {
    const result = await appUserPlaylists.list();
    if (signal?.aborted) return fail<HomeDetail>('cancelled', 'Home selection cancelled');
    if (!result.ok) return result;
    const playlist = result.data.find(item => item.id === target.id);
    return playlist ? ok(localHomeDetail(playlist)) : fail<HomeDetail>('not-found', 'User playlist was not found');
  }
  if (target.kind === 'artistGallery') {
    if (!Array.isArray(target.refs) || [...target.refs].some(ref => !ref)) return fail<HomeDetail>('invalid-input', 'Invalid gallery references');
    const result = await appMusic.youtubeDetails.artistGallery(target.refs, { signal });
    if (!result.ok) return result;
    return ok<HomeDetail>({
      name: 'Your Library', cover: { kind: 'image', shape: 'square', url: null },
      tracks: [], albums: [], gallery: result.data, occurrences: [], nextCursor: null,
      completeness: 'complete', trackError: null, rowsOmitted: false,
    }, result.warnings);
  }
  if (target.ref?.kind === 'channel') {
    const result = await appMusic.youtubeDetails.channel(target.ref, { signal });
    if (!result.ok) return result;
    const { name, artwork, videos } = result.data;
    const rowsOmitted = result.warnings.includes('rows-omitted');
    return ok<HomeDetail>({
      name, cover: { kind: 'image', shape: 'square', url: artwork }, tracks: videos, albums: [],
      occurrences: [], nextCursor: null, completeness: 'unknown', trackError: null, rowsOmitted,
    }, result.warnings);
  }
  if (!target.ref) return fail<HomeDetail>('invalid-input', 'Invalid Home detail reference');
  const collections = getHomeDetailCollections(target);
  const detail = await collections.details(target.ref, {}, { signal });
  if (!detail.ok) return detail;
  const { entity, cover } = detail.data;
  if (entity.kind === 'song') return ok<HomeDetail>({
    name: entity.name, cover, tracks: [entity], albums: [], occurrences: [], nextCursor: null, completeness: 'complete', trackError: null, rowsOmitted: false,
  });
  const tracks = entity.kind === 'artist' ? await collections.tracks(entity.ref, {}, { signal }) : null;
  const page = entity.kind === 'artist' ? tracks?.ok ? tracks.data : null : entity.tracks;
  const warnings = [...detail.warnings, ...(tracks?.ok ? tracks.warnings : [])];
  const rowsOmitted = warnings.includes('rows-omitted');
  return ok<HomeDetail>({
    name: entity.name, cover, tracks: page?.items ?? [], occurrences: [],
    albums: entity.kind === 'artist' ? entity.albums ?? [] : [],
    nextCursor: page?.nextCursor ?? null, completeness: rowsOmitted ? 'unknown' : page?.completeness ?? 'unknown',
    trackError: tracks && !tracks.ok ? tracks.error : page ? null
      : { code: 'invalid-response', message: 'Provider did not include collection tracks' },
    rowsOmitted,
  }, warnings);
}

export interface HomeDetail {
  name: string;
  cover: ArtworkDescriptor;
  tracks: Song[];
  albums: Album[];
  gallery?: ArtistGallery;
  occurrences: string[];
  nextCursor: string | null;
  completeness: 'complete' | 'partial' | 'unknown';
  trackError: MusicError | null;
  rowsOmitted: boolean;
}

export function localHomeDetail(playlist: UserPlaylist): HomeDetail {
  return {
    name: playlist.name, cover: playlist.cover, tracks: playlist.entries.map(entry => entry.song),
    albums: [], occurrences: playlist.entries.map(entry => entry.occurrenceId), nextCursor: null, completeness: 'complete', trackError: null, rowsOmitted: false,
  };
}
