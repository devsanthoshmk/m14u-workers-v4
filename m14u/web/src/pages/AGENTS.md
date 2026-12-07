# Shared pages

- The Now Playing track menu shows Listen Along as a disabled placeholder labeled “Coming soon”.
- This folder owns all lazy-loaded route pages in `App.tsx`: `HomePage.tsx` stays mounted under React `<Activity>` once visited (using atomic `{ completedKey, settledKey }` state so warm returns skip re-fetches), while `SearchPage.tsx`, `FavoritesPage.tsx`, `NowPlayingPage.tsx`, `QueuePage.tsx`, and `NotFoundPage.tsx` unmount completely off-route.
- Home reuses the rendered shelves while only reveal bookkeeping changes. Keep scroll readiness tied to the active reveal and its settled discovery lanes.
- When the console owns Search, show the UI search action until the user submits, retries, or edits the query. A lazy mount or Back navigation can happen after the latest console request starts.
- Keep layout, accessibility, and interaction changes independent of providers. Consume normalized tracks and store actions. Move provider URLs and artwork rules to helpers, catalog I/O to catalog adapters, and stream resolution to playback adapters.
- Use the same routes and views across web catalogs. Scope Home history, Favorites, and Search to the selected catalog; leave the queue and active playback intact.
