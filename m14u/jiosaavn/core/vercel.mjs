import { createRouter } from './routes.mjs';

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
    capabilities,
    fetch,
    fetchMedia,
    now,
    deadlineMs,
    probeTimeoutMs,
  });

  return async function vercelHandler(req, res) {
    const url = buildRequestUrl(req, defaultPath);
    const result = await router.handle({
      method: req?.method || 'GET',
      url,
      frameworkParams: req?.query ?? null,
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
