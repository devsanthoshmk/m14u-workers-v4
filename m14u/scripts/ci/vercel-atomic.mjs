import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
import { verifyJioSaavnLive } from './verify-live.mjs';

const VERCEL_API = 'https://api.vercel.com';

export function createVercelClient({ token, teamId, projectId, fetchImpl = fetch }) {
  async function request(path, init = {}) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetchImpl(`${VERCEL_API}${path}${sep}teamId=${encodeURIComponent(teamId)}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      throw new Error(`Vercel API ${path} failed (${res.status}): ${payload?.error?.message || res.statusText}`);
    }
    return payload;
  }

  return {
    async getLiveProductionDeployment() {
      const data = await request(`/v6/deployments?projectId=${encodeURIComponent(projectId)}&target=production&state=READY&limit=1`);
      const current = data?.deployments?.[0];
      if (!current?.uid) throw new Error('No READY Vercel production deployment found');
      return { id: current.uid, url: current.url };
    },
    async rollbackToDeployment(deploymentId) {
      return request(`/v9/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`, {
        method: 'POST',
      });
    },
  };
}

export async function runVercelAtomicDeploy({
  vercelApi,
  deployProd,
  rollbackCli,
  verifyLive,
  log = console.log,
}) {
  log('[vercel] Capturing current production deployment...');
  const previous = await vercelApi.getLiveProductionDeployment();
  log(`[vercel] Snapshot: ${previous.id} (${previous.url})`);

  let deployed = false;
  try {
    deployed = true;
    log('[vercel] Deploying jiosaavn/jiosaavn-api to production...');
    await deployProd();
    log('[vercel] Verifying live search + 302 redirect + 206 byte range...');
    const verified = await verifyLive();
    log('[vercel] Deployed and verified');
    return { status: 'committed', previous, verified };
  } catch (error) {
    log(`[vercel] ERROR: ${error.message}`);
    if (deployed) {
      try {
        log(`[vercel] Rolling back to ${previous.id}...`);
        await vercelApi.rollbackToDeployment(previous.id);
      } catch (apiErr) {
        if (rollbackCli) {
          await rollbackCli(previous.url);
        } else {
          throw new Error(`Vercel deploy failed (${error.message}) and rollback failed (${apiErr.message})`);
        }
      }
    }
    throw new Error(`Vercel atomic deploy failed and rolled back to ${previous.id}: ${error.message}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.VERCEL_TOKEN;
  const teamId = process.env.VERCEL_ORG_ID;
  const projectId = process.env.VERCEL_PROJECT_ID;
  const scope = process.env.VERCEL_SCOPE || 'devsanthoshmks-projects';
  if (!token || !teamId || !projectId) {
    console.error('Missing VERCEL_TOKEN, VERCEL_ORG_ID, or VERCEL_PROJECT_ID');
    process.exit(1);
  }
  const vercelApi = createVercelClient({ token, teamId, projectId });
  const runVercel = (args) => execFileSync('npx', ['--yes', 'vercel@54.4.1', ...args], {
    stdio: 'inherit',
  });
  const result = await runVercelAtomicDeploy({
    vercelApi,
    deployProd: () => runVercel(['deploy', '--cwd', 'jiosaavn/jiosaavn-api', '--scope', scope, '--prod', '--yes', '--token', token]),
    rollbackCli: (url) => runVercel(['rollback', url, '--scope', scope, '--yes', '--token', token]),
    verifyLive: () => verifyJioSaavnLive({
      origin: 'https://m14u-jiosaavn.vercel.app',
      mode: 'vercel',
      runId: `${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || '1'}`,
    }),
  });
  console.log(JSON.stringify(result));
}
