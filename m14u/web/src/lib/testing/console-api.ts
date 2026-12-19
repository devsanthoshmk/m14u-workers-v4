import { Capacitor } from '@capacitor/core';
import { usePlayerStore } from '@/stores/playerStore';
import { isAudioQuality, type AudioQuality } from '@/lib/modules/playback/audioQuality';
import { useUIStore, HOME_FILTER_IDS, resolveTheme, type HomeFilterId, type SavedLibraryTarget, type ThemePreference } from '@/stores/uiStore';
import { getSuggestionsWithResults, searchWithResults, useSearchStore } from '@/lib/stores/search';
import { useListStore } from '@/lib/stores/list';
import type { TrackItem } from '@/types/music';
import { routerRef } from './router-ref';
import { errorMessage, logEntry, logger, onErrorEntry, type LogEntry } from './logger';
import { wait } from './wait';
import { assert } from './assert';
import { highlight, highlightButton, clearHighlights } from './highlight';
import { isNative } from '@/lib/utils/platform';
import { useAndroidAppUpdateStore } from '@/stores/androidAppUpdateStore';
import { useCatalogStore } from '@/stores/catalogStore';
import { useListeningPreferences } from '@/stores/listeningPreferences';
import { normalizeMusicLanguage } from '@/lib/utils/musicLanguage';
import { playCatalogSelection } from '@/services/catalogPlayback';
import { useSaavnFallbackStore } from '@/services/jiosaavn/saavnFallback';
import type { EntityRef, ImportSource, Kind, PageRequest, PlaylistEdit, Ref, RequestContext, SavedRef, SearchRequest, Song, TrackCollectionRef } from '@/services/music';
import { isKind, isProvider, validId, type ChannelRef } from '@/services/music/domain';

import type { HomeSectionKey, HomeTarget } from '@/services/music/homeCollections';

const appMusic = async () => (await import('@/services/music/appCollections')).getAppMusicCollections();
const appPlaylists = async () => (await import('@/services/music/appCollections')).appUserPlaylists;
const appSavedLibrary = async () => (await import('@/services/music/appCollections')).appSavedLibrary;
const homeMusic = () => import('@/services/music/homeCollections');

const player = () => usePlayerStore.getState();
const ui = () => useUIStore.getState();
const search = () => useSearchStore.getState();
const list = () => useListStore.getState();
const fallback = () => useSaavnFallbackStore.getState();

let _lastError: LogEntry | null = null;

onErrorEntry((entry) => {
  _lastError = entry;
});

function act<T>(name: string, fn: () => T, payload?: unknown): T {
  const start = Date.now();
  try {
    const result = fn();
    logEntry({ type: 'ACTION', name, payload, result: result ?? 'ok', duration: Date.now() - start });
    return result;
  } catch (e) {
    logEntry({ type: 'ERROR', name, payload, error: errorMessage(e), duration: Date.now() - start });
    throw e;
  }
}

async function actAsync<T>(name: string, fn: () => Promise<T>, payload?: unknown): Promise<T> {
  const start = Date.now();
  try {
    const result = await fn();
    if (result && typeof result === 'object' && 'ok' in result && result.ok === false && 'error' in result) {
      const failure = result.error as { message?: string };
      logEntry({ type: 'ERROR', name, payload, result, error: failure.message ?? 'Command failed', duration: Date.now() - start });
    } else {
      logEntry({ type: 'ACTION', name, payload, result: result ?? 'ok', duration: Date.now() - start });
    }
    return result;
  } catch (e) {
    logEntry({ type: 'ERROR', name, payload, error: errorMessage(e), duration: Date.now() - start });
    throw e;
  }
}

// Both tracks and list results pass through this display-only projection.
function simpleSong(s: Partial<Pick<TrackItem, 'id' | 'videoId' | 'title' | 'name' | 'author' | 'artist' | 'duration' | 'img'>> | null) {
  if (!s) return null;
  return {
    id: s.id || s.videoId,
    title: s.title || s.name,
    author: s.author || s.artist?.name,
    duration: s.duration,
    ...(s.img && { img: s.img }),
  };
}

function isQueueIndex(index: number, length: number) {
  return Number.isInteger(index) && index >= 0 && index < length;
}

function simpleQueue() {
  return player().queue.map((q, i) => ({
    index: i,
    queueId: q.queueId,
    title: q.song.title || q.song.name,
    author: q.song.author || q.song.artist?.name,
    id: q.song.id || q.song.videoId,
  }));
}

const api = {
  catalog(section?: 'open-audio' | 'jiosaavn') {
    return act('catalog', () => {
      if (isNative()) throw new Error('Catalog settings are only available on the website');
      if (section === undefined) return useCatalogStore.getState().provider;
      if (section !== 'open-audio' && section !== 'jiosaavn') throw new Error(`Unknown catalog: ${section}`);
      useCatalogStore.getState().choose(section);
      return useCatalogStore.getState().provider;
    }, section);
  },
  catalogSettings(open = true) {
    return act('catalogSettings', () => {
      const settings = useCatalogStore.getState();
      if (open) settings.openSettings();
      else settings.closeDialog();
    }, open);
  },
  musicLanguage(language?: string) {
    return act('musicLanguage', () => {
      const preferences = useListeningPreferences.getState();
      if (language !== undefined) {
        const value = normalizeMusicLanguage(language);
        if (language && !value) throw new Error(`Unknown listening language: ${language}`);
        preferences.setLanguage(value);
      }
      return useListeningPreferences.getState().language;
    }, language);
  },
  musicLanguages(languages?: string[] | string) {
    return act('musicLanguages', () => {
      const preferences = useListeningPreferences.getState();
      if (languages !== undefined) {
        const list = Array.isArray(languages)
          ? languages
          : typeof languages === 'string' && languages.trim()
          ? languages.split(/[,;\s]+/)
          : [];
        for (const item of list) {
          const norm = normalizeMusicLanguage(item);
          if (item && !norm) throw new Error(`Unknown listening language: ${item}`);
        }
        preferences.setLanguages(list);
      }
      return useListeningPreferences.getState().languages;
    }, languages);
  },
  globalTopFilter(language?: string) {
    return act('globalTopFilter', () => {
      const uiState = useUIStore.getState();
      if (language !== undefined) {
        if (!language || language.toLowerCase() === 'all') {
          uiState.setGlobalTopLanguage('');
        } else {
          const value = normalizeMusicLanguage(language);
          if (!value) throw new Error(`Unknown listening language: ${language}`);
          uiState.setGlobalTopLanguage(value);
        }
      }
      return useUIStore.getState().globalTopLanguage;
    }, language);
  },
  globalTopLanguage(language?: string) {
    return this.globalTopFilter(language);
  },
  homeFilters(filters?: HomeFilterId[] | HomeFilterId) {
    return act('homeFilters', () => {
      const uiState = useUIStore.getState();
      if (filters !== undefined) {
        const list = Array.isArray(filters) ? filters : filters ? [filters] : [];
        for (const item of list) {
          if (!HOME_FILTER_IDS.includes(item)) {
            throw new Error(`Unknown home filter: ${String(item)}`);
          }
        }
        uiState.setHomeFilters(list);
      }
      return useUIStore.getState().homeFilters;
    }, filters);
  },
  completeListeningSetup() {
    return act('completeListeningSetup', () => useListeningPreferences.getState().completeSetup());
  },
  // --- Navigation ---
  route(path: string) {
    return act('route', () => {
      if (!routerRef.navigate) throw new Error('Router not initialized — AppShell not mounted yet');
      logEntry({ type: 'NAV', name: 'navigate', payload: path });
      routerRef.navigate(path);
    }, path);
  },
  currentRoute() {
    return routerRef.location?.pathname ?? '/';
  },

  // --- Search ---
  async search(query: string, filter?: string) {
    return actAsync('search', async () => {
      const results = await searchWithResults(query, filter);
      return results?.map(simpleSong) ?? [];
    }, { query, filter });
  },
  async searchMore() {
    const { query, filter, searchGeneration, searchOwner, nextCursor, isLoadingMore, loadMore } = search();
    return actAsync('searchMore', async () => {
      if (searchOwner !== 'console' || !nextCursor || isLoadingMore) return;
      await loadMore('console');
      const current = search();
      if (current.searchGeneration === searchGeneration && current.loadMoreError) {
        throw new Error(`searchMore: could not load more results for "${query}": ${current.loadMoreError}`);
      }
    }, { query, filter });
  },
  async suggest(query: string) {
    return actAsync('suggest', async () => (await getSuggestionsWithResults(query)) ?? [], query);
  },
  clearSearch() {
    return act('clearSearch', () => search().clearSearch());
  },

  // --- Playback ---
  async playSearchResult(index: number) {
    return actAsync('playSearchResult', async () => {
      const { results, query } = search();
      const songs = results.filter((r): r is TrackItem => r.type === 'song' || r.type === 'video');
      if (!isQueueIndex(index, songs.length)) throw new Error(`playSearchResult: no song at index ${index} for "${query}"`);
      await playCatalogSelection(songs, index);
    });
  },

  async playAlternative(index: number) {
    return actAsync('playAlternative', async () => {
      const { discovery, query } = search();
      if (!discovery || !isQueueIndex(index, discovery.alternatives.length)) {
        throw new Error(`playAlternative: no alternative at index ${index} for "${query}"`);
      }
      await player().setQueue(discovery.alternatives, index);
    });
  },

  async play(songOrIndex?: TrackItem | number | string) {
    return actAsync('play', async () => {
      if (songOrIndex === undefined) {
        await player().togglePlay();
        return;
      }
      if (typeof songOrIndex === 'number') {
        const q = player().queue;
        if (!isQueueIndex(songOrIndex, q.length))
          throw new Error(`play: queue index ${songOrIndex} out of range (queue length: ${q.length})`);
        await player().playFromQueue(songOrIndex);
        return;
      }
      if (typeof songOrIndex === 'string') {
        const results = await searchWithResults(songOrIndex);
        // A newer search or Clear may have replaced these results before this continuation ran.
        const track = results && results === search().results
          ? results.find((r): r is TrackItem => r.type === 'song' || r.type === 'video')
          : undefined;
        if (!track) throw new Error(`play: no song found for "${songOrIndex}"`);
        await player().playSong(track);
        return;
      }
      await player().playSong(songOrIndex);
    }, songOrIndex);
  },
  pause() {
    return act('pause', () => {
      if (player().isPlaying) player().pause();
    });
  },
  async toggle() {
    return actAsync('toggle', () => player().togglePlay());
  },
  async next() {
    return actAsync('next', () => player().next());
  },
  async prev() {
    return actAsync('prev', () => player().previous());
  },
  seek(seconds: number) {
    return act('seek', () => player().seek(seconds), seconds);
  },
  nowPlaying() {
    const p = player();
    return {
      title: p.currentSong?.title || p.currentSong?.name || null,
      author: p.currentSong?.author || p.currentSong?.artist?.name || null,
      id: p.currentSong?.id || p.currentSong?.videoId || null,
      currentTime: p.currentTime,
      duration: p.duration,
      isPlaying: p.isPlaying,
    };
  },

  // --- Volume ---
  volume(level?: number) {
    if (level === undefined) return player().volume;
    return act('volume', () => player().setVolume(Math.max(0, Math.min(1, level))), level);
  },
  mute() { return act('mute', () => { if (!player().isMuted) player().toggleMute(); }); },
  unmute() { return act('unmute', () => { if (player().isMuted) player().toggleMute(); }); },
  toggleMute() { return act('toggleMute', () => player().toggleMute()); },

  // --- Queue ---
  queue: {
    list() { return simpleQueue(); },
    add(song: TrackItem) { return act('queue.add', () => player().addToQueue(song), simpleSong(song)); },
    addNext(song: TrackItem) { return act('queue.addNext', () => player().addNext(song), simpleSong(song)); },
    remove(index: number) {
      return act('queue.remove', () => {
        const q = player().queue;
        if (!isQueueIndex(index, q.length)) throw new Error(`queue.remove: index ${index} out of range`);
        player().removeFromQueue(q[index].queueId);
      }, index);
    },
    clear() { return act('queue.clear', () => player().clearQueue()); },
    async playAt(index: number) {
      return actAsync('queue.playAt', async () => {
        if (!isQueueIndex(index, player().queue.length))
          throw new Error(`queue.playAt: index ${index} out of range`);
        await player().playFromQueue(index);
      }, index);
    },
    reorder(from: number, to: number) {
      return act('queue.reorder', () => {
        const { queue, reorderQueue } = player();
        if (!isQueueIndex(from, queue.length) || !isQueueIndex(to, queue.length))
          throw new Error(`queue.reorder: indices ${from}, ${to} out of range (queue length: ${queue.length})`);
        reorderQueue(from, to);
      }, { from, to });
    },
    length() { return player().queue.length; },
  },

  // --- Shuffle & Repeat ---
  shuffle() { return act('shuffle', () => player().toggleShuffle()); },
  repeat(mode?: Parameters<ReturnType<typeof player>['setRepeatMode']>[0]) {
    if (mode === undefined) return player().repeatMode;
    return act('repeat', () => player().setRepeatMode(mode), mode);
  },

  // --- Favorites ---
  favorites: {
    list() { return player().favorites.map(f => simpleSong(f.song)); },
    toggle(song: TrackItem) { return act('favorites.toggle', () => player().toggleFavorite(song), simpleSong(song)); },
    isFav(videoId: string) { return player().isFavorite(videoId); },
    async playAll() {
      return actAsync('favorites.playAll', async () => {
        const favs = player().favorites;
        if (!favs.length) throw new Error('favorites.playAll: no favorites');
        const songs = favs.map(f => f.song);
        await player().setQueue(songs, 0);
      });
    },
    async shufflePlay() {
      return actAsync('favorites.shufflePlay', async () => {
        const favs = player().favorites;
        if (!favs.length) throw new Error('favorites.shufflePlay: no favorites');
        const songs = favs.map(f => f.song);
        // Shuffle the input without changing the player's shuffle mode.
        for (let i = songs.length - 1; i > 0; i--) {
          const j = Math.floor(Math.random() * (i + 1));
          [songs[i], songs[j]] = [songs[j], songs[i]];
        }
        await player().setQueue(songs, 0);
      });
    },
    count() { return player().favorites.length; },
  },

  // --- History ---
  history() {
    return player().listeningHistory.map(h => ({
      ...simpleSong(h.song),
      playedAt: h.playedAt,
      listenedDuration: h.listenedDuration,
    }));
  },
  removeFromHistory(id: string) {
    return act('removeFromHistory', () => {
      if (!id) throw new Error('removeFromHistory: id is required');
      player().removeFromHistory(id);
    }, id);
  },

  // --- UI Panels ---
  panels: {
    toggleQueue() { return act('panels.toggleQueue', () => ui().toggleQueue()); },
    toggleLyrics() { return act('panels.toggleLyrics', () => ui().toggleLyrics()); },
    toggleHistory() { return act('panels.toggleHistory', () => ui().toggleHistory()); },
    toggleSidebar() { return act('panels.toggleSidebar', () => ui().toggleSidebar()); },
    openQueue() { return act('panels.openQueue', () => ui().setQueueOpen(true)); },
    closeQueue() { return act('panels.closeQueue', () => ui().setQueueOpen(false)); },
    openLyrics() { return act('panels.openLyrics', () => ui().setLyricsOpen(true)); },
    closeLyrics() { return act('panels.closeLyrics', () => ui().setLyricsOpen(false)); },
    openHistory() { return act('panels.openHistory', () => ui().setHistoryOpen(true)); },
    closeHistory() { return act('panels.closeHistory', () => ui().setHistoryOpen(false)); },
    setSidebarWidth(width?: number) {
      return act('panels.setSidebarWidth', () => {
        if (width !== undefined) ui().setSidebarWidth(width);
        return ui().sidebarWidth;
      }, width);
    },
    setRightPanelWidth(width?: number) {
      return act('panels.setRightPanelWidth', () => {
        if (width !== undefined) ui().setRightPanelWidth(width);
        return ui().rightPanelWidth;
      }, width);
    },
    resetWidths() {
      return act('panels.resetWidths', () => {
        ui().resetSidebarWidth();
        ui().resetRightPanelWidth();
        return { sidebarWidth: ui().sidebarWidth, rightPanelWidth: ui().rightPanelWidth };
      });
    },
    state() {
      return {
        queue: ui().isQueueOpen,
        lyrics: ui().isLyricsOpen,
        sidebar: ui().isSidebarOpen,
        sidebarWidth: ui().sidebarWidth,
        rightPanelWidth: ui().rightPanelWidth,
      };
    },
  },

  // --- Wait ---
  wait,

  // --- Assert ---
  assert,

  // --- Logging ---
  log: logger,

  // --- Error ---
  lastError() { return _lastError; },
  onError: onErrorEntry,
  clearErrors() { _lastError = null; },

  // --- Highlight ---
  highlight,
  highlightButton,
  clearHighlights,

  // --- State (raw debug) ---
  state: {
    player() { return player(); },
    ui() { return ui(); },
    search() { return search(); },
    list() { return list(); },
  },

  // --- Content Loading ---
  load: {
    async album(id: string) { return actAsync('load.album', () => list().loadAlbum(id), id); },
    async artist(id: string) { return actAsync('load.artist', () => list().loadArtist(id), id); },
    async playlist(id: string, all?: boolean) { return actAsync('load.playlist', () => list().loadPlaylist(id, all), { id, all }); },
    async channel(id: string) { return actAsync('load.channel', () => list().loadChannel(id), id); },
  },

  audioQuality(quality?: AudioQuality) {
    return act('audioQuality', () => {
      if (quality !== undefined) {
        if (!isAudioQuality(quality)) throw new Error('Audio quality must be auto, 320, 160, or 96');
        ui().setAudioQuality(quality);
      }
      return ui().audioQuality;
    }, quality);
  },

  theme(preference?: ThemePreference) {
    return act('theme', () => {
      if (preference !== undefined) {
        if (preference !== 'system' && preference !== 'light' && preference !== 'dark') {
          throw new Error('Theme must be system, light, or dark');
        }
        ui().setThemePreference(preference);
      }
      const current = ui().themePreference;
      return { preference: current, resolved: resolveTheme(current) };
    }, preference);
  },
  toggleTheme() {
    return act('toggleTheme', () => {
      ui().toggleTheme();
      const preference = resolveTheme(ui().themePreference);
      return { preference, resolved: preference };
    });
  },

  music: {
    search<K extends Kind>(input: SearchRequest<K>, context?: RequestContext) {
      return actAsync('music.search', async () => (await appMusic()).search(input, context), input);
    },
    details(ref: EntityRef, page?: PageRequest, context?: RequestContext) {
      return actAsync('music.details', async () => (await appMusic()).details(ref, page, context), ref);
    },
    tracks(ref: TrackCollectionRef, page?: PageRequest, context?: RequestContext) {
      return actAsync('music.tracks', async () => (await appMusic()).tracks(ref, page, context), { ref, page });
    },
    homeBrowse(languages?: string | string[], signal?: AbortSignal) {
      return actAsync('music.homeBrowse', async () => {
        const { getHomeBrowseCollections } = await import('@/services/music/appCollections');
        return getHomeBrowseCollections(languages, signal);
      }, languages);
    },
    homeSection<K extends HomeSectionKey>(key: K, languages = useListeningPreferences.getState().languages, signal?: AbortSignal) {
      return actAsync('music.homeSection', async () => {
        const { homeSectionLoaders } = await homeMusic();
        if (!Object.hasOwn(homeSectionLoaders, key)) throw new Error('Unknown Home section');
        return homeSectionLoaders[key](languages, signal ?? new AbortController().signal);
      }, key);
    },
    homeSongRef(track: TrackItem) {
      return actAsync('music.homeSongRef', async () => (await homeMusic()).homeSongRef(track), track?.id);
    },
    homeDetails(target: HomeTarget, signal?: AbortSignal) {
      return actAsync('music.homeDetails', async () => (await homeMusic()).loadHomeSelection(target, signal), target);
    },
    homeCover(ref: Ref<'album'> | Ref<'playlist'>, signal?: AbortSignal) {
      return actAsync('music.homeCover', async () => (await homeMusic()).hydrateHomeCover(ref, signal), ref);
    },
    playTracks(tracks: Song[], index = 0) {
      return actAsync('music.playTracks', async () => (await homeMusic()).playHomeTracks(tracks, index), { index, count: tracks.length });
    },
    playlists() {
      return actAsync('music.playlists', async () => (await appPlaylists()).list());
    },
    saved() {
      return actAsync('music.saved', async () => (await appSavedLibrary()).read());
    },
    setSaved(ref: SavedRef, saved: boolean) {
      return actAsync('music.setSaved', async () => (await appSavedLibrary()).setSaved(ref, saved), { ref, saved });
    },
    openSavedDetail(target: SavedLibraryTarget) {
      return act('music.openSavedDetail', () => {
        if (target?.kind === 'local' && typeof target.id === 'string' && target.id.trim()) {
          return ui().openSavedLibraryDetail(target);
        }
        if (target?.kind === 'provider') {
          const ref: Ref | ChannelRef | undefined = target.ref;
          if (ref?.kind === 'channel' && ref.provider === 'youtube' && validId('youtube', 'artist', ref.id)) {
            return ui().openSavedLibraryDetail(target);
          }
          if (ref && isProvider(ref.provider) && isKind(ref.kind) && ref.kind !== 'song' &&
              validId(ref.provider, ref.kind, ref.id)) return ui().openSavedLibraryDetail(target);
        }
        if (target?.kind === 'artistGallery' && Array.isArray(target.refs) &&
            target.refs.length >= 1 && target.refs.length <= 12 &&
            [...target.refs].every(ref => ref?.provider === 'youtube' && ref.kind === 'artist' && validId('youtube', 'artist', ref.id))) {
          return ui().openSavedLibraryDetail(target);
        }
        throw new Error('Pass a local playlist, provider collection, YouTube channel, or artist gallery target');
      }, target);
    },
    createPlaylist(name: string) {
      return actAsync('music.createPlaylist', async () => (await appPlaylists()).create(name), name);
    },
    importInto(id: string, source: ImportSource, context?: RequestContext) {
      return actAsync('music.importInto', async () => (await appMusic()).importInto(id, source, context), { id, source });
    },
    editPlaylist(id: string, edit: PlaylistEdit) {
      return actAsync('music.editPlaylist', async () => (await appPlaylists()).edit(id, edit), { id, edit });
    },
  },

  // --- Android Fallback ---
  androidUpdate: {
    dismiss() {
      return act('androidUpdate.dismiss', () => useAndroidAppUpdateStore.getState().dismiss());
    },
  },

  fallback: {
    status() {
      const f = fallback();
      return {
        enabled: f.enabled,
        mode: f.mode,
        cooldownUntil: f.cooldownUntil,
        backoffStep: f.backoffStep,
        probing: f.probing,
        recentFailureCount: f.recentFailures.length,
        activeTrackNotice: f.activeTrackNotice,
        sessionBannerVisible: f.sessionBannerVisible,
        lastError: f.lastError,
      };
    },
    async retryYouTube() {
      return actAsync('fallback.retryYouTube', () => fallback().retryYouTube());
    },
    setEnabled(enabled: boolean) {
      return act('fallback.setEnabled', () => {
        if (typeof enabled !== 'boolean') {
          throw new Error(`fallback.setEnabled: expected boolean, got ${typeof enabled}`);
        }
        fallback().setEnabled(enabled);
        return fallback().enabled;
      }, enabled);
    },
    reset() {
      return act('fallback.reset', () => fallback().reset());
    },
  },

  // --- Meta ---
  diagnostics() {
    return {
      origin: window.location.origin,
      isNative: isNative(),
      platform: Capacitor.getPlatform(),
      userAgent: window.navigator.userAgent,
    };
  },
  help() {
    const cmds = [
      'route(path)', 'currentRoute()', 'catalog(provider?)', 'catalogSettings(open?)', 'musicLanguage(language?)', 'musicLanguages(languages?)', 'globalTopFilter(language?)', 'homeFilters(filters?)', 'completeListeningSetup()', 'search(q, filter?)', 'searchMore()', 'suggest(q)', 'clearSearch()',
      'play(songOrIndex?)', 'playSearchResult(index)', 'playAlternative(index)', 'pause()', 'toggle()', 'next()', 'prev()', 'seek(s)', 'nowPlaying()',
      'volume(level?)', 'mute()', 'unmute()', 'toggleMute()',
      'queue.list()', 'queue.add(song)', 'queue.addNext(song)', 'queue.remove(i)', 'queue.clear()',
      'queue.playAt(i)', 'queue.reorder(from,to)', 'queue.length()',
      'shuffle()', 'repeat(mode?)',
      'favorites.list()', 'favorites.toggle(song)', 'favorites.isFav(id)', 'favorites.playAll()',
      'favorites.shufflePlay()', 'favorites.count()',
      'history()', 'removeFromHistory(id)',
      'panels.toggleQueue()', 'panels.toggleLyrics()', 'panels.toggleHistory()', 'panels.toggleSidebar()',
      'panels.openQueue()', 'panels.closeQueue()', 'panels.openLyrics()', 'panels.closeLyrics()',
      'panels.openHistory()', 'panels.closeHistory()',
      'panels.setSidebarWidth(w?)', 'panels.setRightPanelWidth(w?)', 'panels.resetWidths()', 'panels.state()',
      'wait.forPlaybackStart()', 'wait.forPlaybackPause()', 'wait.forRoute(path)',
      'wait.forResults()', 'wait.forQueueLength(n)', 'wait.forTime(s)', 'wait.forBuffering()',
      'wait.forSong(title)', 'wait.for(predicate, label)',
      'assert.isPlaying()', 'assert.isPaused()', 'assert.nowPlaying(title)', 'assert.route(path)',
      'assert.queueLength(n)', 'assert.volume(v)', 'assert.isFavorite(id)', 'assert.hasResults()', 'assert.noError()',
      'log.enable()', 'log.disable()', 'log.get()', 'log.last(n)', 'log.clear()', 'log.errors()',
      'lastError()', 'onError(cb)', 'clearErrors()',
      'highlight(sel, label?)', 'highlightButton(text)', 'clearHighlights()',
      'state.player()', 'state.ui()', 'state.search()', 'state.list()',
      'load.album(id)', 'load.artist(id)', 'load.playlist(id, all?)', 'load.channel(id)',
      'music.search(input, context?)', 'music.details(ref, page?, context?)', 'music.tracks(ref, page?, context?)',
      'music.homeBrowse(languages?, signal?)', 'music.homeSection(key, languages?, signal?)',
      'music.homeSongRef(track)', 'music.homeDetails(target, signal?)', 'music.homeCover(ref, signal?)', 'music.playTracks(tracks, index?)',
      'music.playlists()', 'music.saved()', 'music.setSaved(ref, saved)', 'music.openSavedDetail(target)', 'music.createPlaylist(name)',
      'music.importInto(id, source, context?)', 'music.editPlaylist(id, edit)',
      'androidUpdate.dismiss()',
      'fallback.status()', 'fallback.retryYouTube()', 'fallback.setEnabled(enabled)', 'fallback.reset()',
      'audioQuality(quality?)', 'theme(preference?)', 'toggleTheme()', 'diagnostics()', 'help()', 'version()',
    ];
    console.log('%cm14u Console API', 'font-size:16px;font-weight:bold;color:#ff3b6b');
    console.log('Commands:', cmds.join('\n  m14u.'));
    console.log('Notes: search()/suggest() retain console ownership across UI route exits; clearSearch() clears both UI and console lanes.');
    console.log('music.openSavedDetail works on mobile and desktop and accepts YouTube channel refs or artistGallery targets with 1–12 YouTube artist refs.');
    console.log('List IDs: use a bare YouTube ID, or jiosaavn:<id> for albums, artists, and playlists.');
    return cmds;
  },
  version() { return '1.0.0'; },
};

declare global {
  interface Window {
    m14u: typeof api;
  }
}

export function registerConsoleAPI() {
  window.m14u = api;
  console.log(
    '%c🎵 m14u console API ready — type m14u.help() for commands',
    'color:#ff3b6b;font-weight:bold',
  );
}
