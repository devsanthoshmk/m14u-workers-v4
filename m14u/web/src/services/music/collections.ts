import { fail, isKind, ok, refKey, type Entities, type Kind, type MusicError, type Page, type Ref, type Result, type Song, type Warning } from './domain';
import { collectionArtwork, entityArtwork, type ArtworkDescriptor } from './artwork';
import { withDeadline } from './deadline';
import type { createMusicGateway } from './gateway';
import type { LocalCollection, SavedRef } from './library';
import type { PageRequest, RequestContext, SearchRequest } from './ports';

type Gateway = ReturnType<typeof createMusicGateway>;
export type EntityRef = { [K in Kind]: Ref<K> }[Kind];
export type TrackCollectionRef = Ref<'album'> | Ref<'playlist'> | Ref<'artist'>;
export type ImportSource = Ref<'song'> | Ref<'album'> | Ref<'playlist'>;
export interface PresentedEntity<K extends Kind = Kind> {
  entity: Entities[K];
  cover: ArtworkDescriptor;
}

export interface UserPlaylist extends LocalCollection {
  cover: ArtworkDescriptor;
}

export interface SavedLibraryEntry {
  ref: SavedRef;
  result: Result<PresentedEntity<SavedRef['kind']>>;
}

export type PlaylistImportResult =
  | { ok: true; data: { playlist: UserPlaylist; added: number; skipped: number }; warnings: Warning[] }
  | { ok: false; error: MusicError; progress?: { loadedCount: number; cursor: string | null } };

export type PlaylistEdit =
  | { kind: 'rename'; name: string }
  | { kind: 'remove'; occurrenceId: string }
  | { kind: 'move'; occurrenceId: string; beforeOccurrenceId: string | null };

const MAX_IMPORT_PAGES = 25;
const MAX_IMPORT_ROWS = 2500;
const IMPORT_FETCH_TIMEOUT_MS = 45_000;

function present<K extends Kind>(entity: Entities[K]): PresentedEntity<K> {
  return { entity, cover: entityArtwork(entity) };
}

function presentPlaylist(playlist: LocalCollection): UserPlaylist {
  return { ...playlist, cover: collectionArtwork(playlist.entries.slice(0, 4).map(entry => entry.song), 'empty') };
}

export function createMusicCollections(gateway: Gateway, newId: () => string) {
  async function details(ref: EntityRef, page: PageRequest = {}, context?: RequestContext): Promise<Result<PresentedEntity>> {
    // Collection covers describe the start of a collection. Later pages are read through tracks().
    if (page.cursor !== undefined) return fail('invalid-input', 'Use tracks to load continuation pages');
    if (!ref || !isKind(ref.kind)) return fail('invalid-input', 'Invalid music entity reference');
    if (ref.kind !== 'playlist' && page.limit !== undefined) return fail('invalid-input', 'This detail does not support a page limit');
    const options = { ...context, locale: context?.locale ?? page.locale };
    const result = await (ref.kind === 'playlist' ? gateway.getPlaylist(ref, page, options)
      : ref.kind === 'album' ? gateway.getAlbum(ref, options)
        : ref.kind === 'artist' ? gateway.getArtist(ref, options)
          : gateway.getSong(ref, options));
    return result.ok ? ok({ entity: result.data, cover: entityArtwork(result.data, result.warnings, true) }, result.warnings) : result;
  }

  async function tracks(ref: TrackCollectionRef, page: PageRequest = {}, context?: RequestContext): Promise<Result<Page<Song>>> {
    if (ref?.kind === 'artist') return gateway.getArtistSongs(ref, page, context);
    if (ref?.kind !== 'album' && ref?.kind !== 'playlist') return fail('invalid-input', 'Invalid track collection reference');
    if (ref.kind === 'album' && (page.cursor !== undefined || page.limit !== undefined)) {
      return fail('invalid-input', 'Album track endpoints do not accept page parameters');
    }
    const result = ref.kind === 'playlist'
      ? await gateway.getPlaylist(ref, page, context)
      : await gateway.getAlbum(ref, { ...context, locale: context?.locale ?? page.locale });
    if (!result.ok) return result;
    return result.data.tracks ? ok(result.data.tracks, result.warnings)
      : fail('invalid-response', 'Provider did not return collection tracks');
  }

  async function hydrateSaved(refs: readonly SavedRef[], context?: Pick<RequestContext, 'signal'>): Promise<SavedLibraryEntry[]> {
    const batch = refs.slice(0, 12);
    const entries: SavedLibraryEntry[] = [];
    let next = 0;
    await Promise.all(Array.from({ length: Math.min(3, batch.length) }, async () => {
      while (next < batch.length) {
        const index = next++;
        const ref = batch[index];
        const page = ref.kind === 'playlist' && ref.provider === 'jiosaavn' ? { limit: 4 } : {};
        const result = context?.signal?.aborted
          ? fail<PresentedEntity>('cancelled', 'Saved music lookup cancelled')
          : await details(ref, page, context);
        entries[index] = {
          ref,
          result: result.ok
            ? result.data.entity.kind === 'song'
              ? fail('invalid-response', 'Provider returned a song for a saved collection')
              : ok({ ...result.data, entity: result.data.entity }, result.warnings)
            : result,
        };
      }
    }));
    return entries;
  }

  async function importInto(destinationId: string, source: ImportSource, context?: RequestContext): Promise<PlaylistImportResult> {
    if (typeof destinationId !== 'string' || !destinationId.trim() ||
        !source || (source.kind !== 'song' && source.kind !== 'album' && source.kind !== 'playlist')) {
      return fail('invalid-input', 'Invalid playlist import');
    }

    let cursor: string | undefined;
    let loadedCount = 0;
    const loaded = await withDeadline(context?.signal, IMPORT_FETCH_TIMEOUT_MS, async signal => {
      const request = { ...context, signal };
      if (source.kind === 'song') {
        const result = await gateway.getSong(source, request);
        return result.ok ? ok([result.data], result.warnings) : result;
      }

      const songs: Song[] = [];
      const seenCursors = new Set<string>();
      const warnings = new Set<Warning>();
      let exactTotal: number | undefined;
      for (let index = 0; index < MAX_IMPORT_PAGES; index++) {
        const result = await tracks(source, { cursor }, request);
        signal.throwIfAborted();
        if (!result.ok) return result;
        const page = result.data;
        if (result.warnings.includes('rows-omitted') || result.warnings.includes('pagination-stalled')) {
          return fail<Song[]>('invalid-response', 'Provider omitted tracks or stalled during import');
        }
        if (page.total?.accuracy === 'exact') {
          if (exactTotal !== undefined && exactTotal !== page.total.value) {
            return fail<Song[]>('invalid-response', 'Provider collection count changed during import');
          }
          exactTotal = page.total.value;
        }
        if (songs.length + page.items.length > MAX_IMPORT_ROWS ||
            (exactTotal !== undefined && exactTotal > MAX_IMPORT_ROWS)) break;
        for (const warning of result.warnings) warnings.add(warning);
        songs.push(...page.items);
        loadedCount = songs.length;
        if (!page.nextCursor) {
          if (page.completeness !== 'complete' ||
              (exactTotal !== undefined && exactTotal !== songs.length)) {
            return fail<Song[]>('invalid-response', 'Provider did not confirm a complete collection');
          }
          return ok(songs, [...warnings]);
        }
        cursor = page.nextCursor;
        if (seenCursors.has(cursor)) return fail<Song[]>('invalid-response', 'Provider repeated a continuation cursor');
        seenCursors.add(cursor);
      }
      return fail<Song[]>('unsupported', 'Collection exceeds the playlist import limit');
    });
    if (!loaded.ok) return { ...loaded, progress: { loadedCount, cursor: cursor ?? null } };

    return gateway.library.updatePlaylist(destinationId, playlist => {
      const known = new Set(playlist.entries.map(entry => refKey(entry.song.ref)));
      const additions: LocalCollection['entries'] = [];
      for (const song of loaded.data) {
        const key = refKey(song.ref);
        if (known.has(key)) continue;
        known.add(key);
        additions.push({ occurrenceId: newId(), song });
      }
      const updated = additions.length ? { ...playlist, entries: [...playlist.entries, ...additions] } : playlist;
      return ok({
        playlist: updated,
        value: { playlist: presentPlaylist(updated), added: additions.length, skipped: loaded.data.length - additions.length },
      }, loaded.warnings);
    }, context?.signal);
  }

  return {
    details,
    tracks,
    hydrateSaved,
    setSaved: gateway.library.setSaved,
    async readSavedLibrary() {
      const result = await gateway.library.read();
      return result.ok ? ok({
        saved: result.data.saved,
        playlists: result.data.collections.map(presentPlaylist),
      }) : result;
    },
    mix: gateway.library.mix,
    async search<K extends Kind>(input: SearchRequest<K>, context?: RequestContext): Promise<Result<Page<PresentedEntity<K>>>> {
      if (typeof input?.query !== 'string') return fail('invalid-input', 'Invalid music search');
      const result = await gateway.search(input, context);
      return result.ok ? ok({ ...result.data, items: result.data.items.map(entity => present<K>(entity)) }, result.warnings) : result;
    },
    async userPlaylists() {
      const result = await gateway.library.read();
      return result.ok ? ok(result.data.collections.map(presentPlaylist)) : result;
    },
    async createPlaylist(name: string) {
      const result = await gateway.library.createPlaylist(newId(), name);
      return result.ok ? ok(presentPlaylist(result.data)) : result;
    },
    importInto,
    editPlaylist(id: string, edit: PlaylistEdit): Promise<Result<UserPlaylist>> {
      return gateway.library.updatePlaylist(id, playlist => {
        let updated: LocalCollection;
        if (edit?.kind === 'rename') {
          if (typeof edit.name !== 'string' || !edit.name.trim()) return fail('invalid-input', 'Playlist name is required');
          updated = { ...playlist, name: edit.name.trim() };
        } else if (edit?.kind === 'remove' || edit?.kind === 'move') {
          const entry = playlist.entries.find(item => item.occurrenceId === edit.occurrenceId);
          if (!entry) return fail('not-found', 'Playlist occurrence was not found');
          const entries = playlist.entries.filter(item => item.occurrenceId !== edit.occurrenceId);
          if (edit.kind === 'move') {
            if (edit.beforeOccurrenceId === entry.occurrenceId) return ok({ playlist, value: presentPlaylist(playlist) });
            const index = edit.beforeOccurrenceId === null ? entries.length
              : entries.findIndex(item => item.occurrenceId === edit.beforeOccurrenceId);
            if (index < 0) return fail('not-found', 'Destination occurrence was not found');
            entries.splice(index, 0, entry);
          }
          updated = { ...playlist, entries };
        } else {
          return fail('invalid-input', 'Invalid playlist edit');
        }
        return ok({ playlist: updated, value: presentPlaylist(updated) });
      });
    },
  };
}
