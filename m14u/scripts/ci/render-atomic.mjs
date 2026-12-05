import { pathToFileURL } from 'node:url';
import { verifyJioSaavnLive } from './verify-live.mjs';

const RENDER_API = 'https://api.render.com/v1';

export function createRenderClient({ apiKey, serviceId, fetchImpl = fetch }) {
  async function request(path, init = {}) {
    const res = await fetchImpl(`${RENDER_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Render API ${path} failed (${res.status}): ${payload?.message || res.statusText}`);
    }
    return payload;
  }

  return {
    async getLatestLiveDeploy() {
      const items = await request(`/services/${encodeURIComponent(serviceId)}/deploys?limit=10`);
      const entry = (Array.isArray(items) ? items : [])
        .map(item => item?.deploy ?? item)
        .find(deploy => deploy?.status === 'live');
      if (!entry?.id || !entry?.commit?.id) {
        throw new Error('No previous live Render deploy with commit ID found');
      }
      return { id: entry.id, commitId: entry.commit.id };
    },
    async triggerDeploy({ commitId }) {
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/deploys`, {
        method: 'POST',
        body: JSON.stringify({ clearCache: 'do_not_clear', ...(commitId ? { commitId } : {}) }),
      });
      const deploy = payload?.deploy ?? payload;
      if (!deploy?.id) throw new Error('Render triggerDeploy returned no deploy ID');
      return deploy.id;
    },
    async getDeploy(deployId) {
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}`);
      return payload?.deploy ?? payload;
    },
  };
}

async function waitForDeploy(renderApi, deployId, { pollMs = 10_000, timeoutMs = 12 * 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const deploy = await renderApi.getDeploy(deployId);
    if (deploy.status === 'live') return deploy;
    if (['build_failed', 'update_failed', 'canceled', 'deactivated'].includes(deploy.status)) {
      throw new Error(`Render deploy ${deployId} ended with status "${deploy.status}"`);
    }
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
  throw new Error(`Render deploy ${deployId} timed out`);
}

export async function runRenderAtomicDeploy({
  renderApi,
  commitHash,
  verifyLive,
  pollOptions,
  log = console.log,
}) {
  log('[render] Capturing current live Render deploy...');
  const previous = await renderApi.getLatestLiveDeploy();
  log(`[render] Snapshot: deploy=${previous.id}, commit=${previous.commitId}`);

  log(`[render] Triggering Render deploy for commit ${commitHash}...`);
  const deployId = await renderApi.triggerDeploy({ commitId: commitHash });
  let wentLive = false;

  try {
    await waitForDeploy(renderApi, deployId, pollOptions);
    wentLive = true;
    log('[render] Deploy is live; running health, search, CORS, and audio range checks...');
    const verified = await verifyLive();
    log('[render] Deployed and verified');
    return { status: 'committed', deployId, previous, verified };
  } catch (error) {
    log(`[render] ERROR: ${error.message}`);
    if (wentLive) {
      log(`[render] Rolling back by redeploying previous live commit ${previous.commitId}...`);
      const rbDeployId = await renderApi.triggerDeploy({ commitId: previous.commitId });
      await waitForDeploy(renderApi, rbDeployId, pollOptions);
      await verifyLive();
    }
    throw new Error(`Render deploy failed${wentLive ? ` and rolled back to ${previous.commitId}` : ''}: ${error.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = process.env.RENDER_API_KEY;
  const serviceId = process.env.RENDER_SERVICE_ID;
  if (!apiKey || !serviceId) {
    console.error('Missing RENDER_API_KEY or RENDER_SERVICE_ID');
    process.exit(1);
  }
  const renderApi = createRenderClient({ apiKey, serviceId });
  const result = await runRenderAtomicDeploy({
    renderApi,
    commitHash: process.env.GITHUB_SHA,
    verifyLive: () => verifyJioSaavnLive({
      origin: 'https://m14u-jiosaavn.onrender.com',
      mode: 'render',
      runId: `${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || '1'}`,
      retryOptions: { attempts: 6, delayMs: 5000 },
    }),
  });
  console.log(JSON.stringify(result));
}
