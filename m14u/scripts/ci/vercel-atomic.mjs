import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assertMainFreshness, fetchLiveMainShaFromApi } from './detect-targets.mjs';
import { probeOriginProfile, redactObject, redactSecrets, verifyJioSaavnLive } from './verify-live.mjs';

const VERCEL_API = 'https://api.vercel.com';

export function extractStagedDeploymentUrl(stdout) {
  if (typeof stdout !== 'string') {
    throw new Error('Staged Vercel deploy produced no stdout');
  }
  const matches = stdout.match(/https:\/\/[a-zA-Z0-9.-]+\.vercel\.app\b/g);
  if (!matches || matches.length === 0) {
    throw new Error('Unable to parse staged deployment URL from Vercel CLI stdout');
  }
  return matches[matches.length - 1];
}

function normalizeDeploymentRecord(payload, expectedProjectId) {
  const id = payload?.id || payload?.uid;
  if (!id) {
    throw new Error('Vercel deployment lookup returned no deployment id');
  }
  if (expectedProjectId && payload?.projectId && payload.projectId !== expectedProjectId) {
    throw new Error(`Vercel deployment ${id} belongs to project ${payload.projectId}, expected ${expectedProjectId}`);
  }
  const commitSha = payload?.meta?.githubCommitSha || payload?.meta?.gitCommitSha || null;
  return {
    id,
    url: payload.url || '',
    readyState: payload.readyState || payload.state || null,
    projectId: payload.projectId || expectedProjectId || null,
    commitSha,
    meta: payload.meta || {},
  };
}

export function createVercelClient({
  token,
  teamId,
  projectId,
  prodHostname = 'm14u-jiosaavn.vercel.app',
  fetchImpl = fetch,
}) {
  async function request(path, init = {}) {
    const sep = path.includes('?') ? '&' : '?';
    const res = await fetchImpl(`${VERCEL_API}${path}${sep}teamId=${encodeURIComponent(teamId)}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: init.signal ?? AbortSignal.timeout(20_000),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = redactSecrets(payload?.error?.message || res.statusText || 'unknown', [token]);
      throw new Error(`Vercel API ${redactSecrets(path, [token])} failed (${res.status}): ${msg}`);
    }
    return payload;
  }

  return {
    async getAliasPointer(hostname = prodHostname) {
      const alias = await request(`/v4/aliases/${encodeURIComponent(hostname)}`);
      if (alias?.projectId !== projectId) {
        throw new Error(
          `Vercel alias ${hostname} projectId mismatch (expected ${projectId}, got ${alias?.projectId || 'missing'})`,
        );
      }
      if (!alias?.deploymentId) {
        throw new Error(`Vercel alias ${hostname} returned no deploymentId`);
      }
      return {
        deploymentId: alias.deploymentId,
        url: alias.alias || hostname,
        projectId: alias.projectId,
      };
    },

    async getDeployment(deploymentIdOrUrl) {
      const payload = await request(`/v13/deployments/${encodeURIComponent(deploymentIdOrUrl)}`);
      return normalizeDeploymentRecord(payload, projectId);
    },

    async findDeploymentByUrl(stagedUrl) {
      const parsed = URL.parse(stagedUrl);
      if (!parsed || parsed.protocol !== 'https:' || !parsed.hostname) {
        throw new Error(`Invalid staged deployment URL "${stagedUrl}"`);
      }
      return this.getDeployment(parsed.hostname);
    },

    async getLiveProductionDeployment(hostname = prodHostname) {
      const pointer = await this.getAliasPointer(hostname);
      const deployment = await this.getDeployment(pointer.deploymentId);
      if (deployment.readyState && deployment.readyState !== 'READY') {
        throw new Error(`Serving Vercel deployment ${deployment.id} is not READY (${deployment.readyState})`);
      }
      return deployment;
    },

    async rollbackToDeployment(deploymentId) {
      return request(`/v9/projects/${encodeURIComponent(projectId)}/rollback/${encodeURIComponent(deploymentId)}`, {
        method: 'POST',
      });
    },
  };
}

async function waitForAliasTarget(vercelApi, expectedDeploymentId, { pollMs = 2000, timeoutMs = 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastPointer = null;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      lastPointer = await vercelApi.getAliasPointer();
      lastError = null;
      if (lastPointer?.deploymentId === expectedDeploymentId) {
        return { matched: true, pointer: lastPointer, lastError: null };
      }
    } catch (err) {
      lastError = err;
    }
    if (Date.now() + pollMs > deadline) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { matched: false, pointer: lastPointer, lastError };
}

async function reconcileAliasPromotion(
  vercelApi,
  candidateId,
  { pollMs = 2000, timeoutMs = 30_000 } = {},
) {
  const deadline = Date.now() + timeoutMs;
  let lastPointer = null;
  let lastDeployment = null;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      lastPointer = await vercelApi.getAliasPointer();
      lastError = null;
      if (lastPointer?.deploymentId === candidateId) {
        return { matched: true, pointer: lastPointer, deployment: lastDeployment, lastError: null };
      }
    } catch (err) {
      lastError = err;
    }
    if (typeof vercelApi.getDeployment === 'function') {
      try {
        lastDeployment = await vercelApi.getDeployment(candidateId);
      } catch (err) {
        lastError = lastError || err;
      }
    }
    if (Date.now() + pollMs > deadline) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { matched: false, pointer: lastPointer, deployment: lastDeployment, lastError };
}

function makeOutcomeError(message, outcome, result, cause) {
  const err = new Error(message);
  err.outcome = outcome;
  err.result = result;
  if (cause) err.cause = cause;
  return err;
}

function summarizeDeployment(dep, profile) {
  if (!dep) return null;
  return {
    id: dep.id,
    url: dep.url || '',
    commitSha: dep.commitSha || null,
    profile,
  };
}

async function verifyPreviousStillServing({
  vercelApi,
  previous,
  previousProfile,
  prodOrigin,
  verifyLive,
  originalError,
}) {
  let pointer;
  try {
    pointer = await vercelApi.getAliasPointer();
  } catch (pointerErr) {
    const result = {
      outcome: 'unresolved',
      previous: summarizeDeployment(previous, previousProfile),
      error: originalError.message,
      recoveryError: pointerErr.message,
    };
    throw makeOutcomeError(
      `Vercel deploy failed (${originalError.message}) and alias check failed (${pointerErr.message})`,
      'unresolved',
      result,
      originalError,
    );
  }

  if (pointer?.deploymentId !== previous.id) {
    const result = {
      outcome: 'unresolved',
      previous: summarizeDeployment(previous, previousProfile),
      observedAliasDeploymentId: pointer?.deploymentId || null,
      error: originalError.message,
    };
    throw makeOutcomeError(
      `Vercel deploy failed (${originalError.message}) and alias now points to ${pointer?.deploymentId || 'unknown'} instead of ${previous.id}`,
      'unresolved',
      result,
      originalError,
    );
  }

  try {
    await verifyLive({
      origin: prodOrigin,
      profile: previousProfile,
      expectedCommit: previous.commitSha || null,
      allowUnknownCommit: !previous.commitSha,
      phase: 'previous-still-serving',
    });
    const result = {
      outcome: 'failed_previous_still_serving',
      previous: summarizeDeployment(previous, previousProfile),
      error: originalError.message,
    };
    throw makeOutcomeError(
      `Vercel deploy failed before promotion; previous ${previous.id} (${previousProfile}) still serving: ${originalError.message}`,
      'failed_previous_still_serving',
      result,
      originalError,
    );
  } catch (verifyErr) {
    if (verifyErr.outcome) throw verifyErr;
    const result = {
      outcome: 'unresolved',
      previous: summarizeDeployment(previous, previousProfile),
      error: originalError.message,
      recoveryError: verifyErr.message,
    };
    throw makeOutcomeError(
      `Vercel deploy failed (${originalError.message}) and previous ${previous.id} verification failed (${verifyErr.message})`,
      'unresolved',
      result,
      originalError,
    );
  }
}

export async function runVercelAtomicDeploy({
  vercelApi,
  commitHash = null,
  checkFreshness = null,
  stageDeploy,
  deployProd,
  promoteCli,
  rollbackCli,
  verifyStaged,
  verifyLive,
  detectProfile,
  previousProfile,
  candidateProfile = 'legacy',
  prodOrigin = 'https://m14u-jiosaavn.vercel.app',
  protectionBypassSecret = null,
  aliasPollOptions = { pollMs: 2000, timeoutMs: 60_000 },
  reconcilePollOptions = { pollMs: 2000, timeoutMs: 30_000 },
  log = console.log,
}) {
  log('[vercel] Capturing current production alias and deployment...');
  const previous = await vercelApi.getLiveProductionDeployment();
  log(`[vercel] Snapshot: ${previous.id} (${previous.url})`);

  // Backward-compatible direct deploy mode for legacy unit tests that mock deployProd only.
  if (!stageDeploy && !promoteCli && deployProd) {
    let deployed = false;
    try {
      deployed = true;
      log('[vercel] Deploying jiosaavn/jiosaavn-api to production...');
      await deployProd();
      log('[vercel] Verifying live search + 302 redirect + 206 byte range...');
      const verified = await verifyLive({ origin: prodOrigin, profile: candidateProfile, phase: 'candidate-live' });
      log('[vercel] Deployed and verified');
      return { outcome: 'committed', status: 'committed', previous, verified };
    } catch (error) {
      log(`[vercel] ERROR: ${error.message}`);
      if (deployed) {
        try {
          log(`[vercel] Rolling back to ${previous.id}...`);
          await vercelApi.rollbackToDeployment(previous.id);
        } catch (apiErr) {
          if (rollbackCli) {
            await rollbackCli(previous.id);
          } else {
            throw new Error(`Vercel deploy failed (${error.message}) and rollback failed (${apiErr.message})`);
          }
        }
      }
      throw new Error(`Vercel atomic deploy failed and rolled back to ${previous.id}: ${error.message}`);
    }
  }

  let resolvedPreviousProfile = previousProfile;
  if (!resolvedPreviousProfile) {
    if (detectProfile) {
      resolvedPreviousProfile = await detectProfile({ origin: prodOrigin, deployment: previous });
      if (!resolvedPreviousProfile) {
        throw new Error(`Unable to determine prior profile for healthy deployment ${previous.id}; refusing mutation.`);
      }
    } else {
      resolvedPreviousProfile = 'legacy';
    }
  }
  log(`[vercel] Baseline profile=${resolvedPreviousProfile}, candidateProfile=${candidateProfile}`);

  let candidate = null;
  let promoted = false;
  const runStagedVerify = verifyStaged || verifyLive;

  try {
    log('[vercel] Staging immutable candidate (--prod --skip-domain)...');
    const stageOutput = await stageDeploy();
    const stagedUrl = extractStagedDeploymentUrl(stageOutput);
    candidate = await vercelApi.findDeploymentByUrl(stagedUrl);
    if (candidate.id === previous.id) {
      throw new Error(`Staged deploy resolved to existing deployment ${previous.id}`);
    }
    if (candidate.readyState && candidate.readyState !== 'READY') {
      throw new Error(`Staged candidate ${candidate.id} is not READY (${candidate.readyState})`);
    }
    if (commitHash && candidate.commitSha && candidate.commitSha !== commitHash) {
      throw new Error(`Staged candidate ${candidate.id} commit mismatch: expected ${commitHash}, got ${candidate.commitSha}`);
    }
    const expectedCandidateCommit = commitHash || candidate.commitSha || null;
    if (candidateProfile !== 'legacy' && !expectedCandidateCommit) {
      throw new Error(`Staged candidate ${candidate.id} missing expected commit SHA for profile "${candidateProfile}"`);
    }
    log(`[vercel] Staged candidate: ${candidate.id} (${candidate.url || stagedUrl})`);

    const aliasAfterStage = await vercelApi.getAliasPointer();
    if (aliasAfterStage.deploymentId !== previous.id) {
      throw makeOutcomeError(
        `Staged deploy unexpectedly changed production alias to ${aliasAfterStage.deploymentId}`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          observedAliasDeploymentId: aliasAfterStage.deploymentId,
        },
      );
    }

    const stagedOrigin = stagedUrl.startsWith('https://') ? stagedUrl : `https://${candidate.url}`;
    const requestHeaders = protectionBypassSecret
      ? { 'x-vercel-protection-bypass': protectionBypassSecret }
      : null;

    log(`[vercel] Verifying staged candidate ${candidate.id} (${candidateProfile})...`);
    await runStagedVerify({
      origin: stagedOrigin,
      deployment: candidate,
      profile: candidateProfile,
      expectedCommit: expectedCandidateCommit,
      requestHeaders,
      phase: 'staged-candidate',
    });

    if (checkFreshness) {
      log('[vercel] Re-verifying main branch freshness immediately before promotion...');
      await checkFreshness();
    }

    const prePromotePointer = await vercelApi.getAliasPointer();
    if (prePromotePointer.deploymentId !== previous.id) {
      throw makeOutcomeError(
        `Production alias moved to ${prePromotePointer.deploymentId} before promote; aborting without overwriting`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          observedAliasDeploymentId: prePromotePointer.deploymentId,
        },
      );
    }

    log(`[vercel] Promoting staged candidate ${candidate.id}...`);
    try {
      await promoteCli(candidate.id);
    } catch (promoteErr) {
      log(`[vercel] Promote CLI error/timeout (${promoteErr.message}); reconciling deployment and alias...`);
      const reconciled = await reconcileAliasPromotion(vercelApi, candidate.id, reconcilePollOptions);
      if (!reconciled.matched) {
        const observedAlias = reconciled.pointer?.deploymentId || 'unknown';
        const candState = reconciled.deployment?.readyState || 'unknown';
        const pollErrDetail = reconciled.lastError ? `; pollError=${reconciled.lastError.message}` : '';
        throw makeOutcomeError(
          `Vercel promote pending/uncertain after error (${promoteErr.message}); alias=${observedAlias}, candidateState=${candState}${pollErrDetail}`,
          'unresolved',
          {
            outcome: 'unresolved',
            previous: summarizeDeployment(previous, resolvedPreviousProfile),
            candidate: summarizeDeployment(candidate, candidateProfile),
            observedAliasDeploymentId: reconciled.pointer?.deploymentId || null,
            observedCandidateState: reconciled.deployment?.readyState || null,
            error: promoteErr.message,
            recoveryError: reconciled.lastError?.message || null,
          },
          promoteErr,
        );
      }
      log(`[vercel] Reconciliation confirmed candidate ${candidate.id} is promoted.`);
    }

    promoted = true;
    const promotedWait = await waitForAliasTarget(vercelApi, candidate.id, aliasPollOptions);
    if (!promotedWait.matched) {
      throw makeOutcomeError(
        `Production alias did not converge to candidate ${candidate.id} (observed ${promotedWait.pointer?.deploymentId || 'unknown'})`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          observedAliasDeploymentId: promotedWait.pointer?.deploymentId || null,
          error: promotedWait.lastError?.message || 'Alias convergence timeout',
        },
      );
    }

    log(`[vercel] Verifying public production domain ${prodOrigin} (${candidateProfile})...`);
    const verified = await verifyLive({
      origin: prodOrigin,
      profile: candidateProfile,
      expectedCommit: expectedCandidateCommit,
      phase: 'candidate-live',
    });

    log('[vercel] Deployed, promoted, and verified');
    return {
      outcome: 'committed',
      status: 'committed',
      previous: summarizeDeployment(previous, resolvedPreviousProfile),
      candidate: summarizeDeployment(candidate, candidateProfile),
      previousProfile: resolvedPreviousProfile,
      candidateProfile,
      verified,
    };
  } catch (error) {
    if (error.outcome) throw error;
    log(`[vercel] ERROR: ${error.message}`);

    if (!promoted) {
      return await verifyPreviousStillServing({
        vercelApi,
        previous,
        previousProfile: resolvedPreviousProfile,
        prodOrigin,
        verifyLive,
        originalError: error,
      });
    }

    let currentPointer;
    try {
      currentPointer = await vercelApi.getAliasPointer();
    } catch (pointerErr) {
      throw makeOutcomeError(
        `Vercel verification failed (${error.message}) and alias inspection failed (${pointerErr.message})`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          error: error.message,
          recoveryError: pointerErr.message,
        },
        error,
      );
    }

    if (currentPointer.deploymentId === previous.id) {
      return await verifyPreviousStillServing({
        vercelApi,
        previous,
        previousProfile: resolvedPreviousProfile,
        prodOrigin,
        verifyLive,
        originalError: error,
      });
    }

    if (candidate && currentPointer.deploymentId !== candidate.id) {
      throw makeOutcomeError(
        `Vercel verification failed (${error.message}) and alias points to unrelated deployment ${currentPointer.deploymentId}`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          observedAliasDeploymentId: currentPointer.deploymentId,
          error: error.message,
        },
        error,
      );
    }

    log(`[vercel] Rolling back alias to ${previous.id}...`);
    let rollbackErrMessage = null;
    try {
      if (rollbackCli) {
        await rollbackCli(previous.id);
      } else {
        await vercelApi.rollbackToDeployment(previous.id);
      }
    } catch (rbErr) {
      rollbackErrMessage = rbErr.message;
      log(`[vercel] Rollback command threw (${rbErr.message}); reconciling alias...`);
    }

    const restored = await waitForAliasTarget(vercelApi, previous.id, aliasPollOptions);
    if (!restored.matched) {
      const detail = rollbackErrMessage || `alias stayed on ${restored.pointer?.deploymentId || 'unknown'}`;
      throw makeOutcomeError(
        `Vercel deploy failed (${error.message}) and rollback to ${previous.id} did not converge (${detail})`,
        'unresolved',
        {
          outcome: 'unresolved',
          previous: summarizeDeployment(previous, resolvedPreviousProfile),
          candidate: summarizeDeployment(candidate, candidateProfile),
          observedAliasDeploymentId: restored.pointer?.deploymentId || null,
          error: error.message,
          recoveryError: detail,
        },
        error,
      );
    }

    try {
      log(`[vercel] Verifying restored deployment ${previous.id} (${resolvedPreviousProfile})...`);
      await verifyLive({
        origin: prodOrigin,
        profile: resolvedPreviousProfile,
        expectedCommit: previous.commitSha || null,
        allowUnknownCommit: !previous.commitSha,
        phase: 'rollback-previous',
      });
      const result = {
        outcome: 'failed_restored_and_verified',
        previous: summarizeDeployment(previous, resolvedPreviousProfile),
        candidate: summarizeDeployment(candidate, candidateProfile),
        error: error.message,
      };
      throw makeOutcomeError(
        `Vercel atomic deploy failed and rolled back to ${previous.id} (${resolvedPreviousProfile}): ${error.message}`,
        'failed_restored_and_verified',
        result,
        error,
      );
    } catch (verifyRbErr) {
      if (verifyRbErr.outcome) throw verifyRbErr;
      const result = {
        outcome: 'unresolved',
        previous: summarizeDeployment(previous, resolvedPreviousProfile),
        candidate: summarizeDeployment(candidate, candidateProfile),
        error: error.message,
        recoveryError: verifyRbErr.message,
      };
      throw makeOutcomeError(
        `Vercel deploy failed (${error.message}) and post-rollback verification failed (${verifyRbErr.message})`,
        'unresolved',
        result,
        error,
      );
    }
  }
}

export function runVercelCli(
  args,
  timeoutMs,
  { capture = false, secrets = [], execImpl = execFileSync } = {},
) {
  try {
    const out = execImpl('npx', ['--yes', 'vercel@54.4.1', ...args], {
      encoding: 'utf8',
      stdio: ['ignore', capture ? 'pipe' : 'inherit', 'pipe'],
      timeout: timeoutMs,
    });
    return capture ? redactSecrets(out || '', secrets) : '';
  } catch (err) {
    const stderr = err?.stderr ? String(err.stderr) : '';
    const detail = redactSecrets(stderr || err?.message || 'Vercel CLI failed', secrets);
    throw new Error(`Vercel CLI failed: ${detail}`);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const token = process.env.VERCEL_TOKEN;
  const teamId = process.env.VERCEL_ORG_ID;
  const projectId = process.env.VERCEL_PROJECT_ID;
  const scope = process.env.VERCEL_SCOPE || 'devsanthoshmks-projects';
  const vercelDir = process.env.JIOSAAVN_DIR || 'jiosaavn/jiosaavn-api';
  const candidateProfile = process.env.VERCEL_VERIFY_PROFILE || 'legacy';
  const protectionBypassSecret = process.env.VERCEL_PROTECTION_BYPASS || null;
  const commitHash = process.env.GITHUB_SHA || '';
  const resultPath = process.env.VERCEL_RESULT_PATH || null;
  const prodOrigin = 'https://m14u-jiosaavn.vercel.app';
  const secrets = [token, protectionBypassSecret, process.env.GITHUB_TOKEN].filter(Boolean);

  if (!token || !teamId || !projectId) {
    console.error('Missing VERCEL_TOKEN, VERCEL_ORG_ID, or VERCEL_PROJECT_ID');
    process.exit(1);
  }
  if (!commitHash) {
    console.error('Missing GITHUB_SHA for Vercel atomic deploy');
    process.exit(1);
  }

  const vercelApi = createVercelClient({ token, teamId, projectId });

  try {
    const rawResult = await runVercelAtomicDeploy({
      vercelApi,
      commitHash,
      candidateProfile,
      prodOrigin,
      protectionBypassSecret,
      checkFreshness: async () => {
        const liveMainSha = await fetchLiveMainShaFromApi();
        assertMainFreshness({ eventSha: commitHash, liveMainSha, target: 'vercel' });
      },
      detectProfile: async ({ origin }) =>
        probeOriginProfile({ origin, mode: 'vercel' }),
      stageDeploy: () =>
        runVercelCli(
          [
            'deploy',
            '--cwd',
            vercelDir,
            '--scope',
            scope,
            '--prod',
            '--skip-domain',
            '--yes',
            '--env',
            `M14U_COMMIT_SHA=${commitHash}`,
            '--build-env',
            `M14U_COMMIT_SHA=${commitHash}`,
            '--meta',
            `githubCommitSha=${commitHash}`,
            '--token',
            token,
          ],
          10 * 60_000,
          { capture: true, secrets },
        ),
      promoteCli: (candidateId) =>
        runVercelCli(
          ['promote', candidateId, '--cwd', vercelDir, '--scope', scope, '--yes', '--token', token],
          4 * 60_000,
          { capture: false, secrets },
        ),
      rollbackCli: (previousId) =>
        runVercelCli(
          ['rollback', previousId, '--cwd', vercelDir, '--scope', scope, '--yes', '--token', token],
          6 * 60_000,
          { capture: false, secrets },
        ),
      verifyLive: ({ origin, profile, expectedCommit, allowUnknownCommit, requestHeaders, phase }) =>
        verifyJioSaavnLive({
          origin,
          mode: 'vercel',
          profile,
          requireVercelCatalog: vercelDir === 'jiosaavn' &&
            (phase === 'staged-candidate' || phase === 'candidate-live'),
          expectedCommit: expectedCommit || undefined,
          allowUnknownCommit,
          waitForCommit: phase === 'candidate-live' || phase === 'rollback-previous',
          requestHeaders,
          runId: `${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || '1'}-${phase || 'live'}`,
        }),
    });
    const result = redactObject(rawResult, secrets);
    if (resultPath) {
      writeFileSync(resultPath, JSON.stringify(result, null, 2));
    }
    console.log(JSON.stringify(result));
  } catch (error) {
    const rawSummary = error.result || { outcome: error.outcome || 'unresolved', error: error.message };
    const summary = redactObject(rawSummary, secrets);
    if (resultPath) {
      writeFileSync(resultPath, JSON.stringify(summary, null, 2));
    }
    console.error(redactSecrets(error.message, secrets));
    process.exit(1);
  }
}
