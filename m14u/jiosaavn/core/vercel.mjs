import { createRouter } from './routes.mjs';

const DISPATCH_PATH = '/api/dispatch';
const DISPATCH_QUERY = '__m14u_path';

function reconstructRewrittenTarget(rawUrl, frameworkQuery) {
  if (rawUrl.split('?')[0] !== DISPATCH_PATH) return rawUrl;
  const query = new URLSearchParams(rawUrl.slice(DISPATCH_PATH.length + 1));
  for (const [key, value] of Object.entries(frameworkQuery ?? {})) {
    if (query.has(key)) continue;
    for (const entry of Array.isArray(value) ? value : [value]) {
      if (typeof entry === 'string') query.append(key, entry);
    }
  }
  const paths = query.getAll(DISPATCH_QUERY);
  if (paths.length !== 1 || !/^[A-Za-z0-9_-]+(?:\/[A-Za-z0-9_-]+)*$/.test(paths[0])) return undefined;
  query.delete(DISPATCH_QUERY);
  const qs = query.toString();
  return `/api/${paths[0]}${qs ? `?${qs}` : ''}`;
}

function buildRequestUrl(req, defaultPath) {
  if (typeof req?.url === 'string' && req.url) {
    return req.url;
  }
  const basePath = typeof defaultPath === 'function' ? defaultPath(req) : defaultPath;
  if (!basePath) return undefined;
  const params = new URLSearchParams();
  if (req?.query && typeof req.query === 'object') {
    for (const [key, value] of Object.entries(req.query)) {
      if (typeof defaultPath === 'function' && key === 'id') continue;
      if (Array.isArray(value)) {
        for (const entry of value) {
          if (typeof entry === 'string') params.append(key, entry);
        }
      } else if (typeof value === 'string') {
        params.set(key, value);
      }
    }
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

/** Create a Vercel serverless function handler bound to the unified router. */
export function createVercelHandler({
  defaultPath = null,
  commitSha = process.env.VERCEL_GIT_COMMIT_SHA || process.env.M14U_COMMIT_SHA || 'dev',
  enableDiscovery = process.env.M14U_ENABLE_DISCOVERY === 'true',
  extendedCatalog = false,
  capabilities = null,
  fetch,
  fetchMedia,
  now,
  deadlineMs,
  probeTimeoutMs,
} = {}) {
  const router = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    commitSha,
    enableDiscovery,
    extendedCatalog,
    capabilities,
    fetch,
    fetchMedia,
    now,
    deadlineMs,
    probeTimeoutMs,
  });

  return async function vercelHandler(req, res) {
    const rawUrl = buildRequestUrl(req, defaultPath);
    const rewritten = rawUrl?.split('?')[0] === DISPATCH_PATH;
    const url = rewritten ? reconstructRewrittenTarget(rawUrl, req?.query) : rawUrl;
    const result = await router.handle({
      method: req?.method || 'GET',
      url,
      frameworkParams: rewritten ? null : req?.query ?? null,
    });

    for (const [name, value] of Object.entries(result.headers)) {
      res.setHeader(name, value);
    }
    if (typeof res.status === 'function') {
      res.status(result.status);
    } else {
      res.statusCode = result.status;
    }
    res.end(result.body ?? undefined);
    return result;
  };
}
