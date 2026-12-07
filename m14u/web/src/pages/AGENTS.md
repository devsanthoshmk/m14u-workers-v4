# Shared pages

- The Now Playing track menu shows Listen Along as a disabled placeholder labeled “Coming soon”.
- This folder owns `HomePage.tsx`, `SearchPage.tsx`, `FavoritesPage.tsx` (kept mounted by `AppShell`'s `KeepAliveRoute`), `NowPlayingPage.tsx`, `QueuePage.tsx`, and `NotFoundPage.tsx`.
- Keep layout, accessibility, and interaction changes independent of providers. Consume normalized tracks and store actions. Move provider URLs and artwork rules to helpers, catalog I/O to catalog adapters, and stream resolution to playback adapters.
- Use the same routes and views across web catalogs. Scope Home history, Favorites, and Search to the selected catalog; leave the queue and active playback intact.
