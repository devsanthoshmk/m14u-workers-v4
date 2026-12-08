import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { verifyCloudflareLive } from './verify-live.mjs';

const CF_API = 'https://api.cloudflare.com/client/v4';

export function createCloudflareClient({ accountId, apiToken, fetchImpl = fetch }) {
  async function request(path, init = {}) {
    const res = await fetchImpl(`${CF_API}/accounts/${accountId}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiToken}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
    });
    const payload = await res.json();
    if (!res.ok || payload?.success === false) {
      const msg = payload?.errors?.map(e => `${e.code}:${e.message}`).join('; ') || `HTTP ${res.status}`;
      throw new Error(`Cloudflare API ${path} failed: ${msg}`);
    }
    return payload.result;
  }

  return {
    async getLivePagesDeploymentId(projectName) {
      const project = await request(`/pages/projects/${projectName}`);
      if (project?.canonical_deployment?.id) return project.canonical_deployment.id;
      const deployments = await request(`/pages/projects/${projectName}/deployments?env=production`);
      const live = (deployments ?? []).find(d => d?.latest_stage?.status === 'success');
      if (!live?.id) throw new Error(`No existing production Pages deployment found for ${projectName}`);
      return live.id;
    },
    async rollbackPages(projectName, deploymentId) {
      return request(`/pages/projects/${projectName}/deployments/${deploymentId}/rollback`, { method: 'POST' });
    },
    async getLiveWorkerVersionId(workerName) {
      const data = await request(`/workers/scripts/${workerName}/deployments`);
      const latest = data?.deployments?.[0];
      const versions = latest?.versions ?? [];
      if (versions.length !== 1 || !versions[0]?.version_id) {
        throw new Error(`Expected single active Worker version for ${workerName}, found ${versions.length}`);
      }
      return versions[0].version_id;
    },
    async getLatestWorkerVersionId(workerName) {
      const data = await request(`/workers/scripts/${workerName}/versions?limit=1`);
      const id = data?.items?.[0]?.id;
      if (!id) throw new Error(`Unable to find uploaded Worker version for ${workerName}`);
      return id;
    },
    async deployWorkerVersion(workerName, versionId, message) {
      return request(`/workers/scripts/${workerName}/deployments`, {
        method: 'POST',
        body: JSON.stringify({
          strategy: 'percentage',
          versions: [{ version_id: versionId, percentage: 100 }],
          annotations: { 'workers/message': message },
        }),
      });
    },
  };
}

export function createWranglerRunner({ cwd, env = process.env }) {
  const run = (args) => execFileSync('npx', ['--yes', 'wrangler@4.54.0', ...args], {
    cwd,
    env,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  return {
    uploadWorkerVersion({ tag, message, commitHash }) {
      const out = run([
        'versions', 'upload', '--env=', `--tag=${tag}`, `--message=${message}`,
        '--define', `process.env.M14U_WORKER_COMMIT_SHA:${JSON.stringify(commitHash)}`,
      ]);
      const match = out.match(/Worker Version ID:\s*([0-9a-f-]{36})/i);
      return match ? match[1] : null;
    },
    deployPages({ distDir, projectName, commitHash, commitMessage }) {
      return run([
        'pages', 'deploy', distDir,
        `--project-name=${projectName}`,
        '--branch=main',
        `--commit-hash=${commitHash}`,
        `--commit-message=${commitMessage}`,
      ]);
    },
    deployWorkerVersion({ workerName, versionId, message }) {
      return run(['versions', 'deploy', `${versionId}@100%`, `--name=${workerName}`, `--message=${message}`, '--yes']);
    },
    rollbackWorker({ workerName, versionId, message }) {
      return run(['rollback', versionId, `--name=${workerName}`, `--message=${message}`, '--yes']);
    },
  };
}

export async function runCloudflareAtomicDeploy({
  cfApi,
  wrangler,
  verifyLive,
  pagesProject = 'm14u',
  workerName = 'm14u-api',
  distDir = 'dist',
  commitHash = 'local',
  log = console.log,
}) {
  const shortSha = commitHash.slice(0, 7);
  log(`[cf-tx] BEGIN: capturing pre-deploy production state for ${pagesProject} + ${workerName}`);
  const prevPagesDeploymentId = await cfApi.getLivePagesDeploymentId(pagesProject);
  const prevWorkerVersionId = await cfApi.getLiveWorkerVersionId(workerName);
  log(`[cf-tx] SNAPSHOT: prevPages=${prevPagesDeploymentId}, prevWorker=${prevWorkerVersionId}`);

  log('[cf-tx] PREPARE: uploading candidate Worker version (0% traffic)');
  let candidateVersionId = await wrangler.uploadWorkerVersion({
    tag: `sha-${shortSha}`,
    message: `CI prepare ${commitHash}`,
    commitHash,
  });
  if (!candidateVersionId) {
    candidateVersionId = await cfApi.getLatestWorkerVersionId(workerName);
  }
  log(`[cf-tx] PREPARED: candidateWorker=${candidateVersionId}`);

  let pagesMutated = false;
  let workerMutated = false;

  try {
    log('[cf-tx] COMMIT 1/2: deploying Pages...');
    pagesMutated = true;
    await wrangler.deployPages({
      distDir,
      projectName: pagesProject,
      commitHash,
      commitMessage: `CI deploy ${shortSha}`,
    });

    log('[cf-tx] COMMIT 2/2: promoting Worker version to 100%...');
    workerMutated = true;
    await wrangler.deployWorkerVersion({
      workerName,
      versionId: candidateVersionId,
      message: `CI commit ${shortSha}`,
    });

    log('[cf-tx] VERIFY: checking live Pages + Worker contract...');
    const verified = await verifyLive();
    log('[cf-tx] COMMITTED: both Pages and Worker verified live');
    return {
      status: 'committed',
      prevPagesDeploymentId,
      prevWorkerVersionId,
      candidateVersionId,
      verified,
    };
  } catch (error) {
    log(`[cf-tx] ERROR: ${error.message}`);
    const rollbackErrors = [];
    const rolledBack = { pages: false, worker: false };

    if (workerMutated) {
      try {
        log(`[cf-tx] ROLLBACK Worker -> ${prevWorkerVersionId}`);
        await wrangler.rollbackWorker({
          workerName,
          versionId: prevWorkerVersionId,
          message: `CI rollback for failed ${shortSha}`,
        });
        rolledBack.worker = true;
      } catch (rbErr) {
        try {
          await cfApi.deployWorkerVersion(workerName, prevWorkerVersionId, `CI API rollback for failed ${shortSha}`);
          rolledBack.worker = true;
        } catch (apiErr) {
          rollbackErrors.push(`Worker rollback failed (${rbErr.message}; API: ${apiErr.message})`);
        }
      }
    }

    if (pagesMutated) {
      try {
        const currentPagesId = await cfApi.getLivePagesDeploymentId(pagesProject);
        if (currentPagesId !== prevPagesDeploymentId) {
          log(`[cf-tx] ROLLBACK Pages -> ${prevPagesDeploymentId}`);
          await cfApi.rollbackPages(pagesProject, prevPagesDeploymentId);
        } else {
          log('[cf-tx] Pages canonical deployment unchanged; no Pages rollback required');
        }
        rolledBack.pages = true;
      } catch (rbErr) {
        rollbackErrors.push(`Pages rollback failed (${rbErr.message})`);
      }
    }

    const rollbackSummary = rollbackErrors.length > 0
      ? `ROLLBACK INCOMPLETE: ${rollbackErrors.join(' | ')}`
      : `Rolled back cleanly (pages=${rolledBack.pages}, worker=${rolledBack.worker})`;
    const wrapped = new Error(`Cloudflare atomic deploy failed: ${error.message}. ${rollbackSummary}`);
    wrapped.cause = error;
    wrapped.rolledBack = rolledBack;
    wrapped.rollbackErrors = rollbackErrors;
    throw wrapped;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const accountId = process.env.CLOUDFLARE_ACCOUNT_ID;
  const apiToken = process.env.CLOUDFLARE_API_TOKEN;
  if (!accountId || !apiToken) {
    console.error('Missing CLOUDFLARE_ACCOUNT_ID or CLOUDFLARE_API_TOKEN');
    process.exit(1);
  }
  const cwd = process.cwd();
  const manifest = JSON.parse(readFileSync(join(cwd, 'public/resolvers/v2/manifest.json'), 'utf8'));
  const cfApi = createCloudflareClient({ accountId, apiToken });
  const wrangler = createWranglerRunner({ cwd });
  const pagesHtml = readFileSync(join(cwd, 'dist/index.html'), 'utf8');
  const expectedPagesBundlePath = pagesHtml.match(/src="(\/assets\/[^"]+\.js)"/)?.[1];
  if (!expectedPagesBundlePath) throw new Error('Built Pages HTML missing main bundle path');
  const commitHash = process.env.GITHUB_SHA || 'manual';
  const result = await runCloudflareAtomicDeploy({
    cfApi,
    wrangler,
    commitHash,
    verifyLive: () => verifyCloudflareLive({
      expectedManifestVersion: manifest.version,
      expectedPagesBundlePath,
      expectedWorkerCommit: commitHash,
      requireJioSaavnFallback: true,
    }),
  });
  console.log(JSON.stringify(result));
}
