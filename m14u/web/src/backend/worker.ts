import type { Request } from '@cloudflare/workers-types';
import {
  dispatchCatalogRoute,
  getCatalogCacheControl,
  InvalidCatalogRequest,
  TrackNotFound,
  type CatalogEnv,
} from './catalogRoutes.js';
import { handleJioSaavnWorker } from '../../../jiosaavn/core/cloudflare.mjs';
import { ProviderBudget, ProviderTimeout } from './providerBudget.js';

export type Env = CatalogEnv;

// The catalog is public and shared by the web app and packaged WebView.
const CORS_HEADERS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type',
  'Access-Control-Max-Age': '86400',
};

function jsonResponse(body: unknown, status: number, headers: Record<string, string>): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...headers, 'Content-Type': 'application/json' },
  });
}

export default {
  async fetch(
    request: Pick<Request, 'url' | 'method'> & { signal?: AbortSignal },
    env?: Env
  ): Promise<Response> {
    const url = new URL(request.url);

    if (url.pathname.startsWith('/api/jiosaavn/')) {
      return handleJioSaavnWorker(url, request.method, request.signal);
    }

    if (request.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: CORS_HEADERS,
      });
    }

    const path = url.pathname.replace(/^\/api\//, '').replace(/^\//, '');
    const budget = new ProviderBudget();

    try {
      const result = await dispatchCatalogRoute(path, url.searchParams, budget, env);
      if (!result) {
        return jsonResponse({ error: 'Not Found' }, 404, CORS_HEADERS);
      }

      budget.checkDeadline();
      return jsonResponse(result.data, 200, {
        ...CORS_HEADERS,
        // Preserve fallback payloads without letting transient failures stick in cache.
        'Cache-Control': getCatalogCacheControl(path, result.archiveSearch, budget.cacheable),
      });
    } catch (err) {
      const invalid = err instanceof InvalidCatalogRequest;
      const timeout = budget.expired || err instanceof ProviderTimeout ||
        (err instanceof DOMException && (err.name === 'TimeoutError' || err.name === 'AbortError'));
      const absent = err instanceof TrackNotFound;
      const status = invalid ? 400 : absent ? 404 : timeout ? 504 : 500;
      const message = invalid ? err.message : absent ? 'Track unavailable' : timeout ? 'Catalog provider timed out' : 'Catalog operation failed';
      if (!invalid && !absent) console.error({ event: 'catalog_request_failed', route: path, status });
      return jsonResponse({ error: message }, status, { ...CORS_HEADERS, 'Cache-Control': 'no-store' });
    }
  }
};
