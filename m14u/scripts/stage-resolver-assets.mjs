import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
const output = join(root, 'dist-worker-assets');
const stage = mkdtempSync(join(root, 'dist-worker-assets-'));
const source = join(root, 'public/resolvers/v2');
const resolverDir = join(output, 'resolvers/v2');
try {
  const manifest = readFileSync(join(source, 'manifest.json'));
  const { version } = JSON.parse(manifest);
  if (!Number.isSafeInteger(version) || version < 1) throw new Error('Invalid resolver manifest version');

  // Wrangler can rerun the build concurrently. Replace files, not the shared
  // directory, and make every versioned artifact available before its manifest.
  let hasCurrentVersion = false;
  for (const entry of readdirSync(source, { withFileTypes: true })) {
    if (!entry.isDirectory() || !/^[1-9]\d*$/.test(entry.name)) continue;
    const dir = join(resolverDir, entry.name);
    mkdirSync(dir, { recursive: true });
    copyFileSync(join(source, entry.name, 'resolver.js'), join(stage, 'resolver.js'));
    renameSync(join(stage, 'resolver.js'), join(dir, 'resolver.js'));
    if (entry.name === String(version)) hasCurrentVersion = true;
  }
  if (!hasCurrentVersion) throw new Error('Missing resolver artifact for manifest version');
  writeFileSync(join(stage, '_headers'), `/resolvers/v2/manifest.json
  Cache-Control: no-store, no-cache
/resolvers/v2/:version/resolver.js
  Cache-Control: public, max-age=31536000, immutable
`);
  renameSync(join(stage, '_headers'), join(output, '_headers'));
  writeFileSync(join(stage, 'manifest.json'), manifest);
  renameSync(join(stage, 'manifest.json'), join(resolverDir, 'manifest.json'));
} finally {
  rmSync(stage, { recursive: true, force: true });
}
