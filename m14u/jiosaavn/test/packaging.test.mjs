import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

test('packaging: .vercelignore ignores capture artifacts, test suites, and legacy folders', async () => {
  const vercelIgnore = await readFile(new URL('../.vercelignore', import.meta.url), 'utf8');
  const lines = vercelIgnore.split(/\r?\n/);
  for (const pattern of [
    'test/',
    'scripts/',
    'docs/',
    'jiosaavn-api/',
    'render/',
    '*.test.mjs',
    'playwright-cli/',
    '.playwright-cli/',
    '*.trace.zip',
    'trace.zip',
    '*.webm',
    '*.mp4',
    'videos/',
    'recordings/',
    'artifacts/',
  ]) {
    assert.ok(lines.includes(pattern), `Missing ${pattern} in .vercelignore`);
  }
});

test('packaging: scripts/package.json and scripts/package-lock.json are valid matching JSON', async () => {
  const pkg = JSON.parse(await readFile(new URL('../scripts/package.json', import.meta.url), 'utf8'));
  const lock = JSON.parse(await readFile(new URL('../scripts/package-lock.json', import.meta.url), 'utf8'));
  assert.equal(pkg.name, lock.name);
  assert.equal(pkg.private, true);
  assert.equal(pkg.dependencies.playwright, lock.packages[''].dependencies.playwright);
  assert.equal(lock.packages['node_modules/playwright'].version, pkg.dependencies.playwright);
});
