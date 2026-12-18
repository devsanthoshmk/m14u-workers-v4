import { normalizeMusicLanguage } from '@/lib/utils/musicLanguage';
import { withDeadline } from './deadline';
import {
  fail, isProvider, ok, refKey, validId, type Entities, type MusicError, type Page, type Playlist, type Ref, type Result, type Song, type Warning,
} from './domain';
import type { createMusicGateway } from './gateway';

type Gateway = ReturnType<typeof createMusicGateway>;
type DiscoveryKind = 'song' | 'playlist';
export type OpaqueCursor = string;
export type DiscoveryStatus = 'ok' | 'partial' | 'empty' | 'unsupported' | 'failed';

export interface DiscoveryIntent {
  cursor?: OpaqueCursor;
  mood?: string;
  genre?: string;
  languages?: readonly string[];
  limit?: number;
}

export interface RecommendationIntent {
  seed?: { ref?: Ref<'song'>; title?: string; artist?: string; tags?: readonly string[] };
  tags?: readonly string[];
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
  status: DiscoveryStatus;
  completeness: Page<T>['completeness'];
  nextCursor: OpaqueCursor | null;
  strategies: ('browse' | 'search' | 'related' | 'featured')[];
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

type Branch = (
  | { source: 'search'; query: string }
  | { source: 'tracks'; ref: Ref<'playlist'> }
  | { source: 'browse' }
) & { cursor?: string; offset: number };

interface Continuation {
  key: string;
  branches: Branch[];
  uncertain: boolean;
}

const CURSOR_VERSION = 'discovery-v1';
const MAX_CURSOR_LENGTH = 250_000;

function readContinuation(cursor: OpaqueCursor, key: string, kind: DiscoveryKind, queries: string[], canBrowse: boolean) {
  if (typeof cursor !== 'string' || cursor.length > MAX_CURSOR_LENGTH) return null;
  try {
    const state = JSON.parse(cursor) as Continuation & { version: string };
    if (state.version !== CURSOR_VERSION || state.key !== key || typeof state.uncertain !== 'boolean' ||
        !Array.isArray(state.branches) || !state.branches.length || state.branches.length > 6) return null;
    const positions = new Set<string>();
    for (const branch of state.branches) {
      if (!branch || !Number.isSafeInteger(branch.offset) || branch.offset < 0 ||
          (branch.cursor !== undefined && (typeof branch.cursor !== 'string' || !branch.cursor || branch.cursor.length > 20_000))) return null;
      let position: string;
      if (branch.source === 'search' && queries.includes(branch.query)) {
        position = branch.query;
      } else if (canBrowse && kind === 'song' && branch.source === 'tracks' &&
        branch.ref?.kind === 'playlist' && isProvider(branch.ref.provider) && validId(branch.ref.provider, 'playlist', branch.ref.id)) {
        position = refKey(branch.ref);
      } else if (canBrowse && kind === 'playlist' && branch.source === 'browse' && branch.cursor === undefined) {
        position = 'browse';
      } else {
        return null;
      }
      if (positions.has(position)) return null;
      positions.add(position);
    }
    return state;
  } catch {
    return null;
  }
}

function discoveryStatus(itemCount: number, succeeded: boolean, errors: MusicError[]): DiscoveryStatus {
  if (errors.some(error => error.code !== 'unsupported')) return succeeded ? 'partial' : 'failed';
  if (!succeeded && errors.length) return 'unsupported';
  return itemCount ? 'ok' : 'empty';
}

export function createMusicDiscovery(
  gateway: Pick<Gateway, 'search' | 'getPlaylist' | 'recommend'>,
  browse?: Browse,
  featured?: Gateway['featured'],
) {
  async function discover<K extends DiscoveryKind>(
    kind: K,
    { mood, genre, languages, limit = 12, cursor }: DiscoveryIntent,
    signal?: AbortSignal,
  ): Promise<Result<DiscoveryResult<Entities[K]>>> {
    mood = mood?.trim() || undefined;
    genre = genre?.trim() || undefined;
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100 ||
        [mood, genre].some(value => value && value.length > SAFE_INTENT_TEXT)) {
      return fail('invalid-input', 'Invalid discovery intent');
    }

    const selected = getLanguages(languages);
    const terms = [mood, genre];
    const queries = selected.length ? selected.map(language => queryFor([...terms, language], kind))
      : [queryFor(terms.some(Boolean) ? terms : ['top music'], kind)];
    const combined = selected.length > 1 ? queryFor([...terms, selected.join(' ')], kind) : undefined;
    const canBrowse = Boolean(browse) && Boolean(mood) !== Boolean(genre);
    const key = JSON.stringify([kind, mood, genre, selected, limit, canBrowse]);
    const state = cursor === undefined ? null : readContinuation(cursor, key, kind, combined ? [...queries, combined] : queries, canBrowse);
    if (cursor !== undefined && !state) return fail('invalid-input', 'Cursor does not match this discovery intent');

    return withDeadline(signal, DISCOVERY_TIMEOUT_MS, async requestSignal => {
      const errors: MusicError[] = [];
      const warnings = new Set<Warning>();
      const strategies: DiscoveryResult<Entities[K]>['strategies'] = [];
      const batches: { branch: Branch; page: Page<Song | Playlist> }[] = [];
      const active: Branch[] = [];
      const retries = new Set<Branch>();
      let uncertain = state?.uncertain ?? false;
      let succeeded = false;

      async function matchingPlaylists() {
        const direct = await withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal => browse!(selected, scopedSignal));
        return direct.ok
          ? ok(unique(browseMatches(mood ? direct.data.moods : direct.data.genres, (mood ?? genre)!), Infinity), direct.warnings)
          : direct;
      }

      async function load(branch: Branch): Promise<Result<Page<Song | Playlist>>> {
        if (branch.source === 'browse') {
          const matching = await matchingPlaylists();
          return matching.ok ? ok({
            items: matching.data, pageCount: matching.data.length, total: null, completeness: 'complete', nextCursor: null,
          }, matching.warnings) : matching;
        }
        return withDeadline<Page<Song | Playlist>>(requestSignal, STRATEGY_TIMEOUT_MS, async scopedSignal => {
          if (branch.source === 'search') {
            return gateway.search({ kind, query: branch.query, limit, cursor: branch.cursor }, { signal: scopedSignal });
          }
          const result = await gateway.getPlaylist(branch.ref, {
            limit: Math.min(20, limit), cursor: branch.cursor,
          }, { signal: scopedSignal });
          if (!result.ok) return result;
          return ok(result.data.tracks ?? {
            items: [], pageCount: 0, total: null, completeness: 'unknown', nextCursor: null,
          }, result.warnings);
        });
      }

      async function fetchBranches(branches: Branch[]) {
        for (let index = 0; index < branches.length && !requestSignal.aborted; index += 2) {
          const wave = branches.slice(index, index + 2);
          const pages = await Promise.all(wave.map(load));
          for (const [index, result] of pages.entries()) {
            const branch = wave[index];
            if (!result.ok) {
              errors.push(result.error);
              if (result.error.code !== 'unsupported' && result.error.code !== 'invalid-input') retries.add(branch);
              else if (branch.cursor || branch.offset || result.error.code !== 'unsupported') uncertain = true;
              if (retries.has(branch)) active.push(branch);
              continue;
            }
            active.push(branch);
            succeeded = true;
            result.warnings.forEach(warning => warnings.add(warning));
            batches.push({ branch, page: result.data });
            const strategy = branch.source === 'search' ? 'search' : 'browse';
            if ((strategy === 'search' || result.data.items.length) && !strategies.includes(strategy)) strategies.push(strategy);
          }
        }
      }

      function collect() {
        const consumed = new Map<Branch, number>();
        const seen = new Set<string>();
        const items: (Song | Playlist)[] = [];
        // Keep browse rows ahead of search, and interleave pages within each strategy.
        for (const search of [false, true]) {
          const rows = interleave(batches.filter(({ branch }) => (branch.source === 'search') === search)
            .map(({ branch, page }) => page.items.slice(branch.offset).map(item => ({ branch, item }))));
          for (const { branch, item } of rows) {
            const key = refKey(item.ref);
            if (seen.size === limit && !seen.has(key)) break;
            consumed.set(branch, (consumed.get(branch) ?? branch.offset) + 1);
            if (seen.has(key)) continue;
            seen.add(key);
            items.push(item);
          }
        }
        return { items: items as Entities[K][], consumed };
      }

      if (state) {
        await fetchBranches(state.branches);
      } else {
        if (canBrowse && kind === 'playlist') await fetchBranches([{ source: 'browse', offset: 0 }]);
        if (canBrowse && kind === 'song') {
          const matching = await matchingPlaylists();
          if (matching.ok) {
            if (!matching.data.length) succeeded = true;
            matching.warnings.forEach(warning => warnings.add(warning));
            await fetchBranches(matching.data.slice(0, 2).map(({ ref }) => ({ source: 'tracks', ref, offset: 0 })));
          } else {
            errors.push(matching.error);
            if (matching.error.code !== 'unsupported') uncertain = true;
          }
        }
        if (collect().items.length < limit) {
          await fetchBranches(queries.map(query => ({ source: 'search', query, offset: 0 })));
          if (combined && collect().items.length < limit) {
            await fetchBranches([{ source: 'search', query: combined, offset: 0 }]);
          }
        }
      }

      const { items, consumed } = collect();
      const pages = new Map(batches.map(({ branch, page }) => [branch, page]));
      const branches = active.flatMap(branch => {
        if (retries.has(branch)) return [branch];
        const page = pages.get(branch)!;
        const offset = consumed.get(branch) ?? branch.offset;
        if (offset < page.items.length) return [{ ...branch, offset }];
        if (page.nextCursor && page.nextCursor !== branch.cursor) {
          return [{ ...branch, cursor: page.nextCursor, offset: 0 }];
        }
        if (page.nextCursor) warnings.add('pagination-stalled');
        if (page.nextCursor || page.completeness !== 'complete' || offset > page.items.length) uncertain = true;
        return [];
      });
      const nextCursor = branches.length ? JSON.stringify({ version: CURSOR_VERSION, key, branches, uncertain }) : null;
      if (nextCursor && nextCursor.length > MAX_CURSOR_LENGTH) return fail('invalid-response', 'Discovery cursor exceeds supported size');
      const status = discoveryStatus(items.length, succeeded, errors);
      const completeness = nextCursor ? 'partial' : uncertain || status === 'unsupported' || status === 'failed' || status === 'partial'
        ? 'unknown' : 'complete';
      return ok({ items, strategies, errors, status, completeness, nextCursor }, [...warnings]);
    });
  }

  async function discoverRecommendations(
    { seed, languages, tags, limit = 12 }: RecommendationIntent,
    signal?: AbortSignal,
  ): Promise<Result<DiscoveryResult<Song>>> {
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return fail('invalid-input', 'Invalid recommendation limit');
    return withDeadline<DiscoveryResult<Song>>(signal, DISCOVERY_TIMEOUT_MS, async requestSignal => {
      const errors: MusicError[] = [];
      const warnings = new Set<Warning>();
      let incomplete = false;
      function candidates(result: Result<Page<Song>>) {
        if (!result.ok) {
          errors.push(result.error);
          return [];
        }
        result.warnings.forEach(warning => warnings.add(warning));
        if (result.data.completeness !== 'complete' || result.data.nextCursor) incomplete = true;
        return result.data.items.filter(song => !seed?.ref || refKey(song.ref) !== refKey(seed.ref));
      }
      function finish(rows: Song[], strategy: 'related' | 'search' | 'featured') {
        const items = unique(rows, limit);
        const status = discoveryStatus(items.length, true, errors);
        const completeness = status === 'partial' ? 'unknown' : incomplete || rows.length > limit ? 'partial' : 'complete';
        return ok<DiscoveryResult<Song>>({ items, strategies: [strategy], errors, status, completeness, nextCursor: null }, [...warnings]);
      }
      const search = (query: string) => withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal =>
        gateway.search({ kind: 'song', query, limit }, { signal: scopedSignal }));

      if (seed?.ref) {
        const related = await withDeadline(requestSignal, STRATEGY_TIMEOUT_MS, scopedSignal =>
          gateway.recommend(seed.ref!, { signal: scopedSignal }));
        const rows = candidates(related);
        if (rows.length) return finish(rows, 'related');
      }
      const relatedErrors = errors.length;
      const tagQueries = featured ? [...new Set([...(tags ?? []), ...(seed?.tags ?? [])]
        .map(tag => tag.trim().slice(0, 40).trim()).filter(Boolean))].slice(0, 2) : [];
      if (featured && !seed && !tagQueries.length) {
        const rows = candidates(await featured({ signal: requestSignal }));
        if (rows.length) return finish(rows, 'featured');
      }
      const seedQueries = new Set([...tagQueries, seed?.artist, seed?.title].flatMap(value => {
        const query = value?.trim().slice(0, 160).trim();
        return query ? [query] : [];
      }));
      for (const query of seedQueries) {
        if (requestSignal.aborted) break;
        const rows = candidates(await search(query));
        if (rows.length) return finish(rows, 'search');
      }
      const selected = getLanguages(languages);
      const queries = selected.length ? selected.map(language => `${language} top music`) : ['top music'];
      const groups: Song[][] = [];
      for (let index = 0; index < queries.length && !requestSignal.aborted; index += 2) {
        const pages = await Promise.all(queries.slice(index, index + 2).map(search));
        groups.push(...pages.map(candidates));
      }
      const rows = interleave(groups);
      if (rows.length || errors.length === relatedErrors) return finish(rows, 'search');
      return { ok: false, error: preferredError(errors) };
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
