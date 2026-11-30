# Shared components

- Render normalized props or store state. Keep provider requests, payload parsing, and URL construction outside components.
- `CatalogDialog.tsx` serves both Web and Android for listening-language setup, Settings, and resolver diagnostics (`showIntro()` is gated by session dismissal in `catalogStore` and `useListeningPreferences.getState().setupComplete`); keep the JioSaavn/Open Audio catalog switcher (`catalogStore.choose`) disabled on Android. `onboarding/OnboardingModal.tsx` is an unused legacy file.
