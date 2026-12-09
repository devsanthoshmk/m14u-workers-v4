import { pipeline } from 'node:stream/promises';
import type { Connect } from 'vite';
import { createLocalSaavnAdapter } from './localServices.mjs';
import worker from './worker.ts';

export function createLocalAdapter(): Connect.NextHandleFunction {
  const handleSaavn = createLocalSaavnAdapter();
  return async (req, res, next) => {
    const target = req.url;
    if (!target?.startsWith('/api/') && !target?.startsWith('/__local/')) {
      next();
      return;
    }

    try {
      const pathname = target.split('?')[0];
      if (await handleSaavn(req, res, pathname)) return;
      if (!pathname.startsWith('/api/')) {
        next();
        return;
      }
      const url = new URL(target, 'http://localhost');
      const disconnect = new AbortController();
      res.once('close', () => {
        if (!res.writableFinished) disconnect.abort();
      });
      const response = await worker.fetch(
        { url: url.href, method: req.method || 'GET', signal: disconnect.signal },
        { MUSIC_CATALOG: process.env.MUSIC_CATALOG ?? 'open' }
      );

      res.statusCode = response.status;
      response.headers.forEach((value, key) => res.setHeader(key, value));

      const reader = response.body?.getReader();
      if (!reader) {
        res.end();
        return;
      }
      await pipeline(async function* () {
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) return;
            yield value;
          }
        } finally {
          await reader.cancel();
        }
      }, res);
    } catch {
      console.error('[LocalAdapter] Local API request failed', target.split('?')[0]);
      if (!res.headersSent && !res.destroyed) {
        res.statusCode = 500;
        res.setHeader('Content-Type', 'application/json');
        res.setHeader('Cache-Control', 'no-store');
        res.end(JSON.stringify({ error: 'Local API request failed' }));
      }
    }
  };
}
