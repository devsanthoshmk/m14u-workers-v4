import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runCloudflareAtomicDeploy } from './ci/cloudflare-atomic.mjs';
import { runRenderAtomicDeploy } from './ci/render-atomic.mjs';
import { runVercelAtomicDeploy } from './ci/vercel-atomic.mjs';
import { verifyCloudflareLive } from './ci/verify-live.mjs';

test('Cloudflare ACID deploy aborts before touching Pages or Worker when versions upload fails', async () => {
  const calls = [];
  await assert.rejects(
    runCloudflareAtomicDeploy({
      cfApi: {
        getLivePagesDeploymentId: async () => 'pages-prev',
        getLiveWorkerVersionId: async () => 'worker-prev',
        rollbackPages: async () => calls.push('rollbackPages'),
      },
      wrangler: {
        uploadWorkerVersion: async () => {
          calls.push('uploadWorker');
          throw new Error('bundle failed');
        },
        deployPages: async () => calls.push('deployPages'),
        deployWorkerVersion: async () => calls.push('deployWorker'),
        rollbackWorker: async () => calls.push('rollbackWorker'),
      },
      verifyLive: async () => calls.push('verifyLive'),
      commitHash: '1234567890',
      log: () => {},
    }),
    /bundle failed/,
  );
  assert.deepEqual(calls, ['uploadWorker']);
});

test('Cloudflare ACID deploy never promotes Worker if Pages deploy fails', async () => {
  const calls = [];
  let pagesLiveId = 'pages-prev';
  await assert.rejects(
    runCloudflareAtomicDeploy({
      cfApi: {
        getLivePagesDeploymentId: async () => pagesLiveId,
        getLiveWorkerVersionId: async () => 'worker-prev',
        rollbackPages: async (_project, id) => {
          calls.push(`rollbackPages:${id}`);
          pagesLiveId = id;
        },
      },
      wrangler: {
        uploadWorkerVersion: async () => {
          calls.push('uploadWorker');
          return 'worker-next';
        },
        deployPages: async () => {
          calls.push('deployPages');
          pagesLiveId = 'pages-broken';
          throw new Error('Pages upload failed');
        },
        deployWorkerVersion: async () => calls.push('deployWorker'),
        rollbackWorker: async () => calls.push('rollbackWorker'),
      },
      verifyLive: async () => calls.push('verifyLive'),
      commitHash: '1234567890',
      log: () => {},
    }),
    /Pages upload failed.*Rolled back cleanly \(pages=true, worker=false\)/,
  );
  assert.deepEqual(calls, ['uploadWorker', 'deployPages', 'rollbackPages:pages-prev']);
  assert.equal(pagesLiveId, 'pages-prev');
});

test('Cloudflare ACID deploy rolls back BOTH Pages and Worker if Worker promotion fails after Pages succeeded', async () => {
  const calls = [];
  let pagesLiveId = 'pages-prev';
  await assert.rejects(
    runCloudflareAtomicDeploy({
      cfApi: {
        getLivePagesDeploymentId: async () => pagesLiveId,
        getLiveWorkerVersionId: async () => 'worker-prev',
        rollbackPages: async (_project, id) => {
          calls.push(`rollbackPages:${id}`);
          pagesLiveId = id;
        },
      },
      wrangler: {
        uploadWorkerVersion: async () => 'worker-next',
        deployPages: async () => {
          calls.push('deployPages');
          pagesLiveId = 'pages-next';
        },
        deployWorkerVersion: async () => {
          calls.push('deployWorker');
          throw new Error('Worker promotion failed');
        },
        rollbackWorker: async ({ versionId }) => calls.push(`rollbackWorker:${versionId}`),
      },
      verifyLive: async () => calls.push('verifyLive'),
      commitHash: '1234567890',
      log: () => {},
    }),
    /Worker promotion failed.*Rolled back cleanly \(pages=true, worker=true\)/,
  );
  assert.deepEqual(calls, [
    'deployPages',
    'deployWorker',
    'rollbackWorker:worker-prev',
    'rollbackPages:pages-prev',
  ]);
});

test('Cloudflare ACID deploy rolls back BOTH Pages and Worker if live contract verification fails', async () => {
  const calls = [];
  let pagesLiveId = 'pages-prev';
  await assert.rejects(
    runCloudflareAtomicDeploy({
      cfApi: {
        getLivePagesDeploymentId: async () => pagesLiveId,
        getLiveWorkerVersionId: async () => 'worker-prev',
        rollbackPages: async (_project, id) => {
          calls.push(`rollbackPages:${id}`);
          pagesLiveId = id;
        },
      },
      wrangler: {
        uploadWorkerVersion: async () => 'worker-next',
        deployPages: async () => {
          calls.push('deployPages');
          pagesLiveId = 'pages-next';
        },
        deployWorkerVersion: async ({ versionId }) => calls.push(`deployWorker:${versionId}`),
        rollbackWorker: async ({ versionId }) => calls.push(`rollbackWorker:${versionId}`),
      },
      verifyLive: async () => {
        calls.push('verifyLive');
        throw new Error('Pages bundle still references retired Worker route "saavn-recommendations"');
      },
      commitHash: '1234567890',
      log: () => {},
    }),
    /saavn-recommendations.*Rolled back cleanly \(pages=true, worker=true\)/,
  );
  assert.deepEqual(calls, [
    'deployPages',
    'deployWorker:worker-next',
    'verifyLive',
    'rollbackWorker:worker-prev',
    'rollbackPages:pages-prev',
  ]);
});

test('Cloudflare ACID deploy commits cleanly when Pages, Worker, and verification succeed', async () => {
  const result = await runCloudflareAtomicDeploy({
    cfApi: {
      getLivePagesDeploymentId: async () => 'pages-prev',
      getLiveWorkerVersionId: async () => 'worker-prev',
      rollbackPages: async () => assert.fail('Should not roll back on success'),
    },
    wrangler: {
      uploadWorkerVersion: async () => 'worker-next',
      deployPages: async () => 'ok',
      deployWorkerVersion: async () => 'ok',
      rollbackWorker: async () => assert.fail('Should not roll back on success'),
    },
    verifyLive: async () => ({ bundlePath: '/assets/index-new.js' }),
    commitHash: '1234567890',
    log: () => {},
  });
  assert.equal(result.status, 'committed');
  assert.equal(result.verified.bundlePath, '/assets/index-new.js');
});

test('verifyCloudflareLive fails when live Pages bundle still calls retired /api/saavn-recommendations', async () => {
  await assert.rejects(
    verifyCloudflareLive({
      expectedManifestVersion: 3,
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url) => {
        if (url.includes('/?_ci=')) {
          return new Response('<script type="module" src="/assets/index-old.js"></script>', { status: 200 });
        }
        if (url.endsWith('/assets/index-old.js')) {
          return new Response('const API="https://m14u-api.sanpro.workers.dev";xr("saavn-recommendations");', { status: 200 });
        }
        throw new Error(`Unexpected URL: ${url}`);
      },
    }),
    /retired Worker route "saavn-recommendations"/,
  );
});

test('verifyCloudflareLive accepts empty recommendations and rejects malformed responses', async () => {
  let recommendations = [];
  const verify = () => verifyCloudflareLive({
    expectedManifestVersion: 3,
    retryOptions: { attempts: 1 },
    fetchImpl: async (url) => {
      const { pathname, searchParams } = new URL(url);
      switch (pathname) {
        case '/': return new Response('<script src="/assets/index-new.js"></script>');
        case '/assets/index-new.js': return new Response('https://m14u-api.sanpro.workers.dev');
        case '/resolvers/v2/manifest.json': return Response.json({ version: 3 });
        case '/api/search': return Response.json([{ id: searchParams.has('catalog') ? 'youtube-id' : 'audius:ng9rl' }]);
        case '/api/search-discovery': return Response.json({ openCatalog: true, tracks: [{ id: 'audius:ng9rl' }] });
        case '/api/open-recommendations': return Response.json(recommendations);
        case '/api/stream': return Response.json({ adaptiveFormats: [{}] });
        case '/api/up-next': return Response.json([{ id: 'next-id' }]);
        case '/api/saavn-recommendations': return new Response(null, { status: 404 });
        default: throw new Error(`Unexpected URL: ${url}`);
      }
    },
  });

  assert.equal((await verify()).openRecsCount, 0);
  recommendations = { tracks: [] };
  await assert.rejects(verify(), /must return a track array/);
  recommendations = [null];
  await assert.rejects(verify(), /returned a track without an ID/);
});

test('Vercel and Render atomic deploys roll back when live verification fails', async () => {
  const vercelCalls = [];
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app' }),
        rollbackToDeployment: async (id) => vercelCalls.push(`rollback:${id}`),
      },
      deployProd: async () => vercelCalls.push('deploy'),
      verifyLive: async () => { throw new Error('302 missing'); },
      log: () => {},
    }),
    /rolled back to dpl_prev.*302 missing/,
  );
  assert.deepEqual(vercelCalls, ['deploy', 'rollback:dpl_prev']);

  const renderCalls = [];
  let deploySeq = 0;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        getLatestLiveDeploy: async () => ({ id: 'dep-prev', commitId: 'prevsha' }),
        triggerDeploy: async ({ commitId }) => {
          renderCalls.push(`trigger:${commitId}`);
          return `dep-${++deploySeq}`;
        },
        getDeploy: async (id) => ({ id, status: 'live' }),
      },
      commitHash: 'newsha',
      pollOptions: { pollMs: 0, timeoutMs: 1000 },
      verifyLive: async () => {
        if (deploySeq === 1) throw new Error('Render audio 502');
        renderCalls.push('verified-rollback');
        return { songId: 'abc' };
      },
      log: () => {},
    }),
    /rolled back to prevsha.*Render audio 502/,
  );
  assert.deepEqual(renderCalls, ['trigger:newsha', 'trigger:prevsha', 'verified-rollback']);
});
