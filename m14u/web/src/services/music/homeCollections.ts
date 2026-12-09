import { resolveCatalogSearchRoute } from '@/services/catalog/policy';
import { getAndroidRecommendations, getJioSaavnGlobalTop } from '@/services/homeDiscovery';
import type { TrackItem } from '@/types/music';
import { appUserPlaylists, getAppMusicCollections, getHomeBrowseCollections, type HomeBrowseCollections } from './appCollections';
import { collectionArtwork, entityArtwork, type ArtworkDescriptor } from './artwork';
import type { EntityRef, PresentedEntity, TrackCollectionRef, UserPlaylist } from './collections';
import { fail, ok, refKey, validId, type MusicError, type Ref, type Result, type Song } from './domain';
import { normalizeEntity } from './normalize';

export interface HomeItems {
  songs: PresentedEntity<'song'>;
  artists: PresentedEntity<'artist'>;
  albums: PresentedEntity<'album'>;
  providerPlaylists: PresentedEntity<'playlist'>;
  userPlaylists: UserPlaylist;
  charts: PresentedEntity<'playlist'>;
  moods: HomeBrowseCollections['moods'][number];
  genres: HomeBrowseCollections['genres'][number];
  mixes: HomeMix;
}
export type HomeSectionKey = keyof HomeItems;
export type HomeTarget = { kind: 'provider'; ref: EntityRef } | { kind: 'local'; id: string } | { kind: 'mix'; id: string };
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

function qualifiedSongRef(track: TrackItem): Ref<'song'> | null {
  if (typeof track?.id !== 'string') return null;
  const prefix = 'jiosaavn:';
  const provider = track.id.startsWith(prefix) ? 'jiosaavn' : 'youtube';
  const id = provider === 'jiosaavn' ? track.id.slice(prefix.length) : track.id;
  return validId(provider, 'song', id) ? { provider, kind: 'song', id } : null;
}

export function homeSongRef(track: TrackItem): Ref<'song'> | null {
  const ref = qualifiedSongRef(track);
  const route = resolveCatalogSearchRoute().kind;
  if (route === 'web-open-audio') return null;
  const expected = route === 'android-youtube' ? 'youtube' : 'jiosaavn';
  return ref?.provider === expected ? ref : null;
}

const typedTracks = (tracks: TrackItem[], provider: Song['ref']['provider']): PresentedEntity<'song'>[] =>
  tracks.flatMap(track => {
    const entity = normalizeEntity(provider, 'song', {
      ...track, id: provider === 'jiosaavn' ? track.id.replace(/^jiosaavn:/, '') : track.id,
    });
    return entity ? [{ entity, cover: entityArtwork(entity) }] : [];
  }).slice(0, 12);

export const homeSectionLoaders: {
  [K in HomeSectionKey]: (languages: string[], signal: AbortSignal) => Promise<Result<HomeItems[K][]>>
} = {
  async songs(languages, signal) {
    const route = resolveCatalogSearchRoute().kind;
    if (route === 'web-jiosaavn') {
      const rows = await getJioSaavnGlobalTop(languages[0], signal);
      return signal.aborted ? fail('cancelled', 'Home songs cancelled') : ok(typedTracks(rows, 'jiosaavn'));
    }
    if (route === 'android-youtube') {
      const { usePlayerStore } = await import('@/stores/playerStore');
      const seed = usePlayerStore.getState().listeningHistory[0]?.song;
      const result = await getAndroidRecommendations(seed, languages, signal);
      if (signal.aborted) return fail('cancelled', 'Home songs cancelled');
      if (result.ok) return ok(typedTracks(result.tracks, 'youtube'));
    }
    return searchLane('song', languages, signal);
  },
  artists: (languages, signal) => searchLane('artist', languages, signal),
  albums: (languages, signal) => searchLane('album', languages, signal),
  providerPlaylists: async (languages, signal) => (await loadHomeBrowseSections(languages, signal)).providerPlaylists,
  charts: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false)).charts,
  moods: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false)).moods,
  genres: async (languages, signal) => (await loadHomeBrowseSections(languages, signal, false)).genres,
  userPlaylists: () => appUserPlaylists.list(),
  mixes: (_languages, signal) => generateHomeMixes(signal),
};

export async function loadHomeBrowseSections(languages: string[], signal: AbortSignal, withFeatured = true) {
  const result = await getHomeBrowseCollections(languages, signal);
  const data = result.ok ? result.data : null;
  const unique = new Map([...(data?.featuredPlaylists ?? []), ...(data?.charts ?? [])]
    .map(item => [refKey(item.entity.ref), item]));
  const unavailable = !result.ok ? result : {
    ok: false as const, error: { code: 'unavailable' as const, message: 'Home browse categories unavailable' },
  };
  return {
    providerPlaylists: unique.size ? ok([...unique.values()].slice(0, 12))
      : withFeatured && !signal.aborted ? await searchLane('playlist', languages, signal) : unavailable,
    charts: data ? ok(data.charts.slice(0, 12)) : unavailable,
    moods: data ? ok(data.moods.slice(0, 8).map(group => ({ ...group, items: group.items.slice(0, 12) })))
      : unavailable,
    genres: data ? ok(data.genres.slice(0, 8).map(group => ({ ...group, items: group.items.slice(0, 12) })))
      : unavailable,
  };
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

async function searchLane<K extends 'song' | 'album' | 'artist' | 'playlist'>(kind: K, languages: string[], signal: AbortSignal) {
  const language = languages[0] ?? '';
  const query = kind === 'artist' ? `${language} music artists` : `${language} top ${kind}s`;
  const result = await getAppMusicCollections().search({ kind, query: query.trim(), limit: 12 }, { signal });
  return result.ok ? ok(result.data.items.slice(0, 12), result.warnings) : result;
}

export async function hydrateHomeCover(ref: RefForCover, signal?: AbortSignal) {
  if (ref?.kind !== 'album' && ref?.kind !== 'playlist') return fail<ArtworkDescriptor>('invalid-input', 'Select an album or playlist cover');
  const collections = getAppMusicCollections();
  const request = ref.kind === 'playlist' ? { limit: 4 } : {};
  const first = await collections.tracks(ref, request, { signal });
  if (!first.ok) return first;
  const { items, nextCursor, completeness } = first.data;
  if (first.warnings.includes('rows-omitted')) return ok(collectionArtwork([], 'unknown'));
  if (items.length >= 4 || !nextCursor) {
    return ok(collectionArtwork(items, completeness === 'complete' ? 'empty' : 'unknown'));
  }
  const second = await collections.tracks(ref, { ...request, cursor: nextCursor }, { signal });
  if (!second.ok) return second;
  if (second.warnings.includes('rows-omitted')) return ok(collectionArtwork(items, 'unknown'));
  const remaining = second.data.nextCursor ? 'pending' : second.data.completeness === 'complete' ? 'empty' : 'unknown';
  return ok(collectionArtwork([...items, ...second.data.items], remaining));
}

type RefForCover = Exclude<TrackCollectionRef, { kind: 'artist' }>;

function playerTrack(song: Song): TrackItem {
  const artist = song.artists[0];
  return {
    id: song.ref.provider === 'jiosaavn' ? `jiosaavn:${song.ref.id}` : song.ref.id,
    title: song.name,
    author: song.artists.map(credit => credit.name).join(', '),
    authorId: artist?.ref?.id ?? '',
    duration: '',
    durationSec: song.durationSeconds,
    type: 'song',
    albumId: song.album?.ref?.id,
    img: song.artwork ?? undefined,
    sourceUrl: song.sourceUrl ?? undefined,
    language: song.language ?? undefined,
  };
}

/** Queue the selected loaded rows in their existing order using the normal player. */
export async function playHomeTracks(songs: readonly Song[], index = 0): Promise<Result<void>> {
  if (!Array.isArray(songs) || !Number.isInteger(index) || !songs[index]) return fail('invalid-input', 'Select a loaded track to play');
  const route = resolveCatalogSearchRoute().kind;
  const allowYouTube = route.startsWith('android-');
  // Native JioSaavn remains behind the existing active fallback path.
  const allowSaavn = route === 'web-jiosaavn' || route === 'web-open-audio' || route === 'android-jiosaavn-fallback';
  if (songs.some(song => song.ref.provider === 'youtube' ? !allowYouTube : !allowSaavn)) {
    return fail('unsupported', 'This selection contains tracks unavailable on this device or catalog');
  }
  try {
    const { usePlayerStore } = await import('@/stores/playerStore');
    if (resolveCatalogSearchRoute().kind !== route) return fail('cancelled', 'Playback catalog changed');
    const request = usePlayerStore.getState().setQueue(songs.map(playerTrack), index);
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

export async function loadHomeSelection(target: HomeTarget, signal?: AbortSignal) {
  if (signal?.aborted) return fail<HomeDetail>('cancelled', 'Home selection cancelled');
  if (target?.kind !== 'local' && target?.kind !== 'provider' && target?.kind !== 'mix') return fail<HomeDetail>('invalid-input', 'Invalid Home selection');
  if (target.kind === 'mix') {
    const result = await generateHomeMixes(signal);
    if (!result.ok) return result;
    const mix = result.data.find(item => item.id === target.id);
    return mix ? ok<HomeDetail>({
      name: mix.name, cover: mix.cover, tracks: mix.tracks, occurrences: [],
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
  const collections = getAppMusicCollections();
  const detail = await collections.details(target.ref, {}, { signal });
  if (!detail.ok) return detail;
  const { entity, cover } = detail.data;
  if (entity.kind === 'song') return ok<HomeDetail>({
    name: entity.name, cover, tracks: [entity], occurrences: [], nextCursor: null, completeness: 'complete', trackError: null, rowsOmitted: false,
  });
  const tracks = entity.kind === 'artist' ? await collections.tracks(entity.ref, {}, { signal }) : null;
  const page = entity.kind === 'artist' ? tracks?.ok ? tracks.data : null : entity.tracks;
  const warnings = [...detail.warnings, ...(tracks?.ok ? tracks.warnings : [])];
  const rowsOmitted = warnings.includes('rows-omitted');
  return ok<HomeDetail>({
    name: entity.name, cover, tracks: page?.items ?? [], occurrences: [],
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
  occurrences: string[];
  nextCursor: string | null;
  completeness: 'complete' | 'partial' | 'unknown';
  trackError: MusicError | null;
  rowsOmitted: boolean;
}

export function localHomeDetail(playlist: UserPlaylist): HomeDetail {
  return {
    name: playlist.name, cover: playlist.cover, tracks: playlist.entries.map(entry => entry.song),
    occurrences: playlist.entries.map(entry => entry.occurrenceId), nextCursor: null, completeness: 'complete', trackError: null, rowsOmitted: false,
  };
}
