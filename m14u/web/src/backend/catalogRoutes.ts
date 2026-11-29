import getAlbum from './getAlbum.js';
import getArtist from './getArtist.js';
import getChannel from './getChannel.js';
import getGallery from './getGallery.js';
import getPlaylist from './getPlaylist.js';
import getSearch from './getSearch.js';
import getSearchSuggestions from './getSearchSuggestions.js';
import getSimilar from './getSimilar.js';
import getSubFeed from './getSubFeed.js';
import getUpNext from './getUpNext.js';
import { searchArchive, suggestArchive } from './archiveCatalog.js';
import { featuredOpen, recommendOpen, resolveOpen, searchOpen, suggestOpen } from './openCatalog.js';
import type { ProviderBudget } from './providerBudget.js';
import { recommendSaavn } from './saavnRecommendations.js';

export interface CatalogEnv {
  LASTFM_API_KEY?: string;
  MUSIC_CATALOG?: string;
}

export class InvalidCatalogRequest extends Error {}
export class TrackNotFound extends Error {}

export interface CatalogDispatchResult {
  data: unknown;
  archiveSearch: boolean;
}

interface CatalogRouteContext {
  searchParams: URLSearchParams;
  budget: ProviderBudget;
  archiveSearch: boolean;
  federatedSearch: boolean;
  env?: CatalogEnv;
}

type CatalogRouteHandler = (ctx: CatalogRouteContext) => Promise<unknown>;

function requireParam(searchParams: URLSearchParams, name: string): string {
  const value = searchParams.get(name);
  if (!value) throw new InvalidCatalogRequest(`Missing ${name} parameter`);
  return value;
}

function requireQuery(searchParams: URLSearchParams, archiveSearch: boolean): string {
  const q = searchParams.get('q');
  if (!q?.trim()) throw new InvalidCatalogRequest('Missing q parameter');
  if (archiveSearch && q.length > 160) throw new InvalidCatalogRequest('Query too long');
  return q;
}

function requireOpenAudioId(searchParams: URLSearchParams): string {
  const id = searchParams.get('id');
  if (!id || id.length > 64) throw new InvalidCatalogRequest('Invalid Open Audio ID');
  return id;
}

function requireYouTubeId(searchParams: URLSearchParams): string {
  const id = searchParams.get('id');
  if (!id || !/^[\w-]{11}$/.test(id)) throw new InvalidCatalogRequest('Invalid YouTube ID');
  return id;
}

function requireSaavnSeed(searchParams: URLSearchParams) {
  const id = searchParams.get('id') ?? '';
  const title = searchParams.get('title') ?? '';
  const artist = searchParams.get('artist') ?? '';
  if (!/^[\w-]{1,64}$/.test(id) || !title || !artist || title.length > 200 || artist.length > 200) {
    throw new InvalidCatalogRequest('Invalid JioSaavn seed');
  }
  const exclude = searchParams.getAll('exclude').slice(0, 30).filter(key => key.length <= 200);
  return { id, title, artist, exclude };
}

const CATALOG_ROUTES = new Map<string, CatalogRouteHandler>([
  ['album', ({ searchParams, budget }) => getAlbum(budget, requireParam(searchParams, 'id'))],
  ['artist', ({ searchParams, budget }) => getArtist(budget, requireParam(searchParams, 'id'))],
  ['channel', ({ searchParams, budget }) => getChannel(budget, requireParam(searchParams, 'id'))],
  ['gallery', ({ searchParams, budget }) => getGallery(budget, requireParam(searchParams, 'id').split(','))],
  ['playlist', ({ searchParams, budget }) =>
    getPlaylist(budget, requireParam(searchParams, 'id'), searchParams.get('all') === 'true')
  ],
  ['search', ({ searchParams, budget, archiveSearch, federatedSearch }) => {
    const q = requireQuery(searchParams, archiveSearch);
    const f = searchParams.get('f');
    return archiveSearch && (!f || f === 'all' || f === 'song')
      ? (federatedSearch ? searchOpen : searchArchive)(budget, q.trim())
      : getSearch(budget, { q, f: f || undefined });
  }],
  ['search-suggestions', ({ searchParams, budget, archiveSearch, federatedSearch }) => {
    const q = requireQuery(searchParams, archiveSearch);
    const music = searchParams.get('music') === 'true';
    return archiveSearch
      ? (federatedSearch ? suggestOpen : suggestArchive)(budget, q.trim())
      : getSearchSuggestions(budget, { q, music });
  }],
  ['search-discovery', async ({ budget, archiveSearch, federatedSearch }) => ({
    openCatalog: archiveSearch,
    tracks: federatedSearch ? await featuredOpen(budget) : [],
  })],
  ['open-recommendations', async ({ searchParams, budget, federatedSearch }) => {
    const id = requireOpenAudioId(searchParams);
    return federatedSearch ? recommendOpen(budget, id) : [];
  }],
  ['saavn-recommendations', ({ searchParams, budget }) => {
    const { id, title, artist, exclude } = requireSaavnSeed(searchParams);
    return recommendSaavn(budget, id, title, artist, exclude);
  }],
  ['stream', async ({ searchParams, budget }) => {
    const id = requireParam(searchParams, 'id');
    const data = await resolveOpen(budget, id);
    if (!data) throw new TrackNotFound();
    return data;
  }],
  ['up-next', ({ searchParams, budget }) => getUpNext(budget, requireYouTubeId(searchParams))],
  ['similar', ({ searchParams, budget, env }) => {
    const title = searchParams.get('title');
    const artist = searchParams.get('artist');
    const limit = searchParams.get('limit');
    if (!title || !artist) throw new InvalidCatalogRequest('Missing title or artist parameter');
    return getSimilar(budget, { title, artist, limit: limit || undefined }, env?.LASTFM_API_KEY);
  }],
  ['subfeed', ({ searchParams, budget }) => getSubFeed(budget, requireParam(searchParams, 'id').split(','))],
]);

export function getCatalogCacheControl(path: string, archiveSearch: boolean, cacheable: boolean): string {
  if (!cacheable || path === 'stream') return 'no-store';
  if (
    path === 'search-discovery' ||
    path === 'open-recommendations' ||
    path === 'saavn-recommendations' ||
    (archiveSearch && (path === 'search' || path === 'search-suggestions'))
  ) {
    return 'public, max-age=60, s-maxage=300';
  }
  return 's-maxage=86400, stale-while-revalidate=3600';
}

export async function dispatchCatalogRoute(
  path: string,
  searchParams: URLSearchParams,
  budget: ProviderBudget,
  env?: CatalogEnv
): Promise<CatalogDispatchResult | null> {
  const handler = CATALOG_ROUTES.get(path);
  if (!handler) return null;

  const catalog = searchParams.get('catalog') === 'youtube' ? 'youtube' : env?.MUSIC_CATALOG;
  const archiveSearch = catalog === 'archive' || catalog === 'open';
  const federatedSearch = catalog === 'open';

  const data = await handler({
    searchParams,
    budget,
    archiveSearch,
    federatedSearch,
    env,
  });

  return { data, archiveSearch };
}
