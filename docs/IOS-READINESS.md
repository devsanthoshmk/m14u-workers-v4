# iOS readiness

M14U does not ship an iOS app yet. The existing React UI, catalog API client, track IDs, and provider policy can be reused. The Android Kotlin playback plugin and the `androidx-js-1` resolver bundle cannot be reused as iOS runtime artifacts.

## Platform boundary

- Keep the UI's current player actions and state snapshots. Add an iOS transport behind that interface rather than putting platform decisions in screens.
- Negotiate capabilities with the native bridge before sending unresolved track IDs. Separate native transport support from signed resolver support: the ability to play an audio URL is not proof that a device can run a resolver bundle.
- Preserve row identity (`queueId`), seconds for position/seek, and generation checks for stale queue snapshots. The native transport owns playback, background auto-advance, and system controls.
- Keep the catalog policy explicit. Do not enable Android's YouTube extraction and outage policy on every Capacitor platform by default. Select the iOS provider policy when adding the iOS transport.

## Before shipping

Set up an iOS build on macOS with Xcode and verify playback, seeking, queue changes, lock-screen controls, interruptions, and offline/reconnect behavior on a device. Decide whether remotely updated resolver code is appropriate under the platform's distribution rules before designing a signed iOS bundle ABI. Do not assume that the Android sandbox or signing pipeline satisfies those rules.

Do not remove Android's legacy WebView resolver or the temporary Workers Static Assets mirror as part of this work. Retire them only once support for the installed APK versions that use them has ended.
