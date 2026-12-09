import { fail, isKind, isProvider, ok, refKey, validId } from './domain';
import type { Entities, Kind, Page, PlaybackResolution, Provider, Ref, Result, Song } from './domain';
import type { MusicProvider, PageRequest, PlatformPolicy, PlaybackPort, RequestContext, SearchRequest } from './ports';
import { createArtistSelection } from './artistSelection';
import { withDeadline } from './deadline';
import { createMusicLibrary, type LibraryRepository } from './library';

export interface GatewayOptions {
  providers: Partial<Record<Provider, MusicProvider>>;
  policy: PlatformPolicy;
  playback?: PlaybackPort;
  repository: LibraryRepository;
  timeoutMs?: number;
}

const validPage = ({ limit, cursor, locale }: PageRequest) =>
  (locale?.language === undefined || /^[a-z]{2,3}(?:-[A-Za-z0-9]{2,8}){0,2}$/.test(locale.language)) &&
  (locale?.region === undefined || /^[A-Z]{2}$/.test(locale.region)) &&
  (limit === undefined || (Number.isSafeInteger(limit) && limit >= 1 && limit <= 100)) &&
  (cursor === undefined || (typeof cursor === 'string' && cursor.length > 0 && cursor.length <= 20_000));

export function createMusicGateway({ providers, policy, playback, repository, timeoutMs = 8_000 }: GatewayOptions) {
  function request<T>(
    provider: Provider,
    context: RequestContext | undefined,
    run: (adapter: MusicProvider, signal: AbortSignal) => Promise<Result<T>>,
  ): Promise<Result<T>> {
    const adapter = providers[provider];
    if (!policy.metadataProviders.includes(provider) || !adapter) {
      return Promise.resolve(fail('unsupported', 'Music provider is unavailable in this context'));
    }
    return withDeadline(context?.signal, timeoutMs, signal => run(adapter, signal));
  }

  async function search<K extends Kind>(input: SearchRequest<K>, context?: RequestContext): Promise<Result<Page<Entities[K]>>> {
    const query = input.query.trim();
    const provider = context?.provider ?? policy.defaultProvider;
    const page = { ...input, locale: context?.locale ?? input.locale };
    if (!isProvider(provider) || !isKind(input.kind) || !query || query.length > (provider === 'youtube' ? 160 : 300) || !validPage(page)) {
      return fail('invalid-input', 'Invalid music search');
    }
    return request(provider, context, (adapter, signal) => adapter.search({ ...page, query }, signal));
  }

  function validate(ref: Ref, kind: Kind, context?: RequestContext) {
    return isProvider(ref.provider) && ref.kind === kind && validId(ref.provider, kind, ref.id) &&
      (context?.provider === undefined || context.provider === ref.provider);
  }

  async function details<K extends Kind>(ref: Ref<K>, kind: K, page: PageRequest, context?: RequestContext): Promise<Result<Entities[K]>> {
    page = { ...page, locale: context?.locale ?? page.locale };
    if (!validate(ref, kind, context) || !validPage(page) || (kind !== 'playlist' && (page.cursor !== undefined || page.limit !== undefined))) {
      return fail('invalid-input', 'Invalid music detail request');
    }
    return request(ref.provider, context, async (adapter, signal) => {
      const result = await adapter.details(ref, page, signal);
      if (result.ok && refKey(result.data.ref) !== refKey(ref)) {
        return fail('invalid-response', 'Provider returned a different music entity');
      }
      return result;
    });
  }

  async function getArtistSongs(ref: Ref<'artist'>, page: PageRequest = {}, context?: RequestContext): Promise<Result<Page<Song>>> {
    const requestPage = { ...page, locale: context?.locale ?? page.locale };
    if (!validate(ref, 'artist', context) || !validPage(requestPage)) return fail('invalid-input', 'Invalid artist songs request');
    return request(ref.provider, context, (adapter, signal) => adapter.artistSongs(ref, requestPage, signal));
  }

  return {
    search,
    getSong: (ref: Ref<'song'>, context?: RequestContext) => details(ref, 'song', {}, context),
    getAlbum: (ref: Ref<'album'>, context?: RequestContext) => details(ref, 'album', {}, context),
    getArtist: (ref: Ref<'artist'>, context?: RequestContext) => details(ref, 'artist', {}, context),
    getPlaylist: (ref: Ref<'playlist'>, page: PageRequest = {}, context?: RequestContext) => details(ref, 'playlist', page, context),

    getArtistSongs,
    getSelectedArtistSongs: createArtistSelection(getArtistSongs),

    async discover<K extends 'song' | 'playlist'>(
      input: Omit<SearchRequest<K>, 'query'> & { language: string; mood: string },
      context?: RequestContext,
    ) {
      const language = input.language.trim();
      const mood = input.mood.trim();
      if (!language || !mood || (input.kind !== 'song' && input.kind !== 'playlist')) {
        return fail('invalid-input', 'Discovery needs a language and mood');
      }
      const result = await search({ ...input, query: `${mood} ${language} ${input.kind}s` }, context);
      return result.ok ? ok({ strategy: 'query' as const, language, mood, page: result.data }, result.warnings) : result;
    },

    async recommend(ref: Ref<'song'>, context?: RequestContext) {
      if (!validate(ref, 'song', context)) return fail('invalid-input', 'Invalid recommendation seed');
      return request(ref.provider, context, (adapter, signal) => adapter.recommend(ref, signal));
    },

    async getLyrics(ref: Ref<'song'>, context?: RequestContext) {
      if (!validate(ref, 'song', context)) return fail('invalid-input', 'Invalid lyrics reference');
      return request(ref.provider, context, (adapter, signal) => adapter.lyrics(ref, signal));
    },

    async resolvePlayback(ref: Ref<'song'>, context?: RequestContext): Promise<Result<PlaybackResolution>> {
      if (!validate(ref, 'song', context)) return fail('invalid-input', 'Invalid playback reference');
      if (!playback || !policy.playbackProviders.includes(ref.provider)) return fail('unsupported', 'Playback unavailable in this context');
      return withDeadline(context?.signal, timeoutMs, async signal => {
        const result = await playback.resolve(ref, signal);
        if (result.ok && refKey(result.data.ref) !== refKey(ref)) {
          return fail('invalid-response', 'Playback returned a different track reference');
        }
        return result;
      });
    },
    library: createMusicLibrary(repository),
  };
}
