import { validateLibrarySnapshot } from './libraryValidation';
import { fail, isProvider, ok, refKey, validId, type Kind, type Page, type Result, type Ref, type Song } from './domain';

export interface LocalCollection {
  id: string;
  name: string;
  entries: { occurrenceId: string; song: Song }[];
}

type SavedKind = Exclude<Kind, 'song'>;
export type SavedRef = { [K in SavedKind]: Ref<K> }[SavedKind];

export interface RecordingLink {
  original: Ref<'song'>;
  alternate: Song;
  verifiedAtMs: number;
}

export interface LibrarySnapshot {
  recordingLinks?: RecordingLink[];
  liked: Ref<'song'>[];
  saved?: SavedRef[];
  history: { ref: Ref<'song'>; playedAtMs: number }[];
  collections: LocalCollection[];
}

export interface LibraryRepository {
  read(): Promise<LibrarySnapshot>;
  /** Apply a synchronous update against the latest snapshot, honoring cancellation until commit. */
  update(change: (snapshot: LibrarySnapshot) => LibrarySnapshot, signal?: AbortSignal): Promise<void>;
}

export const emptyLibrary = (): LibrarySnapshot => ({ liked: [], saved: [], history: [], collections: [] });

export interface LibraryFilter {
  likedOnly?: boolean;
  collectionId?: string;
  history?: 'played' | 'unplayed';
  artists?: readonly Ref<'artist'>[];
  language?: string;
}

function validSavedKind(kind: unknown): kind is SavedRef['kind'] {
  return kind === 'album' || kind === 'artist' || kind === 'playlist';
}

function validSongRef(ref: Ref<'song'>) {
  return isProvider(ref.provider) && ref.kind === 'song' && validId(ref.provider, ref.kind, ref.id);
}

export function createMusicLibrary(source: LibraryRepository) {
  const repository: LibraryRepository = {
    read: async () => validateLibrarySnapshot(await source.read()),
    update: (change, signal) => source.update(
      snapshot => validateLibrarySnapshot(change(validateLibrarySnapshot(snapshot))),
      signal,
    ),
  };
  async function access<T>(operation: () => Promise<T>): Promise<Result<T>> {
    try {
      return ok(await operation());
    } catch {
      return fail('storage', 'Music library storage operation failed');
    }
  }

  function filterCandidates(
    snapshot: LibrarySnapshot,
    candidates: readonly Song[],
    filter: LibraryFilter,
  ) {
    const liked = new Set(snapshot.liked.map(refKey));
    const played = new Set(snapshot.history.map(entry => refKey(entry.ref)));
    const collection = snapshot.collections.find(item => item.id === filter.collectionId);
    const membership = new Set(collection?.entries.map(entry => refKey(entry.song.ref)));
    const artists = new Set(filter.artists?.map(refKey));
    const language = filter.language?.trim().toLowerCase();
    return candidates.filter(song => {
      const key = refKey(song.ref);
      return (!filter.likedOnly || liked.has(key)) &&
        (filter.collectionId === undefined || membership.has(key)) &&
        (!filter.history || played.has(key) === (filter.history === 'played')) &&
        (!artists.size || song.artists.some(credit => credit.ref && artists.has(refKey(credit.ref)))) &&
        (!language || song.language?.toLowerCase() === language);
    });
  }

  return {
    read: () => access(async () => {
      const snapshot = await repository.read();
      return { ...snapshot, saved: snapshot.saved ?? [] };
    }),

    async getRecordingLink(original: Ref<'song'>, target: Song['ref']['provider'], now: number) {
      if (!validSongRef(original) || !isProvider(target) || original.provider === target ||
          !Number.isSafeInteger(now) || now < 0) return fail<RecordingLink | null>('invalid-input', 'Invalid recording link lookup');
      return access(async () => {
        const { recordingLinks = [] } = await repository.read();
        const maxAgeMs = 30 * 24 * 60 * 60 * 1_000;
        return recordingLinks.find(link => refKey(link.original) === refKey(original) &&
          link.alternate.ref.provider === target && now >= link.verifiedAtMs && now - link.verifiedAtMs <= maxAgeMs) ?? null;
      });
    },

    async recordLink(link: RecordingLink) {
      if (!link?.original || !link.alternate?.ref || !validSongRef(link.original) ||
          !validSongRef(link.alternate.ref) || link.original.provider === link.alternate.ref.provider ||
          !Number.isSafeInteger(link.verifiedAtMs) || link.verifiedAtMs < 0) {
        return fail('invalid-input', 'Invalid recording link');
      }
      return access(() => repository.update(snapshot => {
        const matches = (existing: RecordingLink) => refKey(existing.original) === refKey(link.original) &&
          existing.alternate.ref.provider === link.alternate.ref.provider;
        const recordingLinks = snapshot.recordingLinks ?? [];
        if (recordingLinks.some(existing => matches(existing) && existing.verifiedAtMs > link.verifiedAtMs)) return snapshot;
        return { ...snapshot, recordingLinks: [...recordingLinks.filter(existing => !matches(existing)), link].slice(-2_000) };
      }));
    },

    async removeRecordingLink(expected: RecordingLink) {
      return access(() => repository.update(snapshot => ({
        ...snapshot,
        recordingLinks: (snapshot.recordingLinks ?? []).filter(link =>
          refKey(link.original) !== refKey(expected.original) ||
          refKey(link.alternate.ref) !== refKey(expected.alternate.ref) ||
          link.verifiedAtMs !== expected.verifiedAtMs),
      })));
    },

    async setSaved(ref: SavedRef, saved: boolean) {
      if (typeof saved !== 'boolean' || !ref || !isProvider(ref.provider) || !validSavedKind(ref.kind) ||
          !validId(ref.provider, ref.kind, ref.id)) {
        return fail('invalid-input', 'Invalid saved music reference');
      }
      return access(() => repository.update(snapshot => {
        const current = snapshot.saved ?? [];
        const key = refKey(ref);
        if (saved && current.some(item => refKey(item) === key)) return snapshot;
        return { ...snapshot, saved: saved ? [...current, ref] : current.filter(item => refKey(item) !== key) };
      }));
    },

    async setLiked(ref: Ref<'song'>, liked: boolean) {
      if (!validSongRef(ref)) return fail('invalid-input', 'Invalid liked song reference');
      return access(() => repository.update(snapshot => ({
        ...snapshot,
        liked: liked
          ? [...snapshot.liked.filter(item => refKey(item) !== refKey(ref)), ref]
          : snapshot.liked.filter(item => refKey(item) !== refKey(ref)),
      })));
    },

    async recordPlay(ref: Ref<'song'>, playedAtMs: number) {
      if (!validSongRef(ref) || !Number.isSafeInteger(playedAtMs) || playedAtMs < 0) {
        return fail('invalid-input', 'Invalid listening history entry');
      }
      return access(() => repository.update(snapshot => ({
        ...snapshot,
        history: [...snapshot.history, { ref, playedAtMs }].slice(-10_000),
      })));
    },

    async saveCollection(collection: LocalCollection) {
      try {
        validateLibrarySnapshot({ ...emptyLibrary(), collections: [collection] });
      } catch {
        return fail('invalid-input', 'Invalid music collection');
      }
      return access(() => repository.update(snapshot => ({
        ...snapshot,
        collections: snapshot.collections.some(item => item.id === collection.id)
          ? snapshot.collections.map(item => item.id === collection.id ? collection : item)
          : [...snapshot.collections, collection],
      })));
    },

    async createPlaylist(id: string, name: string): Promise<Result<LocalCollection>> {
      if (typeof id !== 'string' || !id.trim() || typeof name !== 'string' || !name.trim()) {
        return fail('invalid-input', 'A user playlist needs an ID and name');
      }
      const collection: LocalCollection = { id, name: name.trim(), entries: [] };
      let result: Result<LocalCollection> = fail('storage', 'Music library update did not run');
      const write = await access(() => repository.update(snapshot => {
        if (snapshot.collections.some(item => item.id === id)) {
          result = fail('invalid-input', 'User playlist already exists');
          return snapshot;
        }
        result = ok(collection);
        return { ...snapshot, collections: [...snapshot.collections, collection] };
      }));
      return write.ok ? result : write;
    },

    async updatePlaylist<T>(
      id: string,
      edit: (playlist: LocalCollection) => Result<{ playlist: LocalCollection; value: T }>,
      signal?: AbortSignal,
    ): Promise<Result<T>> {
      if (typeof id !== 'string' || !id.trim()) return fail('invalid-input', 'Invalid user playlist ID');
      let result: Result<T> = fail('storage', 'Music library update did not run');
      const write = await access(() => repository.update(snapshot => {
        signal?.throwIfAborted();
        const index = snapshot.collections.findIndex(item => item.id === id);
        if (index < 0) {
          result = fail('not-found', 'User playlist was not found');
          return snapshot;
        }
        const edited = edit(snapshot.collections[index]);
        if (!edited.ok) {
          result = edited;
          return snapshot;
        }
        result = ok(edited.data.value, edited.warnings);
        if (edited.data.playlist === snapshot.collections[index]) return snapshot;
        const collections = snapshot.collections.slice();
        collections[index] = edited.data.playlist;
        return { ...snapshot, collections };
      }, signal));
      if (write.ok) return result;
      return signal?.aborted ? fail('cancelled', 'Playlist edit cancelled') : write;
    },

    removeCollection: (id: string) => access(() => repository.update(snapshot => ({
      ...snapshot,
      collections: snapshot.collections.filter(item => item.id !== id),
    }))),

    filter: (candidates: Page<Song>, filter: LibraryFilter) => access(async (): Promise<Page<Song>> => {
      const items = filterCandidates(await repository.read(), candidates.items, filter);
      const exhaustive = candidates.completeness === 'complete' && candidates.nextCursor === null;
      // A final page in an external traversal does not establish that the supplied candidates are exhaustive.
      return {
        items,
        nextCursor: candidates.nextCursor,
        pageCount: items.length,
        total: null,
        completeness: exhaustive ? 'unknown' : candidates.completeness,
      };
    }),

    /** Builds a deterministic, deduplicated mix in input order. */
    async mix(candidates: readonly Song[], filter: LibraryFilter = {}, limit = 25): Promise<Result<Song[]>> {
      if (!Number.isSafeInteger(limit) || limit < 1 || limit > 100) return fail('invalid-input', 'Invalid mix size');
      return access(async () => {
        const seen = new Set<string>();
        const songs = filterCandidates(await repository.read(), candidates, filter).filter(song => {
          const key = refKey(song.ref);
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        });
        return songs.slice(0, limit);
      });
    },
  };
}
