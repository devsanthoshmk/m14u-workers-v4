# Browser controls

- Keep native keyboard activation on focused controls; the window-level player shortcuts (`useKeyboardShortcuts.ts`) are a fallback for unhandled events.
- Android uses the Media3 session for OS transport controls. Keep browser Media Session registration (`useMediaSession.ts`) gated off on Android to avoid competing handlers.
- Keep timer/loading/input utilities (`useSleepTimer.ts`, `useSlowLoading.ts`, `useDebounce.ts`) decoupled from provider payloads and cleaned up on unmount.
