import { createCatalogSearchClient } from '@/services/catalog/search';
import { isNative } from '@/lib/utils/platform';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { getLyrics } from '@/services/lyrics';
import { resolveCatalogSearchRoute } from '@/services/catalog/policy';
import {
  getAndroidRecommendations, getJioSaavnBrowseDiscovery, getJioSaavnForYou, getJioSaavnGlobalTop,
  FALLBACK_OPEN_TRACKS, getJioSaavnShelves,
} from './homeSongShelves';
import { generateId } from '@/utils/format';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import { appMusicOrigins, appSongRef } from './appAdapters';
import { createAppMusicLists } from './appLists';
import { entityArtwork } from './artwork';
import { createMusicCollections, type PresentedEntity } from './collections';
import { androidMusicPolicy, createHttpMusicProviders, jsonFetchTransport, webMusicPolicy } from './composition';
import { fail, ok, type MusicError, type Result } from './domain';
import { createIndexedDbLibrary } from './indexedDb';
import { createMusicGateway } from './gateway';
import { createMusicDiscovery } from './discovery';
import * as saavnDiscovery from './saavnDiscovery';
import { requestOpenQueueRecommendations } from './openAudio';
import { withDeadline } from './deadline';
import { normalizeEntity } from './normalize';

const repository = createIndexedDbLibrary({ open: (name, version) => globalThis.indexedDB.open(name, version) });
const libraryListeners = new Set<() => void>();
let libraryRevision = 0;

async function notifyLibraryChange<T extends Result<unknown>>(request: Promise<T>): Promise<T> {
  const result = await request;
  if (result.ok) {
    libraryRevision++;
    for (const listener of libraryListeners) {
      try { listener(); } catch (error) {
        console.error('Saved library listener failed after a committed change', error);
      }
    }
  }
  return result;
}

const canReadJioSaavnLyrics = () => !isNative() || useSaavnFallbackStore.getState().enabled;

const providers = createHttpMusicProviders({
  origins: appMusicOrigins(),
  transport: jsonFetchTransport((url, options) => globalThis.fetch(url, options)),
  cache: {},
  canReadJioSaavnLyrics,
});

const openAudioPolicy = {
  defaultProvider: 'open-audio',
  metadataProviders: ['open-audio'],
  playbackProviders: ['open-audio'],
} as const;

function musicFor(policy: typeof webMusicPolicy) {
  const gateway = createMusicGateway({ policy, providers, repository });
  const collections = createMusicCollections(gateway, generateId);
  const discovery = createMusicDiscovery(
    gateway,
    policy.defaultProvider === 'jiosaavn' ? loadBrowse : undefined,
    policy.defaultProvider === 'open-audio' ? gateway.featured : undefined,
  );
  return {
    ...gateway,
    ...collections,
    searchEntities: gateway.search,
    ...discovery,
    provider: policy.defaultProvider,
    searchSongs: (query: string, signal: AbortSignal) => gateway.search({ kind: 'song', query }, { signal }),
    chartPlaylists: (region?: string, signal?: AbortSignal) => gateway.chartPlaylists(region, { signal }),
    importInto: (...args: Parameters<typeof collections.importInto>) => notifyLibraryChange(collections.importInto(...args)),
  };
}

const jiosaavn = musicFor(webMusicPolicy);
const youtube = musicFor(androidMusicPolicy);
const openAudio = musicFor(openAudioPolicy);
/** Explicitly selected alternate used by the existing Android row fallback. */
export const appAndroidRecordingLinks = {
  get: jiosaavn.library.getRecordingLink,
  record: jiosaavn.library.recordLink,
  remove: jiosaavn.library.removeRecordingLink,
  getSong: jiosaavn.getSong,
  search: jiosaavn.searchSongs,
};

const libraryUpdates = {
  revision: () => libraryRevision,
  subscribe(listener: () => void) {
    libraryListeners.add(listener);
    return () => { libraryListeners.delete(listener); };
  },
};

export const appUserPlaylists = {
  ...libraryUpdates,
  list: openAudio.userPlaylists,
  create: (name: string) => notifyLibraryChange(openAudio.createPlaylist(name)),
  edit: (...args: Parameters<typeof openAudio.editPlaylist>) => notifyLibraryChange(openAudio.editPlaylist(...args)),
};

export const appSavedLibrary = {
  ...libraryUpdates,
  read: openAudio.readSavedLibrary,
  setSaved: (...args: Parameters<typeof openAudio.setSaved>) => notifyLibraryChange(openAudio.setSaved(...args)),
  hydrate: (...args: Parameters<typeof openAudio.hydrateSaved>) => getAppMusicCollections().hydrateSaved(...args),
};

function captureCatalog() {
  const route = resolveCatalogSearchRoute();
  if (route.kind === 'android-jiosaavn-fallback') route.triggerRecoveryProbe();
  const music = route.kind === 'android-youtube' ? youtube : route.kind === 'web-open-audio' ? openAudio : jiosaavn;
  return { route: route.kind, music };
}

/** Capture the selected catalog for an operation and its continuation. */
export function getAppMusicGateway() {
  return captureCatalog().music;
}

export const getAppMusicCollections = getAppMusicGateway;

const explore = createCatalogSearchClient(() => {
  const { route, music } = captureCatalog();
  return { route, gateway: { search: music.searchEntities, searchBlended: music.searchBlended, suggest: music.suggest } };
}, saavnDiscovery);

/** Application entry points for current screens and the typed collection API. */
export const appMusic = {
  collections: getAppMusicGateway,
  youtubeDetails: {
    channel: youtube.getChannel, artistGallery: youtube.getArtistGallery,
    details: youtube.details, tracks: youtube.tracks,
  },
  explore: explore.search,
  recommendSaavn: saavnDiscovery.recommendSaavnTracks,
  recommendOpen: requestOpenQueueRecommendations,
  suggest: explore.suggest,
  lists: createAppMusicLists(youtube, jiosaavn),
  lyrics: (
    title: string, artist: string, album?: string, duration?: number | null, id?: string, signal?: AbortSignal,
  ) => getLyrics(title, artist, album, duration, id, signal, (trackId, requestSignal) => {
    const ref = appSongRef(trackId);
    return ref?.provider === 'jiosaavn' && canReadJioSaavnLyrics()
      ? jiosaavn.getLyrics(ref, { signal: requestSignal })
      : Promise.resolve(fail('unsupported', 'Provider lyrics are unavailable'));
  }),
  home: {
    recommendations: getAndroidRecommendations,
    async featuredAudio(signal?: AbortSignal) {
      const result = await withDeadline(signal, 7_000, providers['open-audio']!.featuredTracks);
      return result.ok && result.data.length > 0
        ? { tracks: result.data, ok: true }
        : { tracks: FALLBACK_OPEN_TRACKS, ok: false };
    },
    languageShelves: getJioSaavnShelves,
    topTracks: getJioSaavnGlobalTop,
    personalized: getJioSaavnForYou,
  },
};

type BrowsePlaylist = PresentedEntity<'playlist'>;
interface BrowseCategory {
  id: string;
  name: string;
  items: BrowsePlaylist[];
}
export interface HomeBrowseCollections {
  languages: string[];
  charts: BrowsePlaylist[];
  chartError?: MusicError;
  featuredPlaylists: BrowsePlaylist[];
  moods: BrowseCategory[];
  genres: BrowseCategory[];
}

function browsePlaylists(items: unknown[]): BrowsePlaylist[] {
  return items.flatMap(item => {
    const entity = normalizeEntity('jiosaavn', 'playlist', item);
    return entity ? [{ entity, cover: entityArtwork(entity) }] : [];
  });
}

export async function getHomeBrowseCollections(
  languages?: string | string[],
  signal?: AbortSignal,
  gateway = getAppMusicGateway(),
): Promise<Result<HomeBrowseCollections>> {
  if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
  if (gateway.provider === 'youtube') {
    const charts = await gateway.chartPlaylists(undefined, signal);
    if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
    return ok({
      languages: [],
      charts: charts.ok ? charts.data.items.map(entity => ({ entity, cover: entityArtwork(entity) })) : [],
      chartError: charts.ok ? undefined : charts.error,
      featuredPlaylists: [],
      moods: [],
      genres: [],
    }, charts.ok ? charts.warnings : undefined);
  }
  if (gateway.provider !== 'jiosaavn') {
    return fail('unsupported', 'Home browse collections are unavailable for this catalog');
  }
  return loadBrowse(languages ?? useListeningPreferences.getState().languages, signal);
}

async function loadBrowse(
  languages: string | string[],
  signal?: AbortSignal,
): Promise<Result<HomeBrowseCollections>> {
  if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
  const browse = await getJioSaavnBrowseDiscovery(languages, signal, { allowNative: true });
  if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
  if (!browse.ok) return fail('unavailable', 'JioSaavn Home browse unavailable');
  const categories = (modules: typeof browse.moods) => modules.flatMap(module => {
    const items = browsePlaylists(module.items);
    return items.length ? [{ id: module.id, name: module.name, items }] : [];
  });
  return ok({
    languages: browse.languages,
    charts: browsePlaylists(browse.charts),
    featuredPlaylists: browsePlaylists(browse.featuredPlaylists),
    moods: categories(browse.moods),
    genres: categories(browse.genres),
  });
}
