import { JIOSAAVN_DISCOVERY_LANGUAGES, normalizeJioSaavnLanguageList } from '@/services/jiosaavn/jiosaavn';
import { fail, ok, type Entities, type Kind, type Page, type Ref, type Result, type Song, type Total } from './domain';
import { createHttpProvider, normalizePage, unpaged, type HttpProviderOptions } from './http';
import { count, normalizeEntity, row, text } from './normalize';
import type { MusicProvider, PageRequest, Query } from './ports';

const defaults = { format: 'normalized' };

function unpack(payload: unknown) {
  const envelope = row(payload);
  const meta = row(envelope.meta);
  return envelope.success === true
    ? { data: envelope.data, decode: meta.entitiesDecoded !== true, paging: row(meta.pagination) }
    : null;
}

function totalCount(value: unknown): Total | null {
  const amount = count(value);
  return amount === null ? null : { value: amount, accuracy: 'exact', scope: 'provider' };
}

function sourcePage(items: unknown[], current: number, paging: ReturnType<typeof row>, fallbackTotal?: unknown) {
  const total = totalCount(paging.total === undefined ? fallbackTotal : paging.total);
  const nextPage = count(paging.nextPage);
  const advances = nextPage !== null && nextPage > current && nextPage <= 1_000;
  return {
    items,
    total,
    completeness: paging.hasMore === false ? 'complete' as const : 'unknown' as const,
    token: advances ? String(nextPage) : null,
  };
}

function pageQuery(query: Query) {
  return (token: string): Query | null => {
    if (!/^\d{1,4}$/.test(token) || Number(token) < 1 || Number(token) > 1000) return null;
    return { ...query, page: Number(token) };
  };
}

function searchLanguagesParam(languages?: readonly string[]): string | undefined {
  if (!languages?.length) return undefined;
  const supported: string[] = [];
  for (const language of normalizeJioSaavnLanguageList(languages)) {
    if (JIOSAAVN_DISCOVERY_LANGUAGES.has(language) && !supported.includes(language)) {
      supported.push(language);
      if (supported.length >= 3) break;
    }
  }
  return supported.length ? supported.join(',') : undefined;
}

export function createJioSaavnMusicProvider(options: HttpProviderOptions, canReadLyrics = () => true): MusicProvider {
  const get = createHttpProvider(options);

  async function songPage(
    path: string,
    query: Query,
    signal: AbortSignal,
    cursor?: string,
  ): Promise<Result<Page<Song>>> {
    return get(path, query, signal, (payload, scope, token) => {
      const response = unpack(payload);
      const songs = row(response?.data).songs;
      if (!response || !Array.isArray(songs)) return fail('invalid-response', 'Invalid JioSaavn song page');
      return normalizePage('jiosaavn', 'song', sourcePage(songs, Number(token ?? query.page), response.paging), scope, token, response);
    }, cursor, pageQuery(query));
  }

  return {
    search({ query, kind, cursor, limit = 20, languages }, signal) {
      const languageCsv = searchLanguagesParam(languages);
      const params = {
        ...defaults,
        pagination: 'gateway-v1',
        query,
        page: 0,
        limit: Math.min(limit, 40),
        ...(languageCsv && { languages: languageCsv }),
      };
      return get(`search/${kind}s`, params, signal, (payload, scope, token) => {
        const response = unpack(payload);
        const results = row(response?.data).results;
        if (!response || !Array.isArray(results)) return fail('invalid-response', 'Invalid JioSaavn search response');
        const source = sourcePage(results, Number(token ?? params.page), response.paging);
        return normalizePage('jiosaavn', kind, source, scope, token, response);
      }, cursor, pageQuery(params));
    },

    details<K extends Kind>(ref: Ref<K>, page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>> {
      const path = ref.kind === 'song' || ref.kind === 'artist' ? `${ref.kind}s/${ref.id}` : `${ref.kind}s`;
      const query = {
        ...defaults,
        id: ref.kind === 'album' || ref.kind === 'playlist' ? ref.id : undefined,
        ...(ref.kind === 'playlist' && { page: 0, limit: page.limit ?? 20 }),
      };
      return get(path, query, signal, (payload, scope, token) => {
        const response = unpack(payload);
        const data = row(ref.kind === 'song' && Array.isArray(response?.data)
          ? response.data.find(item => row(item).id === ref.id) : response?.data);
        if (!response || data.id !== ref.id) return fail('invalid-response', 'Invalid JioSaavn entity response');

        const songs = data.songs;
        const tracks = Array.isArray(songs)
          ? normalizePage('jiosaavn', 'song', sourcePage(
              songs, Number(token ?? 0),
              ref.kind === 'album' ? { hasMore: count(data.songCount) === songs.length ? false : undefined } : response.paging,
              // Older playlist builds reused this field for loaded rows.
              ref.kind === 'album' ? data.songCount : undefined,
            ), scope, token, { decode: response.decode, preserveOccurrences: true })
          : null;
        if (page.cursor !== undefined && !tracks) return fail('invalid-response', 'Missing playlist continuation rows');
        if (tracks && !tracks.ok) return tracks;
        const result = normalizeEntity('jiosaavn', ref.kind, data, response.decode, tracks?.data ?? null);
        return result ? ok(result, tracks?.warnings) : fail('invalid-response', 'Invalid JioSaavn entity');
      }, page.cursor, pageQuery(query));
    },

    artistSongs(ref, page, signal) {
      // The origin owns artist-song page size.
      return songPage(`artists/${ref.id}/songs`, { ...defaults, page: 0 }, signal, page.cursor);
    },

    recommend(ref, signal) {
      const path = `songs/${ref.id}/suggestions`;
      return get<Page<Song>>(path, { ...defaults, limit: 10 }, signal, (payload, scope) => {
        const response = unpack(payload);
        if (!response || !Array.isArray(response.data)) return fail('invalid-response', 'Invalid JioSaavn suggestions response');
        const songs = response.data.filter(song => row(song).id !== ref.id);
        return normalizePage('jiosaavn', 'song', unpaged(songs), scope, undefined, response);
      });
    },

    async lyrics(ref, signal) {
      if (!canReadLyrics()) return fail('unsupported', 'Provider lyrics are unavailable');
      return get(`songs/${ref.id}/lyrics`, defaults, signal, payload => {
        const response = unpack(payload);
        const data = row(response?.data);
        const lyrics = text(data.lyrics);
        if (!response || data.id !== ref.id || !lyrics) return fail('invalid-response', 'Invalid JioSaavn lyrics');
        return ok({ text: lyrics, copyright: text(data.copyright) });
      });
    },
  };
}
