import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { test } from 'node:test';
import { createRouter } from '../jiosaavn/core/routes.mjs';
import { createWebServer } from '../jiosaavn/web.mjs';
import {
  createLiveCdnResponder,
  htmlJsonResponse,
  jsonResponse,
  makeLiveBrowseModules,
  makeLiveChannelDetails,
  makeLiveCharts,
  makeLiveLaunchData,
  makeLiveSongRaw,
  makeLiveTrending,
} from '../jiosaavn/test/fixtures/live-scrubbed.mjs';
import { runCloudflareAtomicDeploy } from './ci/cloudflare-atomic.mjs';
import { assertMainFreshness, detectTargets, parseNulSeparatedPaths } from './ci/detect-targets.mjs';
import {
  createRenderClient,
  extractRenderServiceConfig,
  runRenderAtomicDeploy,
} from './ci/render-atomic.mjs';
import { createVercelClient, runVercelAtomicDeploy, runVercelCli } from './ci/vercel-atomic.mjs';
import { probeOriginProfile, redactSecrets, verifyCloudflareLive, verifyJioSaavnLive } from './ci/verify-live.mjs';

test('Cloudflare leaves production untouched when the candidate upload or freshness check fails', async () => {
  const calls = [];
  const deploy = ({ uploadWorkerVersion, checkFreshness }) => runCloudflareAtomicDeploy({
    cfApi: {
      getLivePagesDeploymentId: async () => 'pages-prev',
      getLiveWorkerVersionId: async () => 'worker-prev',
      rollbackPages: async () => calls.push('rollbackPages'),
    },
    wrangler: {
      uploadWorkerVersion: async () => {
        calls.push('uploadWorker');
        return uploadWorkerVersion();
      },
      deployPages: async () => calls.push('deployPages'),
      deployWorkerVersion: async () => calls.push('deployWorker'),
      rollbackWorker: async () => calls.push('rollbackWorker'),
    },
    verifyLive: async () => calls.push('verifyLive'),
    checkFreshness,
    commitHash: '1234567890',
    log: () => {},
  });

  await assert.rejects(deploy({ uploadWorkerVersion: () => { throw new Error('bundle failed'); } }), /bundle failed/);
  await assert.rejects(deploy({ uploadWorkerVersion: () => null }), /did not return a version ID/);
  await assert.rejects(deploy({
    uploadWorkerVersion: () => 'worker-candidate',
    checkFreshness: () => {
      throw new Error('main advanced during upload');
    },
  }), /main advanced during upload/);
  assert.deepEqual(calls, ['uploadWorker', 'uploadWorker', 'uploadWorker']);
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
  let audioLocation = 'https://aac.saavncdn.com/sample.mp4';
  const verify = () => verifyCloudflareLive({
    expectedManifestVersion: 3,
    expectedWorkerCommit: 'worker-sha',
    requireJioSaavnFallback: true,
    retryOptions: { attempts: 1 },
    fetchImpl: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      switch (pathname) {
        case '/': return new Response('<script src="/assets/index-new.js"></script>');
        case '/assets/index-new.js': return new Response('https://m14u-api.sanpro.workers.dev');
        case '/resolvers/v2/manifest.json': return Response.json({ version: 3 });
        case '/api/jiosaavn/version': return Response.json({ data: {
          mode: 'redirect', contractVersion: 1, commit: 'worker-sha',
          capabilities: ['search', 'trending', 'browse', 'lyrics', 'catalog-search', 'audio', 'suggestions'],
        } });
        case '/api/jiosaavn/search/songs': return Response.json({ success: true, data: { results: [{ id: 'aRZbUYD7' }] } });
        case '/api/jiosaavn/songs/aRZbUYD7/lyrics': return Response.json({ success: true, data: { id: 'aRZbUYD7', lyrics: 'Lyrics' } });
        case '/api/jiosaavn/audio/aRZbUYD7': {
          assert.equal(init.method, 'HEAD');
          assert.equal(init.redirect, 'manual');
          return new Response(null, { status: 302, headers: { location: audioLocation } });
        }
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
  audioLocation = 'https://aac.saavncdn.com.invalid/sample.mp4';
  await assert.rejects(verify(), /audio must target the approved CDN/);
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

test('detectTargets enforces prepare/cutover/unified gates, renames, bad base, stale dispatch, and docs-only skips', () => {
  // NUL-separated paths preserve spaces and deleted+added rename pairs
  const parsed = parseNulSeparatedPaths('m14u/jiosaavn/jiosaavn-api/old file.js\0docs/moved.md\0');
  assert.deepEqual(parsed, ['m14u/jiosaavn/jiosaavn-api/old file.js', 'docs/moved.md']);

  // The shared core affects the Worker in prepare mode, while standalone deployments remain gated.
  const prepareCore = detectTargets({
    eventName: 'push',
    beforeSha: '1111111111111111111111111111111111111111',
    changedFiles: ['m14u/jiosaavn/core/routes.mjs'],
    migrationMode: 'prepare',
  });
  assert.equal(prepareCore.shouldDeploy, true);
  assert.equal(prepareCore.deployCloudflare, true);
  assert.equal(prepareCore.deployVercel, false);
  assert.equal(prepareCore.deployRender, false);
  assert.equal(prepareCore.vercelDir, 'jiosaavn/jiosaavn-api');

  const prepareLegacyVercel = detectTargets({
    eventName: 'push',
    beforeSha: '1111111111111111111111111111111111111111',
    changedFiles: parsed,
    migrationMode: 'prepare',
  });
  assert.equal(prepareLegacyVercel.deployVercel, false);
  assert.equal(prepareLegacyVercel.deployRender, false);
  assert.equal(prepareLegacyVercel.deployCloudflare, false);
  assert.equal(prepareLegacyVercel.shouldDeploy, false);

  // Docs, AGENTS.md, capture tools, and *.md under jiosaavn/, web/, scripts/ skip all deploys even in unified mode
  const docsOnly = detectTargets({
    eventName: 'push',
    beforeSha: '1111111111111111111111111111111111111111',
    changedFiles: [
      'docs/SETUP.md',
      'm14u/jiosaavn/AGENTS.md',
      'm14u/jiosaavn/README.md',
      'm14u/web/NOTES.md',
      'm14u/scripts/GUIDE.md',
      'm14u/jiosaavn/scripts/diagnose-saavn.mjs',
    ],
    migrationMode: 'unified',
  });
  assert.equal(docsOnly.shouldDeploy, false);

  // Shared core and workflow changes select all three targets in unified mode.
  const unifiedCore = detectTargets({
    eventName: 'push',
    beforeSha: '1111111111111111111111111111111111111111',
    changedFiles: ['m14u/jiosaavn/core/des.mjs'],
    migrationMode: 'unified',
  });
  assert.deepEqual(
    { cf: unifiedCore.deployCloudflare, v: unifiedCore.deployVercel, r: unifiedCore.deployRender },
    { cf: true, v: true, r: true },
  );
  assert.equal(unifiedCore.vercelDir, 'jiosaavn');
  assert.equal(unifiedCore.vercelProfile, 'unified-baseline');

  const unifiedWorkflow = detectTargets({
    eventName: 'push',
    beforeSha: '1111111111111111111111111111111111111111',
    changedFiles: ['.github/workflows/deploy.yml'],
    migrationMode: 'unified',
  });
  assert.deepEqual(
    { cf: unifiedWorkflow.deployCloudflare, v: unifiedWorkflow.deployVercel, r: unifiedWorkflow.deployRender },
    { cf: true, v: true, r: true },
  );

  // Bad / zero base SHA conservatively selects all targets under the gate
  const badBase = detectTargets({
    eventName: 'push',
    beforeSha: '0000000000000000000000000000000000000000',
    migrationMode: 'unified',
  });
  assert.deepEqual(
    { cf: badBase.deployCloudflare, v: badBase.deployVercel, r: badBase.deployRender },
    { cf: true, v: true, r: true },
  );

  // Cutover gates block the closed origin on dispatch and close push deploys
  const blockedVercel = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'vercel',
    migrationMode: 'render-cutover',
  });
  assert.match(blockedVercel.error, /render-cutover/);
  assert.equal(blockedVercel.shouldDeploy, false);

  const allowedRenderCutover = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'render',
    migrationMode: 'render-cutover',
    preConfigDeployId: 'dep_pre',
    preConfigProfile: 'legacy',
  });
  assert.equal(allowedRenderCutover.error, null);
  assert.equal(allowedRenderCutover.deployRender, true);
  assert.equal(allowedRenderCutover.renderProfile, 'unified-baseline');

  const missingPreConfigCutover = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'render',
    migrationMode: 'render-cutover',
    preConfigDeployId: '',
    preConfigProfile: 'none',
  });
  assert.match(missingPreConfigCutover.error, /pre_config_deploy_id and pre_config_profile/);
  assert.equal(missingPreConfigCutover.shouldDeploy, false);

  const blockedRender = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'all',
    migrationMode: 'vercel-cutover',
  });
  assert.match(blockedRender.error, /vercel-cutover/);

  // Stale dispatch, PR, and dry_run
  const staleDispatch = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'oldsha1',
    liveMainSha: 'newsha2',
    dispatchTarget: 'render',
    migrationMode: 'render-cutover',
  });
  assert.match(staleDispatch.error, /Stale workflow_dispatch/);
  assert.throws(() => assertMainFreshness({ eventSha: 'oldsha1', liveMainSha: 'newsha2', target: 'vercel' }), /Stale run/);

  assert.equal(detectTargets({ eventName: 'pull_request', changedFiles: ['m14u/web/App.tsx'] }).shouldDeploy, false);
  assert.equal(detectTargets({ eventName: 'workflow_dispatch', dryRun: true, dispatchTarget: 'all' }).shouldDeploy, false);
  assert.equal(detectTargets({
    beforeSha: 'a'.repeat(40),
    migrationMode: 'unified',
    changedFiles: [
      'm14u/jiosaavn/test/fixtures/live-scrubbed.mjs',
      'm14u/jiosaavn/render/web.test.mjs',
      'm14u/scripts/deploy-atomic.test.mjs',
      'm14u/scripts/saavn-live.integration.mjs',
    ],
  }).shouldDeploy, false);
});

test('createVercelClient resolves serving alias via /v4/aliases + /v13/deployments and rejects project mismatches', async () => {
  const client = createVercelClient({
    token: 'tok',
    teamId: 'team_1',
    projectId: 'prj_1',
    fetchImpl: async (url) => {
      if (url.includes('/v4/aliases/m14u-jiosaavn.vercel.app?teamId=team_1')) {
        return Response.json({ projectId: 'prj_1', deploymentId: 'dpl_live', alias: 'm14u-jiosaavn.vercel.app' });
      }
      if (url.includes('/v13/deployments/dpl_live?teamId=team_1')) {
        return Response.json({
          id: 'dpl_live',
          projectId: 'prj_1',
          url: 'm14u-jiosaavn-abc.vercel.app',
          readyState: 'READY',
          meta: { githubCommitSha: 'sha_live' },
        });
      }
      if (url.includes('/v4/aliases/wrong.vercel.app')) {
        return Response.json({ projectId: 'prj_other', deploymentId: 'dpl_x' });
      }
      throw new Error(`Unexpected URL ${url}`);
    },
  });

  const live = await client.getLiveProductionDeployment();
  assert.deepEqual(
    { id: live.id, readyState: live.readyState, commitSha: live.commitSha },
    { id: 'dpl_live', readyState: 'READY', commitSha: 'sha_live' },
  );
  await assert.rejects(client.getAliasPointer('wrong.vercel.app'), /projectId mismatch/);
});

test('runVercelAtomicDeploy handles staged verification, pre-promotion failure, and promote timeout + rollback to previous profile', async () => {
  // 1. Pre-promotion failure keeps previous alias intact and verifies with previousProfile
  let prePromoVerifyProfile = null;
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_next' }),
        getAliasPointer: async () => ({ deploymentId: 'dpl_prev', url: 'm14u-jiosaavn.vercel.app' }),
      },
      stageDeploy: async () => 'Preview: https://cand.vercel.app\n',
      promoteCli: async () => assert.fail('Should not promote if staged verification fails'),
      rollbackCli: async () => assert.fail('Should not rollback before promotion'),
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      protectionBypassSecret: 'secret-bypass',
      verifyStaged: async ({ requestHeaders, profile }) => {
        assert.equal(requestHeaders['x-vercel-protection-bypass'], 'secret-bypass');
        assert.equal(profile, 'unified-baseline');
        throw new Error('staged /api/version mismatch');
      },
      verifyLive: async ({ profile, requestHeaders }) => {
        assert.equal(requestHeaders, undefined);
        prePromoVerifyProfile = profile;
        return { ok: true };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_previous_still_serving' && /previous dpl_prev \(legacy\) still serving/.test(err.message),
  );
  assert.equal(prePromoVerifyProfile, 'legacy');

  // 2. Promote CLI timeout reconciles promoted alias, detects live failure, rolls back via rollbackCli, and verifies previous profile
  let activeAlias = 'dpl_prev';
  const calls = [];
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_next' }),
        getAliasPointer: async () => ({ deploymentId: activeAlias, url: 'm14u-jiosaavn.vercel.app' }),
      },
      stageDeploy: async () => 'https://cand.vercel.app',
      promoteCli: async (id) => {
        calls.push(`promote:${id}`);
        activeAlias = id;
        throw new Error('CLI timed out after promotion applied server-side');
      },
      rollbackCli: async (id) => {
        calls.push(`rollbackCli:${id}`);
        activeAlias = id;
      },
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      aliasPollOptions: { pollMs: 0, timeoutMs: 100 },
      reconcilePollOptions: { pollMs: 0, timeoutMs: 100 },
      verifyStaged: async ({ origin }) => {
        calls.push(`verifyStaged:${origin}`);
      },
      verifyLive: async ({ phase, profile }) => {
        calls.push(`verifyLive:${phase}:${profile}`);
        if (phase === 'candidate-live') throw new Error('public 302 failed');
        return { songId: 'ok' };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_restored_and_verified' && activeAlias === 'dpl_prev',
  );
  assert.deepEqual(calls, [
    'verifyStaged:https://cand.vercel.app',
    'promote:dpl_cand',
    'verifyLive:candidate-live:unified-baseline',
    'rollbackCli:dpl_prev',
    'verifyLive:rollback-previous:legacy',
  ]);
});

test('createRenderClient and runRenderAtomicDeploy handle active-deploy guard, lost POST watermark reconciliation, cancel race, and new rbDeploy.id', async () => {
  // 1. Client rejects pre-mutation when an unrelated deploy is active & verifies POST /rollback returns new ID
  const activeClient = createRenderClient({
    apiKey: 'rk',
    serviceId: 'srv_1',
    fetchImpl: async () => Response.json([{ deploy: { id: 'dep_busy', status: 'build_in_progress', commit: { id: 'c1' } } }]),
  });
  await assert.rejects(activeClient.getLatestLiveDeploy(), /already active/);

  const rbClient = createRenderClient({
    apiKey: 'rk',
    serviceId: 'srv_1',
    fetchImpl: async (url, init) => {
      if (url.endsWith('/rollback') && init.method === 'POST') {
        assert.deepEqual(JSON.parse(init.body), { deployId: 'dep_prev' });
        return Response.json({ id: 'dep_rb_new', status: 'update_in_progress' }, { status: 201 });
      }
      throw new Error(`Unexpected ${url}`);
    },
  });
  assert.equal(await rbClient.rollbackDeploy({ deployId: 'dep_prev' }), 'dep_rb_new');

  // 2. Lost POST response reconciles against watermark and commits
  let listCount = 0;
  const lostPostResult = await runRenderAtomicDeploy({
    renderApi: {
      listDeploys: async () => {
        listCount++;
        const base = [{ id: 'dep_prev', status: 'live', trigger: 'api', commitId: 'sha_prev', commit: { id: 'sha_prev' } }];
        if (listCount >= 2) {
          return [{ id: 'dep_adopted', status: 'build_in_progress', trigger: 'api', commit: { id: 'sha_next' } }, ...base];
        }
        return base;
      },
      triggerDeploy: async () => {
        throw new Error('socket hang up');
      },
      getDeploy: async (id) => ({ id, status: 'live', commit: { id: 'sha_next' } }),
      rollbackDeploy: async () => assert.fail('Should not roll back on reconciled commit'),
    },
    commitHash: 'sha_next',
    previousProfile: 'legacy',
    candidateProfile: 'unified-baseline',
    pollOptions: { pollMs: 0, timeoutMs: 100 },
    reconcilePollOptions: { pollMs: 0, timeoutMs: 100 },
    verifyLive: async ({ profile }) => {
      assert.equal(profile, 'unified-baseline');
      return { songId: 'ok' };
    },
    log: () => {},
  });
  assert.equal(lostPostResult.outcome, 'committed');
  assert.equal(lostPostResult.deployId, 'dep_adopted');

  // 3. Cancel race: timeout -> cancelDeploy -> raced to live -> POST /rollback polls NEW rbDeploy.id -> verifies previousProfile
  const raceCalls = [];
  let candStatus = 'build_in_progress';
  let rbPoll = 0;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          {
            id: candStatus === 'live' ? 'dep_cand' : 'dep_prev',
            status: 'live',
            commit: { id: candStatus === 'live' ? 'sha_next' : 'sha_prev' },
          },
        ],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async (id) => {
          if (id === 'dep_cand') return { id, status: candStatus, commit: { id: 'sha_next' } };
          if (id === 'dep_rb_new') {
            rbPoll++;
            return { id, status: rbPoll === 1 ? 'update_in_progress' : 'live', commit: { id: 'sha_prev' } };
          }
          throw new Error(`Unexpected deploy ${id}`);
        },
        cancelDeploy: async (id) => {
          raceCalls.push(`cancel:${id}`);
          candStatus = 'live'; // raced to live before cancel completed
          return { id, status: 'live' };
        },
        rollbackDeploy: async ({ deployId }) => {
          raceCalls.push(`rollback:${deployId}`);
          return 'dep_rb_new';
        },
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 0 },
      recoveryPollOptions: { pollMs: 1, timeoutMs: 500 },
      cancelPollOptions: { pollMs: 0, timeoutMs: 100 },
      verifyLive: async ({ phase, profile }) => {
        raceCalls.push(`verify:${phase}:${profile}`);
        return { songId: 'ok' };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_restored_and_verified' && err.result.rollbackDeployId === 'dep_rb_new',
  );
  assert.deepEqual(raceCalls, ['cancel:dep_cand', 'rollback:dep_prev', 'verify:rollback-previous:legacy']);

  // 4. Pre-promotion terminal failure verifies previousProfile without launching redundant rollback
  let prePromoVerify = null;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => 'dep_fail',
        getDeploy: async () => ({ id: 'dep_fail', status: 'pre_deploy_failed' }),
        rollbackDeploy: async () => assert.fail('Should not roll back when candidate failed before live'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 100 },
      verifyLive: async ({ phase, profile }) => {
        prePromoVerify = { phase, profile };
        return { songId: 'ok' };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_previous_still_serving',
  );
  assert.deepEqual(prePromoVerify, { phase: 'previous-still-serving', profile: 'legacy' });
});

test('verifyJioSaavnLive enforces strict Location allowlist, split runner-cdn-range, discovery checks, and Render ETag/416/If-Range', async () => {
  // 1. Rejects non-allowlisted Location without fetching it
  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://vercel.example',
      mode: 'vercel',
      profile: 'legacy',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url, init = {}) => {
        if (url.includes('/api/search/songs')) {
          return Response.json({ success: true, data: { results: [{ id: 'song1' }, { id: 'song2' }] } });
        }
        if (url.includes('/api/audio/song1') && init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-methods': 'GET, HEAD, OPTIONS',
              'access-control-allow-headers': 'Range, If-Range, Content-Type',
            },
          });
        }
        if (url.includes('/api/audio/song1')) {
          return new Response(null, {
            status: 302,
            headers: {
              'access-control-allow-origin': '*',
              location: 'https://aac.saavncdn.com:443/bad.mp4?token=secret_sig_123',
            },
          });
        }
        throw new Error(`Must not follow disallowed Location: ${url}`);
      },
    }),
    (err) => /strictly target https:\/\/aac\.saavncdn\.com/.test(err.message) && !err.message.includes('secret_sig_123'),
  );

  // 2. Vercel discovery profile: bypass header never sent to CDN/Render or redirected; runner 403 does not fail healthy origin unless strictCdn=true
  const makeVercelFetch = ({
    sameTrending = false,
    emptyGenres = false,
    emptyGenreItems = false,
    missingMultiTamil = false,
    missingBrowseMultiTamil = false,
    missingBrowseNoCookie = false,
    sameBrowse = false,
    allowMethods = 'GET, HEAD, OPTIONS',
    cdnBytes = null,
    cdnInitialEtag = '"cdn-etag-1"',
    cdnNonzeroEtag = '"cdn-etag-1"',
    rangedAudioStatus = 302,
    brokenChartPlaylist = false,
    brokenGenrePlaylist = false,
    failTrackAudioId = null,
  } = {}) => async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'aac.saavncdn.com') {
      assert.equal(init.headers?.['x-vercel-protection-bypass'], undefined);
      assert.equal(init.redirect, 'error');
      if (!cdnBytes) {
        return new Response(null, { status: 403 });
      }
      const range = init.headers?.Range || '';
      if (!range) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: {
            'content-type': 'audio/mp4',
            'content-length': '4096',
            etag: cdnInitialEtag,
          },
        });
      }
      if (range === 'bytes=0-1023') {
        return new Response(new Uint8Array(1024), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 0-1023/4096',
            'content-length': '1024',
            etag: '"cdn-etag-1"',
          },
        });
      }
      if (range === 'bytes=512-1023') {
        assert.equal(init.headers?.['If-Range'], cdnInitialEtag);
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/4096',
            'content-length': '512',
            etag: cdnNonzeroEtag,
          },
        });
      }
      return new Response(null, { status: 403 });
    }
    if (u.hostname === 'm14u-jiosaavn.onrender.com' && u.pathname === '/api/playlists') {
      assert.equal(init.headers?.['x-vercel-protection-bypass'], undefined);
      assert.equal(init.redirect, 'manual');
      const id = u.searchParams.get('id');
      if ((brokenChartPlaylist && id.includes('chart')) || (brokenGenrePlaylist && id.includes('_gp'))) {
        return Response.json({ success: true, meta: { entitiesDecoded: true }, data: { id, name: 'Empty', songs: [] } });
      }
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: { id, name: `Playlist ${id}`, songs: [{ id: `${id}_s1` }] },
      });
    }
    assert.equal(init.redirect, 'manual');
    if (u.pathname === '/api/version') {
      return Response.json({
        success: true,
        data: {
          contractVersion: 1,
          commit: 'sha_disc',
          mode: 'redirect',
          capabilities: ['search', 'audio', 'version', 'suggestions', 'trending', 'browse'],
        },
      });
    }
    if (u.pathname === '/api/search/songs') {
      return new Response(JSON.stringify({ success: true, data: { results: [{ id: 'seed1' }, { id: 'seed2' }] } }), {
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      });
    }
    if (u.pathname.startsWith('/api/audio/') && init.method === 'OPTIONS') {
      assert.equal(init.headers?.Origin, 'https://m14u.pages.dev');
      assert.equal(init.headers?.['Access-Control-Request-Method'], 'GET');
      assert.equal(init.headers?.['Access-Control-Request-Headers'], 'Range, If-Range');
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': allowMethods,
          'access-control-allow-headers': 'Range, If-Range, Content-Type',
        },
      });
    }
    if (u.pathname.startsWith('/api/audio/')) {
      const id = u.pathname.split('/').pop();
      if (failTrackAudioId && id === failTrackAudioId) {
        return new Response(null, { status: 502, headers: { 'access-control-allow-origin': '*' } });
      }
      if (init.headers?.Range === 'bytes=512-1023' && rangedAudioStatus !== 302) {
        return new Response(null, { status: rangedAudioStatus, headers: { 'access-control-allow-origin': '*' } });
      }
      return new Response(null, {
        status: 302,
        headers: { 'access-control-allow-origin': '*', location: `https://aac.saavncdn.com/123/${id}_320.mp4` },
      });
    }
    if (u.pathname === '/api/trending') {
      const singleLang = u.searchParams.get('language');
      const multiLangs = u.searchParams.get('languages');
      if (!singleLang && !multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: [],
            songs: [{ id: 'anon_1', name: 'Anon Track', language: 'hindi' }],
            playlists: [],
            albums: [],
          },
        });
      }
      if (multiLangs) {
        const reqLangs = multiLangs.split(',');
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: reqLangs,
            songs: missingMultiTamil
              ? [{ id: 'multi_hi_1', name: 'Hindi Track', language: 'hindi' }]
              : [
                  { id: 'multi_hi_1', name: 'Hindi Track', language: 'hindi' },
                  { id: 'multi_ta_1', name: 'Tamil Track', language: 'tamil' },
                ],
            playlists: [],
            albums: [],
          },
        });
      }
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: {
          languages: [singleLang],
          songs: [{ id: sameTrending ? 'dup_song' : `${singleLang}_1`, name: 'Track', language: sameTrending ? null : singleLang }],
          playlists: [],
          albums: [],
        },
      });
    }
    if (u.pathname === '/api/browse') {
      const singleLang = u.searchParams.get('language');
      const multiLangs = u.searchParams.get('languages');
      if (!singleLang && !multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: missingBrowseNoCookie ? ['hindi'] : [],
            charts: [{ id: 'anon_chart1', name: 'Top 50', language: 'hindi' }],
            moods: [{ id: 'anon_m1', name: 'Chill', items: [{ id: 'anon_mp1', name: 'Chill Mix', language: 'hindi' }] }],
            genres: [{ id: 'anon_g1', name: 'Pop', items: [{ id: 'anon_gp1', name: 'Pop Hits', language: 'hindi' }] }],
            featuredPlaylists: [{ id: 'anon_fp1', name: 'Featured', language: 'hindi' }],
          },
        });
      }
      if (multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: missingBrowseMultiTamil ? ['hindi'] : multiLangs.split(','),
            charts: [{ id: 'multi_chart1', name: 'Top 50', language: 'hindi' }],
            moods: [{ id: 'multi_m1', name: 'Chill', items: [{ id: 'multi_mp1', name: 'Chill Mix', language: 'tamil' }] }],
            genres: [{ id: 'multi_g1', name: 'Pop', items: [{ id: 'multi_gp1', name: 'Pop Hits', language: 'hindi' }] }],
            featuredPlaylists: [{ id: 'multi_fp1', name: 'Featured', language: 'tamil' }],
          },
        });
      }
      const lang = sameBrowse ? 'hindi' : singleLang;
      const idPrefix = sameBrowse ? 'dup' : singleLang;
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: {
          languages: [singleLang],
          charts: [{ id: `${idPrefix}_chart1`, name: 'Top 50', language: lang }],
          moods: [{ id: `${idPrefix}_m1`, name: 'Chill', items: [{ id: `${idPrefix}_mp1`, name: 'Chill Mix', language: lang }] }],
          genres: emptyGenres
            ? []
            : [{ id: `${idPrefix}_g1`, name: 'Pop', items: emptyGenreItems ? [] : [{ id: `${idPrefix}_gp1`, name: 'Pop Hits', language: lang }] }],
          featuredPlaylists: [{ id: `${idPrefix}_fp1`, name: 'Featured', language: lang }],
        },
      });
    }
    if (u.pathname === '/api/songs/seed1/suggestions') {
      assert.equal(u.searchParams.get('format'), 'normalized');
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: [{ id: 'sug1' }, { id: 'sug2' }],
      });
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  const languageControlCalls = new Map();
  const vercelFetch = makeVercelFetch();
  const discOk = await verifyJioSaavnLive({
    origin: 'https://staged.vercel.app',
    mode: 'vercel',
    profile: 'discovery',
    expectedCommit: 'sha_disc',
    requestHeaders: {
      'x-vercel-protection-bypass': 'bypass_secret',
      Cookie: 'L=hindi',
      AUTHORIZATION: 'reject-this-header',
    },
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname === '/api/trending' || pathname === '/api/browse') {
        assert.equal(init.cache, 'no-store');
        assert.equal(init.credentials, 'omit');
        assert.equal(init.headers.Cookie, undefined);
        assert.equal(init.headers.AUTHORIZATION, undefined);
        assert.equal(init.headers['x-vercel-protection-bypass'], 'bypass_secret');
        const control = searchParams.get('language') || searchParams.get('languages') || 'anonymous';
        const key = `${pathname}:${control}`;
        const samples = languageControlCalls.get(key) || [];
        samples.push(searchParams.get('verify'));
        languageControlCalls.set(key, samples);
      }
      return vercelFetch(url, init);
    },
    log: () => {},
  });
  for (const path of ['/api/trending', '/api/browse']) {
    for (const [control, count] of [['hindi', 3], ['tamil', 3], ['anonymous', 3], ['hindi,tamil', 1]]) {
      const samples = languageControlCalls.get(`${path}:${control}`);
      assert.equal(samples.length, count);
      assert.ok(samples.every(Boolean));
      assert.equal(new Set(samples).size, count);
    }
  }
  assert.equal(discOk.discovery.cleanLanguageControlRuns, 3);
  assert.equal(discOk.runnerCdn.status, 403);
  assert.equal(discOk.runnerCdn.blocked, true);
  assert.deepEqual(discOk.verifiedTracks, ['seed1', 'seed2']);
  assert.equal(discOk.discovery.playlistDetailDependency, 'render');
  assert.equal(discOk.discovery.verifiedAudioTrackId, 'hindi_1');
  assert.deepEqual(discOk.discovery.verifiedAudioByCategory, {
    trending: 'hindi_1',
    featuredPlaylist: 'hindi_fp1_s1',
    chart: 'hindi_chart1_s1',
    mood: 'hindi_mp1_s1',
    genre: 'hindi_gp1_s1',
    suggestions: 'sug1',
  });

  const discWithCdn = await verifyJioSaavnLive({
    origin: 'https://staged.vercel.app',
    mode: 'vercel',
    profile: 'discovery',
    expectedCommit: 'sha_disc',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: makeVercelFetch({ cdnBytes: true }),
    log: () => {},
  });
  assert.equal(discWithCdn.runnerCdn.etag, '"cdn-etag-1"');
  assert.equal(discWithCdn.runnerCdn.initialEtag, '"cdn-etag-1"');
  assert.equal(discWithCdn.runnerCdn.nonzeroBytes, 512);

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ cdnBytes: true, cdnInitialEtag: 'W/"weak-cdn"' }),
      log: () => {},
    }),
    /CDN initial audio 200 missing strong ETag/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ rangedAudioStatus: 502 }),
      log: () => {},
    }),
    /Vercel ranged \/api\/audio\/.* returned 502/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ cdnBytes: true, cdnNonzeroEtag: '"cdn-etag-2"' }),
      log: () => {},
    }),
    /ETag mismatch/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      strictCdn: true,
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch(),
      log: () => {},
    }),
    /CDN audio .*returned 403/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ allowMethods: 'HEAD, OPTIONS' }),
      log: () => {},
    }),
    /Access-Control-Allow-Methods must include GET/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: (() => {
        let anonRound = 0;
        const baseFetch = makeVercelFetch({ cdnBytes: true });
        return async (url, init = {}) => {
          const u = new URL(String(url));
          if (u.pathname === '/api/trending' && !u.searchParams.get('language') && !u.searchParams.get('languages')) {
            anonRound += 1;
            return Response.json({
              success: true,
              meta: { entitiesDecoded: true },
              data: {
                languages: [],
                songs: [{ id: `anon_drift_${anonRound}`, name: `Anon ${anonRound}`, duration: 180, language: 'hindi' }],
                playlists: [],
                albums: [],
              },
            });
          }
          return baseFetch(url, init);
        };
      })(),
      log: () => {},
    }),
    /anonymous no-cookie control failed stability check/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ sameTrending: true }),
      log: () => {},
    }),
    /language attribution check/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ missingMultiTamil: true }),
      log: () => {},
    }),
    /multilingual language attribution check/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ emptyGenreItems: true }),
      log: () => {},
    }),
    /genres must include non-empty items/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ missingBrowseNoCookie: true }),
      log: () => {},
    }),
    /\/api\/browse \(no-cookie\) data\.languages must be empty/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ missingBrowseMultiTamil: true }),
      log: () => {},
    }),
    /\/api\/browse\?languages=hindi,tamil languages missing "tamil"/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ sameBrowse: true }),
      log: () => {},
    }),
    /Browse hindi vs tamil failed language attribution check/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ brokenChartPlaylist: true }),
      log: () => {},
    }),
    /\(hindi chart\) click-through returned no songs/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ brokenGenrePlaylist: true }),
      log: () => {},
    }),
    /\(hindi genre\) click-through returned no songs/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'discovery',
      expectedCommit: 'sha_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelFetch({ failTrackAudioId: 'sug1' }),
      log: () => {},
    }),
    /Vercel \/api\/audio\/sug1 returned 502/,
  );

  for (const [scenario, expected] of [
    ['third-run-drift', /Trending hindi vs tamil failed language attribution check across three clean runs/],
    ['third-anonymous-invalid', /\/api\/trending \(no-cookie\) data\.languages must be empty/],
    ['multilingual-echo-only', /Browse languages=hindi,tamil failed multilingual language attribution check/],
  ]) {
    await assert.rejects(
      verifyJioSaavnLive({
        origin: 'https://staged.vercel.app',
        mode: 'vercel',
        profile: 'discovery',
        expectedCommit: 'sha_disc',
        retryOptions: { attempts: 1, delayMs: 0 },
        fetchImpl: async (url, init) => {
          const res = await vercelFetch(url, init);
          const { pathname, searchParams } = new URL(url);
          const run = searchParams.get('verify');
          if (pathname === '/api/trending' && run?.endsWith('-3')) {
            const language = searchParams.get('language');
            if (scenario === 'third-run-drift' && language === 'hindi') {
              const body = await res.json();
              body.data.songs[0].id = 'different_hindi_song';
              return Response.json(body);
            }
            if (scenario === 'third-anonymous-invalid' && !language) {
              const body = await res.json();
              body.data.languages = ['hindi'];
              return Response.json(body);
            }
          }
          if (scenario === 'multilingual-echo-only' && pathname === '/api/browse' &&
              searchParams.has('languages')) {
            const body = await res.json();
            body.data.moods[0].items[0].language = null;
            body.data.featuredPlaylists[0].language = null;
            return Response.json(body);
          }
          return res;
        },
        log: () => {},
      }),
      expected,
    );
  }

  // 3. Render unified-baseline verifies initial no-Range 200 strong ETag, nonzero 512-1023 seek parity, 416, and If-Range
  const renderFetch = (etagValue, ifRangeEtag = etagValue, seekEtag = etagValue) => async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (pathname === '/api/version') {
      return Response.json({
        success: true,
        data: {
          contractVersion: 1,
          commit: 'sha_render',
          mode: 'relay',
          capabilities: ['search', 'audio', 'version', 'albums', 'playlists', 'artists'],
        },
      });
    }
    if (pathname === '/healthz') return Response.json({ ok: true });
    if (pathname === '/api/search/songs') {
      return new Response(JSON.stringify({ success: true, data: { results: [{ id: 'rsong1' }, { id: 'rsong2' }] } }), {
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      });
    }
    if ((pathname === '/api/audio/rsong1' || pathname === '/api/audio/rsong2') && init.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'Range, If-Range, Content-Type',
        },
      });
    }
    if (pathname === '/api/audio/rsong1' || pathname === '/api/audio/rsong2') {
      const range = init.headers?.Range || '';
      const ifRange = init.headers?.['If-Range'];
      if (!range) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag: etagValue },
        });
      }
      if (range === 'bytes=5096-6095') {
        return new Response(null, { status: 416, headers: { 'content-range': 'bytes */4096' } });
      }
      if (range === 'bytes=512-1023' && ifRange === etagValue) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 512-1023/4096', etag: ifRangeEtag },
        });
      }
      if (range === 'bytes=512-1023' && ifRange && ifRange !== etagValue) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', etag: etagValue },
        });
      }
      if (range === 'bytes=512-1023') {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/4096',
            'content-length': '512',
            etag: seekEtag,
          },
        });
      }
    }
    throw new Error(`Unexpected Render URL ${url}`);
  };

  const renderOk = await verifyJioSaavnLive({
    origin: 'https://render.example',
    mode: 'render',
    profile: 'unified-baseline',
    expectedCommit: 'sha_render',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: renderFetch('"strong-etag-1"'),
  });
  assert.equal(renderOk.audioMetrics.etag, '"strong-etag-1"');
  assert.equal(renderOk.audioMetrics.bytes, 512);

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'unified-baseline',
      expectedCommit: 'sha_render',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: renderFetch('W/"weak-etag"'),
    }),
    /missing strong ETag/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'unified-baseline',
      expectedCommit: 'sha_render',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: renderFetch('"strong-etag-1"', '"strong-etag-1"', '"strong-etag-drift"'),
    }),
    /nonzero seek ETag changed/,
  );
});

test('detectTargets strictly gates prepare, dispatch migration_mode overrides, and verify_profile=legacy', () => {
  // prepare keeps JioSaavn off even on bad-base fallback
  const prepareBadBase = detectTargets({
    eventName: 'push',
    beforeSha: '0000000000000000000000000000000000000000',
    migrationMode: 'prepare',
  });
  assert.deepEqual(
    { cf: prepareBadBase.deployCloudflare, v: prepareBadBase.deployVercel, r: prepareBadBase.deployRender },
    { cf: true, v: false, r: false },
  );

  // prepare blocks target=all dispatch while allowing target=cloudflare
  const prepareAll = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'all',
    repoMigrationMode: 'prepare',
  });
  assert.match(prepareAll.error, /prepare/);
  assert.equal(prepareAll.shouldDeploy, false);

  const prepareCf = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'cloudflare',
    repoMigrationMode: 'prepare',
  });
  assert.equal(prepareCf.error, null);
  assert.deepEqual(
    { cf: prepareCf.deployCloudflare, v: prepareCf.deployVercel, r: prepareCf.deployRender },
    { cf: true, v: false, r: false },
  );

  // dispatch migration_mode cannot broaden stricter repo gate
  const broadened = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'render',
    repoMigrationMode: 'prepare',
    dispatchMigrationMode: 'unified',
  });
  assert.match(broadened.error, /cannot broaden/i);
  assert.equal(broadened.shouldDeploy, false);

  // verify_profile=legacy blocked in unified mode or unified target
  const legacyInUnified = detectTargets({
    eventName: 'workflow_dispatch',
    ref: 'refs/heads/main',
    sha: 'aaaa',
    liveMainSha: 'aaaa',
    dispatchTarget: 'vercel',
    repoMigrationMode: 'unified',
    verifyProfile: 'legacy',
  });
  assert.match(legacyInUnified.error, /verify_profile="legacy"/);
  assert.equal(legacyInUnified.shouldDeploy, false);
});

test('runVercelCli and redactSecrets scrub tokens, bypass secrets, and signed CDN URLs; pending promote returns unresolved', async () => {
  const token = 'vcel_secret_token_999';
  const bypass = 'bypass_secret_888';
  const renderKey = 'rnd_key_777';
  assert.throws(
    () =>
      runVercelCli(['deploy', '--token', token], 5000, {
        secrets: [token, bypass],
        execImpl: () => {
          const err = new Error(`Command failed: npx vercel deploy --token ${token}`);
          err.stderr = `Auth error with --token=${token} and x-vercel-protection-bypass=${bypass} at https://aac.saavncdn.com/foo.mp4?token=sig123`;
          throw err;
        },
      }),
    (err) =>
      !err.message.includes(token) &&
      !err.message.includes(bypass) &&
      !err.message.includes('sig123') &&
      err.message.includes('[REDACTED]'),
  );
  const scrubbed = redactSecrets(
    `Bearer ${renderKey} https://aac.saavncdn.com/a/b.mp4?Expires=1&token=abc`,
    [renderKey],
  );
  assert.ok(!scrubbed.includes(renderKey) && !scrubbed.includes('abc'));

  // Wrong staged SHA rejected before promote
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_wrong' }),
        getAliasPointer: async () => ({ deploymentId: 'dpl_prev', url: 'm14u-jiosaavn.vercel.app' }),
      },
      commitHash: 'sha_expected',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      stageDeploy: async () => 'https://cand.vercel.app',
      promoteCli: async () => assert.fail('Must not promote wrong SHA'),
      verifyStaged: async () => assert.fail('Must not verify wrong SHA'),
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    (err) => err.outcome === 'failed_previous_still_serving' && /commit mismatch/.test(err.message),
  );

  // Pre-promote freshness check failure blocks promotion
  let promoteCalled = false;
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_expected' }),
        getAliasPointer: async () => ({ deploymentId: 'dpl_prev', url: 'm14u-jiosaavn.vercel.app' }),
      },
      commitHash: 'sha_expected',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      stageDeploy: async () => 'https://cand.vercel.app',
      verifyStaged: async () => {},
      checkFreshness: async () => {
        throw new Error('Stale run for vercel: behind main');
      },
      promoteCli: async () => {
        promoteCalled = true;
      },
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    (err) => err.outcome === 'failed_previous_still_serving' && /Stale run/.test(err.message),
  );
  assert.equal(promoteCalled, false);

  // Promote CLI timeout while alias still shows previous -> MUST be unresolved
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_expected' }),
        getAliasPointer: async () => ({ deploymentId: 'dpl_prev', url: 'm14u-jiosaavn.vercel.app' }),
        getDeployment: async () => ({ id: 'dpl_cand', readyState: 'READY', commitSha: 'sha_expected' }),
      },
      commitHash: 'sha_expected',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      stageDeploy: async () => 'https://cand.vercel.app',
      verifyStaged: async () => {},
      promoteCli: async () => {
        throw new Error('CLI timeout while promotion pending');
      },
      reconcilePollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => assert.fail('Must not declare previous still serving when promote state is pending'),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /pending\/uncertain/.test(err.message),
  );

  // Transient Vercel alias polling exception after promote -> MUST be unresolved
  let aliasReads = 0;
  await assert.rejects(
    runVercelAtomicDeploy({
      vercelApi: {
        getLiveProductionDeployment: async () => ({ id: 'dpl_prev', url: 'prev.vercel.app', commitSha: 'sha_prev' }),
        findDeploymentByUrl: async () => ({ id: 'dpl_cand', url: 'cand.vercel.app', readyState: 'READY', commitSha: 'sha_expected' }),
        getAliasPointer: async () => {
          aliasReads++;
          if (aliasReads <= 2) return { deploymentId: 'dpl_prev', url: 'm14u-jiosaavn.vercel.app' };
          throw new Error('502 Bad Gateway polling alias');
        },
      },
      commitHash: 'sha_expected',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      stageDeploy: async () => 'https://cand.vercel.app',
      verifyStaged: async () => {},
      promoteCli: async () => {},
      aliasPollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => assert.fail('Must not verify live or roll back when alias polling fails transiently'),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /502 Bad Gateway polling alias/.test(err.result?.error || ''),
  );
});

test('Render client pagination, wrong-trigger rejection, lost POST unresolved, cancel-throws rollback, pre-settings snapshot, and failed rollback', async () => {
  // 1. Paged listDeploys using cursor/limit
  const pagedUrls = [];
  const pagedClient = createRenderClient({
    apiKey: 'rk_1',
    serviceId: 'srv_1',
    fetchImpl: async (url) => {
      pagedUrls.push(url);
      if (!url.includes('cursor=')) {
        const page1 = Array.from({ length: 2 }, (_, i) => ({
          cursor: `c_${i + 1}`,
          deploy: { id: `dep_${i + 1}`, status: 'deactivated', trigger: 'api', commit: { id: 'c_old' } },
        }));
        return Response.json(page1);
      }
      return Response.json([{ cursor: 'c_3', deploy: { id: 'dep_live', status: 'live', trigger: 'api', commit: { id: 'c_live' } } }]);
    },
  });
  const paged = await pagedClient.listDeploys({ limit: 2, maxPages: 3 });
  assert.equal(paged.length, 3);
  assert.equal(paged[2].id, 'dep_live');
  assert.ok(pagedUrls.some((u) => u.includes('cursor=c_2')));

  // 2. Unrelated active deploy without matching snapshot blocks mutation; wrong trigger rejected during lost POST reconciliation
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          { id: 'dep_settings_active', status: 'build_in_progress', trigger: 'settings', commit: { id: 'sha_next' } },
          { id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } },
        ],
        triggerDeploy: async () => assert.fail('Must not trigger while unrelated deploy is active'),
        rollbackDeploy: async () => 'dep_rb',
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    /already active/,
  );

  let sawTrigger = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () =>
          sawTrigger
            ? [
                { id: 'dep_settings', status: 'build_in_progress', trigger: 'settings', commit: { id: 'sha_next' } },
                { id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } },
              ]
            : [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => {
          sawTrigger = true;
          throw new Error('connection reset');
        },
        rollbackDeploy: async () => 'dep_rb',
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      reconcilePollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /Non-API deploy/.test(err.message),
  );

  // 3. Lost POST leaving no deploy record -> MUST return unresolved
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => {
          throw new Error('socket closed before response');
        },
        rollbackDeploy: async () => 'dep_rb',
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      reconcilePollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => assert.fail('Must not report previous_still_serving when lost POST state is unknown'),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /unresolved/.test(err.message),
  );

  // 4. cancelDeploy throws -> reads getDeploy -> discovers raced to live -> rolls back cleanly
  let cancelRacePhase = 'building';
  const cancelCalls = [];
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          {
            id: cancelRacePhase === 'live' ? 'dep_cand' : 'dep_prev',
            status: 'live',
            commit: { id: cancelRacePhase === 'live' ? 'sha_next' : 'sha_prev' },
          },
        ],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async (id) => {
          if (id === 'dep_cand') {
            return { id, status: cancelRacePhase === 'live' ? 'live' : 'build_in_progress', commit: { id: 'sha_next' } };
          }
          return { id, status: 'live', commit: { id: 'sha_prev' } };
        },
        cancelDeploy: async (id) => {
          cancelCalls.push(`cancel:${id}`);
          cancelRacePhase = 'live';
          throw new Error('409 Conflict: deploy already live');
        },
        rollbackDeploy: async ({ deployId }) => {
          cancelCalls.push(`rollback:${deployId}`);
          return 'dep_rb_after_cancel_throw';
        },
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 0 },
      cancelPollOptions: { pollMs: 0, timeoutMs: 50 },
      recoveryPollOptions: { pollMs: 0, timeoutMs: 50 },
      verifyLive: async ({ phase, profile }) => {
        cancelCalls.push(`verify:${phase}:${profile}`);
        return { ok: true };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_restored_and_verified' && err.result.rollbackDeployId === 'dep_rb_after_cancel_throw',
  );
  assert.deepEqual(cancelCalls, ['cancel:dep_cand', 'rollback:dep_prev', 'verify:rollback-previous:legacy']);

  // 5. Pre-settings snapshot adopts settings deploy and rolls back to pre_config_deploy_id + pre_config_profile on failure
  const snapCalls = [];
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          { id: 'dep_settings_live', status: 'live', trigger: 'settings', commit: { id: 'sha_next' } },
          { id: 'dep_wm', status: 'deactivated', trigger: 'api', commit: { id: 'sha_mid' } },
          { id: 'dep_pre_cfg', status: 'deactivated', trigger: 'api', commit: { id: 'sha_pre_cfg' } },
        ],
        triggerDeploy: async () => assert.fail('Should adopt settings deploy instead of triggering new deploy'),
        getService: async () => ({
          rootDir: 'm14u/jiosaavn',
          serviceDetails: {
            healthCheckPath: '/healthz',
            envSpecificDetails: {
              buildCommand: 'node --check start.mjs',
              startCommand: 'node --conditions=production start.mjs',
              nodeVersion: '22.20.0',
            },
          },
        }),
        getDeploy: async (id) => {
          if (id === 'dep_settings_live') return { id, status: 'live', commit: { id: 'sha_next' } };
          if (id === 'dep_rb_cfg') return { id, status: 'live', commit: { id: 'sha_pre_cfg' } };
          throw new Error(`Unexpected ${id}`);
        },
        rollbackDeploy: async ({ deployId }) => {
          snapCalls.push(`rollback:${deployId}`);
          return 'dep_rb_cfg';
        },
      },
      commitHash: 'sha_next',
      candidateProfile: 'discovery',
      preConfigSnapshot: { deployId: 'dep_pre_cfg', profile: 'unified-baseline', watermark: 'dep_wm' },
      pollOptions: { pollMs: 0, timeoutMs: 50 },
      recoveryPollOptions: { pollMs: 0, timeoutMs: 50 },
      verifyLive: async ({ phase, profile, expectedCommit }) => {
        snapCalls.push(`verify:${phase}:${profile}:${expectedCommit}`);
        if (phase === 'candidate-live') throw new Error('discovery broken');
        return { ok: true };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_restored_and_verified' && err.result.previous.id === 'dep_pre_cfg',
  );
  assert.deepEqual(snapCalls, [
    'verify:candidate-live:discovery:sha_next',
    'rollback:dep_pre_cfg',
    'verify:rollback-previous:unified-baseline:sha_pre_cfg',
  ]);

  // 6. Failed verification after rollback returns unresolved
  let candLiveForStep6 = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          {
            id: candLiveForStep6 ? 'dep_cand' : 'dep_prev',
            status: 'live',
            trigger: 'api',
            commit: { id: candLiveForStep6 ? 'sha_next' : 'sha_prev' },
          },
        ],
        triggerDeploy: async () => {
          candLiveForStep6 = true;
          return 'dep_cand';
        },
        getDeploy: async (id) => ({
          id,
          status: 'live',
          commit: { id: id === 'dep_cand' ? 'sha_next' : 'sha_prev' },
        }),
        rollbackDeploy: async () => 'dep_rb_bad',
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 50 },
      recoveryPollOptions: { pollMs: 0, timeoutMs: 50 },
      verifyLive: async ({ phase }) => {
        throw new Error(`${phase} failed`);
      },
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /post-rollback|rollback\/verification failed/.test(err.message),
  );

  // 7. Missing-trigger deploy after lost POST is NOT adopted -> unresolved
  let sawMissingTrigger = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () =>
          sawMissingTrigger
            ? [
                { id: 'dep_no_trigger', status: 'build_in_progress', commit: { id: 'sha_next' } },
                { id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } },
              ]
            : [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => {
          sawMissingTrigger = true;
          throw new Error('socket closed');
        },
        rollbackDeploy: async () => assert.fail('Must not roll back missing-trigger deploy'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      reconcilePollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => assert.fail('Must not verify unadopted deploy'),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /Non-API deploy/.test(err.message),
  );

  // 8. Transient Render getDeploy exception during polling & cancel settle -> unresolved (no false pre-promotion classification)
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async () => {
          throw new Error('503 Render API transient failure');
        },
        cancelDeploy: async () => ({ id: 'dep_cand', status: 'build_in_progress' }),
        rollbackDeploy: async () => assert.fail('Must not roll back when getDeploy failed transiently'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      cancelPollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => assert.fail('Must not classify transient poll error as previous_still_serving'),
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /503 Render API transient failure/.test(err.message),
  );

  // 9. Unknown serving state before rollback -> unresolved without calling POST /rollback;
  //    previous live + terminal candidate -> verifies previousProfile -> failed_previous_still_serving
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async () => ({ id: 'dep_cand', status: 'live', commit: { id: 'sha_next' } }),
        rollbackDeploy: async () => assert.fail('Must not call POST /rollback when serving state contradicts candidate'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => {
        throw new Error('candidate check failed');
      },
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /Serving state uncertain/.test(err.message),
  );

  let noLiveAfterVerify = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () =>
          noLiveAfterVerify
            ? [{ id: 'dep_cand', status: 'update_in_progress', trigger: 'api', commit: { id: 'sha_next' } }]
            : [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async () => ({ id: 'dep_cand', status: 'live', commit: { id: 'sha_next' } }),
        rollbackDeploy: async () => assert.fail('Must not call POST /rollback when listDeploys has no live deploy'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => {
        noLiveAfterVerify = true;
        throw new Error('candidate check failed');
      },
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /No live Render deploy found/.test(err.message),
  );

  let getDeployThrowsOnRollbackCheck = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          {
            id: getDeployThrowsOnRollbackCheck ? 'dep_cand' : 'dep_prev',
            status: 'live',
            trigger: 'api',
            commit: { id: getDeployThrowsOnRollbackCheck ? 'sha_next' : 'sha_prev' },
          },
        ],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async () => {
          if (getDeployThrowsOnRollbackCheck) throw new Error('502 getDeploy failed before rollback');
          return { id: 'dep_cand', status: 'live', commit: { id: 'sha_next' } };
        },
        rollbackDeploy: async () => assert.fail('Must not call POST /rollback when getDeploy throws'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => {
        getDeployThrowsOnRollbackCheck = true;
        throw new Error('candidate check failed');
      },
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /502 getDeploy failed before rollback/.test(err.message),
  );

  // Injected client missing getDeploy during rollback guard -> unresolved without POST /rollback
  let listCallsNoGetDeploy = 0;
  const apiMissingGetDeployOnRollback = {
    listDeploys: async () => {
      listCallsNoGetDeploy += 1;
      if (listCallsNoGetDeploy === 1) return [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }];
      return [{ id: 'dep_cand', status: 'live', trigger: 'api', commit: { id: 'sha_next' } }];
    },
    triggerDeploy: async () => 'dep_cand',
    getDeploy: async () => ({ id: 'dep_cand', status: 'live', commit: { id: 'sha_next' } }),
    rollbackDeploy: async () => assert.fail('Must not call POST /rollback when getDeploy is unavailable'),
  };
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: apiMissingGetDeployOnRollback,
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      reconcilePollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async () => {
        delete apiMissingGetDeployOnRollback.getDeploy;
        throw new Error('candidate check failed');
      },
      log: () => {},
    }),
    (err) => err.outcome === 'unresolved' && /without getDeploy/.test(err.message),
  );

  let candTerminalOnRollbackCheck = false;
  let prevVerifyProfile = null;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => 'dep_cand',
        getDeploy: async () => ({
          id: 'dep_cand',
          status: candTerminalOnRollbackCheck ? 'deactivated' : 'live',
          commit: { id: 'sha_next' },
        }),
        rollbackDeploy: async () => assert.fail('Must not call POST /rollback when previous is live and candidate is deactivated'),
      },
      commitHash: 'sha_next',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      pollOptions: { pollMs: 0, timeoutMs: 10 },
      verifyLive: async ({ phase, profile }) => {
        if (phase === 'candidate-live') {
          candTerminalOnRollbackCheck = true;
          throw new Error('candidate check failed');
        }
        prevVerifyProfile = { phase, profile };
        return { ok: true };
      },
      log: () => {},
    }),
    (err) => err.outcome === 'failed_previous_still_serving',
  );
  assert.deepEqual(prevVerifyProfile, { phase: 'previous-still-serving', profile: 'legacy' });
});

test('verifyJioSaavnLive enforces redirect:manual with bypass, oversized 206 stream abort, strict quoted ETag, nonzero If-Range ETag match, and full browse/playlist checks', async () => {
  // 1. Bypass header is never followed across a 302 redirect on /api/version
  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://staged.vercel.app',
      mode: 'vercel',
      profile: 'unified-baseline',
      expectedCommit: 'sha_1',
      requestHeaders: { 'x-vercel-protection-bypass': 'bypass_tok' },
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url, init = {}) => {
        assert.equal(init.redirect, 'manual');
        assert.equal(new URL(url).origin, 'https://staged.vercel.app');
        return new Response(null, { status: 302, headers: { location: 'https://evil.example/leak' } });
      },
    }),
    /returned HTTP 302/,
  );

  // 2. Oversized 206 stream aborts/cancels without reading full stream
  let streamCanceled = false;
  let chunksPulled = 0;
  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'legacy',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url, init = {}) => {
        const { pathname } = new URL(url);
        if (pathname === '/healthz') return Response.json({ ok: true });
        if (pathname === '/api/search/songs') return Response.json({ success: true, data: { results: [{ id: 't1' }, { id: 't2' }] } });
        if (init.method === 'OPTIONS') {
          return new Response(null, {
            status: 204,
            headers: {
              'access-control-allow-origin': '*',
              'access-control-allow-methods': 'GET, HEAD, OPTIONS',
              'access-control-allow-headers': 'Range, If-Range, Content-Type',
            },
          });
        }
        if (!init.headers?.Range) {
          return new Response(new Uint8Array(1024), {
            status: 200,
            headers: { 'content-type': 'audio/mp4', 'content-length': '1024', etag: '"strong-1"' },
          });
        }
        const body = new ReadableStream({
          pull(controller) {
            chunksPulled++;
            if (chunksPulled > 20) {
              controller.close();
              return;
            }
            controller.enqueue(new Uint8Array(1024));
          },
          cancel() {
            streamCanceled = true;
          },
        });
        return new Response(body, {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/40960',
            etag: '"strong-1"',
          },
        });
      },
    }),
    /exceeded bounded byte cap/,
  );
  assert.equal(streamCanceled, true);
  assert.ok(chunksPulled < 10);

  // 3. Unquoted ETag rejected, nonzero If-Range ETag mismatch rejected, CORS preflight headers enforced, Hindi+Tamil playlist click-through, and deadline expiration
  const seenPlaylistIds = [];
  const makeRenderDiscoveryFetch = ({
    etag = '"strong-1"',
    ifRangeEtag = etag,
    emptyGenres = false,
    allowHeaders = 'Range, If-Range, Content-Type',
    failTamilPlaylist = false,
  } = {}) => async (url, init = {}) => {
    const u = new URL(url);
    if (u.pathname === '/api/version') {
      return Response.json({
        success: true,
        data: {
          contractVersion: 1,
          commit: 'sha_r_disc',
          mode: 'relay',
          capabilities: ['search', 'audio', 'version', 'albums', 'playlists', 'artists', 'trending', 'browse'],
        },
      });
    }
    if (u.pathname === '/healthz') return Response.json({ ok: true });
    if (u.pathname === '/api/search/songs') {
      return new Response(JSON.stringify({ success: true, data: { results: [{ id: 's1' }, { id: 's2' }] } }), {
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      });
    }
    if (u.pathname.startsWith('/api/audio/') && init.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': allowHeaders,
        },
      });
    }
    if (u.pathname.startsWith('/api/audio/')) {
      const range = init.headers?.Range || '';
      const ifRange = init.headers?.['If-Range'];
      if (!range) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag },
        });
      }
      if (range === 'bytes=5096-6095') {
        return new Response(null, { status: 416, headers: { 'content-range': 'bytes */4096' } });
      }
      if (range === 'bytes=512-1023' && ifRange === etag) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 512-1023/4096', etag: ifRangeEtag },
        });
      }
      if (range === 'bytes=512-1023' && ifRange && ifRange !== etag) {
        return new Response(new Uint8Array(4096), { status: 200, headers: { 'content-type': 'audio/mp4', etag } });
      }
      if (range === 'bytes=512-1023') {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 512-1023/4096', 'content-length': '512', etag },
        });
      }
    }
    if (u.pathname === '/api/trending') {
      const singleLang = u.searchParams.get('language');
      const multiLangs = u.searchParams.get('languages');
      if (!singleLang && !multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: { languages: [], songs: [{ id: 'anon_t', name: 'Anon', language: 'hindi' }], playlists: [], albums: [] },
        });
      }
      if (multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: multiLangs.split(','),
            songs: [
              { id: 'multi_hi', name: 'MH', language: 'hindi' },
              { id: 'multi_ta', name: 'MT', language: 'tamil' },
            ],
            playlists: [],
            albums: [],
          },
        });
      }
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: { languages: [singleLang], songs: [{ id: `${singleLang}_t`, name: 'T', language: singleLang }], playlists: [], albums: [] },
      });
    }
    if (u.pathname === '/api/browse') {
      const singleLang = u.searchParams.get('language');
      const multiLangs = u.searchParams.get('languages');
      if (!singleLang && !multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: [],
            charts: [{ id: 'anon_c1', name: 'Chart', language: 'hindi' }],
            moods: [{ id: 'anon_m1', name: 'Mood', items: [{ id: 'anon_mi', name: 'M', language: 'hindi' }] }],
            genres: [{ id: 'anon_g1', name: 'Genre', items: [{ id: 'anon_gi', name: 'G', language: 'hindi' }] }],
            featuredPlaylists: [{ id: 'anon_fp1', name: 'Featured', language: 'hindi' }],
          },
        });
      }
      if (multiLangs) {
        return Response.json({
          success: true,
          meta: { entitiesDecoded: true },
          data: {
            languages: multiLangs.split(','),
            charts: [{ id: 'multi_c1', name: 'Chart', language: 'hindi' }],
            moods: [{ id: 'multi_m1', name: 'Mood', items: [{ id: 'multi_mi', name: 'M', language: 'tamil' }] }],
            genres: [{ id: 'multi_g1', name: 'Genre', items: [{ id: 'multi_gi', name: 'G', language: 'hindi' }] }],
            featuredPlaylists: [{ id: 'multi_fp1', name: 'Featured', language: 'tamil' }],
          },
        });
      }
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: {
          languages: [singleLang],
          charts: [{ id: `${singleLang}_c1`, name: 'Chart', language: singleLang }],
          moods: [{ id: `${singleLang}_m1`, name: 'Mood', items: [{ id: `${singleLang}_mi`, name: 'M', language: singleLang }] }],
          genres: emptyGenres ? [] : [{ id: `${singleLang}_g1`, name: 'Genre', items: [{ id: `${singleLang}_gi`, name: 'G', language: singleLang }] }],
          featuredPlaylists: [{ id: `${singleLang}_fp1`, name: 'Featured', language: singleLang }],
        },
      });
    }
    if (u.pathname === '/api/playlists') {
      const id = u.searchParams.get('id');
      seenPlaylistIds.push(id);
      if (failTamilPlaylist && id === 'tamil_fp1') {
        return Response.json({ success: true, meta: { entitiesDecoded: true }, data: { id, name: 'Featured', songs: [] } });
      }
      return Response.json({
        success: true,
        meta: { entitiesDecoded: true },
        data: { id, name: 'Featured', songs: [{ id: `${id}_s1` }] },
      });
    }
    if (u.pathname === '/api/songs/s1/suggestions') {
      return Response.json({ success: false, message: 'Not found' }, { status: 404 });
    }
    throw new Error(`Unexpected ${url}`);
  };

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'sha_r_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeRenderDiscoveryFetch({ etag: 'unquoted-etag' }),
    }),
    /missing strong ETag/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'sha_r_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeRenderDiscoveryFetch({ ifRangeEtag: '"strong-different"' }),
    }),
    /If-Range ETag changed/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'sha_r_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeRenderDiscoveryFetch({ emptyGenres: true }),
    }),
    /genres must be non-empty/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'sha_r_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeRenderDiscoveryFetch({ allowHeaders: 'Range' }),
    }),
    /Access-Control-Allow-Headers must allow Range and If-Range/,
  );

  // Legacy Vercel OPTIONS /api/audio/:id omits Access-Control-Allow-Headers (matches jiosaavn-api/api/audio/[id].js),
  // whereas unified Vercel profiles still enforce Access-Control-Allow-Headers for Range and If-Range.
  const makeVercelCorsFetch = ({ includeAllowHeaders = false, includeVersion = false } = {}) => async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'aac.saavncdn.com') {
      return new Response(null, { status: 403 });
    }
    if (u.pathname === '/api/version' && includeVersion) {
      return Response.json({
        success: true,
        data: {
          contractVersion: 1,
          commit: 'sha_v_base',
          mode: 'redirect',
          capabilities: ['search', 'audio', 'version'],
        },
      });
    }
    if (u.pathname === '/api/search/songs') {
      return new Response(JSON.stringify({ success: true, data: { results: [{ id: 's1' }, { id: 's2' }] } }), {
        status: 200,
        headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
      });
    }
    if (u.pathname.startsWith('/api/audio/') && init.method === 'OPTIONS') {
      const headers = {
        'access-control-allow-origin': '*',
        'access-control-allow-methods': 'GET, HEAD, OPTIONS',
      };
      if (includeAllowHeaders) {
        headers['access-control-allow-headers'] = 'Range, If-Range, Content-Type';
      }
      return new Response(null, { status: 204, headers });
    }
    if (u.pathname.startsWith('/api/audio/')) {
      return new Response(null, {
        status: 302,
        headers: {
          'access-control-allow-origin': '*',
          location: 'https://aac.saavncdn.com/96/legacy.mp4',
        },
      });
    }
    throw new Error(`Unexpected ${url}`);
  };

  const legacyVercelOk = await verifyJioSaavnLive({
    origin: 'https://vercel.example',
    mode: 'vercel',
    profile: 'legacy',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: makeVercelCorsFetch({ includeAllowHeaders: false }),
  });
  assert.equal(legacyVercelOk.profile, 'legacy');
  assert.equal(legacyVercelOk.songId, 's1');
  assert.deepEqual(legacyVercelOk.verifiedTracks, ['s1', 's2']);

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://vercel.example',
      mode: 'vercel',
      profile: 'unified-baseline',
      expectedCommit: 'sha_v_base',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeVercelCorsFetch({ includeAllowHeaders: false, includeVersion: true }),
    }),
    /Vercel CORS Access-Control-Allow-Headers must allow Range and If-Range/,
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'discovery',
      expectedCommit: 'sha_r_disc',
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: makeRenderDiscoveryFetch({ failTamilPlaylist: true }),
    }),
    /\(tamil featuredPlaylist\) click-through returned no songs/,
  );

  seenPlaylistIds.length = 0;
  const okDisc = await verifyJioSaavnLive({
    origin: 'https://render.example',
    mode: 'render',
    profile: 'discovery',
    expectedCommit: 'sha_r_disc',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: makeRenderDiscoveryFetch(),
  });
  assert.equal(okDisc.discovery.playlistDetailVerified, true);
  assert.equal(okDisc.discovery.playlistDetailDependency, 'self');
  assert.equal(okDisc.discovery.verifiedAudioTrackId, 'hindi_t');
  assert.deepEqual(okDisc.discovery.verifiedAudioByCategory, {
    trending: 'hindi_t',
    featuredPlaylist: 'hindi_fp1_s1',
    chart: 'hindi_c1_s1',
    mood: 'hindi_mi_s1',
    genre: 'hindi_gi_s1',
  });
  assert.deepEqual(seenPlaylistIds, [
    'hindi_fp1',
    'hindi_c1',
    'hindi_mi',
    'hindi_gi',
    'tamil_fp1',
    'tamil_c1',
    'tamil_mi',
    'tamil_gi',
  ]);

  // 4. verifyJioSaavnLive per-request timeout and total deadline expiration
  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'legacy',
      requestTimeoutMs: 20,
      totalTimeoutMs: 5000,
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: (_url, init = {}) =>
        new Promise((_, reject) => {
          if (init.signal?.aborted) return reject(init.signal.reason || new DOMException('Aborted', 'TimeoutError'));
          const safety = setTimeout(() => reject(new Error('Expected request signal to abort')), 1000);
          init.signal?.addEventListener(
            'abort',
            () => {
              clearTimeout(safety);
              reject(init.signal.reason || new DOMException('Aborted', 'TimeoutError'));
            },
            { once: true },
          );
        }),
    }),
    (err) => err.name === 'TimeoutError' || /timed out|abort/i.test(err.message),
  );

  await assert.rejects(
    verifyJioSaavnLive({
      origin: 'https://render.example',
      mode: 'render',
      profile: 'legacy',
      requestTimeoutMs: 200,
      totalTimeoutMs: 25,
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url) => {
        if (url.endsWith('/healthz')) {
          await new Promise((resolve) => setTimeout(resolve, 40));
          return Response.json({ ok: true });
        }
        return Response.json({ success: true, data: { results: [] } });
      },
    }),
    /exceeded total timeout budget/,
  );
});

test('Render cutover rejects missing pre_config_deploy_id when settings deploy is already live and re-checks main freshness before triggerDeploy', async () => {
  // 1. Missing pre_config_deploy_id in render-cutover fails fast before touching Render API
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => assert.fail('Must not inspect/adopt settings-live deploy as previous without snapshot'),
        triggerDeploy: async () => assert.fail('Must not trigger deploy without pre_config_deploy_id in render-cutover'),
        rollbackDeploy: async () => assert.fail('Must not roll back'),
      },
      commitHash: 'sha_cutover',
      migrationMode: 'render-cutover',
      candidateProfile: 'unified-baseline',
      preConfigSnapshot: { deployId: '', profile: 'none', watermark: '' },
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    /pre_config_deploy_id and pre_config_profile/,
  );

  // 2. Settings-triggered deploy for target commit already live without snapshot is never mis-captured as previous
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          { id: 'dep_settings_live', status: 'live', trigger: 'settings', commit: { id: 'sha_cutover' } },
          { id: 'dep_legacy', status: 'deactivated', trigger: 'api', commit: { id: 'sha_legacy' } },
        ],
        triggerDeploy: async () => assert.fail('Must not trigger when settings deploy for commit is already live without snapshot'),
        rollbackDeploy: async () => assert.fail('Must not roll back'),
      },
      commitHash: 'sha_cutover',
      candidateProfile: 'unified-baseline',
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    /settings-triggered deploy for target commit sha_cutover/,
  );

  // 3. Stale main freshness check blocks triggerDeploy cleanly
  let triggerCalled = false;
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_prev', status: 'live', trigger: 'api', commit: { id: 'sha_prev' } }],
        triggerDeploy: async () => {
          triggerCalled = true;
          return 'dep_next';
        },
        rollbackDeploy: async () => assert.fail('Must not roll back when freshness check blocks trigger'),
      },
      commitHash: 'sha_old',
      previousProfile: 'legacy',
      candidateProfile: 'unified-baseline',
      checkFreshness: () => assertMainFreshness({ eventSha: 'sha_old', liveMainSha: 'sha_newer', target: 'render' }),
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    /Stale run for render/,
  );
  assert.equal(triggerCalled, false);

  // 4. Adopted settings/manual deploy records unresolved on stale main freshness failure and on mismatched service settings
  const clientServiceCalls = [];
  const svcClient = createRenderClient({
    apiKey: 'rk_svc',
    serviceId: 'srv_svc',
    fetchImpl: async (url) => {
      clientServiceCalls.push(url);
      const request = new URL(url);
      if (request.pathname.endsWith('/env-vars')) {
        assert.equal(request.searchParams.get('limit'), '100');
        if (!request.searchParams.has('cursor')) {
          return Response.json(Array.from({ length: 100 }, (_, i) => ({
            envVar: { key: `OTHER_VARIABLE_${i}`, value: 'placeholder' },
            cursor: `page-${i}`,
          })));
        }
        assert.equal(request.searchParams.get('cursor'), 'page-99');
        return Response.json([{ envVar: { key: 'NODE_VERSION', value: '22.20.0' }, cursor: 'page-100' }]);
      }
      return Response.json({
        id: 'srv_svc',
        rootDir: 'm14u/jiosaavn',
        nodeVersion: '24.0.0',
        serviceDetails: {
          healthCheckPath: '/healthz',
          envSpecificDetails: {
            buildCommand: 'node --check start.mjs',
            startCommand: 'node --conditions=production start.mjs',
          },
        },
      });
    },
  });
  const parsedService = extractRenderServiceConfig(await svcClient.getService());
  assert.equal(clientServiceCalls.length, 3);
  assert.ok(clientServiceCalls[0].endsWith('/services/srv_svc'));
  assert.ok(clientServiceCalls[1].endsWith('/services/srv_svc/env-vars?limit=100'));
  assert.ok(clientServiceCalls[2].endsWith('/services/srv_svc/env-vars?limit=100&cursor=page-99'));
  assert.deepEqual(parsedService, {
    rootDir: 'm14u/jiosaavn',
    buildCommand: 'node --check start.mjs',
    startCommand: 'node --conditions=production start.mjs',
    healthCheckPath: '/healthz',
    nodeVersion: '22.20.0',
  });

  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          { id: 'dep_settings_live', status: 'live', trigger: 'settings', commit: { id: 'sha_cutover' } },
          { id: 'dep_pre_cfg', status: 'deactivated', trigger: 'api', commit: { id: 'sha_legacy' } },
        ],
        triggerDeploy: async () => assert.fail('Must not trigger when adopting settings deploy'),
        getService: async () => ({
          rootDir: 'm14u/jiosaavn',
          buildCommand: 'node --check start.mjs',
          startCommand: 'node --conditions=production start.mjs',
          healthCheckPath: '/healthz',
          nodeVersion: '22.20.0',
        }),
        getDeploy: async (id) => ({ id, status: 'live', commit: { id: 'sha_cutover' } }),
      },
      commitHash: 'sha_cutover',
      migrationMode: 'render-cutover',
      candidateProfile: 'unified-baseline',
      preConfigSnapshot: { deployId: 'dep_pre_cfg', profile: 'legacy' },
      checkFreshness: () => assertMainFreshness({ eventSha: 'sha_cutover', liveMainSha: 'sha_newer_main', target: 'render' }),
      verifyLive: async () => assert.fail('Must not verify or commit when adopted settings deploy is stale'),
      log: () => {},
    }),
    (err) =>
      err.outcome === 'unresolved' &&
      err.result?.adoptedSettingsDeploy === true &&
      err.result?.deployId === 'dep_settings_live' &&
      /Stale run for render/.test(err.message),
  );

  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [
          { id: 'dep_manual_live', status: 'live', trigger: 'manual', commit: { id: 'sha_cutover' } },
          { id: 'dep_pre_cfg', status: 'deactivated', trigger: 'api', commit: { id: 'sha_legacy' } },
        ],
        triggerDeploy: async () => assert.fail('Must not trigger when adopting manual deploy'),
        getService: async () => ({
          rootDir: 'm14u/jiosaavn/render',
          serviceDetails: {
            healthCheckPath: '/healthz',
            envSpecificDetails: {
              buildCommand: 'bash build.sh',
              startCommand: 'node --conditions=production start.mjs',
            },
          },
        }),
        getDeploy: async (id) => ({ id, status: 'live', commit: { id: 'sha_cutover' } }),
      },
      commitHash: 'sha_cutover',
      migrationMode: 'render-cutover',
      candidateProfile: 'unified-baseline',
      preConfigSnapshot: { deployId: 'dep_pre_cfg', profile: 'legacy' },
      checkFreshness: async () => true,
      verifyLive: async () => assert.fail('Must not verify or commit when effective Render service settings mismatch'),
      log: () => {},
    }),
    (err) =>
      err.outcome === 'unresolved' &&
      err.result?.adoptedSettingsDeploy === true &&
      err.result?.deployId === 'dep_manual_live' &&
      /settings mismatch.*rootDir expected "m14u\/jiosaavn"/.test(err.message),
  );

  // Triggered cutover deploy with wrong NODE_VERSION also rejects with unresolved before mutation
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep_pre_cfg', status: 'live', trigger: 'api', commit: { id: 'sha_legacy' } }],
        triggerDeploy: async () => assert.fail('Must not trigger deploy when Render service NODE_VERSION mismatches'),
        getService: async () => ({
          rootDir: 'm14u/jiosaavn',
          buildCommand: 'node --check start.mjs',
          startCommand: 'node --conditions=production start.mjs',
          healthCheckPath: '/healthz',
          envVars: [{ envVar: { key: 'NODE_VERSION', value: '20.11.0' } }],
        }),
      },
      commitHash: 'sha_cutover',
      migrationMode: 'render-cutover',
      candidateProfile: 'unified-baseline',
      preConfigSnapshot: { deployId: 'dep_pre_cfg', profile: 'legacy' },
      checkFreshness: async () => true,
      verifyLive: async () => ({ ok: true }),
      log: () => {},
    }),
    (err) =>
      err.outcome === 'unresolved' &&
      /nodeVersion expected "22\.20\.0", got "20\.11\.0"/.test(err.message),
  );
});

test('offline verifier contract: verifyJioSaavnLive runs directly against real createRouter (Vercel) and real createWebServer (Render) with live-scrubbed upstream api.php and CDN', async (t) => {
  // Offline verifier contract test: exercises real createRouter + real createWebServer
  // against scrubbed live-derived api.php headers/shapes and Azure/PoP CDN edge branches.
  const AUDIO_BYTES = new Uint8Array(4096);
  for (let i = 0; i < AUDIO_BYTES.length; i++) AUDIO_BYTES[i] = i % 251;
  const CDN_ETAG = '"real-router-cdn-etag"';
  let cdnResponder = createLiveCdnResponder({
    bytes: AUDIO_BYTES,
    etag: CDN_ETAG,
    backend: 'azure',
    outOfRangeMode: '200',
  });

  const mockUpstreamFetch = async (url, init = {}) => {
    const u = new URL(url);
    if (u.hostname === 'aac.saavncdn.com') {
      return cdnResponder(url, init);
    }

    assert.equal(u.hostname, 'www.jiosaavn.com');
    const op = u.searchParams.get('__call');
    const cookie = String(init.headers?.cookie || '');
    const isMultiCookie = cookie.includes('hindi') && cookie.includes('tamil');
    const cookieLang = cookie.includes('tamil') ? 'tamil' : 'hindi';
    const makeSong = (id, title, lang = 'hindi') => makeLiveSongRaw({ id, title, language: lang });

    if (op === 'search.getResults') {
      return jsonResponse({
        total: 2,
        start: 0,
        results: [makeSong('search_1', 'Search &amp; One', 'hindi'), makeSong('search_2', 'Search Two', 'hindi')],
      });
    }
    if (op === 'song.getDetails') {
      const pid = u.searchParams.get('pids');
      return jsonResponse({ songs: [makeSong(pid, `Song ${pid}`, 'hindi')] });
    }
    if (op === 'content.getTrending') {
      const reqLang = u.searchParams.get('entity_language');
      assert.ok(reqLang, 'content.getTrending requires entity_language');
      return htmlJsonResponse(makeLiveTrending({ language: reqLang }));
    }
    if (op === 'content.getCharts') {
      return htmlJsonResponse(
        isMultiCookie
          ? [
              ...makeLiveCharts({ language: 'hindi', includeMissingLanguage: false }),
              ...makeLiveCharts({ language: 'tamil' }),
            ]
          : makeLiveCharts({ language: cookieLang }),
      );
    }
    if (op === 'webapi.getLaunchData') {
      const base = makeLiveLaunchData({
        language: cookieLang,
        newTrending: [makeSong('tr_anon_1', 'Anon Trending', 'hindi')],
      });
      if (isMultiCookie) {
        base.top_playlists = [
          ...makeLiveLaunchData({ language: 'hindi' }).top_playlists,
          ...makeLiveLaunchData({ language: 'tamil' }).top_playlists,
        ];
      }
      return jsonResponse(base);
    }
    if (op === 'content.getBrowseModules') {
      return htmlJsonResponse(makeLiveBrowseModules({ language: cookieLang }));
    }
    if (op === 'channel.getDetails') {
      const cid = u.searchParams.get('channel_id');
      const chLang = cid.includes('tamil') ? 'tamil' : 'hindi';
      const details = makeLiveChannelDetails({ channelId: cid, language: chLang });
      if (isMultiCookie) {
        details.top_playlists.push({
          id: `ch_${cid}_tamil_pl`,
          title: `tamil Channel ${cid} Mix`,
          type: 'playlist',
          language: 'tamil',
          perma_url: `https://www.jiosaavn.com/featured/ch/ch_${cid}_tamil_pl`,
          image: 'http://c.saavncdn.com/1/ch_150x150.jpg',
        });
      }
      return htmlJsonResponse(details);
    }
    if (op === 'playlist.getDetails') {
      const listid = u.searchParams.get('listid');
      const lang = listid.includes('tamil') ? 'tamil' : 'hindi';
      return jsonResponse({
        id: listid,
        title: `Playlist ${listid}`,
        type: 'playlist',
        language: lang,
        list: [makeSong(`pl_song_${listid}`, `Track in ${listid}`, lang)],
      });
    }
    if (op === 'webradio.createEntityStation') {
      return jsonResponse({ stationid: 'st_real_1' });
    }
    if (op === 'webradio.getSong') {
      return jsonResponse({
        stationid: 'st_real_1',
        0: { song: makeSong('search_1', 'Seed Song', 'hindi') },
        1: { song: makeSong('sug_real_1', 'Suggestion &amp; One', 'hindi') },
        2: { song: makeSong('sug_real_1', 'Duplicate Suggestion', 'hindi') },
        3: { song: makeSong('sug_real_2', 'Suggestion Two', 'hindi') },
      });
    }
    throw new Error(`Unexpected upstream api.php call: ${op}`);
  };

  // 1. Real Render createWebServer (relay mode over loopback HTTP, discovery enabled)
  const server = createWebServer({
    commitSha: 'sha_real_render',
    enableDiscovery: true,
    fetch: mockUpstreamFetch,
    fetchMedia: mockUpstreamFetch,
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  t.after(() => new Promise((done) => server.close(done)));
  const { port } = server.address();
  const renderLoopbackOrigin = `http://127.0.0.1:${port}`;

  // 2. Real Vercel createRouter (redirect mode, discovery enabled, Render /api/playlists fallback)
  const vercelRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    commitSha: 'sha_real_vercel',
    enableDiscovery: true,
    fetch: mockUpstreamFetch,
    fetchMedia: mockUpstreamFetch,
  });
  const vercelOrigin = 'https://vercel.real.test';
  const vercelResult = await verifyJioSaavnLive({
    origin: vercelOrigin,
    mode: 'vercel',
    profile: 'discovery',
    renderOrigin: renderLoopbackOrigin,
    expectedCommit: 'sha_real_vercel',
    strictCdn: true,
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(url);
      if (u.origin === vercelOrigin) {
        const res = await vercelRouter.handle({
          method: init.method || 'GET',
          url: `${u.pathname}${u.search}`,
          signal: init.signal,
        });
        return new Response(res.body, { status: res.status, headers: res.headers });
      }
      if (u.origin === renderLoopbackOrigin) {
        return fetch(url, init);
      }
      return mockUpstreamFetch(url, init);
    },
    log: () => {},
  });
  assert.equal(vercelResult.version.commit, 'sha_real_vercel');
  assert.equal(vercelResult.runnerCdn.etag, CDN_ETAG);
  assert.equal(vercelResult.runnerCdn.initialEtag, CDN_ETAG);
  assert.equal(vercelResult.runnerCdn.nonzeroBytes, 512);
  assert.equal(vercelResult.discovery.playlistDetailDependency, 'render');
  assert.equal(vercelResult.discovery.trendingNoCookieCount, 3);
  assert.equal(vercelResult.discovery.trendingMultilingualCount, 4);
  assert.equal(vercelResult.discovery.suggestionsCount, 2);
  assert.equal(vercelResult.discovery.verifiedAudioTrackId, 'tr_hindi_1');
  assert.deepEqual(vercelResult.discovery.verifiedAudioByCategory, {
    trending: 'tr_hindi_1',
    featuredPlaylist: 'pl_song_hindi_fp_1',
    chart: 'pl_song_hindi_chart_1',
    mood: 'pl_song_ch_hindi_ch_mood_pl1',
    genre: 'pl_song_ch_hindi_ch_genre_pl1',
    suggestions: 'sug_real_1',
  });
  assert.equal(vercelResult.discovery.cdnPlaybackConfirmed, true);
  assert.equal(vercelResult.discovery.cdnBlockedFromRunner, false);
  assert.equal(vercelResult.discovery.verifiedAudioStatusByCategory.chart.cdnStatus, 206);
  assert.equal(vercelResult.discovery.verifiedAudioStatusByCategory.chart.cdnConfirmed, true);

  // Runner CDN 403 on discovery tracks records blocked status instead of claiming confirmed CDN playback
  const blockedCdnVercel = await verifyJioSaavnLive({
    origin: vercelOrigin,
    mode: 'vercel',
    profile: 'discovery',
    renderOrigin: renderLoopbackOrigin,
    expectedCommit: 'sha_real_vercel',
    strictCdn: false,
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: async (url, init = {}) => {
      const u = new URL(url);
      if (u.hostname === 'aac.saavncdn.com') {
        return new Response('blocked', { status: 403 });
      }
      if (u.origin === vercelOrigin) {
        const res = await vercelRouter.handle({
          method: init.method || 'GET',
          url: `${u.pathname}${u.search}`,
          signal: init.signal,
        });
        return new Response(res.body, { status: res.status, headers: res.headers });
      }
      if (u.origin === renderLoopbackOrigin) {
        return fetch(url, init);
      }
      return mockUpstreamFetch(url, init);
    },
    log: () => {},
  });
  assert.equal(blockedCdnVercel.discovery.cdnPlaybackConfirmed, false);
  assert.equal(blockedCdnVercel.discovery.cdnBlockedFromRunner, true);
  assert.equal(blockedCdnVercel.discovery.verifiedAudioStatusByCategory.trending.cdnStatus, 403);
  assert.equal(blockedCdnVercel.discovery.verifiedAudioStatusByCategory.trending.cdnBlocked, true);
  assert.equal(blockedCdnVercel.discovery.verifiedAudioStatusByCategory.trending.cdnConfirmed, false);

  // Reshuffled identical ID sets between hindi and tamil MUST fail stable language separation
  await assert.rejects(
    verifyJioSaavnLive({
      origin: vercelOrigin,
      mode: 'vercel',
      profile: 'discovery',
      renderOrigin: renderLoopbackOrigin,
      expectedCommit: 'sha_real_vercel',
      strictCdn: false,
      retryOptions: { attempts: 1, delayMs: 0 },
      fetchImpl: async (url, init = {}) => {
        const u = new URL(url);
        if (u.origin === vercelOrigin && u.pathname === '/api/trending') {
          const langParam = u.searchParams.get('language');
          const songs =
            langParam === 'tamil'
              ? [
                  { id: 'shuf_b', name: 'B', duration: 100, language: 'tamil' },
                  { id: 'shuf_a', name: 'A', duration: 100, language: 'tamil' },
                ]
              : [
                  { id: 'shuf_a', name: 'A', duration: 100, language: langParam || 'hindi' },
                  { id: 'shuf_b', name: 'B', duration: 100, language: langParam || 'hindi' },
                ];
          return Response.json({
            success: true,
            meta: { entitiesDecoded: true },
            data: {
              languages: langParam ? [langParam] : u.searchParams.get('languages') ? ['hindi', 'tamil'] : [],
              songs,
              playlists: [],
              albums: [],
            },
          });
        }
        if (u.origin === vercelOrigin) {
          const res = await vercelRouter.handle({
            method: init.method || 'GET',
            url: `${u.pathname}${u.search}`,
            signal: init.signal,
          });
          return new Response(res.body, { status: res.status, headers: res.headers });
        }
        if (u.origin === renderLoopbackOrigin) {
          return fetch(url, init);
        }
        return mockUpstreamFetch(url, init);
      },
      log: () => {},
    }),
    /language attribution check/,
  );

  const renderResult = await verifyJioSaavnLive({
    origin: renderLoopbackOrigin,
    mode: 'render',
    profile: 'discovery',
    expectedCommit: 'sha_real_render',
    retryOptions: { attempts: 1, delayMs: 0 },
    log: () => {},
  });
  assert.equal(renderResult.version.commit, 'sha_real_render');
  assert.equal(renderResult.audioMetrics.etag, CDN_ETAG);
  assert.equal(renderResult.audioMetrics.bytes, 512);
  assert.equal(renderResult.discovery.playlistDetailVerified, true);
  assert.equal(renderResult.discovery.playlistDetailDependency, 'self');
  assert.equal(renderResult.discovery.trendingNoCookieCount, 3);
  assert.equal(renderResult.discovery.trendingMultilingualCount, 4);
  assert.equal(renderResult.discovery.suggestionsCount, 0);
  assert.equal(renderResult.discovery.verifiedAudioTrackId, 'tr_hindi_1');
  assert.deepEqual(renderResult.discovery.verifiedAudioByCategory, {
    trending: 'tr_hindi_1',
    featuredPlaylist: 'pl_song_hindi_fp_1',
    chart: 'pl_song_hindi_chart_1',
    mood: 'pl_song_ch_hindi_ch_mood_pl1',
    genre: 'pl_song_ch_hindi_ch_genre_pl1',
  });

  // Also exercise PoP CDN branch (ignores stale If-Range with 206 + audio 416 omitting Content-Range)
  cdnResponder = createLiveCdnResponder({
    bytes: AUDIO_BYTES,
    etag: CDN_ETAG,
    backend: 'pop',
    outOfRangeMode: '416-audio-no-cr',
  });
  const popRenderResult = await verifyJioSaavnLive({
    origin: renderLoopbackOrigin,
    mode: 'render',
    profile: 'unified-baseline',
    expectedCommit: 'sha_real_render',
    retryOptions: { attempts: 1, delayMs: 0 },
    log: () => {},
  });
  assert.equal(popRenderResult.audioMetrics.etag, CDN_ETAG);
  assert.equal(popRenderResult.audioMetrics.bytes, 512);
});

test('verifyJioSaavnLive enforces strict Render stale If-Range 200/206 and omitted Content-Range 416 contracts', async () => {
  const etag = '"strict-etag-1"';
  const makeStrictRenderFetch = ({
    staleIfRangeResponse = () =>
      new Response(new Uint8Array(4096), {
        status: 200,
        headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag },
      }),
    outOfRangeResponse = () =>
      new Response(null, {
        status: 416,
        headers: { 'content-type': 'audio/mp4', 'content-length': '0' },
      }),
  } = {}) => async (url, init = {}) => {
    const { pathname } = new URL(url);
    if (pathname === '/healthz') return Response.json({ ok: true });
    if (pathname === '/api/version') {
      return Response.json({
        success: true,
        data: {
          contractVersion: 1,
          commit: 'sha_strict',
          mode: 'relay',
          capabilities: ['search', 'audio', 'version', 'albums', 'playlists', 'artists'],
        },
      });
    }
    if (pathname === '/api/search/songs') {
      return new Response(
        JSON.stringify({ success: true, data: { results: [{ id: 's_strict_1' }, { id: 's_strict_2' }] } }),
        {
          status: 200,
          headers: { 'access-control-allow-origin': '*', 'content-type': 'application/json' },
        },
      );
    }
    if (pathname.startsWith('/api/audio/') && init.method === 'OPTIONS') {
      return new Response(null, {
        status: 204,
        headers: {
          'access-control-allow-origin': '*',
          'access-control-allow-methods': 'GET, HEAD, OPTIONS',
          'access-control-allow-headers': 'Range, If-Range, Content-Type',
        },
      });
    }
    if (pathname.startsWith('/api/audio/')) {
      const range = init.headers?.Range || '';
      const ifRange = init.headers?.['If-Range'];
      if (!range) {
        return new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag },
        });
      }
      if (range === 'bytes=5096-6095') {
        return outOfRangeResponse();
      }
      if (range === 'bytes=512-1023' && ifRange === etag) {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/4096',
            'content-length': '512',
            etag,
          },
        });
      }
      if (range === 'bytes=512-1023' && ifRange && ifRange !== etag) {
        return staleIfRangeResponse();
      }
      if (range === 'bytes=512-1023') {
        return new Response(new Uint8Array(512), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/4096',
            'content-length': '512',
            etag,
          },
        });
      }
    }
    throw new Error(`Unexpected URL ${url}`);
  };

  // Positive baselines: stale If-Range 200 + 416 without Content-Range (audio/mp4 + Content-Length: 0 + empty body),
  // and stale If-Range 206 with exact 512-byte body.
  const okStale200 = await verifyJioSaavnLive({
    origin: 'https://render.example',
    mode: 'render',
    profile: 'unified-baseline',
    expectedCommit: 'sha_strict',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: makeStrictRenderFetch(),
    log: () => {},
  });
  assert.equal(okStale200.audioMetrics.etag, etag);

  const okStale206 = await verifyJioSaavnLive({
    origin: 'https://render.example',
    mode: 'render',
    profile: 'unified-baseline',
    expectedCommit: 'sha_strict',
    retryOptions: { attempts: 1, delayMs: 0 },
    fetchImpl: makeStrictRenderFetch({
      staleIfRangeResponse: () =>
        new Response(new Uint8Array(512), {
          status: 206,
          headers: {
            'content-type': 'audio/mp4',
            'content-range': 'bytes 512-1023/4096',
            'content-length': '512',
            etag,
          },
        }),
    }),
    log: () => {},
  });
  assert.equal(okStale206.audioMetrics.bytes, 512);

  // 1. Stale If-Range 200 fails on mismatched ETag, weak/missing ETag, non-audio Content-Type, or empty body
  for (const [label, staleIfRangeResponse, expectedErr] of [
    [
      'mismatched ETag',
      () =>
        new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag: '"different-etag"' },
        }),
      /If-Range mismatch 200 ETag mismatch/,
    ],
    [
      'weak ETag',
      () =>
        new Response(new Uint8Array(4096), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '4096', etag: 'W/"weak"' },
        }),
      /If-Range mismatch 200 missing strong ETag/,
    ],
    [
      'non-audio Content-Type',
      () =>
        new Response('<html>oops</html>', {
          status: 200,
          headers: { 'content-type': 'text/html', etag },
        }),
      /If-Range mismatch 200 unexpected Content-Type/,
    ],
    [
      'zero Content-Length',
      () =>
        new Response(null, {
          status: 200,
          headers: { 'content-type': 'audio/mp4', 'content-length': '0', etag },
        }),
      /If-Range mismatch 200 invalid Content-Length/,
    ],
    [
      'empty body without Content-Length',
      () =>
        new Response(new Uint8Array(0), {
          status: 200,
          headers: { 'content-type': 'audio/mp4', etag },
        }),
      /stream ended with 0 bytes/,
    ],
  ]) {
    await assert.rejects(
      verifyJioSaavnLive({
        origin: 'https://render.example',
        mode: 'render',
        profile: 'unified-baseline',
        expectedCommit: 'sha_strict',
        retryOptions: { attempts: 1, delayMs: 0 },
        fetchImpl: makeStrictRenderFetch({ staleIfRangeResponse }),
        log: () => {},
      }),
      expectedErr,
      `Expected stale If-Range 200 (${label}) to fail`,
    );
  }

  // 2. Stale If-Range 206 fails when actual returned byte count !== cr.end - cr.start + 1
  for (const [label, bodyBytes, contentLengthHeader] of [
    ['truncated body without Content-Length', 256, null],
    ['empty body without Content-Length', 0, null],
    ['oversized body', 2048, null],
    ['Content-Length mismatches body', 256, '256'],
  ]) {
    await assert.rejects(
      verifyJioSaavnLive({
        origin: 'https://render.example',
        mode: 'render',
        profile: 'unified-baseline',
        expectedCommit: 'sha_strict',
        retryOptions: { attempts: 1, delayMs: 0 },
        fetchImpl: makeStrictRenderFetch({
          staleIfRangeResponse: () => {
            const headers = {
              'content-type': 'audio/mp4',
              'content-range': 'bytes 512-1023/4096',
              etag,
            };
            if (contentLengthHeader !== null) headers['content-length'] = contentLengthHeader;
            return new Response(new Uint8Array(bodyBytes), { status: 206, headers });
          },
        }),
        log: () => {},
      }),
      /206 byte count mismatch|exceeded bounded byte cap/,
      `Expected stale If-Range 206 (${label}) to fail`,
    );
  }

  // 3. Out-of-range 416 omitting Content-Range fails on non-audio Content-Type, missing/non-zero Content-Length, or non-empty body
  for (const [label, outOfRangeResponse, expectedErr] of [
    [
      'non-audio Content-Type',
      () =>
        new Response(null, {
          status: 416,
          headers: { 'content-type': 'text/plain', 'content-length': '0' },
        }),
      /416 without Content-Range unexpected Content-Type/,
    ],
    [
      'missing Content-Length',
      () =>
        new Response(null, {
          status: 416,
          headers: { 'content-type': 'audio/mp4' },
        }),
      /416 without Content-Range expected Content-Length 0/,
    ],
    [
      'non-zero Content-Length with body',
      () =>
        new Response('Range Not Satisfiable', {
          status: 416,
          headers: { 'content-type': 'audio/mp4', 'content-length': '21' },
        }),
      /416 without Content-Range expected Content-Length 0/,
    ],
    [
      'non-empty body despite Content-Length 0',
      () =>
        new Response('oops', {
          status: 416,
          headers: { 'content-type': 'audio/mp4', 'content-length': '0' },
        }),
      /exceeded bounded byte cap/,
    ],
  ]) {
    await assert.rejects(
      verifyJioSaavnLive({
        origin: 'https://render.example',
        mode: 'render',
        profile: 'unified-baseline',
        expectedCommit: 'sha_strict',
        retryOptions: { attempts: 1, delayMs: 0 },
        fetchImpl: makeStrictRenderFetch({ outOfRangeResponse }),
        log: () => {},
      }),
      expectedErr,
      `Expected 416 without Content-Range (${label}) to fail`,
    );
  }
});


test('Pages artifact ID download extracts the validated entry point at the deploy root', () => {
  const workflow = readFileSync(new URL('../../.github/workflows/deploy.yml', import.meta.url), 'utf8');
  const download = workflow.split('- name: Download validated Pages artifact by ID')[1].split('- name: Atomic Pages')[0];
  assert.match(download, /artifact-ids: \$\{\{ needs\.validate\.outputs\.pages_artifact_id \}\}/);
  assert.match(download, /merge-multiple: true/);
  assert.match(download, /path: m14u\/dist/);
  assert.match(download, /run: test -f dist\/index\.html/);
});

test('probeOriginProfile retries cold-start timeout, 502, and 503 only and logs failure reasons', async () => {
  const logs = [];
  let calls = 0;
  const profile = await probeOriginProfile({
    origin: 'https://render.example',
    mode: 'render',
    maxAttempts: 4,
    retryDelayMs: 0,
    requestTimeoutMs: 5_000,
    totalTimeoutMs: 15_000,
    log: (msg) => logs.push(msg),
    fetchImpl: async () => {
      calls++;
      if (calls === 1) throw new DOMException('timed out', 'TimeoutError');
      if (calls === 2) return new Response('bad gateway', { status: 502 });
      if (calls === 3) return new Response('unavailable', { status: 503 });
      return jsonResponse({
        success: true,
        data: {
          contractVersion: 1,
          mode: 'relay',
          capabilities: ['audio', 'version', 'search', 'trending', 'browse', 'suggestions'],
        },
      });
    },
  });
  assert.equal(profile, 'discovery');
  assert.equal(calls, 4);
  assert.equal(logs.length, 3);
  assert.match(logs[0], /TimeoutError/);
  assert.match(logs[1], /HTTP 502/);
  assert.match(logs[2], /HTTP 503/);

  for (const status of [429, 403]) {
    const blockedLogs = [];
    let blockedCalls = 0;
    const blocked = await probeOriginProfile({
      origin: 'https://render.example',
      mode: 'render',
      maxAttempts: 4,
      retryDelayMs: 0,
      log: (msg) => blockedLogs.push(msg),
      fetchImpl: async () => {
        blockedCalls++;
        return new Response('blocked', { status });
      },
    });
    assert.equal(blocked, null);
    assert.equal(blockedCalls, 1);
    assert.match(blockedLogs[0], new RegExp(`HTTP ${status}`));
  }

  let legacyCalls = 0;
  const legacy = await probeOriginProfile({
    origin: 'https://render.example',
    mode: 'render',
    maxAttempts: 4,
    retryDelayMs: 0,
    fetchImpl: async () => {
      legacyCalls++;
      return new Response('not found', { status: 404 });
    },
  });
  assert.equal(legacy, 'legacy');
  assert.equal(legacyCalls, 1);

  const exhaustedLogs = [];
  await assert.rejects(
    runRenderAtomicDeploy({
      renderApi: {
        listDeploys: async () => [{ id: 'dep-live', commitId: 'sha_prev', status: 'live' }],
        getService: async () => { throw new Error('must not inspect service'); },
        triggerDeploy: async () => { throw new Error('must not deploy'); },
      },
      commitHash: 'sha_next',
      migrationMode: 'unified',
      candidateProfile: 'discovery',
      prodOrigin: 'https://render.example',
      detectProfile: ({ origin }) =>
        probeOriginProfile({
          origin,
          mode: 'render',
          maxAttempts: 2,
          retryDelayMs: 0,
          log: (msg) => exhaustedLogs.push(msg),
          fetchImpl: async () => new Response('sleeping', { status: 503 }),
        }),
      log: () => {},
    }),
    /Unable to determine prior profile for live deploy dep-live; refusing mutation/,
  );
  assert.equal(exhaustedLogs.length, 2);
  assert.match(exhaustedLogs[1], /HTTP 503.*giving up/);
});
