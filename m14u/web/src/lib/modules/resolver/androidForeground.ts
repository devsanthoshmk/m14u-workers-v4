import type { StreamData } from '@/types/music';
import { ForegroundResolverUnavailableError } from '../getStreamData';
import { anyAbortSignal, timeoutAbortSignal } from './abortSignal';
import { bundledForegroundResolverEnabled, signedForegroundResolverConfigured } from './foregroundConfig';

async function withDeadline<T>(ms: number, parent: AbortSignal | undefined, run: (signal: AbortSignal) => Promise<T>) {
  const stop = new AbortController();
  const timeout = timeoutAbortSignal(ms);
  const combined = anyAbortSignal([stop.signal, timeout.signal, parent]);
  const signal = combined.signal;
  let onAbort = () => {};
  const deadline = new Promise<never>((_, reject) => {
    onAbort = () => reject(signal.reason);
    if (signal.aborted) onAbort();
    else signal.addEventListener('abort', onAbort, { once: true });
  });
  try {
    signal.throwIfAborted();
    return await Promise.race([deadline, run(signal)]);
  } finally {
    signal.removeEventListener('abort', onAbort);
    combined.cleanup();
    timeout.cleanup();
    stop.abort();
  }
}

export async function resolveAndroidForeground(id: string, signal?: AbortSignal): Promise<StreamData> {
  if (!bundledForegroundResolverEnabled && !signedForegroundResolverConfigured) {
    throw new ForegroundResolverUnavailableError();
  }
  const { data, path } = await withDeadline(6500, signal, async nativeSignal => {
    const candidates: Promise<{ data: StreamData; path: string }>[] = [];
    if (bundledForegroundResolverEnabled) {
      candidates.push((async () => {
        const [{ resolveYouTubeStreams, configureYouTubeEvaluator }, { capacitorFetch, evaluatePlayerScript }] = await Promise.all([
          import('./core'), import('./capacitorTransport'),
        ]);
        configureYouTubeEvaluator(evaluatePlayerScript);
        return { data: await resolveYouTubeStreams(id, { fetch: capacitorFetch, signal: nativeSignal }), path: 'Server JS' };
      })());
    }
    if (signedForegroundResolverConfigured) {
      candidates.push((async () => {
        const { resolveWithLiveBundle } = await import('../liveResolver');
        const data = await resolveWithLiveBundle(id, nativeSignal);
        if (!data) throw new Error('No live resolver result');
        return { data, path: 'signed live bundle' };
      })());
    }
    return Promise.any(candidates);
  });
  signal?.throwIfAborted();
  console.info(`Android resolver succeeded: ${path}`);
  return data;
}
