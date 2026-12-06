# Song rows and cards

- Render track links and cover candidates from helpers rather than building provider URLs in cards or rows. Grid cards prefer compact catalog artwork and decode lazy images asynchronously. Subscribe to favorite state only while the action menu is open.
- Portal Home card menus to the Home scroll container so they hide with its Activity boundary.
- Keep lazy artwork as a placeholder until it approaches the viewport (when `IntersectionObserver` is available). Stop observing it when its row unmounts or Activity hides it.

- Normalize legacy `Song` inputs before sending them to the player; playback, queue, and favorites key on `TrackItem.id`. Catalog `duration` is display text, while playback and seek helpers take seconds.
