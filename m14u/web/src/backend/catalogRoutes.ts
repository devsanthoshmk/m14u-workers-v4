import { getCharts } from './youtube/getCharts.js';
import { getSong } from './youtube/getSong.js';
import { getMusicPage, parseMusicPageRequest } from './youtube/getMusicPage.js';
import getAlbum from './youtube/getAlbum.js';
import getArtist from './youtube/getArtist.js';
import getChannel from './youtube/getChannel.js';
import getGallery from './youtube/getGallery.js';
import getPlaylist from './youtube/getPlaylist.js';
import getSearch from './youtube/getSearch.js';
import getSearchSuggestions from './youtube/getSearchSuggestions.js';
import getSubFeed from './youtube/getSubFeed.js';
import getUpNext from './youtube/getUpNext.js';
import { searchArchive, suggestArchive } from './open/archiveCatalog.js';
import { featuredOpen, recommendOpen, resolveOpen, searchOpen, suggestOpen } from './open/openCatalog.js';
import { validId } from '../services/music/domain.js';
import { InvalidCatalogRequest, TrackNotFound } from './catalogErrors.js';
import type { ProviderBudget } from './providerBudget.js';

export interface CatalogEnv {
  MUSIC_CATALOG?: string;
  OPENVERSE_ACCESS_TOKEN?: string;
}

export { InvalidCatalogRequest, TrackNotFound };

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
  if (!validId('open-audio', 'song', id)) throw new InvalidCatalogRequest('Invalid Open Audio ID');
  return id;
}

function requireYouTubeId(searchParams: URLSearchParams): string {
  const id = searchParams.get('id');
  if (!id || !/^[\w-]{11}$/.test(id)) throw new InvalidCatalogRequest('Invalid YouTube ID');
  return id;
}

function youtubePage(operation: 'search' | 'playlist' | 'artist-songs'): CatalogRouteHandler {
  return async ({ searchParams, budget }) => {
    const request = await parseMusicPageRequest(operation, searchParams);
    if (!request) throw new InvalidCatalogRequest('Invalid YouTube page parameters or cursor');
    return getMusicPage(budget, request);
  };
}

const CATALOG_ROUTES = new Map<string, CatalogRouteHandler>([
  ['music/song', async ({ searchParams, budget }) => {
    const song = await getSong(budget, requireYouTubeId(searchParams));
    if (!song) throw new TrackNotFound();
    return song;
  }],
  ['music/charts', ({ searchParams, budget }) => {
    const region = searchParams.get('region') ?? 'ZZ';
    if (!/^[A-Z]{2}$/.test(region)) throw new InvalidCatalogRequest('Invalid chart region');
    return getCharts(budget, region);
  }],
  ['music/search', youtubePage('search')],
  ['music/playlist', youtubePage('playlist')],
  ['music/artist-songs', youtubePage('artist-songs')],
  ['album', ({ searchParams, budget }) => getAlbum(budget, requireParam(searchParams, 'id'), searchParams.get('trackContract') === 'gateway-v1')],
  ['artist', ({ searchParams, budget }) => getArtist(budget, requireParam(searchParams, 'id'))],
  ['channel', ({ searchParams, budget }) => getChannel(budget, requireParam(searchParams, 'id'))],
  ['gallery', ({ searchParams, budget }) => getGallery(budget, requireParam(searchParams, 'id').split(','))],
  ['playlist', ({ searchParams, budget }) =>
    getPlaylist(budget, requireParam(searchParams, 'id'), searchParams.get('all') === 'true')
  ],
  ['search', ({ searchParams, budget, archiveSearch, federatedSearch, env }) => {
    const q = requireQuery(searchParams, archiveSearch);
    const f = searchParams.get('f');
    return archiveSearch && (!f || f === 'all' || f === 'song')
      ? (federatedSearch
        ? searchOpen(budget, q.trim(), { openverseToken: env?.OPENVERSE_ACCESS_TOKEN })
        : searchArchive(budget, q.trim()))
      : getSearch(budget, { q, f: f || undefined });
  }],
  ['search-suggestions', ({ searchParams, budget, archiveSearch, federatedSearch, env }) => {
    const q = requireQuery(searchParams, archiveSearch);
    const music = searchParams.get('music') === 'true';
    return archiveSearch
      ? (federatedSearch
        ? suggestOpen(budget, q.trim(), { openverseToken: env?.OPENVERSE_ACCESS_TOKEN })
        : suggestArchive(budget, q.trim()))
      : getSearchSuggestions(budget, { q, music });
  }],
  ['search-discovery', async ({ budget, archiveSearch, federatedSearch, env }) => ({
    openCatalog: archiveSearch,
    tracks: federatedSearch ? await featuredOpen(budget, { openverseToken: env?.OPENVERSE_ACCESS_TOKEN }) : [],
  })],
  ['open-recommendations', async ({ searchParams, budget, federatedSearch, env }) => {
    const id = requireOpenAudioId(searchParams);
    return federatedSearch ? recommendOpen(budget, id, { openverseToken: env?.OPENVERSE_ACCESS_TOKEN }) : [];
  }],
  ['stream', async ({ searchParams, budget, env }) => {
    const id = requireParam(searchParams, 'id');
    const data = await resolveOpen(budget, id, { openverseToken: env?.OPENVERSE_ACCESS_TOKEN });
    if (!data) throw new TrackNotFound();
    return data;
  }],
  ['up-next', ({ searchParams, budget }) => getUpNext(budget, requireYouTubeId(searchParams))],
  ['subfeed', ({ searchParams, budget }) => getSubFeed(budget, requireParam(searchParams, 'id').split(','))],
]);

export function getCatalogCacheControl(path: string, archiveSearch: boolean, cacheable: boolean): string {
  if (!cacheable || path === 'stream' || path.startsWith('music/')) return 'no-store';
  if (
    path === 'search-discovery' ||
    path === 'open-recommendations' ||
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
