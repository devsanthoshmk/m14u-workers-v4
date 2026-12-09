const localCommit = 'vite-local';

export const localServices = {
  primary: '/__local/vercel',
  worker: '',
  relay: '/__local/render',
  vercelCommit: localCommit,
};

// Mount the standard Node handlers on Vite's HTTP server. In particular, the
// relay gets the original response stream and its disconnect and backpressure.
export function createLocalSaavnAdapter() {
  let vercel;
  let render;
  return async (req, res, pathname) => {
    if (pathname.startsWith(`${localServices.primary}/api/`)) {
      vercel ??= import('../../../jiosaavn/core/vercel.mjs').then(({ createVercelHandler }) =>
        createVercelHandler({ commitSha: localServices.vercelCommit, enableDiscovery: true, extendedCatalog: true }),
      );
      const handler = await vercel;
      if (!res.destroyed) {
        await handler({ url: req.url.slice(localServices.primary.length), method: req.method }, res);
      }
      return true;
    }
    if (pathname.startsWith(`${localServices.relay}/api/`)) {
      render ??= import('../../../jiosaavn/web.mjs').then(({ createWebServer }) =>
        createWebServer({ audioOnly: true, enableDiscovery: false, commitSha: localCommit }),
      );
      const server = await render;
      if (!res.destroyed) {
        req.url = req.url.slice(localServices.relay.length);
        server.emit('request', req, res);
      }
      return true;
    }
    return false;
  };
}
