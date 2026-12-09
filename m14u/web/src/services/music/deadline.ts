import { fail, type Result } from './domain';

/** Bounds the caller even if a port ignores its signal. */
export async function withDeadline<T>(
  signal: AbortSignal | undefined,
  timeoutMs: number,
  run: (signal: AbortSignal) => Promise<Result<T>>,
): Promise<Result<T>> {
  if (signal?.aborted) return fail('cancelled', 'Music request cancelled');
  const controller = new AbortController();
  let complete!: (result: Result<T>) => void;
  const interrupted = new Promise<Result<T>>(resolve => { complete = resolve; });
  const cancel = () => {
    complete(fail('cancelled', 'Music request cancelled'));
    controller.abort();
  };
  const timer = setTimeout(() => {
    complete(fail('timeout', 'Music request timed out'));
    controller.abort();
  }, timeoutMs);
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    const result = await Promise.race([
      interrupted,
      Promise.resolve().then(() => {
        controller.signal.throwIfAborted();
        return run(controller.signal);
      }),
    ]);
    return signal?.aborted ? fail('cancelled', 'Music request cancelled') : result;
  } catch (error) {
    if (signal?.aborted) return fail('cancelled', 'Music request cancelled');
    // Preserve known resolver categories without leaking URLs or raw provider messages.
    if (error instanceof Error && error.name === 'BrowserUnsupportedPlaybackError') {
      return fail('unsupported', 'This runtime cannot play the audio format');
    }
    if (error instanceof Error && error.name === 'TimeoutError') {
      return fail('timeout', 'Music resolver timed out');
    }
    return fail('unavailable', 'Music operation failed');
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  }
}
