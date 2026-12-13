import { normalizeMusicLanguage } from '@/lib/utils/musicLanguage';
import { withDeadline } from './deadline';
import {
  fail, ok, refKey, type Entities, type MusicError, type Page, type Playlist, type Ref, type Result, type Song, type Warning,
} from './domain';
import type { createMusicGateway } from './gateway';

type Gateway = ReturnType<typeof createMusicGateway>;
type DiscoveryKind = 'song' | 'playlist';

export interface DiscoveryIntent {
  mood?: string;
  genre?: string;
  languages?: readonly string[];
  limit?: number;
}

export interface RecommendationIntent {
  seed?: { ref?: Ref<'song'>; title?: string; artist?: string };
  languages?: readonly string[];
  limit?: number;
}

interface BrowseGroup {
  id: string;
  name: string;
  items: readonly { entity: Playlist }[];
}

type Browse = (languages: string[], signal: AbortSignal) => Promise<Result<{
  moods: readonly BrowseGroup[];
  genres: readonly BrowseGroup[];
}>>;

export interface DiscoveryResult<T extends Song | Playlist> {
  items: T[];
  strategies: ('browse' | 'search' | 'related')[];
  errors: MusicError[];
}

const DISCOVERY_TIMEOUT_MS = 30_000;
const STRATEGY_TIMEOUT_MS = 5_000;
const SAFE_INTENT_TEXT = 48;

function unique<T extends Song | Playlist>(items: readonly T[], limit: number) {
  const seen = new Set<string>();
  return items.filter(item => {
    const key = refKey(item.ref);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  }).slice(0, limit);
}

function interleave<T>(groups: readonly T[][]): T[] {
  const result: T[] = [];
  const longest = Math.max(0, ...groups.map(group => group.length));
  for (let index = 0; index < longest; index++) {
    for (const group of groups) if (group[index] !== undefined) result.push(group[index]);
  }
  return result;
}

function getLanguages(languages: readonly string[] = []) {
  const unique = new Map<string, string>();
  for (const raw of languages) {
    const label = raw.trim();
    const normalized = normalizeMusicLanguage(label);
    const language = normalized && normalized !== label.toLowerCase()
      ? normalized[0].toUpperCase() + normalized.slice(1) : label;
    if (language && language.length <= SAFE_INTENT_TEXT && !unique.has(language.toLowerCase())) {
      unique.set(language.toLowerCase(), language);
    }
    if (unique.size === 3) break;
  }
  return [...unique.values()];
}

function queryFor(terms: (string | undefined)[], kind: DiscoveryKind) {
  return [...terms.filter(Boolean), kind === 'song' ? 'songs' : 'playlists'].join(' ').slice(0, 160).trim();
}

const comparable = (value: string) => value.trim().toLowerCase().replace(/[-_]+/g, ' ')
  .replace(/\s+(?:songs|playlists|music)$/u, '').trim();

function browseMatches(groups: readonly BrowseGroup[], value: string) {
  const expected = comparable(value);
  return groups.flatMap(group => group.items.flatMap(({ entity }) =>
    [group.id, group.name, entity.name].some(label => comparable(label) === expected) ? [entity] : []));
}

export function createMusicDiscovery(gateway: Pick<Gateway, 'search' | 'getPlaylist' | 'recommend'>, browse?: Browse) {
  async function discover<K extends DiscoveryKind>(
    kind: K,
    { mood, genre, languages, limit = 12 }: DiscoveryIntent,
    signal?: AbortSignal,
  ): Promise<Result<DiscoveryResult<Entities[K]>>> {
    mood = mood?.trim();
    genre = genre?.trim();
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        [mood, genre].some(value => value && value.length > SAFE_INTENT_TEXT)) {
      return fail('invalid-input', 'Invalid discovery intent');
    }

    return withDeadline(signal, DISCOVERY_TIMEOUT_MS, async requestSignal => {
      const selected = getLanguages(languages);
      const result: DiscoveryResult<Entities[K]> = { items: [], strategies: [], errors: [] };
      const warnings = new Set<Warning>();
      let successful = false;

      if (browse && Boolean(mood) !== Boolean(genre)) {
        const direct = await withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal => browse(selected, scopedSignal));
        if (direct.ok) {
          const playlists = mood ? browseMatches(direct.data.moods, mood) : browseMatches(direct.data.genres, genre!);
          if (kind === 'playlist') {
            result.items = unique(playlists, limit) as Entities[K][];
          } else if (playlists.length) {
            const pages = await Promise.all(playlists.slice(0, 2).map(item =>
              withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal => gateway.getPlaylist(item.ref, {
                limit: Math.min(20, limit),
              }, { signal: scopedSignal }))));
            const groups = pages.flatMap(page => {
              if (!page.ok) {
                result.errors.push(page.error);
                return [];
              }
              page.warnings.forEach(warning => warnings.add(warning));
              return [page.data.tracks?.items ?? []];
            });
            result.items = unique(interleave(groups), limit) as Entities[K][];
          }
          if (result.items.length) {
            successful = true;
            result.strategies.push('browse');
          }
        } else if (direct.error.code !== 'unsupported') {
          result.errors.push(direct.error);
        }
      }

      if (result.items.length < limit) {
        const terms = [mood, genre];
        const queries = selected.length ? selected.map(language => queryFor([...terms, language], kind))
          : [queryFor(terms.some(Boolean) ? terms : ['top music'], kind)];
        const groups: Entities[K][][] = [];
        async function searchWave(wave: string[]) {
          const pages = await Promise.all(wave.map(query =>
            withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal =>
              gateway.search({ kind, query, limit }, { signal: scopedSignal }))));
          for (const page of pages) {
            if (!page.ok) {
              result.errors.push(page.error);
              continue;
            }
            successful = true;
            page.warnings.forEach(warning => warnings.add(warning));
            groups.push(page.data.items);
          }
        }
        const directItems = result.items;
        for (let index = 0; index < queries.length && !requestSignal.aborted; index += 2) {
          await searchWave(queries.slice(index, index + 2));
        }
        result.items = unique([...directItems, ...interleave(groups)], limit);
        if (selected.length > 1 && result.items.length < limit && !requestSignal.aborted) {
          await searchWave([queryFor([...terms, selected.join(' ')], kind)]);
          result.items = unique([...directItems, ...interleave(groups)], limit);
        }
        if (groups.length) result.strategies.push('search');
      }

      return successful ? ok(result, [...warnings]) : { ok: false, error: preferredError(result.errors) };
    });
  }

  async function discoverRecommendations(
    { seed, languages, limit = 12 }: RecommendationIntent,
    signal?: AbortSignal,
  ): Promise<Result<DiscoveryResult<Song>>> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return fail('invalid-input', 'Invalid recommendation limit');
    return withDeadline<DiscoveryResult<Song>>(signal, DISCOVERY_TIMEOUT_MS, async requestSignal => {
      const errors: MusicError[] = [];
      const usable = (page: Page<Song>) => unique(page.items.filter(song => !seed?.ref || refKey(song.ref) !== refKey(seed.ref)), limit);
      let relatedEmpty = false;
      if (seed?.ref) {
        const related = await gateway.recommend(seed.ref, { signal: requestSignal });
        if (related.ok) {
          const items = usable(related.data);
          if (items.length) return ok({ items, strategies: ['related'], errors }, related.warnings);
          relatedEmpty = true;
        } else if (related.error.code !== 'unsupported') {
          errors.push(related.error);
        }
      }
      const seedQuery = seed?.artist?.trim() || seed?.title?.trim();
      const query = (seedQuery || [getLanguages(languages).join(' '), 'top music'].filter(Boolean).join(' ')).slice(0, 160).trim();
      const search = await gateway.search({ kind: 'song', query, limit }, { signal: requestSignal });
      if (search.ok) return ok({ items: usable(search.data), strategies: ['search'], errors }, search.warnings);
      errors.push(search.error);
      return relatedEmpty ? ok({ items: [], strategies: ['related'], errors }) : { ok: false, error: preferredError(errors) };
    });
  }

  return {
    discoverSongs: (input: DiscoveryIntent, signal?: AbortSignal) => discover('song', input, signal),
    discoverPlaylists: (input: DiscoveryIntent, signal?: AbortSignal) => discover('playlist', input, signal),
    discoverRecommendations,
  };
}

function preferredError(errors: MusicError[]): MusicError {
  return errors.find(error => error.code !== 'unsupported') ??
    errors[0] ?? { code: 'unavailable', message: 'Discovery methods are unavailable' };
}
