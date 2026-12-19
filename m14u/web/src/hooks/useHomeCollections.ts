import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { anyAbortSignal } from '@/lib/modules/resolver/abortSignal';
import { resolveCatalogSearchRoute } from '@/services/catalog/policy';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import { useCatalogStore } from '@/stores/catalogStore';
import { usePlayerStore } from '@/stores/playerStore';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import { appUserPlaylists, getAppMusicCollections } from '@/services/music/appCollections';
import { refKey, type ImportSource, type MusicError, type PresentedEntity, type Ref, type RequestContext, type Result } from '@/services/music';
import { fail } from '@/services/music/domain';
import {
  browseSectionKeys, getHomeDetailCollections, homeSectionLoaders, homeSongRef, hydrateHomeCover, isBrowseSection,
  loadHomeBrowseSections, loadHomeSelection, localHomeDetail, playHomeTracks,
  type HomeDetail, type HomeItems, type HomeSectionKey, type HomeTarget,
} from '@/services/music/homeCollections';

type SectionStatus = 'loading' | 'ready' | 'empty' | 'error' | 'unsupported';
type Sections = { [K in HomeSectionKey]: { status: SectionStatus; items: HomeItems[K][]; error: MusicError | null } };
type Selection = Omit<HomeDetail, 'cover' | 'trackError'> & {
  target: HomeTarget;
  cover: HomeDetail['cover'] | null;
  status: SectionStatus;
  error: MusicError | null;
  loadingMore: boolean;
  rowsOmitted: boolean;
  parent: Selection | null;
};
type CollectionCard = PresentedEntity<'album'> | PresentedEntity<'playlist'>;

const emptySection = { status: 'loading', items: [], error: null } as const;
const initialSections = (): Sections => ({
  songs: { ...emptySection, items: [] }, artists: { ...emptySection, items: [] },
  albums: { ...emptySection, items: [] }, providerPlaylists: { ...emptySection, items: [] },
  userPlaylists: { ...emptySection, items: [] }, mixes: { ...emptySection, items: [] },
  charts: { ...emptySection, items: [] }, moods: { ...emptySection, items: [] }, genres: { ...emptySection, items: [] },
});
const sectionKeys: HomeSectionKey[] = ['songs', 'artists', 'albums', 'providerPlaylists', 'userPlaylists', 'mixes'];

function sectionResult<T>(previous: { items: T[] }, result: Result<T[]>) {
  if (!result.ok) return {
    items: previous.items, status: result.error.code === 'unsupported' ? 'unsupported' as const : 'error' as const,
    error: result.error,
  };
  return { items: result.data, status: result.data.length ? 'ready' as const : 'empty' as const, error: null };
}

function resolvedSelection(target: HomeTarget, detail: HomeDetail, parent: Selection | null = null): Selection {
  return {
    name: detail.name, cover: detail.cover, tracks: detail.tracks, occurrences: detail.occurrences,
    albums: detail.albums, gallery: detail.gallery,
    nextCursor: detail.nextCursor, completeness: detail.completeness, error: detail.trackError,
    target, status: 'ready', loadingMore: false, rowsOmitted: detail.rowsOmitted, parent,
  };
}

function unexpected(): MusicError {
  return { code: 'unavailable', message: 'Home data could not be loaded' };
}

export function useHomeCollections({ active = true, loadSongs = true, loadSections = true } = {}) {
  // Subscribe to the policy inputs and evaluate the shared route resolver on every relevant change.
  useCatalogStore(state => state.provider);
  useSaavnFallbackStore(state => state.enabled && state.mode === 'jiosaavn-fallback');
  const route = resolveCatalogSearchRoute().kind;
  const languages = useListeningPreferences(state => state.languages);
  const [sections, setSections] = useState<Sections>(initialSections);
  const scope = JSON.stringify([route, languages, loadSongs, loadSections]);
  const committedScope = useRef<string | null>(null);
  const settled = useRef(new Set<HomeSectionKey>());
  const playlistsAtLoad = useRef(-1);
  const historyAtLoad = useRef<ReturnType<typeof usePlayerStore.getState>['listeningHistory'] | null>(null);
  const loadedCovers = useRef(new Map<string, HomeDetail['cover']>());
  const pendingCovers = useRef(new Map<string, CollectionCard>());
  const [selection, setSelection] = useState<Selection | null>(null);
  const activeSelection = useRef<AbortController | null>(null);
  const continuation = useRef<AbortController | null>(null);
  const requests = useRef(new Map<HomeSectionKey, AbortController>());
  const covers = useRef({ controller: new AbortController(), seen: new Set<string>(), queue: [] as CollectionCard[], running: 0 });
  const mounted = useRef(false);

  const closeSelection = useCallback(() => {
    activeSelection.current?.abort();
    continuation.current?.abort();
    activeSelection.current = null;
    continuation.current = null;
    setSelection(null);
  }, []);

  const retry = useCallback(async <K extends HomeSectionKey>(key: K) => {
    if (!mounted.current || committedScope.current !== scope || (key === 'songs' && !loadSongs) ||
        (!loadSections && key !== 'userPlaylists')) return;
    if (key === 'userPlaylists') playlistsAtLoad.current = appUserPlaylists.revision();
    const requestKey = isBrowseSection(key) ? 'providerPlaylists' : key;
    requests.current.get(requestKey)?.abort();
    const controller = new AbortController();
    requests.current.set(requestKey, controller);
    const current = () => !controller.signal.aborted && requests.current.get(requestKey) === controller;
    const withCover = <T extends { entity: { ref: Ref }; cover: HomeDetail['cover'] }>(item: T): T => {
      const cover = loadedCovers.current.get(refKey(item.entity.ref));
      return cover ? { ...item, cover } : item;
    };
    if (isBrowseSection(key)) {
      setSections(previous => {
        const next = { ...previous };
        for (const lane of browseSectionKeys) Object.assign(next, { [lane]: { ...previous[lane], status: 'loading', error: null } });
        return next;
      });
      try {
        const result = await loadHomeBrowseSections(languages, controller.signal, true, undefined, (lane, rows) => {
          if (!current()) return;
          setSections(previous => ({
            ...previous,
            [lane]: sectionResult(previous[lane], rows.ok ? { ...rows, data: rows.data.map(withCover) } : rows),
          }));
        });
        if (!current()) return;
        const groups = <T extends { items: PresentedEntity[] }>(rows: Result<T[]>): Result<T[]> =>
          rows.ok ? { ...rows, data: rows.data.map(group => ({ ...group, items: group.items.map(withCover) })) } : rows;
        setSections(previous => ({
          ...previous,
          moods: sectionResult(previous.moods, groups(result.moods)),
          genres: sectionResult(previous.genres, groups(result.genres)),
        }));
      } catch {
        if (!current()) return;
        setSections(previous => {
          const next = { ...previous };
          for (const lane of browseSectionKeys) Object.assign(next, { [lane]: { ...previous[lane], status: 'error', error: unexpected() } });
          return next;
        });
      }
    } else {
      setSections(previous => ({ ...previous, [key]: { ...previous[key], status: 'loading', error: null } }));
      let result: Result<HomeItems[K][]>;
      try {
        result = await homeSectionLoaders[key](languages, controller.signal);
      } catch {
        result = { ok: false, error: unexpected() };
      }
      if (!current()) return;
      const settledResult = result;
      setSections(previous => ({ ...previous, [key]: sectionResult(previous[key], settledResult) }));
    }
    if (!current()) return;
    requests.current.delete(requestKey);
    settled.current.add(requestKey);
  }, [languages, loadSongs, loadSections, scope, setSections]);

  const hydrateCover = useCallback((item: CollectionCard) => {
    const work = covers.current;
    const key = refKey(item.entity.ref);
    if (!loadSections || !mounted.current || work.controller.signal.aborted ||
        loadedCovers.current.has(key) || work.seen.has(key) ||
        item.cover.kind !== 'collage' || !item.cover.slots.some(slot => slot.state === 'pending')) return;
    work.seen.add(key);
    pendingCovers.current.set(key, item);
    work.queue.push(item);
    function drain() {
      if (work.controller.signal.aborted || work.running >= 2) return;
      const next = work.queue.shift();
      if (!next) return;
      work.running++;
      const ref = next.entity.ref;
      void hydrateHomeCover(ref, work.controller.signal).then(result => {
        if (work.controller.signal.aborted) return;
        pendingCovers.current.delete(refKey(ref));
        if (!result.ok) {
          work.seen.delete(refKey(ref));
          return;
        }
        loadedCovers.current.set(refKey(ref), result.data);
        const update = <K extends 'song' | 'album' | 'playlist'>(row: PresentedEntity<K>): PresentedEntity<K> =>
          refKey(row.entity.ref) === refKey(ref) ? { ...row, cover: result.data } : row;
        setSections(previous => ({
          ...previous,
          ...(ref.kind === 'album'
            ? { albums: { ...previous.albums, items: previous.albums.items.map(update) } }
            : {
              providerPlaylists: { ...previous.providerPlaylists, items: previous.providerPlaylists.items.map(update) },
              charts: { ...previous.charts, items: previous.charts.items.map(update) },
            }),
          moods: { ...previous.moods, items: previous.moods.items.map(group => ({ ...group, items: group.items.map(update) })) },
          genres: { ...previous.genres, items: previous.genres.items.map(group => ({ ...group, items: group.items.map(update) })) },
        }));
      }).catch(() => {
        if (!work.controller.signal.aborted) pendingCovers.current.delete(refKey(ref));
        work.seen.delete(refKey(ref));
      }).finally(() => {
        work.running--;
        drain();
      });
    }
    drain();
  }, [loadSections, setSections]);

  useEffect(() => {
    if (!active) return;
    mounted.current = true;
    const laneRequests = requests.current;
    const refreshMix = (history: ReturnType<typeof usePlayerStore.getState>['listeningHistory']) => {
      if (historyAtLoad.current === history) return false;
      historyAtLoad.current = history;
      settled.current.delete('mixes');
      return true;
    };
    const unsubscribe = loadSections ? usePlayerStore.subscribe((state, previous) => {
      if (state.listeningHistory !== previous.listeningHistory && refreshMix(state.listeningHistory)) void retry('mixes');
    }) : undefined;
    const unsubscribePlaylists = appUserPlaylists.subscribe(() => {
      settled.current.delete('userPlaylists');
      void retry('userPlaylists');
    });
    const coverRequests = { controller: new AbortController(), seen: new Set<string>(), queue: [] as CollectionCard[], running: 0 };
    covers.current = coverRequests;
    const previousSelection = activeSelection.current;
    queueMicrotask(() => {
      if (coverRequests.controller.signal.aborted) return;
      if (committedScope.current !== scope) {
        committedScope.current = scope;
        settled.current.clear();
        loadedCovers.current.clear();
        pendingCovers.current.clear();
        const fresh = initialSections();
        if (!loadSongs) fresh.songs = { status: 'empty', items: [], error: null };
        setSections(fresh);
      }
      // A shell effect can open a new collection before initialization finishes.
      if (activeSelection.current === previousSelection) closeSelection();
      for (const item of pendingCovers.current.values()) hydrateCover(item);
      if (loadSections) refreshMix(usePlayerStore.getState().listeningHistory);
      if (playlistsAtLoad.current !== appUserPlaylists.revision()) settled.current.delete('userPlaylists');
      for (const key of loadSections ? sectionKeys : ['userPlaylists'] as const) {
        if (!settled.current.has(key)) void retry(key);
      }
    });
    return () => {
      mounted.current = false;
      unsubscribe?.();
      unsubscribePlaylists();
      for (const controller of laneRequests.values()) controller.abort();
      laneRequests.clear();
      coverRequests.controller.abort();
      activeSelection.current?.abort();
      continuation.current?.abort();
    };
  }, [active, loadSongs, loadSections, scope, retry, closeSelection, hydrateCover]);

  const select = useCallback(async (target: HomeTarget, parent?: Selection) => {
    if (!mounted.current) return;
    activeSelection.current?.abort();
    continuation.current?.abort();
    continuation.current = null;
    const controller = new AbortController();
    activeSelection.current = controller;
    setSelection(previous => ({
      target, status: 'loading', name: '', cover: null, tracks: [], albums: [], occurrences: [],
      nextCursor: null, completeness: 'unknown', error: null, loadingMore: false, rowsOmitted: false,
      parent: parent ? { ...parent, loadingMore: false } : previous?.target === target ? previous.parent : null,
    }));
    const result = await loadHomeSelection(target, controller.signal).catch(() => ({ ok: false as const, error: unexpected() }));
    if (controller.signal.aborted) return;
    setSelection(previous => {
      if (!previous || activeSelection.current !== controller || previous.status !== 'loading') return previous;
      return result.ok ? resolvedSelection(target, result.data, previous.parent)
        : { ...previous, status: result.error.code === 'unsupported' ? 'unsupported' : 'error', error: result.error };
    });
  }, []);

  const goBack = useCallback((parent: Selection) => {
    activeSelection.current?.abort();
    continuation.current?.abort();
    activeSelection.current = null;
    continuation.current = null;
    setSelection(parent);
  }, []);

  const loadMore = useCallback(async () => {
    if (selection?.target.kind !== 'provider' || !selection.nextCursor || continuation.current) return;
    const { ref } = selection.target;
    if (ref.kind !== 'artist' && ref.kind !== 'playlist') return;
    const controller = new AbortController();
    continuation.current = controller;
    setSelection({ ...selection, loadingMore: true, error: null });
    const result = await getHomeDetailCollections(selection.target).tracks(ref, { cursor: selection.nextCursor }, { signal: controller.signal })
      .catch(() => ({ ok: false as const, error: unexpected() }));
    if (controller.signal.aborted || continuation.current !== controller) return;
    continuation.current = null;
    setSelection(previous => {
      if (!previous || previous.target !== selection.target) return previous;
      if (!result.ok) return { ...previous, loadingMore: false, error: result.error };
      const rowsOmitted = previous.rowsOmitted || result.warnings.includes('rows-omitted');
      return {
        ...previous, tracks: [...previous.tracks, ...result.data.items], loadingMore: false, rowsOmitted,
        nextCursor: result.data.nextCursor, completeness: rowsOmitted ? 'unknown' : result.data.completeness,
      };
    });
  }, [selection, setSelection]);

  useEffect(() => {
    if (sections.userPlaylists.status !== 'ready') return;
    const playlists = sections.userPlaylists.items;
    setSelection(previous => {
      if (previous?.target.kind !== 'local' || !mounted.current) return previous;
      const id = previous.target.id;
      const playlist = playlists.find(item => item.id === id);
      return playlist ? resolvedSelection(previous.target, localHomeDetail(playlist)) : previous;
    });
  }, [sections.userPlaylists]);

  return useMemo(() => ({
    sections, retry, hydrateCover, select, closeSelection, loadMore, catalogKey: route, songRef: homeSongRef,
    selection: selection && {
      ...selection,
      openRelated: (ref: Ref<'album'> | Ref<'artist'> | Ref<'playlist'>) =>
        select({
          kind: 'provider', ref,
          fromGallery: selection.target.kind === 'artistGallery' ||
            (selection.target.kind === 'provider' && selection.target.fromGallery) ? true : undefined,
        }, selection),
      goBack: selection.parent ? () => goBack(selection.parent!) : undefined,
    },
    play: (index = 0) => selection?.status === 'ready'
      ? playHomeTracks(selection.tracks, index) : Promise.resolve(fail<void>('invalid-input', 'Select a track to play')),
    playRow(index: number) {
      const song = selection?.tracks[index];
      return song ? playHomeTracks([song]) : Promise.resolve(fail<void>('invalid-input', 'Select a track to play'));
    },
    playItem: (item: PresentedEntity<'song'>) => playHomeTracks([item.entity]),
    createPlaylist: appUserPlaylists.create,
    editPlaylist: appUserPlaylists.edit,
    async importInto(id: string, source: ImportSource, context?: RequestContext) {
      const combined = anyAbortSignal([context?.signal, covers.current.controller.signal]);
      try {
        return await getAppMusicCollections().importInto(id, source, { ...context, signal: combined.signal });
      } finally {
        combined.cleanup();
      }
    },
  }), [sections, selection, retry, hydrateCover, select, closeSelection, loadMore, goBack, route]);
}
