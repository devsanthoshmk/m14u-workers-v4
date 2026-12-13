import { fail, ok, type Entities, type Kind, type Ref, type Result } from './domain';
import { createHttpProvider, normalizePage, parseSuggestions, unpaged, type HttpProviderOptions } from './http';
import { normalizeEntity } from './normalize';
import type { MusicProvider, PageRequest } from './ports';

export function createOpenAudioMusicProvider(options: HttpProviderOptions): MusicProvider {
  const get = createHttpProvider(options);
  return {
    async search({ kind, query, cursor, limit }, signal) {
      if (kind !== 'song') return fail('unsupported', 'Open Audio search provides songs');
      if (cursor !== undefined) return fail('invalid-input', 'Open Audio results have no continuation');
      return get('search', { q: query, f: 'song' }, signal, (payload, scope) => Array.isArray(payload)
        ? normalizePage('open-audio', kind, unpaged(payload.slice(0, limit)), scope)
        : fail('invalid-response', 'Invalid Open Audio search response'));
    },
    suggest(query, signal) {
      return get('search-suggestions', { q: query, music: 'true' }, signal, parseSuggestions);
    },
    async details<K extends Kind>(ref: Ref<K>, _page: PageRequest, signal: AbortSignal): Promise<Result<Entities[K]>> {
      if (ref.kind !== 'song') return fail('unsupported', 'Open Audio lookup provides songs');
      return get('stream', { id: ref.id }, signal, payload => {
        const song = normalizeEntity('open-audio', ref.kind, payload);
        return song?.ref.id === ref.id ? ok(song) : fail('invalid-response', 'Invalid Open Audio recording metadata');
      });
    },
    async artistSongs() {
      return fail('unsupported', 'Open Audio does not expose artist pages');
    },
    recommend(ref, signal) {
      return get('open-recommendations', { id: ref.id }, signal, (payload, scope) => Array.isArray(payload)
        ? normalizePage('open-audio', 'song', unpaged(payload), scope)
        : fail('invalid-response', 'Invalid Open Audio recommendations'));
    },
    async lyrics() {
      return fail('unsupported', 'Open Audio does not supply lyrics');
    },
  };
}
