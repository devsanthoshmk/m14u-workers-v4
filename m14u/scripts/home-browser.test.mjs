import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { chromium } from '../jiosaavn/scripts/node_modules/playwright/index.mjs';

test('Home persists local playlists and fits phone and desktop layouts in both themes', { timeout: 45_000 }, async t => {
  const vite = spawn(process.execPath, [
    'node_modules/vite/bin/vite.js', '--config', 'web/vite.dev.config.ts', '--host', '127.0.0.1', '--port', '0',
  ]);
  t.after(async () => {
    if (vite.exitCode !== null || vite.signalCode !== null) return;
    const exited = once(vite, 'exit');
    vite.kill();
    await exited;
  });

  let output = '';
  const origin = await new Promise((resolve, reject) => {
    vite.stdout.on('data', chunk => {
      output += chunk;
      const address = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (address) resolve(address[0]);
    });
    vite.stderr.on('data', chunk => { output += chunk; });
    vite.once('exit', code => reject(new Error(`Vite exited with ${code}: ${output}`)));
    vite.once('error', reject);
  });

  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 }, colorScheme: 'light' });
  page.setDefaultTimeout(8000);
  await page.route('**/*', route => {
    const url = new URL(route.request().url());
    if (url.origin !== origin || url.pathname.startsWith('/api/')) {
      return route.fulfill({ status: 503, body: 'Fixture: catalog unavailable' });
    }
    return route.continue();
  });
  await page.goto(origin);
  await page.getByRole('button', { name: 'Continue to M14U' }).click();
  await page.getByRole('heading', { name: 'Quick picks' }).waitFor();
  await page.getByRole('button', { name: 'New playlist' }).click();
  const name = 'தமிழ் • 日本語 • A long playlist title for a narrow screen';
  await page.getByRole('textbox', { name: 'New playlist name' }).fill(name);
  await page.getByRole('textbox', { name: 'New playlist name' }).press('Enter');
  await page.getByRole('button', { name: `Open playlist ${name}`, exact: true }).waitFor();

  for (const viewport of [{ width: 390, height: 844 }, { width: 1440, height: 900 }]) {
    await page.setViewportSize(viewport);
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, scheme === 'dark');
      const geometry = await page.evaluate(() => ({
        width: document.documentElement.scrollWidth,
        theme: document.documentElement.classList.contains('dark') ? 'dark' : 'light',
      }));
      assert.equal(geometry.theme, scheme);
      assert.equal(geometry.width, viewport.width);
    }
  }

  await page.reload();
  const sidebar = page.getByRole('complementary').first();
  await sidebar.getByRole('button', { name: new RegExp(name) }).click();
  await page.getByRole('dialog', { name }).waitFor();
  await page.getByRole('button', { name: 'Close collection details' }).click();

  const handle = page.getByRole('separator', { name: 'Resize navigation sidebar' });
  const width = Number(await handle.getAttribute('aria-valuenow'));
  await handle.press('ArrowRight');
  await page.waitForFunction(previous => {
    const handle = document.querySelector('[aria-label="Resize navigation sidebar"]');
    return Number(handle?.getAttribute('aria-valuenow')) > previous;
  }, width);
});
