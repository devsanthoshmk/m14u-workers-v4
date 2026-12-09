import { resolveCatalogSearchRoute } from '@/services/catalog/policy';
import { getJioSaavnBrowseDiscovery } from '@/services/homeDiscovery';
import { generateId } from '@/utils/format';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import { appMusicOrigins } from './appAdapters';
import { entityArtwork } from './artwork';
import { createMusicCollections, type PresentedEntity } from './collections';
import { androidMusicPolicy, createHttpMusicGateway, jsonFetchTransport, webMusicPolicy } from './composition';
import { fail, ok, type Result } from './domain';
import { createIndexedDbLibrary } from './indexedDb';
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

function collectionsFor(policy: typeof webMusicPolicy) {
  const collections = createMusicCollections(createHttpMusicGateway({
    policy,
    repository,
    origins: appMusicOrigins(),
    transport: jsonFetchTransport((url, options) => globalThis.fetch(url, options)),
    cache: {},
  }), generateId);
  return {
    ...collections,
    importInto: (...args: Parameters<typeof collections.importInto>) => notifyLibraryChange(collections.importInto(...args)),
  };
}

const webCollections = collectionsFor(webMusicPolicy);
const androidCollections = collectionsFor(androidMusicPolicy);
const unsupportedCollections = collectionsFor({ ...webMusicPolicy, metadataProviders: [] });
const libraryUpdates = {
  revision: () => libraryRevision,
  subscribe(listener: () => void) {
    libraryListeners.add(listener);
    return () => { libraryListeners.delete(listener); };
  },
};

export const appUserPlaylists = {
  ...libraryUpdates,
  list: unsupportedCollections.userPlaylists,
  create: (name: string) => notifyLibraryChange(unsupportedCollections.createPlaylist(name)),
  edit: (...args: Parameters<typeof unsupportedCollections.editPlaylist>) => notifyLibraryChange(unsupportedCollections.editPlaylist(...args)),
};

export const appSavedLibrary = {
  ...libraryUpdates,
  read: unsupportedCollections.readSavedLibrary,
  setSaved: (...args: Parameters<typeof unsupportedCollections.setSaved>) => notifyLibraryChange(unsupportedCollections.setSaved(...args)),
  hydrate: (...args: Parameters<typeof unsupportedCollections.hydrateSaved>) => getAppMusicCollections().hydrateSaved(...args),
};

/** Capture the selected catalog for a single operation, including its continuation traversal. */
export function getAppMusicCollections() {
  const route = resolveCatalogSearchRoute();
  if (route.kind === 'android-jiosaavn-fallback') {
    route.triggerRecoveryProbe();
    return webCollections;
  }
  if (route.kind === 'android-youtube') return androidCollections;
  if (route.kind === 'web-jiosaavn') return webCollections;
  return unsupportedCollections;
}

type BrowsePlaylist = PresentedEntity<'playlist'>;
interface BrowseCategory {
  id: string;
  name: string;
  items: BrowsePlaylist[];
}
export interface HomeBrowseCollections {
  languages: string[];
  charts: BrowsePlaylist[];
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

/** Project the same rollout-gated browse lanes as Home without additional track requests. */
export async function getHomeBrowseCollections(
  languages?: string | string[],
  signal?: AbortSignal,
): Promise<Result<HomeBrowseCollections>> {
  if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
  if (resolveCatalogSearchRoute().kind !== 'web-jiosaavn') {
    return fail('unsupported', 'Home browse collections require the JioSaavn website catalog');
  }
  const input = languages ?? useListeningPreferences.getState().languages;
  const browse = await getJioSaavnBrowseDiscovery(input, signal);
  if (signal?.aborted) return fail('cancelled', 'Home browse cancelled');
  if (!browse.ok) return fail('unavailable', 'JioSaavn Home browse unavailable');
  const categories = (modules: typeof browse.moods) => modules.map(module => ({
    id: module.id, name: module.name, items: browsePlaylists(module.items),
  }));
  return ok({
    languages: browse.languages,
    charts: browsePlaylists(browse.charts),
    featuredPlaylists: browsePlaylists(browse.featuredPlaylists),
    moods: categories(browse.moods),
    genres: categories(browse.genres),
  });
}
