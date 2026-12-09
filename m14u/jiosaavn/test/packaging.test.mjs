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
