# m14u Console API — Quick Reference

Access via `window.m14u` in browser console.

## Navigation
| Function | Description | Example |
|---|---|---|
| `route(path)` | Navigate to route | `m14u.route('/search')` |
| `currentRoute()` | Get current path | `m14u.currentRoute()` |

## Website catalog

| Function | Description | Example |
|---|---|---|
| `catalog(provider?)` | Read the active catalog or choose `'open-audio'` or `'jiosaavn'` without navigating. Switching cancels pending search and suggestions. | `m14u.catalog()` or `m14u.catalog('jiosaavn')` |
| `catalogSettings(open?)` | Open Settings on web or Android, or close it with `false`. | `m14u.catalogSettings()` |
| `musicLanguage(language?)` | Read or set the listening language. Pass an empty string for no preference. | `m14u.musicLanguage('tamil')` |
| `musicLanguages(languages?)` | Read or set multiple listening languages. Pass an empty array or string for no preference. | `m14u.musicLanguages(['tamil', 'telugu'])` |
| `globalTopFilter(language?)` | Read or set the local language filter for the Global Top section on Home. | `m14u.globalTopFilter('tamil')` |
| `globalTopLanguage(language?)` | Alias for `globalTopFilter(language?)`. | `m14u.globalTopLanguage('tamil')` |
| `homeFilters(filters?)` | Read or set Home attribute filters (`'liked'`, `'alreadyPlayed'`, `'inQueue'`, `'trending'`). Pass `[]` to clear. | `m14u.homeFilters(['liked'])` |
| `completeListeningSetup()` | Mark first-run listening setup complete locally. | `m14u.completeListeningSetup()` |

`catalog(provider?)` throws on Android. `favorites.list()` and `history()` read the saved library across catalogs, unlike the filtered website views.

## Search
| Function | Description | Example |
|---|---|---|
| `search(query, filter?)` | Run a console-owned search (persists across UI route exits) and return display summaries (`id`, `title`, `author`, `duration`, and `img` when present), or `[]` if canceled | `await m14u.search('believer')` |
| `searchMore()` | Append the next page of the current console-owned search to `state.search().results`. Resolves without a value when no page is available or a page is already loading. On failure it rejects and keeps the rows and cursor for retry. | `await m14u.searchMore()` |
| `suggest(query)` | Run a console-owned suggestion query (persists across UI route exits) and return results, or `[]` if canceled | `await m14u.suggest('bel')` |
| `clearSearch()` | Clear both UI and console search state and cancel pending searches and suggestions | `m14u.clearSearch()` |

## Playback
| Function | Description | Example |
|---|---|---|
| `play(songOrIndex?)` | Play by index, string search, or song object. A canceled string search rejects without starting playback. | `await m14u.play('believer')` |
| `playSearchResult(index)` | Play a zero-based song/video result from Search, including catalog queue/recommendation behavior. | `await m14u.playSearchResult(0)` |
| `playAlternative(index)` | Queue the current JioSaavn discovery alternatives and start the zero-based selection. | `await m14u.playAlternative(0)` |
| `pause()` | Pause playback | `m14u.pause()` |
| `toggle()` | Toggle play/pause | `m14u.toggle()` |
| `next()` | Next track | `m14u.next()` |
| `prev()` | Previous track | `m14u.prev()` |
| `seek(seconds)` | Seek to time | `m14u.seek(30)` |
| `nowPlaying()` | Get current song info | `m14u.nowPlaying()` |

## Volume
| Function | Description | Example |
|---|---|---|
| `volume(level?)` | Get or set volume (0-1) | `m14u.volume(0.5)` |
| `mute()` | Mute | `m14u.mute()` |
| `unmute()` | Unmute | `m14u.unmute()` |
| `toggleMute()` | Toggle mute | `m14u.toggleMute()` |

## Queue
| Function | Description | Example |
|---|---|---|
| `queue.list()` | Get queue array | `m14u.queue.list()` |
| `queue.add(song)` | Add to end | `m14u.queue.add(song)` |
| `queue.addNext(song)` | Add as next | `m14u.queue.addNext(song)` |
| `queue.remove(index)` | Remove by index | `m14u.queue.remove(2)` |
| `queue.clear()` | Clear queue | `m14u.queue.clear()` |
| `queue.playAt(index)` | Play queue item | `m14u.queue.playAt(0)` |
| `queue.reorder(from, to)` | Move item | `m14u.queue.reorder(0, 3)` |
| `queue.length()` | Queue size | `m14u.queue.length()` |

## Shuffle & Repeat
| Function | Description | Example |
|---|---|---|
| `shuffle()` | Toggle shuffle | `m14u.shuffle()` |
| `repeat(mode?)` | Get or set: 'off'/'one'/'all' | `m14u.repeat('all')` |

## Favorites
| Function | Description | Example |
|---|---|---|
| `favorites.list()` | Get favorites | `m14u.favorites.list()` |
| `favorites.toggle(song)` | Toggle favorite | `m14u.favorites.toggle(song)` |
| `favorites.isFav(videoId)` | Check favorite | `m14u.favorites.isFav('abc')` |
| `favorites.playAll()` | Play all favorites | `await m14u.favorites.playAll()` |
| `favorites.shufflePlay()` | Shuffle play favorites | `await m14u.favorites.shufflePlay()` |
| `favorites.count()` | Favorite count | `m14u.favorites.count()` |

## History
| Function | Description | Example |
|---|---|---|
| `history()` | Get listening history | `m14u.history()` |
| `removeFromHistory(id)` | Remove a track from listening history by track ID | `m14u.removeFromHistory('abc')` |

## UI Panels
| Function | Description | Example |
|---|---|---|
| `panels.toggleQueue()` | Toggle queue panel | `m14u.panels.toggleQueue()` |
| `panels.toggleLyrics()` | Toggle lyrics panel | `m14u.panels.toggleLyrics()` |
| `panels.toggleHistory()` | Toggle history panel | `m14u.panels.toggleHistory()` |
| `panels.toggleSidebar()` | Toggle sidebar | `m14u.panels.toggleSidebar()` |
| `panels.openQueue()` | Open queue | `m14u.panels.openQueue()` |
| `panels.closeQueue()` | Close queue | `m14u.panels.closeQueue()` |
| `panels.openLyrics()` | Open lyrics | `m14u.panels.openLyrics()` |
| `panels.closeLyrics()` | Close lyrics | `m14u.panels.closeLyrics()` |
| `panels.openHistory()` | Open history | `m14u.panels.openHistory()` |
| `panels.closeHistory()` | Close history | `m14u.panels.closeHistory()` |
| `panels.setSidebarWidth(width?)` | Read or set desktop sidebar width in px (clamped) | `m14u.panels.setSidebarWidth(260)` |
| `panels.setRightPanelWidth(width?)` | Read or set desktop right panel width in px (clamped) | `m14u.panels.setRightPanelWidth(380)` |
| `panels.resetWidths()` | Reset sidebar and right panel widths to defaults | `m14u.panels.resetWidths()` |
| `panels.state()` | Get panel states (`queue`, `lyrics`, `sidebar`, `sidebarWidth`, `rightPanelWidth`) | `m14u.panels.state()` |

## Wait (Deterministic)
| Function | Description | Example |
|---|---|---|
| `wait.forPlaybackStart(timeout?)` | Wait until playing | `await m14u.wait.forPlaybackStart()` |
| `wait.forPlaybackPause(timeout?)` | Wait until paused | `await m14u.wait.forPlaybackPause()` |
| `wait.forRoute(path, timeout?)` | Wait for route | `await m14u.wait.forRoute('/search')` |
| `wait.forResults(timeout?)` | Wait for search results | `await m14u.wait.forResults()` |
| `wait.forQueueLength(n, timeout?)` | Wait for queue size | `await m14u.wait.forQueueLength(3)` |
| `wait.forTime(seconds, timeout?)` | Wait for playback time | `await m14u.wait.forTime(10)` |
| `wait.forBuffering(timeout?)` | Wait for buffering done | `await m14u.wait.forBuffering()` |
| `wait.forSong(title, timeout?)` | Wait for song by title | `await m14u.wait.forSong('Believer')` |
| `wait.for(pred, label, timeout?)` | Custom predicate | `await m14u.wait.for(() => true, 'custom')` |

## Assert
| Function | Description | Example |
|---|---|---|
| `assert.isPlaying(expected?)` | Assert play state | `m14u.assert.isPlaying()` |
| `assert.isPaused()` | Assert paused | `m14u.assert.isPaused()` |
| `assert.nowPlaying(title)` | Assert song title contains | `m14u.assert.nowPlaying('Believer')` |
| `assert.route(path)` | Assert current route | `m14u.assert.route('/search')` |
| `assert.queueLength(n)` | Assert queue length | `m14u.assert.queueLength(5)` |
| `assert.volume(v)` | Assert volume | `m14u.assert.volume(0.8)` |
| `assert.isFavorite(id, expected?)` | Assert favorite state | `m14u.assert.isFavorite('abc')` |
| `assert.hasResults()` | Assert search has results | `m14u.assert.hasResults()` |
| `assert.noError()` | Assert no playback error | `m14u.assert.noError()` |

## Logging
| Function | Description | Example |
|---|---|---|
| `log.enable()` | Enable structured logging | `m14u.log.enable()` |
| `log.disable()` | Disable logging | `m14u.log.disable()` |
| `log.get()` | Get all log entries | `m14u.log.get()` |
| `log.last(n?)` | Get last n entries | `m14u.log.last(5)` |
| `log.clear()` | Clear log | `m14u.log.clear()` |
| `log.errors()` | Get error entries only | `m14u.log.errors()` |

## Error
| Function | Description | Example |
|---|---|---|
| `lastError()` | Get last error entry | `m14u.lastError()` |
| `onError(callback)` | Register error listener | `m14u.onError(e => console.log(e))` |
| `clearErrors()` | Clear error state | `m14u.clearErrors()` |

## Highlight
| Function | Description | Example |
|---|---|---|
| `highlight(selector, label?)` | Highlight DOM element | `m14u.highlight('.player', 'Player')` |
| `highlightButton(text)` | Highlight button by text | `m14u.highlightButton('Play')` |
| `clearHighlights()` | Remove all highlights | `m14u.clearHighlights()` |

## State (Raw Debug)
| Function | Description | Example |
|---|---|---|
| `state.player()` | Raw player store state | `m14u.state.player()` |
| `state.ui()` | Raw UI store state | `m14u.state.ui()` |
| `state.search()` | Raw search store state | `m14u.state.search()` |
| `state.list()` | Raw list store state | `m14u.state.list()` |

## Content Loading
| Function | Description | Example |
|---|---|---|
| `load.album(id)` | Load album | `await m14u.load.album('abc')` |
| `load.artist(id)` | Load artist | `await m14u.load.artist('abc')` |
| `load.playlist(id, all?)` | Load playlist | `await m14u.load.playlist('abc')` |
| `load.channel(id)` | Load channel | `await m14u.load.channel('abc')` |

List commands use bare IDs for YouTube. Use `jiosaavn:<id>` for JioSaavn albums, artists, and playlists. `load.playlist(id, true)` follows available continuation pages up to the [list compatibility budget](../m14u/web/src/services/music/README.md#list-compatibility).

## Audio quality

`m14u.audioQuality()` returns the saved JioSaavn quality preference. Pass `'auto'`, `'320'`, `'160'`, or `'96'` to change it. For example, `m14u.audioQuality('160')` requests 160 kbps. You can also read the preference at `m14u.state.ui().audioQuality`.

`m14u.state.player().activeAudioQuality` reports the mode of the JioSaavn source that the browser loaded or that Android reports opening for the current queue row and generation. The value is `'auto'`, `'320'`, `'160'`, or `'96'`, or `null` when the player has no effective JioSaavn quality to report. Older APKs may omit quality reporting. `m14u.state.player().audioQualityAutoFallback` is `true` when playback reports using Auto after a specific bitrate request. See the [Android bridge guide](CAPACITOR.md#foreground-js-extraction-and-native-bridge).

## Theme

| Function | Contract |
|---|---|
| `m14u.theme(preference?)` | Read or set `system`, `light`, or `dark`. Returns stored `preference` and currently `resolved` theme. |
| `m14u.toggleTheme()` | Switch to the opposite of the currently resolved theme and save that explicit preference. |

## Music collections

Access these commands through `m14u.music`. For async data commands, read `result.data` after checking `result.ok`. References have `{ provider, kind, id }`, with provider IDs as returned by search. The selected catalog controls metadata requests. YouTube channels and artist galleries read YouTube metadata directly.

| Function | Contract |
|---|---|
| `search(input, context?)` | Typed page and cover descriptors. Input accepts `query`, `kind`, and optional page parameters. |
| `details(ref, page?, context?)` | Entity details and a first-page cover. Playlist details accept a first-page limit. |
| `tracks(ref, page?, context?)` | Song rows for an artist, album, or provider playlist. Follow the opaque cursor with the same reference and parameters. Albums return one provider snapshot. |
| `homeBrowse(languages?, signal?)` | Rollout-gated JioSaavn charts, featured playlists, moods, and genres for the website catalog. |
| `homeSection(key, languages?, signal?)` | Load one Home lane. Keys are `songs`, `artists`, `albums`, `providerPlaylists`, `charts`, `moods`, `genres`, `mixes`, and `userPlaylists`. |
| `homeSongRef(track)` | Resolve a legacy shelf track to an importable reference for the active catalog, or return null. |
| `homeDetails(target, signal?)` | Load the same Home detail data as a card. Accepts provider, channel, local playlist, and artist gallery targets from `openSavedDetail`, plus `{ kind: 'mix', id }`. |
| `homeCover(ref, signal?)` | Hydrate the four-slot album or playlist cover, with up to two track requests. |
| `playTracks(tracks, index?)` | Send loaded song rows to the normal player, starting at the selected zero-based index. Pass `homeDetails(...).data.tracks` or rows from `tracks(...)`. |
| `playlists()` | Read local playlists with occurrence IDs and covers. |
| `saved()` | Read saved provider references and local playlists from one local snapshot. |
| `setSaved(ref, saved)` | Save or remove a provider playlist, album, or artist. Pass `true` to save and `false` to remove. |
| `openSavedDetail(target)` | Open the detail sheet from any route at mobile and desktop widths. Use `{ kind: 'provider', ref }` for a playlist, album, artist, or YouTube channel, `{ kind: 'local', id }` for a local playlist, or `{ kind: 'artistGallery', refs }` for one to twelve YouTube artist references. Invalid targets throw before the shell loads data. |
| `createPlaylist(name)` | Create an empty persistent user playlist. |
| `importInto(id, source, context?)` | Import a song or expand a provider album or playlist into song entries. Skip existing provider-qualified songs and report added and skipped counts. |
| `editPlaylist(id, edit)` | Rename with `{ kind: 'rename', name }`, remove with `{ kind: 'remove', occurrenceId }`, or move with `{ kind: 'move', occurrenceId, beforeOccurrenceId }`. Pass `null` to move to the end. |

```js
const found = await m14u.music.search({ kind: 'album', query: 'Aashiqui 2' });
const created = await m14u.music.createPlaylist('Soundtracks');
const source = found.ok && found.data.items[0]?.entity.ref;
if (created.ok && source) {
  const controller = new AbortController();
  const result = await m14u.music.importInto(created.data.id, source, { signal: controller.signal });
  console.log(result);
}
```

Import failures return their typed errors and, for source traversal failures, cursor and loaded-row context. The playlist changes in a single transaction after successful source traversal. See the [client contracts](../m14u/web/src/services/music/README.md#home-and-user-playlists).

## Android app updates

| Command | Description | Example |
|---------|-------------|---------|
| `androidUpdate.dismiss()` | Dismiss the Android APK update notice for the current WebView session | `m14u.androidUpdate.dismiss()` |

## Android Fallback
| Function | Description | Example |
|---|---|---|
| `fallback.status()` | Inspect Android YouTube-to-JioSaavn fallback state (`enabled`, `mode`, `cooldownUntil`, `backoffStep`, `probing`, `recentFailureCount`, `activeTrackNotice`, `sessionBannerVisible`, `lastError`) | `m14u.fallback.status()` |
| `fallback.retryYouTube()` | Trigger an immediate YouTube recovery health probe (Android only; returns boolean) | `await m14u.fallback.retryYouTube()` |
| `fallback.setEnabled(enabled)` | Enable or opt out of Android JioSaavn fallback (`boolean`) | `m14u.fallback.setEnabled(false)` |
| `fallback.reset()` | Reset fallback mode, failure history, cooldown, and notices | `m14u.fallback.reset()` |

## Meta
| Function | Description | Example |
|---|---|---|
| `diagnostics()` | Get origin, `isNative`, platform, and user agent | `m14u.diagnostics()` |
| `help()` | Print all commands | `m14u.help()` |
| `version()` | API version | `m14u.version()` |

## Search selection and JioSaavn alternatives

`await m14u.playAlternative(index)` queues the current JioSaavn alternatives and starts the zero-based selection. Inspect `m14u.state.search().discovery` for discovery results.

`await m14u.playSearchResult(index)` mirrors tapping a song in Search, including the Open Audio recommendation queue. The index is zero-based among song and video results.
