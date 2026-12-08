import { createRouter, WORKER_CAPABILITIES } from './routes.mjs';

const router = createRouter({
  mode: 'redirect',
  originProfile: 'cloudflare',
  commitSha: process.env.M14U_WORKER_COMMIT_SHA || 'dev',
  capabilities: WORKER_CAPABILITIES,
});

export async function handleJioSaavnWorker(url, method, signal) {
  const target = url.pathname.replace(/^\/api\/jiosaavn\//, '/api/') + url.search;
  const result = await router.handle({ url: target, method, signal });
  return new Response(result.body ?? null, { status: result.status, headers: result.headers });
}
