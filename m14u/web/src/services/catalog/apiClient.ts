import { API_BASE_URL } from '@/utils/constants';
import type { StreamData, TrackItem } from '@/types/music';
import type { CatalogSearchItem } from './types';

export type CatalogQueryValue = string | number | boolean | null | undefined;
export type CatalogQueryParams = Record<string, CatalogQueryValue | readonly string[]>;

export interface CatalogApiRequestOptions {
  params?: CatalogQueryParams;
  signal?: AbortSignal;
  errorMessage?: string;
}

export interface WorkerSearchParams {
  query: string;
  filter?: string;
  catalog?: 'youtube';
}

export interface WorkerSuggestionsParams {
  query: string;
  catalog?: 'youtube';
}

export interface WorkerSaavnRecommendationsParams {
  id: string;
  title: string;
  artist: string;
  exclude?: readonly string[];
}

export function getCatalogApiBaseUrl(): string {
  return `${API_BASE_URL.replace(/\/+$/, '')}/api`;
}

export function buildCatalogApiUrl(path: string, params?: CatalogQueryParams): string {
  const normalizedPath = path.replace(/^\/+/, '');
  const baseUrl = `${getCatalogApiBaseUrl()}/${normalizedPath}`;
  if (!params) return baseUrl;

  const searchParams = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    if (Array.isArray(value)) {
      for (const entry of value) {
        searchParams.append(key, entry);
      }
      continue;
    }
    searchParams.set(key, String(value));
  }

  const queryString = searchParams.toString();
  return queryString ? `${baseUrl}?${queryString}` : baseUrl;
}

export async function requestCatalogJson<T>(path: string, options: CatalogApiRequestOptions = {}): Promise<T> {
  const { params, signal, errorMessage } = options;
  signal?.throwIfAborted();
  const response = await fetch(buildCatalogApiUrl(path, params), { signal });
  if (!response.ok) {
    throw new Error(errorMessage || `Catalog request failed (${response.status})`);
  }
  const payload: unknown = await response.json();
  signal?.throwIfAborted();
  return payload as T;
}

export const catalogApi = {
  getBaseUrl: getCatalogApiBaseUrl,
  buildUrl: buildCatalogApiUrl,
  get: requestCatalogJson,

  async search(params: WorkerSearchParams, signal: AbortSignal): Promise<CatalogSearchItem[]> {
    const queryParams: CatalogQueryParams = { q: params.query };
    if (params.catalog === 'youtube') queryParams.catalog = 'youtube';
    if (params.filter && params.filter !== 'all') queryParams.f = params.filter;

    const data = await requestCatalogJson<unknown>('search', {
      params: queryParams,
      signal,
      errorMessage: 'Search failed',
    });
    return Array.isArray(data) ? (data as CatalogSearchItem[]) : [];
  },

  async searchSuggestions(params: WorkerSuggestionsParams, signal: AbortSignal): Promise<string[]> {
    const queryParams: CatalogQueryParams = { q: params.query, music: 'true' };
    if (params.catalog === 'youtube') queryParams.catalog = 'youtube';

    const data = await requestCatalogJson<unknown>('search-suggestions', {
      params: queryParams,
      signal,
      errorMessage: 'Suggestions failed',
    });
    return Array.isArray(data) ? (data as string[]) : [];
  },

  async upNext(id: string, signal: AbortSignal): Promise<TrackItem[]> {
    const data = await requestCatalogJson<unknown>('up-next', {
      params: { id },
      signal,
      errorMessage: 'Up-next lookup failed',
    });
    return Array.isArray(data) ? (data as TrackItem[]) : [];
  },

  async searchDiscovery(signal: AbortSignal): Promise<{ openCatalog?: boolean; tracks: TrackItem[] }> {
    const data = await requestCatalogJson<{ openCatalog?: unknown; tracks?: unknown }>('search-discovery', {
      signal,
      errorMessage: 'Open audio discovery failed',
    });
    return {
      openCatalog: typeof data?.openCatalog === 'boolean' && Array.isArray(data.tracks) ? data.openCatalog : undefined,
      tracks: Array.isArray(data?.tracks) ? data.tracks as TrackItem[] : [],
    };
  },

  async openRecommendations(id: string, signal: AbortSignal): Promise<TrackItem[]> {
    const data = await requestCatalogJson<unknown>('open-recommendations', {
      params: { id },
      signal,
      errorMessage: 'Open recommendations failed',
    });
    return Array.isArray(data) ? (data as TrackItem[]) : [];
  },

  async saavnRecommendations(params: WorkerSaavnRecommendationsParams, signal: AbortSignal): Promise<TrackItem[]> {
    const queryParams: CatalogQueryParams = {
      id: params.id,
      title: params.title,
      artist: params.artist,
    };
    if (params.exclude?.length) {
      queryParams.exclude = params.exclude;
    }
    const data = await requestCatalogJson<unknown>('saavn-recommendations', {
      params: queryParams,
      signal,
      errorMessage: 'Saavn recommendations failed',
    });
    return Array.isArray(data) ? (data as TrackItem[]) : [];
  },

  async stream(id: string, signal: AbortSignal): Promise<StreamData> {
    return requestCatalogJson<StreamData>('stream', {
      params: { id },
      signal,
      errorMessage: 'Track unavailable',
    });
  },
};
