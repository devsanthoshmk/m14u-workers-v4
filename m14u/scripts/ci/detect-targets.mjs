import { execFileSync } from 'node:child_process';
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const MIGRATION_MODES = Object.freeze(['prepare', 'render-cutover', 'vercel-cutover', 'unified']);
export const VERIFY_PROFILES = Object.freeze(['legacy', 'unified-baseline', 'discovery']);
const DISPATCH_TARGETS = new Set(['all', 'cloudflare', 'vercel', 'render']);
const ZERO_SHA_RE = /^0+$/;
const MODE_ENABLED_TARGETS = Object.freeze({
  prepare: new Set(['cloudflare']),
  'render-cutover': new Set(['cloudflare', 'render']),
  'vercel-cutover': new Set(['cloudflare', 'vercel']),
  unified: new Set(['cloudflare', 'vercel', 'render']),
});

/** Parse NUL-separated git diff output into clean relative repository paths. */
export function parseNulSeparatedPaths(raw) {
  if (!raw) return [];
  const text = Buffer.isBuffer(raw) ? raw.toString('utf8') : String(raw);
  return text
    .split('\0')
    .map((entry) => entry.trim().replace(/^\.\//, ''))
    .filter(Boolean);
}

/** Validate migration mode, defaulting empty values to 'prepare'. */
export function normalizeMigrationMode(raw) {
  const value = typeof raw === 'string' && raw.trim() && raw.trim() !== 'inherit' ? raw.trim() : 'prepare';
  if (!MIGRATION_MODES.includes(value)) {
    throw new Error(`Invalid jiosaavn_migration_mode "${value}". Expected one of: ${MIGRATION_MODES.join(', ')}`);
  }
  return value;
}

/** Assert that the event SHA matches the current live main head SHA before host mutation. */
export function assertMainFreshness({ eventSha, liveMainSha, target = 'selected target' }) {
  if (!eventSha || ZERO_SHA_RE.test(eventSha)) {
    throw new Error(`Missing event SHA for ${target}; refusing implicit latest deploy.`);
  }
  if (!liveMainSha || ZERO_SHA_RE.test(liveMainSha)) {
    throw new Error(`Unable to verify live refs/heads/main SHA before mutating ${target}.`);
  }
  if (eventSha !== liveMainSha) {
    throw new Error(
      `Stale run for ${target}: checked-out SHA ${eventSha.slice(0, 7)} is behind refs/heads/main (${liveMainSha.slice(0, 7)}). ` +
        `Dispatch the workflow on current main for "${target}".`,
    );
  }
  return true;
}

function classifyPaths(changedFiles) {
  const flags = {
    cloudflare: false,
    vercelLegacy: false,
    renderLegacy: false,
    vercelUnified: false,
    renderUnified: false,
  };

  for (const rawFile of changedFiles) {
    const file = String(rawFile || '').trim().replace(/^\.\//, '');
    if (!file) continue;

    // Documentation, Markdown under code/script trees, and JioSaavn diagnostic scripts never trigger deploys.
    if (
      /\.md$/i.test(file) ||
      file.startsWith('docs/') ||
      /(?:^|\/)AGENTS\.md$/i.test(file) ||
      file.startsWith('m14u/jiosaavn/scripts/')
    ) {
      continue;
    }

    if (
      file.startsWith('m14u/web/') ||
      file.startsWith('m14u/public/') ||
      file.startsWith('m14u/jiosaavn/core/') ||
      file.startsWith('m14u/scripts/') ||
      file === 'm14u/wrangler.toml' ||
      file === 'm14u/package.json' ||
      file === 'm14u/pnpm-lock.yaml' ||
      file === 'm14u/.env.production' ||
      file === 'm14u/eslint.config.js' ||
      file === '.github/workflows/deploy.yml'
    ) {
      flags.cloudflare = true;
    }

    if (file.startsWith('m14u/jiosaavn/jiosaavn-api/')) {
      flags.vercelLegacy = true;
    }

    if (file.startsWith('m14u/jiosaavn/render/') || file === 'render.yaml') {
      flags.renderLegacy = true;
    }

    if (
      file.startsWith('m14u/jiosaavn/core/') ||
      file.startsWith('m14u/jiosaavn/api/') ||
      file.startsWith('m14u/jiosaavn/test/') ||
      file === 'm14u/jiosaavn/vercel.json' ||
      file === 'm14u/jiosaavn/.vercelignore' ||
      file === 'm14u/jiosaavn/package.json' ||
      file === 'm14u/scripts/ci/vercel-atomic.mjs' ||
      file === 'm14u/scripts/ci/verify-live.mjs' ||
      file === 'm14u/scripts/ci/detect-targets.mjs' ||
      file === '.github/workflows/deploy.yml'
    ) {
      flags.vercelUnified = true;
    }

    if (
      file.startsWith('m14u/jiosaavn/core/') ||
      file.startsWith('m14u/jiosaavn/test/') ||
      file === 'm14u/jiosaavn/web.mjs' ||
      file === 'm14u/jiosaavn/start.mjs' ||
      file === 'm14u/jiosaavn/package.json' ||
      file === 'render.yaml' ||
      file === 'm14u/scripts/ci/render-atomic.mjs' ||
      file === 'm14u/scripts/ci/verify-live.mjs' ||
      file === 'm14u/scripts/ci/detect-targets.mjs' ||
      file === '.github/workflows/deploy.yml'
    ) {
      flags.renderUnified = true;
    }
  }

  return flags;
}

function defaultRootsAndProfiles(migrationMode) {
  switch (migrationMode) {
    case 'prepare':
      return { vercelDir: 'jiosaavn/jiosaavn-api', vercelProfile: 'legacy', renderProfile: 'legacy' };
    case 'render-cutover':
      return { vercelDir: 'jiosaavn/jiosaavn-api', vercelProfile: 'legacy', renderProfile: 'unified-baseline' };
    case 'vercel-cutover':
      return { vercelDir: 'jiosaavn', vercelProfile: 'unified-baseline', renderProfile: 'unified-baseline' };
    case 'unified':
      return { vercelDir: 'jiosaavn', vercelProfile: 'unified-baseline', renderProfile: 'unified-baseline' };
  }
}

function modeBroadensGate(requestedMode, repoMode) {
  const allowed = MODE_ENABLED_TARGETS[repoMode];
  const requested = MODE_ENABLED_TARGETS[requestedMode];
  for (const target of requested) {
    if (!allowed.has(target)) return true;
  }
  return false;
}

function makeBlockedPlan({ vercelDir, vercelProfile, renderProfile, migrationMode, reason, error }) {
  return {
    deployCloudflare: false,
    deployVercel: false,
    deployRender: false,
    shouldDeploy: false,
    vercelDir,
    vercelProfile,
    renderProfile,
    migrationMode,
    reason,
    error,
  };
}

/**
 * Compute deployment targets, roots, and verification profiles under the JioSaavn rollout gate.
 */
export function detectTargets({
  eventName = 'push',
  ref = 'refs/heads/main',
  sha = '',
  beforeSha = '',
  baseShaMissing = false,
  changedFiles = [],
  dispatchTarget = 'all',
  dryRun = false,
  migrationMode: rawMigrationMode = 'prepare',
  repoMigrationMode: rawRepoMigrationMode,
  dispatchMigrationMode: rawDispatchMigrationMode,
  verifyProfile: rawVerifyProfile = 'auto',
  preConfigDeployId = '',
  preConfigProfile = '',
  liveMainSha = null,
} = {}) {
  const repoMode = normalizeMigrationMode(rawRepoMigrationMode ?? rawMigrationMode);
  const hasDispatchModeOverride =
    typeof rawDispatchMigrationMode === 'string' &&
    rawDispatchMigrationMode.trim() !== '' &&
    rawDispatchMigrationMode.trim() !== 'inherit';
  const requestedMode = hasDispatchModeOverride ? normalizeMigrationMode(rawDispatchMigrationMode) : repoMode;
  const repoDefaults = defaultRootsAndProfiles(repoMode);

  if (hasDispatchModeOverride && modeBroadensGate(requestedMode, repoMode)) {
    return makeBlockedPlan({
      ...repoDefaults,
      migrationMode: repoMode,
      reason: 'dispatch migration_mode blocked by repo gate',
      error: `Dispatch migration_mode="${requestedMode}" cannot broaden or override repository gate JIOSAAVN_MIGRATION_MODE="${repoMode}".`,
    });
  }

  const migrationMode = requestedMode;
  const defaults = defaultRootsAndProfiles(migrationMode);
  let { vercelDir, vercelProfile, renderProfile } = defaults;

  if (rawVerifyProfile && rawVerifyProfile !== 'auto') {
    if (!VERIFY_PROFILES.includes(rawVerifyProfile)) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'invalid verify_profile',
        error: `Invalid verify_profile "${rawVerifyProfile}". Expected auto or one of: ${VERIFY_PROFILES.join(', ')}`,
      });
    }
    vercelProfile = rawVerifyProfile;
    renderProfile = rawVerifyProfile;
  }

  if (rawVerifyProfile === 'legacy') {
    const targetName = typeof dispatchTarget === 'string' && dispatchTarget ? dispatchTarget : 'all';
    const targetsUnifiedVercel =
      defaults.vercelDir === 'jiosaavn' &&
      (eventName !== 'workflow_dispatch' || targetName === 'vercel' || targetName === 'all');
    const targetsUnifiedRender =
      defaults.renderProfile !== 'legacy' &&
      (eventName !== 'workflow_dispatch' || targetName === 'render' || targetName === 'all');
    if (migrationMode === 'unified' || targetsUnifiedVercel || targetsUnifiedRender) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'verify_profile=legacy blocked on unified jiosaavn',
        error: `verify_profile="legacy" cannot skip /api/version, SHA, mode, or capability checks when targeting unified jiosaavn or in "${migrationMode}" mode.`,
      });
    }
  }

  if (eventName === 'pull_request' || dryRun === true) {
    return {
      deployCloudflare: false,
      deployVercel: false,
      deployRender: false,
      shouldDeploy: false,
      vercelDir,
      vercelProfile,
      renderProfile,
      migrationMode,
      reason: eventName === 'pull_request' ? 'pull_request skips production deploys' : 'dry_run skips production deploys',
      error: null,
    };
  }

  if (eventName === 'workflow_run') {
    return {
      deployCloudflare: true,
      deployVercel: false,
      deployRender: false,
      shouldDeploy: true,
      vercelDir,
      vercelProfile,
      renderProfile,
      migrationMode,
      reason: 'workflow_run updates Cloudflare resolver assets',
      error: null,
    };
  }

  if (eventName === 'workflow_dispatch') {
    const target = typeof dispatchTarget === 'string' && dispatchTarget ? dispatchTarget : 'all';
    if (!DISPATCH_TARGETS.has(target)) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'invalid dispatch target',
        error: `Invalid dispatch target "${target}".`,
      });
    }
    if (ref !== 'refs/heads/main') {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'dispatch not on refs/heads/main',
        error: `Manual production deploys must run from refs/heads/main (got "${ref}").`,
      });
    }
    if (liveMainSha && sha && sha !== liveMainSha) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'stale dispatch SHA',
        error: `Stale workflow_dispatch: event SHA ${sha.slice(0, 7)} is behind refs/heads/main (${liveMainSha.slice(0, 7)}). Dispatch current main for "${target}".`,
      });
    }

    if (migrationMode === 'prepare' && target !== 'cloudflare') {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'jiosaavn disabled during prepare',
        error: 'JioSaavn deploys are disabled while JIOSAAVN_MIGRATION_MODE=prepare; dispatch target "cloudflare" or advance JIOSAAVN_MIGRATION_MODE.',
      });
    }

    if (migrationMode === 'render-cutover' && (target === 'vercel' || target === 'all')) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'vercel disabled during render-cutover',
        error: 'Vercel deploys are disabled while jiosaavn_migration_mode=render-cutover; dispatch target "render" or "cloudflare".',
      });
    }

    if (migrationMode === 'vercel-cutover' && (target === 'render' || target === 'all')) {
      return makeBlockedPlan({
        vercelDir,
        vercelProfile,
        renderProfile,
        migrationMode,
        reason: 'render disabled during vercel-cutover',
        error: 'Render deploys are disabled while jiosaavn_migration_mode=vercel-cutover; dispatch target "vercel" or "cloudflare".',
      });
    }

    const deployCloudflare = target === 'all' || target === 'cloudflare';
    const deployVercel = target === 'all' || target === 'vercel';
    const deployRender = target === 'all' || target === 'render';

    if (migrationMode === 'render-cutover' && deployRender) {
      const cleanDeployId = typeof preConfigDeployId === 'string' ? preConfigDeployId.trim() : '';
      const cleanProfile = typeof preConfigProfile === 'string' ? preConfigProfile.trim() : '';
      if (!cleanDeployId || !cleanProfile || cleanProfile === 'none') {
        return makeBlockedPlan({
          vercelDir,
          vercelProfile,
          renderProfile,
          migrationMode,
          reason: 'missing pre_config snapshot for render-cutover',
          error:
            'Every render-cutover dispatch targeting render requires both pre_config_deploy_id and pre_config_profile (not "none").',
        });
      }
      if (!VERIFY_PROFILES.includes(cleanProfile)) {
        return makeBlockedPlan({
          vercelDir,
          vercelProfile,
          renderProfile,
          migrationMode,
          reason: 'invalid pre_config_profile',
          error: `Invalid pre_config_profile "${cleanProfile}". Expected one of: ${VERIFY_PROFILES.join(', ')}`,
        });
      }
    }

    return {
      deployCloudflare,
      deployVercel,
      deployRender,
      shouldDeploy: deployCloudflare || deployVercel || deployRender,
      vercelDir,
      vercelProfile,
      renderProfile,
      migrationMode,
      reason: `workflow_dispatch target=${target} (${migrationMode})`,
      error: null,
    };
  }

  // push (or other branch push events)
  const missingBase =
    baseShaMissing || !beforeSha || ZERO_SHA_RE.test(beforeSha);
  const flags = missingBase
    ? {
        cloudflare: true,
        vercelLegacy: true,
        renderLegacy: true,
        vercelUnified: true,
        renderUnified: true,
      }
    : classifyPaths(changedFiles);

  const deployCloudflare = flags.cloudflare;
  let deployVercel = false;
  let deployRender = false;

  if (migrationMode === 'unified') {
    deployVercel = flags.vercelUnified;
    deployRender = flags.renderUnified;
  } else {
    // Push deploys for both JioSaavn targets stay closed in prepare, render-cutover, and vercel-cutover.
    deployVercel = false;
    deployRender = false;
  }

  return {
    deployCloudflare,
    deployVercel,
    deployRender,
    shouldDeploy: deployCloudflare || deployVercel || deployRender,
    vercelDir,
    vercelProfile,
    renderProfile,
    migrationMode,
    reason: missingBase ? `missing base SHA fallback (${migrationMode})` : `push diff (${migrationMode})`,
    error: null,
  };
}

function readGitMainShaFromRemote() {
  try {
    const out = execFileSync('git', ['ls-remote', '--heads', 'origin', 'main'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
    const first = out.split(/\s+/)[0] || '';
    return /^[0-9a-f]{40}$/i.test(first) ? first : null;
  } catch {
    return null;
  }
}

export async function fetchLiveMainShaFromApi() {
  const apiUrl = process.env.GITHUB_API_URL;
  const repo = process.env.GITHUB_REPOSITORY;
  const token = process.env.GITHUB_TOKEN;
  if (apiUrl && repo && token) {
    const res = await fetch(`${apiUrl}/repos/${repo}/git/ref/heads/main`, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: 'application/vnd.github+json',
        'User-Agent': 'm14u-deploy-gate',
      },
      signal: AbortSignal.timeout(10_000),
    });
    if (res.ok) {
      const payload = await res.json();
      const sha = payload?.object?.sha;
      if (typeof sha === 'string' && /^[0-9a-f]{40}$/i.test(sha)) {
        return sha;
      }
    }
  }
  return readGitMainShaFromRemote();
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv.includes('--check-main-freshness')) {
    const target = process.argv[process.argv.indexOf('--check-main-freshness') + 1] || 'target';
    const eventSha = process.env.GITHUB_SHA || '';
    const liveMainSha = await fetchLiveMainShaFromApi();
    assertMainFreshness({ eventSha, liveMainSha, target });
    console.log(`[freshness] Verified ${target} SHA ${eventSha.slice(0, 7)} matches refs/heads/main.`);
    process.exit(0);
  }

  const eventName = process.env.GITHUB_EVENT_NAME || 'push';
  const ref = process.env.GITHUB_REF || '';
  const sha = process.env.GITHUB_SHA || '';
  const beforeSha = process.env.GITHUB_BEFORE || '';
  const dispatchTarget = process.env.INPUT_TARGET || 'all';
  const dryRun = process.env.INPUT_DRY_RUN === 'true';
  const repoMigrationMode = process.env.VAR_MIGRATION_MODE || 'prepare';
  const dispatchMigrationMode = eventName === 'workflow_dispatch' ? process.env.INPUT_MIGRATION_MODE || 'inherit' : 'inherit';
  const verifyProfile = process.env.INPUT_VERIFY_PROFILE || 'auto';
  const preConfigDeployId = process.env.INPUT_PRE_CONFIG_DEPLOY_ID || '';
  const preConfigProfile = process.env.INPUT_PRE_CONFIG_PROFILE || '';

  let changedFiles = [];
  let baseShaMissing = false;
  if (eventName === 'push') {
    if (!beforeSha || ZERO_SHA_RE.test(beforeSha)) {
      baseShaMissing = true;
    } else {
      try {
        execFileSync('git', ['cat-file', '-e', `${beforeSha}^{commit}`], { stdio: 'ignore' });
        const diffBuf = execFileSync('git', ['diff', '--no-renames', '--name-only', '-z', beforeSha, sha]);
        changedFiles = parseNulSeparatedPaths(diffBuf);
      } catch {
        baseShaMissing = true;
      }
    }
  }

  const liveMainSha = eventName === 'workflow_dispatch' && !dryRun ? await fetchLiveMainShaFromApi() : null;
  const plan = detectTargets({
    eventName,
    ref,
    sha,
    beforeSha,
    baseShaMissing,
    changedFiles,
    dispatchTarget,
    dryRun,
    repoMigrationMode,
    dispatchMigrationMode,
    verifyProfile,
    preConfigDeployId,
    preConfigProfile,
    liveMainSha,
  });

  console.log(`Migration mode: ${plan.migrationMode}`);
  console.log(`Reason: ${plan.reason}`);
  if (changedFiles.length > 0) {
    console.log('Changed files:');
    for (const file of changedFiles) console.log(`  ${file}`);
  }

  if (plan.error) {
    console.error(`Target planning blocked: ${plan.error}`);
    process.exit(1);
  }

  const outputPath = process.env.GITHUB_OUTPUT;
  const lines = [
    `deploy_cloudflare=${plan.deployCloudflare}`,
    `deploy_vercel=${plan.deployVercel}`,
    `deploy_render=${plan.deployRender}`,
    `should_deploy=${plan.shouldDeploy}`,
    `vercel_dir=${plan.vercelDir}`,
    `vercel_profile=${plan.vercelProfile}`,
    `render_profile=${plan.renderProfile}`,
    `migration_mode=${plan.migrationMode}`,
  ];
  if (outputPath) {
    appendFileSync(outputPath, `${lines.join('\n')}\n`);
  } else {
    console.log(lines.join('\n'));
  }
}
