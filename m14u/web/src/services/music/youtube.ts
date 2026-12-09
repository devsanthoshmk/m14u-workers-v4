import { fail, ok, type Entities, type Page, type Kind, type Ref, type Result } from './domain';
import { createHttpProvider, normalizePage, unpaged, youtubePage, type HttpProviderOptions } from './http';
import { normalizeEntity, row } from './normalize';
import type { MusicLocale, MusicProvider, PageRequest, Query } from './ports';

const localeQuery = (locale?: MusicLocale) => ({
  hl: locale?.language ?? 'en',
  gl: locale?.region ?? 'US',
});

export function createYouTubeMusicProvider(options: HttpProviderOptions): MusicProvider {
  const get = createHttpProvider(options);

  function getPage<K extends Kind>(path: string, kind: K, query: Query, page: PageRequest, signal: AbortSignal) {
    return get<Page<Entities[K]>>(path, query, signal, (payload, scope, token) => {
      const source = youtubePage(payload);
      return source ? normalizePage('youtube', kind, source, scope, token)
        : fail('invalid-response', 'Invalid YouTube page response');
    }, page.cursor, cursor => ({ ...query, cursor }));
  }

  return {
    search(request, signal) {
      const query = { ...localeQuery(request.locale), q: request.query, f: request.kind };
      return getPage('music/search', request.kind, query, request, signal);
    },

    async details<K extends Kind>(ref: Ref<K>, page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>> {
      if (ref.kind === 'playlist') {
        const query = { ...localeQuery(page.locale), id: ref.id };
        return get<Entities[K]>('music/playlist', query, signal, (payload, scope, token) => {
          const source = youtubePage(payload);
          const metadata = row(row(payload).playlist);
          if (!source || metadata.id !== ref.id) return fail('invalid-response', 'Invalid YouTube playlist response');
          const tracks = normalizePage('youtube', 'song', source, scope, token, { preserveOccurrences: true });
          if (!tracks.ok) return tracks;
          const entity = normalizeEntity('youtube', ref.kind, metadata, false, tracks.data);
          return entity ? ok(entity, tracks.warnings) : fail('invalid-response', 'Invalid YouTube playlist metadata');
        }, page.cursor, cursor => ({ ...query, cursor }));
      }
      const path = ref.kind === 'song' ? 'music/song' : ref.kind;
      return get<Entities[K]>(path, { id: ref.id, trackContract: ref.kind === 'album' ? 'gateway-v1' : undefined }, signal, (payload, scope) => {
        const data = row(payload);
        if (data.id !== ref.id) return fail('invalid-response', 'Invalid YouTube entity response');
        const tracks = ref.kind === 'album' && Array.isArray(data.items)
          ? normalizePage('youtube', 'song', {
              ...unpaged(data.items), rowsOmitted: data.tracksRowsOmitted === true, completeness: data.tracksComplete === true ? 'complete' : 'unknown',
            }, scope, undefined, { preserveOccurrences: true })
          : null;
        if (tracks && !tracks.ok) return tracks;
        const meta = ref.kind === 'song' ? { ...data, authorId: null, authorRole: 'uploader' } : data;
        const entity = normalizeEntity('youtube', ref.kind, meta, false, tracks?.data ?? null);
        return entity ? ok(entity, tracks?.warnings) : fail('invalid-response', 'Invalid YouTube entity');
      });
    },

    artistSongs(ref, page, signal) {
      return getPage('music/artist-songs', 'song', { ...localeQuery(page.locale), id: ref.id }, page, signal);
    },

    recommend(ref, signal) {
      return get('up-next', { id: ref.id }, signal, (payload, scope) => {
        if (!Array.isArray(payload)) return fail('invalid-response', 'Invalid YouTube recommendations');
        const songs = payload.filter(song => row(song).id !== ref.id);
        return normalizePage<'song'>('youtube', 'song', unpaged(songs), scope);
      });
    },

    async lyrics() {
      return fail('unsupported', 'YouTube lyrics are unavailable');
    },
  };
}
