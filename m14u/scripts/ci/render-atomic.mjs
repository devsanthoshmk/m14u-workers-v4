import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { assertMainFreshness, fetchLiveMainShaFromApi } from './detect-targets.mjs';
import {
  JIOSAAVN_VERIFY_PROFILES,
  probeOriginProfile,
  redactObject,
  redactSecrets,
  verifyJioSaavnLive,
} from './verify-live.mjs';

const RENDER_API = 'https://api.render.com/v1';
const SETTINGS_TRIGGERS = new Set(['settings', 'manual']);

export const RENDER_ACTIVE_STATUSES = new Set([
  'created',
  'queued',
  'build_in_progress',
  'update_in_progress',
  'pre_deploy_in_progress',
]);

export const RENDER_TERMINAL_FAILURE_STATUSES = new Set([
  'build_failed',
  'update_failed',
  'canceled',
  'deactivated',
  'pre_deploy_failed',
]);

function getDeployTriggerType(trigger) {
  if (typeof trigger === 'string') return trigger.trim().toLowerCase();
  if (trigger && typeof trigger === 'object' && typeof trigger.type === 'string') {
    return trigger.type.trim().toLowerCase();
  }
  return '';
}

function unwrapDeploy(item) {
  const d = item?.deploy ?? item;
  if (!d || typeof d !== 'object') return null;
  return {
    ...d,
    commitId: d.commit?.id ?? d.commitId ?? null,
    trigger: d.trigger ?? item?.trigger ?? null,
    cursor: item?.cursor ?? d.cursor ?? null,
  };
}

export function createRenderClient({ apiKey, serviceId, fetchImpl = fetch }) {
  async function request(path, init = {}) {
    const res = await fetchImpl(`${RENDER_API}${path}`, {
      ...init,
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        ...init.headers,
      },
      signal: init.signal ?? AbortSignal.timeout(25_000),
    });
    const payload = await res.json().catch(() => ({}));
    if (!res.ok) {
      const msg = redactSecrets(payload?.message || res.statusText || 'unknown', [apiKey]);
      throw new Error(`Render API ${redactSecrets(path, [apiKey])} failed (${res.status}): ${msg}`);
    }
    return payload;
  }

  return {
    async listDeploys({ limit = 20, cursor = null, maxPages = 5 } = {}) {
      const all = [];
      let nextCursor = cursor;
      for (let page = 0; page < maxPages; page++) {
        const qs = new URLSearchParams({ limit: String(limit) });
        if (nextCursor) qs.set('cursor', nextCursor);
        const items = await request(`/services/${encodeURIComponent(serviceId)}/deploys?${qs.toString()}`);
        if (!Array.isArray(items) || items.length === 0) break;
        const unwrapped = items.map(unwrapDeploy).filter(Boolean);
        all.push(...unwrapped);
        const lastCursor = items[items.length - 1]?.cursor ?? unwrapped[unwrapped.length - 1]?.cursor ?? null;
        if (items.length < limit || !lastCursor || lastCursor === nextCursor) break;
        nextCursor = lastCursor;
      }
      return all;
    },

    async getLatestLiveDeploy() {
      const deploys = await this.listDeploys({ limit: 20 });
      const active = deploys.find((d) => RENDER_ACTIVE_STATUSES.has(d.status));
      if (active) {
        throw new Error(`Unrelated Render deploy ${active.id} is already active (${active.status})`);
      }
      const entry = deploys.find((d) => d.status === 'live');
      if (!entry?.id || !entry?.commitId) {
        throw new Error('No previous live Render deploy with commit ID found');
      }
      return { id: entry.id, commitId: entry.commitId, status: entry.status, createdAt: entry.createdAt || null };
    },

    async triggerDeploy({ commitId, clearCache = 'do_not_clear' }) {
      if (!commitId || typeof commitId !== 'string') {
        throw new Error('Render triggerDeploy requires an explicit commitId');
      }
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/deploys`, {
        method: 'POST',
        body: JSON.stringify({ clearCache, commitId }),
      });
      const deploy = unwrapDeploy(payload);
      if (!deploy?.id) throw new Error('Render triggerDeploy returned no deploy ID');
      return deploy.id;
    },

    async getDeploy(deployId) {
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}`);
      return unwrapDeploy(payload);
    },

    async getService() {
      const path = `/services/${encodeURIComponent(serviceId)}`;
      const signal = AbortSignal.timeout(25_000);
      const payload = await request(path, { signal });
      const svc = payload?.service ?? payload;
      const limit = 100;
      let cursor;
      for (let page = 0; page < 10; page++) {
        const params = new URLSearchParams({ limit: String(limit) });
        if (cursor) params.set('cursor', cursor);
        const values = await request(`${path}/env-vars?${params}`, { signal });
        if (!Array.isArray(values)) throw new Error('Render service environment variable response is malformed');
        const nodeVersion = values.find(({ envVar }) => envVar?.key === 'NODE_VERSION')?.envVar?.value;
        if (typeof nodeVersion === 'string' && nodeVersion.trim()) {
          return { ...svc, envVars: [{ key: 'NODE_VERSION', value: nodeVersion }] };
        }
        if (values.length < limit) {
          throw new Error('Render service must set NODE_VERSION directly on the service');
        }
        const nextCursor = values.at(-1)?.cursor;
        if (!nextCursor || nextCursor === cursor) {
          throw new Error('Render service environment variable pagination did not advance');
        }
        cursor = nextCursor;
      }
      throw new Error('Render service environment variable lookup exceeded its page budget');
    },

    async cancelDeploy(deployId) {
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/deploys/${encodeURIComponent(deployId)}/cancel`, {
        method: 'POST',
      });
      return unwrapDeploy(payload);
    },

    async rollbackDeploy({ deployId }) {
      if (!deployId || typeof deployId !== 'string') {
        throw new Error('Render rollbackDeploy requires target deployId');
      }
      const payload = await request(`/services/${encodeURIComponent(serviceId)}/rollback`, {
        method: 'POST',
        body: JSON.stringify({ deployId }),
      });
      const rbDeploy = unwrapDeploy(payload);
      if (!rbDeploy?.id) {
        throw new Error('Render rollbackDeploy returned no new deploy ID');
      }
      if (rbDeploy.id === deployId) {
        throw new Error(`Render rollbackDeploy unexpectedly echoed target deploy ID ${deployId}`);
      }
      return rbDeploy.id;
    },
  };
}

function makeOutcomeError(message, outcome, result, cause) {
  const err = new Error(message);
  err.outcome = outcome;
  err.result = result;
  if (cause) err.cause = cause;
  return err;
}

class DeployTimeoutError extends Error {
  constructor(message) {
    super(message);
    this.name = 'DeployTimeoutError';
  }
}

class TerminalDeployError extends Error {
  constructor(message, status) {
    super(message);
    this.name = 'TerminalDeployError';
    this.deployStatus = status;
  }
}

class UnresolvedDeployPollError extends Error {
  constructor(message) {
    super(message);
    this.name = 'UnresolvedDeployPollError';
  }
}

async function waitForDeploy(renderApi, deployId, { pollMs = 10_000, timeoutMs = 12 * 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  let sawState = false;
  while (Date.now() <= deadline) {
    try {
      const deploy = await renderApi.getDeploy(deployId);
      lastError = null;
      if (deploy?.status) sawState = true;
      if (deploy?.status === 'live') return deploy;
      if (RENDER_TERMINAL_FAILURE_STATUSES.has(deploy?.status)) {
        throw new TerminalDeployError(`Render deploy ${deployId} ended with status "${deploy.status}"`, deploy.status);
      }
    } catch (err) {
      if (err instanceof TerminalDeployError) throw err;
      lastError = err;
    }
    if (Date.now() + pollMs > deadline) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  if (!sawState && lastError) {
    throw new UnresolvedDeployPollError(`Render deploy ${deployId} poll failed transiently: ${lastError.message}`);
  }
  throw new DeployTimeoutError(`Render deploy ${deployId} timed out`);
}

async function waitForCancelOrTerminal(renderApi, deployId, { pollMs = 3000, timeoutMs = 60_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let last = null;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      last = await renderApi.getDeploy(deployId);
      lastError = null;
      if (last?.status === 'live' || RENDER_TERMINAL_FAILURE_STATUSES.has(last?.status)) {
        return { deploy: last, lastError: null };
      }
    } catch (err) {
      lastError = err;
    }
    if (Date.now() + pollMs > deadline) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { deploy: last, lastError };
}

async function reconcileLostTrigger(renderApi, { seenIds, commitHash, pollMs = 2000, timeoutMs = 30_000 } = {}) {
  const deadline = Date.now() + timeoutMs;
  let lastError = null;
  while (Date.now() <= deadline) {
    try {
      const deploys = await renderApi.listDeploys({ limit: 20 });
      lastError = null;
      const unseen = deploys.filter((d) => !seenIds.has(d.id));
      const nonApi = unseen.find((d) => getDeployTriggerType(d.trigger) !== 'api');
      if (nonApi) {
        const triggerLabel = getDeployTriggerType(nonApi.trigger) || 'missing';
        return {
          kind: 'ambiguous',
          reason: `Non-API deploy ${nonApi.id} (trigger=${triggerLabel}) appeared during reconciliation`,
        };
      }
      const unrelated = unseen.find((d) => (d.commit?.id ?? d.commitId) !== commitHash);
      if (unrelated) {
        return { kind: 'ambiguous', reason: `Unrelated deploy ${unrelated.id} appeared during reconciliation` };
      }
      const matching = unseen.filter((d) => (d.commit?.id ?? d.commitId) === commitHash);
      if (matching.length === 1) {
        return { kind: 'adopted', deploy: matching[0] };
      }
      if (matching.length > 1) {
        return { kind: 'ambiguous', reason: `Multiple matching deploys (${matching.map((d) => d.id).join(', ')}) appeared` };
      }
    } catch (err) {
      lastError = err;
    }
    if (Date.now() + pollMs > deadline) break;
    if (pollMs > 0) await new Promise((resolve) => setTimeout(resolve, pollMs));
  }
  return { kind: 'absent', lastError };
}

async function verifyPreviousStillServing({
  renderApi,
  previous,
  previousProfile,
  prodOrigin,
  verifyLive,
  originalError,
}) {
  try {
    if (renderApi.listDeploys) {
      const deploys = await renderApi.listDeploys({ limit: 20 });
      const live = deploys.find((d) => d.status === 'live');
      if (!live || live.id !== previous.id) {
        throw new Error(`Expected previous ${previous.id} to be live, found ${live?.id || 'none'}`);
      }
    }
    await verifyLive({
      origin: prodOrigin,
      profile: previousProfile,
      expectedCommit: previous.commitId,
      phase: 'previous-still-serving',
    });
    const result = {
      outcome: 'failed_previous_still_serving',
      previous: { id: previous.id, commitId: previous.commitId, profile: previousProfile },
      error: originalError.message,
    };
    throw makeOutcomeError(
      `Render deploy failed before promotion; previous ${previous.id} (${previousProfile}) still serving: ${originalError.message}`,
      'failed_previous_still_serving',
      result,
      originalError,
    );
  } catch (verifyErr) {
    if (verifyErr.outcome) throw verifyErr;
    const result = {
      outcome: 'unresolved',
      previous: { id: previous.id, commitId: previous.commitId, profile: previousProfile },
      error: originalError.message,
      recoveryError: verifyErr.message,
    };
    throw makeOutcomeError(
      `Render deploy failed (${originalError.message}) and previous ${previous.id} check failed (${verifyErr.message})`,
      'unresolved',
      result,
      originalError,
    );
  }
}

function normalizePreConfigSnapshot(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const deployId = typeof raw.deployId === 'string' ? raw.deployId.trim() : '';
  const rawProfile = typeof raw.profile === 'string' ? raw.profile.trim() : '';
  const profile = rawProfile && rawProfile !== 'none' ? rawProfile : '';
  const watermark = typeof raw.watermark === 'string' ? raw.watermark.trim() : '';
  if (!deployId && !profile && !watermark) return null;
  if (!deployId || !profile) {
    throw new Error('Pre-settings Render snapshot requires both pre_config_deploy_id and pre_config_profile');
  }
  if (!JIOSAAVN_VERIFY_PROFILES.includes(profile)) {
    throw new Error(`Invalid pre_config_profile "${profile}". Expected one of: ${JIOSAAVN_VERIFY_PROFILES.join(', ')}`);
  }
  return { deployId, profile, watermark: watermark || null };
}

function selectPostWatermarkDeploys(deploys, { preDeployId, watermark }) {
  if (watermark) {
    const wmIdx = deploys.findIndex((d) => d.id === watermark);
    if (wmIdx !== -1) {
      return deploys.slice(0, wmIdx);
    }
    const parsedTs = Date.parse(watermark);
    if (Number.isFinite(parsedTs) && /[-:T]/.test(watermark)) {
      return deploys.filter((d) => d.createdAt && Date.parse(d.createdAt) > parsedTs);
    }
    throw new Error(`pre_config_watermark "${watermark}" not found in Render deploy history`);
  }
  const preIdx = deploys.findIndex((d) => d.id === preDeployId);
  if (preIdx === -1) {
    throw new Error(`pre_config_deploy_id "${preDeployId}" not found in recent Render deploy history`);
  }
  return deploys.slice(0, preIdx);
}

/** Return expected Render service configuration for the target profile or migration mode. */
export function getExpectedRenderServiceConfig({ candidateProfile = 'legacy', migrationMode = '' } = {}) {
  const isUnified =
    candidateProfile === 'unified-baseline' ||
    candidateProfile === 'discovery' ||
    migrationMode === 'render-cutover' ||
    migrationMode === 'unified';
  if (isUnified) {
    return {
      rootDir: 'm14u/jiosaavn',
      buildCommand: 'node --check start.mjs',
      startCommand: 'node --conditions=production start.mjs',
      healthCheckPath: '/healthz',
      nodeVersion: '22.20.0',
    };
  }
  return {
    rootDir: 'm14u/jiosaavn/render',
    buildCommand: 'bash build.sh',
    startCommand: 'node --conditions=production start.mjs',
    healthCheckPath: '/healthz',
    nodeVersion: '22.20.0',
  };
}

/** Extract effective Render service settings from top-level or nested REST payloads. */
export function extractRenderServiceConfig(payload) {
  const svc = payload?.service ?? payload;
  if (!svc || typeof svc !== 'object') return null;
  const details = svc.serviceDetails && typeof svc.serviceDetails === 'object' ? svc.serviceDetails : {};
  const envDetails =
    details.envSpecificDetails && typeof details.envSpecificDetails === 'object'
      ? details.envSpecificDetails
      : {};
  const envVarsList = Array.isArray(svc.envVars)
    ? svc.envVars
    : Array.isArray(payload?.envVars)
      ? payload.envVars
      : [];
  let nodeEnvVar = null;
  for (const item of envVarsList) {
    const entry = item?.envVar ?? item;
    if (entry && typeof entry === 'object' && entry.key === 'NODE_VERSION' && typeof entry.value === 'string') {
      nodeEnvVar = entry.value.trim();
      break;
    }
  }
  const pick = (...vals) => {
    for (const val of vals) {
      if (typeof val === 'string' && val.trim()) return val.trim();
    }
    return null;
  };
  return {
    rootDir: pick(svc.rootDir, details.rootDir),
    buildCommand: pick(svc.buildCommand, envDetails.buildCommand, details.buildCommand),
    startCommand: pick(svc.startCommand, envDetails.startCommand, details.startCommand),
    healthCheckPath: pick(svc.healthCheckPath, details.healthCheckPath),
    nodeVersion: pick(nodeEnvVar, svc.nodeVersion, details.nodeVersion, envDetails.nodeVersion),
  };
}

function diffRenderServiceConfig(actual, expected) {
  const mismatches = [];
  for (const key of ['rootDir', 'buildCommand', 'startCommand', 'healthCheckPath', 'nodeVersion']) {
    const exp = expected?.[key];
    if (!exp) continue;
    const got = actual?.[key] ?? null;
    if (got !== exp) {
      mismatches.push(`${key} expected "${exp}", got "${got || 'missing'}"`);
    }
  }
  return mismatches;
}

async function verifyMainFreshness({ checkFreshness, commitHash, log, context }) {
  if (checkFreshness) {
    log(`[render] Re-verifying main branch freshness ${context}...`);
    await checkFreshness();
    return;
  }
  if (process.env.GITHUB_TOKEN && process.env.GITHUB_REPOSITORY && process.env.GITHUB_API_URL) {
    log(`[render] Re-verifying main branch freshness ${context}...`);
    const liveMainSha = await fetchLiveMainShaFromApi();
    assertMainFreshness({ eventSha: commitHash, liveMainSha, target: 'render' });
  }
}

export async function runRenderAtomicDeploy({
  renderApi,
  commitHash,
  migrationMode = '',
  checkFreshness = null,
  verifyLive,
  detectProfile,
  previousProfile,
  candidateProfile = 'legacy',
  expectedServiceConfig = null,
  preConfigSnapshot: rawSnapshot = null,
  prodOrigin = 'https://m14u-jiosaavn.onrender.com',
  pollOptions,
  recoveryPollOptions,
  reconcilePollOptions = { pollMs: 2000, timeoutMs: 30_000 },
  cancelPollOptions = { pollMs: 1000, timeoutMs: 10_000 },
  log = console.log,
}) {
  if (!commitHash || typeof commitHash !== 'string') {
    throw new Error('Render atomic deploy requires an explicit commitHash; refusing implicit latest deploy');
  }

  const snapshot = normalizePreConfigSnapshot(rawSnapshot);
  if (migrationMode === 'render-cutover' && !snapshot) {
    throw new Error(
      'Render cutover requires both pre_config_deploy_id and pre_config_profile so a settings-triggered deploy cannot be mis-captured as previous',
    );
  }
  const strictCommitIdentity = Boolean(renderApi.rollbackDeploy || renderApi.listDeploys);

  log('[render] Capturing pre-request watermark and live Render deploy...');
  let previous;
  let seenIds = new Set();
  let resolvedPreviousProfile = previousProfile;
  let adoptedSettingsDeployId = null;

  if (renderApi.listDeploys) {
    const initialDeploys = await renderApi.listDeploys({ limit: 20 });
    seenIds = new Set(initialDeploys.map((d) => d.id));
    const activeDeploys = initialDeploys.filter((d) => RENDER_ACTIVE_STATUSES.has(d.status));

    if (snapshot) {
      let preDeploy = initialDeploys.find((d) => d.id === snapshot.deployId) || null;
      if (!preDeploy && renderApi.getDeploy) {
        preDeploy = await renderApi.getDeploy(snapshot.deployId).catch(() => null);
      }
      const preCommit = preDeploy?.commit?.id ?? preDeploy?.commitId;
      if (!preDeploy?.id || !preCommit) {
        throw new Error(`Pre-settings Render deploy ${snapshot.deployId} not found or missing commit ID`);
      }
      previous = { id: preDeploy.id, commitId: preCommit, status: preDeploy.status };
      resolvedPreviousProfile = snapshot.profile;

      const newerDeploys = selectPostWatermarkDeploys(initialDeploys, {
        preDeployId: snapshot.deployId,
        watermark: snapshot.watermark,
      });
      const newerIds = new Set(newerDeploys.map((d) => d.id));

      if (activeDeploys.length > 0) {
        if (activeDeploys.length > 1) {
          throw new Error(
            `Multiple Render deploys active (${activeDeploys.map((d) => d.id).join(', ')}); refusing mutation`,
          );
        }
        const active = activeDeploys[0];
        const activeCommit = active.commit?.id ?? active.commitId;
        if (
          !newerIds.has(active.id) ||
          !SETTINGS_TRIGGERS.has(getDeployTriggerType(active.trigger)) ||
          activeCommit !== commitHash
        ) {
          throw new Error(
            `Unrelated Render deploy ${active.id} is already active (${active.status}, trigger=${active.trigger || 'unknown'}); refusing mutation`,
          );
        }
        adoptedSettingsDeployId = active.id;
        log(`[render] Adopted active settings-triggered deploy ${adoptedSettingsDeployId} (commit=${activeCommit})`);
      } else {
        const newerLive = newerDeploys.find((d) => d.status === 'live' && d.id !== previous.id);
        if (newerLive) {
          const liveCommit = newerLive.commit?.id ?? newerLive.commitId;
          if (!SETTINGS_TRIGGERS.has(getDeployTriggerType(newerLive.trigger)) || liveCommit !== commitHash) {
            throw new Error(
              `Unexpected post-watermark live Render deploy ${newerLive.id} (trigger=${newerLive.trigger || 'unknown'}, commit=${liveCommit}); refusing mutation`,
            );
          }
          adoptedSettingsDeployId = newerLive.id;
          log(`[render] Adopted post-watermark live settings-triggered deploy ${adoptedSettingsDeployId} (commit=${liveCommit})`);
        }
      }
    } else {
      if (activeDeploys.length > 0) {
        const active = activeDeploys[0];
        throw new Error(
          `Unrelated Render deploy ${active.id} is already active (${active.status}, trigger=${active.trigger || 'unknown'}); refusing mutation`,
        );
      }
      const live = initialDeploys.find((d) => d.status === 'live');
      const liveCommit = live?.commit?.id ?? live?.commitId;
      if (!live?.id || !liveCommit) {
        throw new Error('No previous live Render deploy with commit ID found');
      }
      if (SETTINGS_TRIGGERS.has(getDeployTriggerType(live.trigger)) && liveCommit === commitHash) {
        throw new Error(
          `Live Render deploy ${live.id} is a ${getDeployTriggerType(live.trigger)}-triggered deploy for target commit ${commitHash}; pass pre_config_deploy_id and pre_config_profile instead of capturing it as previous`,
        );
      }
      previous = { id: live.id, commitId: liveCommit, status: live.status };
    }
  } else {
    if (snapshot) {
      throw new Error('Pre-settings Render snapshot requires listDeploys support');
    }
    previous = await renderApi.getLatestLiveDeploy();
  }
  log(`[render] Snapshot: deploy=${previous.id}, commit=${previous.commitId}`);

  if (!resolvedPreviousProfile) {
    if (detectProfile) {
      resolvedPreviousProfile = await detectProfile({ origin: prodOrigin, previous });
      if (!resolvedPreviousProfile) {
        throw new Error(`Unable to determine prior profile for live deploy ${previous.id}; refusing mutation`);
      }
    } else {
      resolvedPreviousProfile = 'legacy';
    }
  }
  log(`[render] Baseline profile=${resolvedPreviousProfile}, candidateProfile=${candidateProfile}`);

  const resolvedExpectedServiceConfig =
    expectedServiceConfig || getExpectedRenderServiceConfig({ candidateProfile, migrationMode });
  let deployId;
  if (adoptedSettingsDeployId) {
    const prevSummary = { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile };
    try {
      await verifyMainFreshness({
        checkFreshness,
        commitHash,
        log,
        context: `for adopted settings deploy ${adoptedSettingsDeployId}`,
      });
    } catch (freshErr) {
      throw makeOutcomeError(
        `Render adopted settings deploy ${adoptedSettingsDeployId} failed main freshness check: ${freshErr.message}`,
        'unresolved',
        {
          outcome: 'unresolved',
          deployId: adoptedSettingsDeployId,
          previous: prevSummary,
          adoptedSettingsDeploy: true,
          error: freshErr.message,
        },
        freshErr,
      );
    }

    if (!renderApi.getService) {
      const msg = `Cannot validate effective Render service settings for adopted deploy ${adoptedSettingsDeployId} without getService`;
      throw makeOutcomeError(msg, 'unresolved', {
        outcome: 'unresolved',
        deployId: adoptedSettingsDeployId,
        previous: prevSummary,
        adoptedSettingsDeploy: true,
        error: msg,
      });
    }

    try {
      log(`[render] Validating effective Render service settings for adopted deploy ${adoptedSettingsDeployId}...`);
      const servicePayload = await renderApi.getService();
      const actualConfig = extractRenderServiceConfig(servicePayload);
      const mismatches = diffRenderServiceConfig(actualConfig, resolvedExpectedServiceConfig);
      if (mismatches.length > 0) {
        throw new Error(
          `Render service settings mismatch for adopted deploy ${adoptedSettingsDeployId}: ${mismatches.join('; ')}`,
        );
      }
    } catch (settingsErr) {
      throw makeOutcomeError(
        settingsErr.message,
        'unresolved',
        {
          outcome: 'unresolved',
          deployId: adoptedSettingsDeployId,
          previous: prevSummary,
          adoptedSettingsDeploy: true,
          error: settingsErr.message,
        },
        settingsErr,
      );
    }

    deployId = adoptedSettingsDeployId;
  } else {
    const requireSettingsOnTrigger =
      Boolean(renderApi.getService) || migrationMode === 'render-cutover' || Boolean(expectedServiceConfig);
    if (requireSettingsOnTrigger) {
      try {
        if (!renderApi.getService) {
          throw new Error('Cannot validate effective Render service settings before triggerDeploy without getService');
        }
        log('[render] Validating effective Render service settings before triggerDeploy...');
        const actualConfig = extractRenderServiceConfig(await renderApi.getService());
        const mismatches = diffRenderServiceConfig(actualConfig, resolvedExpectedServiceConfig);
        if (mismatches.length > 0) {
          throw new Error(`Render service settings mismatch before deploy: ${mismatches.join('; ')}`);
        }
      } catch (settingsErr) {
        throw makeOutcomeError(settingsErr.message, 'unresolved', {
          outcome: 'unresolved',
          previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
          error: settingsErr.message,
        }, settingsErr);
      }
    }
    await verifyMainFreshness({
      checkFreshness,
      commitHash,
      log,
      context: 'immediately before triggerDeploy',
    });
    log(`[render] Triggering Render deploy for commit ${commitHash}...`);
    try {
      deployId = await renderApi.triggerDeploy({ commitId: commitHash });
    } catch (triggerErr) {
      if (!renderApi.listDeploys) {
        throw triggerErr;
      }
      log(`[render] triggerDeploy failed/lost response (${triggerErr.message}); reconciling watermark...`);
      const reconciled = await reconcileLostTrigger(renderApi, {
        seenIds,
        commitHash,
        ...reconcilePollOptions,
      });
      if (reconciled.kind === 'adopted') {
        deployId = reconciled.deploy.id;
        log(`[render] Adopted lost-response deploy ${deployId} for commit ${commitHash}`);
      } else {
        const reason =
          reconciled.kind === 'ambiguous'
            ? reconciled.reason
            : reconciled.lastError?.message || 'No deploy record appeared within reconciliation budget; trigger state unknown';
        throw makeOutcomeError(
          `Render trigger failed (${triggerErr.message}) and state is unresolved (${reason})`,
          'unresolved',
          {
            outcome: 'unresolved',
            previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
            error: triggerErr.message,
            recoveryError: reason,
          },
          triggerErr,
        );
      }
    }
  }

  let wentLive = false;
  let candidateLiveCommit = commitHash;

  try {
    const liveDeploy = await waitForDeploy(renderApi, deployId, pollOptions);
    if (liveDeploy?.id !== deployId) {
      throw new UnresolvedDeployPollError(
        `Render live deploy ID mismatch: expected ${deployId}, got ${liveDeploy?.id || 'missing'}`,
      );
    }
    wentLive = true;
    const reportedCommit = liveDeploy?.commit?.id ?? liveDeploy?.commitId ?? null;
    if (strictCommitIdentity) {
      if (!reportedCommit || reportedCommit !== commitHash) {
        throw new Error(
          `Render live deploy ${deployId} commit mismatch: expected ${commitHash}, got ${reportedCommit || 'missing'}`,
        );
      }
    } else if (reportedCommit && reportedCommit !== commitHash) {
      throw new Error(`Render live deploy ${deployId} commit mismatch: expected ${commitHash}, got ${reportedCommit}`);
    }
    candidateLiveCommit = reportedCommit || commitHash;
    log('[render] Deploy is live; running health, API capability, CORS, and audio range checks...');
    const verified = await verifyLive({
      origin: prodOrigin,
      profile: candidateProfile,
      expectedCommit: candidateLiveCommit,
      phase: 'candidate-live',
    });
    log('[render] Deployed and verified');
    return {
      outcome: 'committed',
      status: 'committed',
      deployId,
      previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
      previousProfile: resolvedPreviousProfile,
      candidateProfile,
      verified,
    };
  } catch (error) {
    log(`[render] ERROR: ${error.message}`);

    if (!wentLive && (error instanceof DeployTimeoutError || error instanceof UnresolvedDeployPollError) && renderApi.cancelDeploy) {
      log(`[render] Candidate ${deployId} timed out or poll uncertain; canceling owned deploy...`);
      let cancelErr = null;
      try {
        await renderApi.cancelDeploy(deployId);
      } catch (err) {
        cancelErr = err;
        log(`[render] cancelDeploy threw (${err.message}); inspecting deploy status...`);
      }

      const { deploy: settled, lastError: settlePollErr } = await waitForCancelOrTerminal(
        renderApi,
        deployId,
        cancelPollOptions,
      );
      if (settled?.status === 'live') {
        wentLive = true;
        log(`[render] Cancel raced with promotion; candidate ${deployId} became live and must be rolled back`);
      } else if (RENDER_TERMINAL_FAILURE_STATUSES.has(settled?.status)) {
        return await verifyPreviousStillServing({
          renderApi,
          previous,
          previousProfile: resolvedPreviousProfile,
          prodOrigin,
          verifyLive,
          originalError: error,
        });
      } else {
        const detail =
          cancelErr?.message ||
          settlePollErr?.message ||
          `Cancel did not reach terminal state (status=${settled?.status || 'unknown'})`;
        throw makeOutcomeError(
          `Render deploy ${deployId} did not settle cleanly (${error.message}; ${detail})`,
          'unresolved',
          {
            outcome: 'unresolved',
            deployId,
            previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
            error: error.message,
            recoveryError: detail,
          },
          error,
        );
      }
    }

    if (!wentLive) {
      if (error instanceof TerminalDeployError) {
        if (!renderApi.rollbackDeploy && !renderApi.listDeploys) {
          throw new Error(`Render deploy failed: ${error.message}`);
        }
        return await verifyPreviousStillServing({
          renderApi,
          previous,
          previousProfile: resolvedPreviousProfile,
          prodOrigin,
          verifyLive,
          originalError: error,
        });
      }
      if (!renderApi.rollbackDeploy && !renderApi.listDeploys) {
        throw new Error(`Render deploy failed: ${error.message}`);
      }
      throw makeOutcomeError(
        `Render deploy ${deployId} status is uncertain (${error.message})`,
        'unresolved',
        {
          outcome: 'unresolved',
          deployId,
          previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
          error: error.message,
        },
        error,
      );
    }

    // Candidate went live and failed verification (or raced cancel): roll back.
    if (!renderApi.rollbackDeploy) {
      // Backward-compatible path for legacy unit test mocks without rollbackDeploy.
      log(`[render] Rolling back by redeploying previous live commit ${previous.commitId}...`);
      const rbDeployId = await renderApi.triggerDeploy({ commitId: previous.commitId });
      await waitForDeploy(renderApi, rbDeployId, pollOptions);
      await verifyLive({
        origin: prodOrigin,
        profile: resolvedPreviousProfile,
        expectedCommit: previous.commitId,
        phase: 'rollback-previous',
      });
      throw new Error(`Render deploy failed and rolled back to ${previous.commitId}: ${error.message}`);
    }

    try {
      if (!renderApi.listDeploys) {
        throw new Error('Cannot confirm Render serving state before rollback without listDeploys');
      }
      const currentDeploys = await renderApi.listDeploys({ limit: 20 });
      const concurrentActive = currentDeploys.find((d) => RENDER_ACTIVE_STATUSES.has(d.status) && d.id !== deployId);
      if (concurrentActive) {
        throw new Error(
          `Unrelated Render deploy ${concurrentActive.id} is active (${concurrentActive.status}) before rollback`,
        );
      }
      const liveDeploys = currentDeploys.filter((d) => d.status === 'live');
      if (liveDeploys.length === 0) {
        throw new Error('No live Render deploy found before rollback; serving state unknown');
      }
      if (liveDeploys.length > 1) {
        throw new Error(
          `Multiple live Render deploys reported (${liveDeploys.map((d) => d.id).join(', ')}); serving state ambiguous`,
        );
      }
      const currentLive = liveDeploys[0];
      if (currentLive.id === previous.id) {
        if (!renderApi.getDeploy) {
          throw new Error(
            `Cannot confirm candidate ${deployId} state while ${previous.id} appears live without getDeploy`,
          );
        }
        const candState = await renderApi.getDeploy(deployId);
        if (candState?.id === deployId && RENDER_TERMINAL_FAILURE_STATUSES.has(candState.status)) {
          log(`[render] Previous deploy ${previous.id} is still serving (candidate ${deployId} status=${candState.status}); verifying baseline...`);
          return await verifyPreviousStillServing({
            renderApi,
            previous,
            previousProfile: resolvedPreviousProfile,
            prodOrigin,
            verifyLive,
            originalError: error,
          });
        }
        throw new Error(
          `Serving state uncertain: ${previous.id} appears live while candidate ${deployId} status is ${candState?.status || 'unknown'}`,
        );
      }
      if (currentLive.id !== deployId) {
        throw new Error(
          `Unexpected Render deploy ${currentLive.id} is currently live instead of ${deployId}`,
        );
      }
      if (!renderApi.getDeploy) {
        throw new Error(
          `Cannot confirm candidate ${deployId} state before rollback without getDeploy`,
        );
      }
      const candState = await renderApi.getDeploy(deployId);
      if (candState?.id !== deployId || candState?.status !== 'live') {
        throw new Error(
          `Candidate deploy ${deployId} state could not be confirmed live before rollback (status=${candState?.status || 'unknown'})`,
        );
      }

      log(`[render] Rolling back via artifact rollback to deploy ${previous.id}...`);
      const rbDeployId = await renderApi.rollbackDeploy({ deployId: previous.id });
      log(`[render] Polling new rollback deploy ${rbDeployId}...`);
      const rbLive = await waitForDeploy(renderApi, rbDeployId, recoveryPollOptions || pollOptions);
      if (rbLive?.id !== rbDeployId) {
        throw new Error(`Restored deploy ID mismatch: expected ${rbDeployId}, got ${rbLive?.id || 'missing'}`);
      }
      const rbCommit = rbLive?.commit?.id ?? rbLive?.commitId ?? null;
      if (!rbCommit || rbCommit !== previous.commitId) {
        throw new Error(
          `Restored deploy ${rbDeployId} commit mismatch: expected ${previous.commitId}, got ${rbCommit || 'missing'}`,
        );
      }
      log(`[render] Rollback deploy ${rbDeployId} is live; verifying with previous profile "${resolvedPreviousProfile}"...`);
      await verifyLive({
        origin: prodOrigin,
        profile: resolvedPreviousProfile,
        expectedCommit: previous.commitId,
        phase: 'rollback-previous',
      });
      const result = {
        outcome: 'failed_restored_and_verified',
        deployId,
        rollbackDeployId: rbDeployId,
        previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
        error: error.message,
      };
      throw makeOutcomeError(
        `Render deploy failed and rolled back via ${rbDeployId} to ${previous.id} (${previous.commitId}, profile=${resolvedPreviousProfile}): ${error.message}`,
        'failed_restored_and_verified',
        result,
        error,
      );
    } catch (rbErr) {
      if (rbErr.outcome) throw rbErr;
      const result = {
        outcome: 'unresolved',
        deployId,
        previous: { id: previous.id, commitId: previous.commitId, profile: resolvedPreviousProfile },
        error: error.message,
        recoveryError: rbErr.message,
      };
      throw makeOutcomeError(
        `Render deploy failed (${error.message}) and rollback/verification failed (${rbErr.message})`,
        'unresolved',
        result,
        error,
      );
    }
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const apiKey = process.env.RENDER_API_KEY;
  const serviceId = process.env.RENDER_SERVICE_ID;
  const candidateProfile = process.env.RENDER_VERIFY_PROFILE || 'legacy';
  const migrationMode = process.env.JIOSAAVN_MIGRATION_MODE || '';
  const commitHash = process.env.GITHUB_SHA || '';
  const resultPath = process.env.RENDER_RESULT_PATH || null;
  const prodOrigin = 'https://m14u-jiosaavn.onrender.com';
  const preConfigSnapshot = {
    deployId: process.env.PRE_CONFIG_DEPLOY_ID || '',
    profile: process.env.PRE_CONFIG_PROFILE || '',
    watermark: process.env.PRE_CONFIG_WATERMARK || '',
  };
  const secrets = [apiKey, process.env.GITHUB_TOKEN].filter(Boolean);

  if (!apiKey || !serviceId) {
    console.error('Missing RENDER_API_KEY or RENDER_SERVICE_ID');
    process.exit(1);
  }
  const renderApi = createRenderClient({ apiKey, serviceId });

  try {
    const rawResult = await runRenderAtomicDeploy({
      renderApi,
      commitHash,
      migrationMode,
      checkFreshness: process.env.GITHUB_TOKEN
        ? async () => {
            const liveMainSha = await fetchLiveMainShaFromApi();
            assertMainFreshness({ eventSha: commitHash, liveMainSha, target: 'render' });
          }
        : null,
      candidateProfile,
      preConfigSnapshot,
      prodOrigin,
      detectProfile: async ({ origin }) =>
        probeOriginProfile({
          origin,
          mode: 'render',
          requestTimeoutMs: 30_000,
          totalTimeoutMs: 90_000,
          maxAttempts: 4,
          retryDelayMs: 5_000,
          log: (msg) => console.error(msg),
        }),
      pollOptions: { pollMs: 10_000, timeoutMs: 12 * 60_000 },
      recoveryPollOptions: { pollMs: 10_000, timeoutMs: 12 * 60_000 },
      verifyLive: ({ origin, profile, expectedCommit, phase }) =>
        verifyJioSaavnLive({
          origin,
          mode: 'render',
          profile,
          requireRenderAudioOnly: phase === 'candidate-live' && profile !== 'legacy',
          expectedCommit: expectedCommit || undefined,
          runId: `${process.env.GITHUB_RUN_ID || 'local'}-${process.env.GITHUB_RUN_ATTEMPT || '1'}-${phase || 'live'}`,
          retryOptions: { attempts: 6, delayMs: 5000 },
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
