import { create } from 'zustand';
import { appMusic } from '@/services/music/appCollections';
import type { ListView } from '@/services/music/appLists';
import type { Result } from '@/services/music/domain';

interface ListState {
  currentList: ListView | null;
  isLoading: boolean;
  error: string | null;

  loadAlbum: (id: string) => Promise<void>;
  loadArtist: (id: string) => Promise<void>;
  loadPlaylist: (id: string, all?: boolean) => Promise<void>;
  loadChannel: (id: string) => Promise<void>;
  loadGallery: (ids: string[]) => Promise<void>;
  clearList: () => void;
}

export const useListStore = create<ListState>((set) => {
  let activeRequest: AbortController | undefined;

  async function load(
    kind: ListView['type'] | 'gallery',
    retrieve: (signal: AbortSignal) => Promise<Result<ListView>>,
  ) {
    const previous = activeRequest;
    const request = new AbortController();
    activeRequest = request;
    previous?.abort();
    if (activeRequest !== request) return;
    set({ isLoading: true, error: null });
    if (activeRequest !== request) return;

    const failure = `Failed to load ${kind}`;
    try {
      const result = await retrieve(request.signal);
      if (activeRequest !== request) return;
      if (result.ok) {
        set({ currentList: result.data, isLoading: false });
      } else {
        set({ error: result.error.message, isLoading: false });
      }
    } catch (err) {
      if (activeRequest !== request) return;
      set({ error: err instanceof Error ? err.message : failure, isLoading: false });
    } finally {
      if (activeRequest === request) activeRequest = undefined;
    }
  }

  return {
    currentList: null,
    isLoading: false,
    error: null,

    loadAlbum: (id) => load('album', signal => appMusic.lists.album(id, signal)),
    loadArtist: (id) => load('artist', signal => appMusic.lists.artist(id, signal)),
    loadPlaylist: (id, all) => load('playlist', signal => appMusic.lists.playlist(id, all ?? false, signal)),
    loadChannel: (id) => load('channel', signal => appMusic.lists.channel(id, signal)),
    loadGallery: (ids) => load('gallery', signal => appMusic.lists.gallery(ids, signal)),

    clearList: () => {
      const previous = activeRequest;
      activeRequest = undefined;
      set({ currentList: null, error: null, isLoading: false });
      previous?.abort();
    },
  };
});
