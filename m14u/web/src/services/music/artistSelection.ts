import { fail, isProvider, ok, refKey, validId, type MusicError, type Page, type Ref, type Result, type Song } from './domain';
import type { PageRequest, RequestContext } from './ports';

export type ArtistSongsLoader = (ref: Ref<'artist'>, page: PageRequest, context?: RequestContext) => Promise<Result<Page<Song>>>;
export interface ArtistSelectionPage extends Page<Song> {
  failures: { ref: Ref<'artist'>; error: MusicError }[];
}
interface Position { done: boolean; cursor?: string }
interface SelectionCursor { v: 1; key: string; positions: Position[]; uncertain: boolean }
const MAX_CURSOR = 100_000;

/** Fetches one page per selected artist, at most three requests concurrently. */
export function createArtistSelection(load: ArtistSongsLoader) {
  return async function selectedArtists(
    artists: readonly Ref<'artist'>[],
    page: Pick<PageRequest, 'cursor'> = {},
    context?: RequestContext,
  ): Promise<Result<ArtistSelectionPage>> {
    if (!artists.length || artists.length > 12 || artists.some(ref =>
      !isProvider(ref.provider) || ref.kind !== 'artist' || !validId(ref.provider, 'artist', ref.id) ||
      (context?.provider !== undefined && context.provider !== ref.provider))) {
      return fail('invalid-input', 'Select between one and twelve valid artists');
    }
    const key = JSON.stringify([artists.map(refKey), context?.locale?.language, context?.locale?.region]);
    if (new Set(artists.map(refKey)).size !== artists.length) return fail('invalid-input', 'Duplicate selected artist');
    let state: SelectionCursor = { v: 1, key, positions: artists.map(() => ({ done: false })), uncertain: false };
    if (page.cursor !== undefined) {
      try {
        if (page.cursor.length > MAX_CURSOR) throw new Error('Cursor too long');
        const value = JSON.parse(page.cursor) as SelectionCursor;
        if (value.v !== 1 || value.key !== key || typeof value.uncertain !== 'boolean' ||
          !Array.isArray(value.positions) || value.positions.length !== artists.length ||
          value.positions.some(position => !position || typeof position.done !== 'boolean' ||
            (position.cursor !== undefined && (typeof position.cursor !== 'string' || !position.cursor || position.cursor.length > 20_000)))) {
          throw new Error('Cursor mismatch');
        }
        state = value;
      } catch {
        return fail('invalid-input', 'Cursor does not match selected artists');
      }
    }
    if (context?.signal?.aborted) return fail('cancelled', 'Artist selection cancelled');
    const batches: Song[][] = artists.map(() => []);
    const failures: ArtistSelectionPage['failures'] = [];
    const warnings = new Set<'origin-fallback' | 'rows-omitted' | 'pagination-stalled'>();
    let index = 0;
    await Promise.all(Array.from({ length: Math.min(3, artists.length) }, async () => {
      while (index < artists.length && !context?.signal?.aborted) {
        const current = index++;
        const position = state.positions[current];
        if (position.done) continue;
        let result: Result<Page<Song>>;
        try {
          result = await load(artists[current], { cursor: position.cursor }, context);
        } catch {
          result = fail('unavailable', 'Artist songs request failed');
        }
        if (!result.ok) {
          failures.push({ ref: artists[current], error: result.error });
          continue; // Keep this source's position so a retry never skips its page.
        }
        for (const warning of result.warnings) warnings.add(warning);
        batches[current] = result.data.items;
        const next = result.data.nextCursor;
        const stalled = next !== null && next === position.cursor;
        if (stalled) warnings.add('pagination-stalled');
        state.positions[current] = next && !stalled ? { done: false, cursor: next } : { done: true };
        if (stalled || (next === null && result.data.completeness !== 'complete')) state.uncertain = true;
      }
    }));
    if (context?.signal?.aborted) return fail('cancelled', 'Artist selection cancelled');
    const seen = new Set<string>();
    const items: Song[] = [];
    // Interleave rather than let the first artist dominate the merged page.
    for (let row = 0; row < Math.max(...batches.map(batch => batch.length)); row++) {
      for (const batch of batches) {
        const song = batch[row];
        if (song && !seen.has(refKey(song.ref))) {
          seen.add(refKey(song.ref));
          items.push(song);
        }
      }
    }
    const pending = state.positions.some(position => !position.done);
    const nextCursor = pending ? JSON.stringify(state) : null;
    if (nextCursor && nextCursor.length > MAX_CURSOR) return fail('invalid-response', 'Selected artist cursor exceeds supported size');
    return ok({ items, nextCursor, pageCount: items.length, total: null,
      completeness: pending ? 'partial' : state.uncertain ? 'unknown' : 'complete', failures }, [...warnings]);
  };
}
