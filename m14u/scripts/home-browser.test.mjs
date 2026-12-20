import assert from 'node:assert/strict';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { test } from 'node:test';
import { chromium } from '../jiosaavn/scripts/node_modules/playwright/index.mjs';

async function startHomeBrowser(t) {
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
  return { browser, origin };
}

async function openHome(t, { browser, origin }, width, fixture) {
  const context = await browser.newContext({
    viewport: { width, height: 900 },
    colorScheme: 'light',
    serviceWorkers: 'block',
  });
  const misses = new Set();
  t.after(async () => {
    await context.close();
    assert.deepEqual([...misses], [], 'Unexpected requests in populated Home fixture');
  });
  await context.route('**/*', route => {
    const request = route.request();
    const url = new URL(request.url());
    if (url.origin === origin && !/^\/(api|__local)(\/|$)/.test(url.pathname)) {
      return route.continue();
    }
    if (url.origin === 'https://fonts.googleapis.com' && url.pathname === '/css2') {
      return route.fulfill({ contentType: 'text/css', body: '' });
    }
    const response = request.method() === 'GET' && fixture?.(url, origin);
    if (response) return route.fulfill(response);
    if (fixture) misses.add(`${request.method()} ${url.href}`);
    return route.fulfill({ status: 503, body: 'Fixture: catalog unavailable' });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(8000);
  await page.goto(origin);
  await page.getByRole('button', { name: 'Continue to M14U' }).click();
  await page.getByRole('heading', { name: /^Quick picks/ }).waitFor();
  return page;
}

async function createPlaylist(page, name) {
  await page.getByRole('button', { name: 'New playlist' }).click();
  const input = page.getByRole('textbox', { name: 'New playlist name' });
  await input.fill(name);
  await input.press('Enter');
  await page.getByRole('button', { name: `Open playlist ${name}`, exact: true }).waitFor();
}

test('Home persists local playlists and fits phone and desktop layouts in both themes', { timeout: 45_000 }, async t => {
  const page = await openHome(t, await startHomeBrowser(t), 390);
  const name = 'தமிழ் • 日本語 • A long playlist title for a narrow screen';
  await createPlaylist(page, name);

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
  const before = await sidebar.boundingBox();
  await handle.press('ArrowRight');
  await page.waitForFunction(previous => {
    const handle = document.querySelector('[aria-label="Resize navigation sidebar"]');
    return Number(handle?.getAttribute('aria-valuenow')) > previous;
  }, width);
  assert.ok((await sidebar.boundingBox()).width > before.width);
  await assertFitsViewport(page, 1440);
});

test('Android WebView history dismisses Settings and collection overlays in order', { timeout: 45_000 }, async t => {
  const page = await openHome(t, await startHomeBrowser(t), 390);
  await page.evaluate(() => { window.Capacitor.getPlatform = () => 'android'; });
  const name = 'Back navigation playlist';
  await createPlaylist(page, name);
  const opener = page.getByRole('button', { name: `Open playlist ${name}`, exact: true });
  const sheet = page.getByRole('dialog', { name });
  await sheet.waitFor();

  const historyDepth = () => page.evaluate(() => window.history.state?.m14uOverlays?.length ?? 0);
  const openSettings = () => page.evaluate(async () => {
    const { useCatalogStore } = await import('/src/stores/catalogStore.ts');
    useCatalogStore.getState().openSettings();
  });
  const settings = page.getByRole('dialog', { name: 'Settings' });
  assert.equal(await historyDepth(), 1);
  const singleOverlayLength = await page.evaluate(() => window.history.length);
  await openSettings();
  await settings.waitFor();
  assert.equal(await historyDepth(), 2);
  assert.equal(await page.evaluate(() => window.history.length), singleOverlayLength + 1);

  await page.evaluate(() => {
    const pushState = window.history.pushState.bind(window.history);
    window.history.pushState = (...args) => {
      if (window.recordBackPush) window.backPushCount++;
      pushState(...args);
    };
    window.backPushCount = 0;
    window.recordBackPush = true;
    window.history.back();
  });
  await settings.waitFor({ state: 'hidden' });
  await sheet.waitFor();
  assert.equal(await historyDepth(), 1);
  await page.evaluate(() => window.history.back());
  await sheet.waitFor({ state: 'hidden' });
  assert.equal(await historyDepth(), 0);
  assert.equal(new URL(page.url()).pathname, '/');
  assert.equal(await page.evaluate(() => window.backPushCount), 0);
  await page.evaluate(() => { window.recordBackPush = false; });

  await opener.click();
  await sheet.waitFor();
  await openSettings();
  await settings.waitFor();
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.waitForFunction(() => window.history.state?.m14uOverlays?.length === 1);
  await sheet.getByRole('button', { name: 'Close collection details' }).click();
  await page.waitForFunction(() => !window.history.state?.m14uOverlays?.length);

  // Closing a lower overlay first must also drain its entry when the top one closes.
  await opener.click();
  await sheet.waitFor();
  await openSettings();
  await settings.waitFor();
  await sheet.getByRole('button', { name: 'Close collection details', includeHidden: true })
    .evaluate(button => button.click());
  await settings.getByRole('button', { name: 'Done', exact: true }).click();
  await page.waitForFunction(() => !window.history.state?.m14uOverlays?.length);
});

const longTitle = 'தமிழ் இசை • 日本語のメロディー • An evening song for the whole city';
const playlistName = 'Fixture featured playlist';
const coverUrl = 'https://covers.example.test/artist.png';
const placeholderUrl = 'https://www.jiosaavn.com/_i/3.0/artist-default-music.png';
const coverBytes = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAACklEQVR4nGNgAAIAAAUAAen63NgAAAAASUVORK5CYII=',
  'base64',
);

function song(id, name) {
  return { id, name, primaryArtists: 'Fixture singer', duration: 180, language: 'tamil' };
}

function populatedFixture(trackCount) {
  const songs = Array.from({ length: trackCount }, (_, index) =>
    song(`quick-${index}`, index === 0 ? longTitle : `Fixture Quick pick ${index + 1}`));
  const imported = [song('import-first', 'Fixture import first'), song('import-second', 'Fixture import second')];
  const featured = { id: 'featured', name: playlistName, image: coverUrl };
  const chart = { id: 'chart', name: 'Fixture chart', image: coverUrl };
  const category = { id: 'tamil', name: 'Tamil', items: [chart] };
  const playlistPages = new Set();
  const success = (data, pagination) => ({ json: { success: true, data, meta: { entitiesDecoded: true, pagination } } });

  const artworkRequests = new Set();
  function respond(url, origin) {
    if ([coverUrl, placeholderUrl].includes(url.href)) {
      artworkRequests.add(url.href);
      return { contentType: 'image/png', body: coverBytes };
    }
    if (url.origin === origin && url.pathname.startsWith('/__local/vercel/api/')) {
      switch (url.pathname.slice('/__local/vercel/api/'.length)) {
        case 'version':
          return success({
            commit: 'vite-local', contractVersion: 1, mode: 'redirect',
            capabilities: ['trending', 'browse', 'suggestions'],
          });
        case 'trending':
          return success({ songs, playlists: [], albums: [], languages: ['tamil'] });
        case 'browse':
          return success({ charts: [chart], featuredPlaylists: [featured], moods: [category], genres: [category] });
        case 'search/artists':
          return success({ results: [
            { id: 'placeholder-artist', name: 'Fixture placeholder artist', image: placeholderUrl },
            { id: 'covered-artist', name: 'Fixture covered artist', image: coverUrl },
          ] }, { hasMore: false });
        case 'search/albums':
        case 'search/songs':
          return success({ results: [] }, { hasMore: false });
        case 'songs/import-first':
          return success(imported[0]);
        case 'playlists': {
          const id = url.searchParams.get('id');
          const page = url.searchParams.get('page');
          if (id === chart.id && page === '0') {
            return success({ ...chart, songs }, { hasMore: false, total: songs.length });
          }
          if (id === featured.id && ['0', '1'].includes(page)) {
            playlistPages.add(page);
            const hasMore = page === '0';
            return success({ ...featured, songs: [imported[Number(page)]] }, {
              hasMore, nextPage: hasMore ? 1 : null, total: imported.length,
            });
          }
          break;
        }
      }
    }
  }

  return { respond, songs, imported, playlistPages, artworkRequests };
}

async function assertFitsViewport(page, width) {
  const geometry = await page.evaluate(() => {
    const main = document.querySelector('main');
    const bounds = main.getBoundingClientRect();
    return {
      documentWidth: document.documentElement.scrollWidth,
      mainWidth: main.clientWidth,
      mainScrollWidth: main.scrollWidth,
      left: bounds.left,
      right: bounds.right,
    };
  });
  assert.equal(geometry.documentWidth, width);
  assert.ok(geometry.left >= 0 && geometry.right <= width, JSON.stringify(geometry));
  assert.ok(geometry.mainScrollWidth <= geometry.mainWidth + 1, JSON.stringify(geometry));
}

async function assertQuickPicks(page, songs) {
  const shelf = page.getByRole('region', { name: /^Quick picks/ }).last();
  const tracks = shelf.getByRole('button', { name: /^Play .* by Fixture singer$/ });
  await tracks.first().waitFor();
  assert.deepEqual(await tracks.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))),
    songs.map(track => `Play ${track.name} by Fixture singer`));
  return shelf;
}

async function assertWrappedTitle(title) {
  const geometry = await title.evaluate(element => {
    const bounds = element.getBoundingClientRect();
    const range = document.createRange();
    range.selectNodeContents(element);
    const lines = Array.from(range.getClientRects());
    const visible = lines.filter(line => line.bottom <= bounds.bottom + 1);
    return {
      visibleLines: new Set(visible.map(line => Math.round(line.top))).size,
      fitsHorizontally: visible.every(line => line.left >= bounds.left - 1 && line.right <= bounds.right + 1),
      metadataTop: element.nextElementSibling.getBoundingClientRect().top,
      titleBottom: bounds.bottom,
    };
  });
  assert.equal(geometry.visibleLines, 2, JSON.stringify(geometry));
  assert.ok(geometry.fitsHorizontally && geometry.titleBottom <= geometry.metadataTop, JSON.stringify(geometry));
}

test('Populated Home fits sparse Quick picks and scrolls full Quick picks without page overflow', { timeout: 60_000 }, async t => {
  const app = await startHomeBrowser(t);
  const sparse = populatedFixture(2);
  const sparsePage = await openHome(t, app, 1440, sparse.respond);
  const grid = await assertQuickPicks(sparsePage, sparse.songs);
  assert.ok(await grid.evaluate(element => element.scrollWidth <= element.clientWidth &&
    Array.from(element.children).every(card => {
      const bounds = card.getBoundingClientRect();
      const gridBounds = element.getBoundingClientRect();
      return bounds.left >= gridBounds.left - 1 && bounds.right <= gridBounds.right + 1;
    })));
  assert.equal(await sparsePage.getByRole('button', { name: /^Scroll Quick picks/ }).count(), 0);

  const full = populatedFixture(16);
  const page = await openHome(t, app, 1440, full.respond);
  const shelf = await assertQuickPicks(page, full.songs);
  const left = page.getByRole('button', { name: 'Scroll Quick picks left' });
  const right = page.getByRole('button', { name: 'Scroll Quick picks right' });
  await right.waitFor();
  assert.ok(await left.isDisabled());
  assert.ok(await right.isEnabled());
  for (let click = 0; click < full.songs.length && await right.isEnabled(); click++) {
    const previous = await shelf.evaluate(element => {
      element.removeAttribute('data-test-scroll-ended');
      element.addEventListener('scrollend', () => element.setAttribute('data-test-scroll-ended', ''), { once: true });
      return element.scrollLeft;
    });
    await right.click();
    await page.locator('[data-test-scroll-ended]').waitFor();
    assert.ok(await shelf.evaluate((element, previous) => element.scrollLeft > previous + 2, previous));
  }
  assert.ok(await right.isDisabled());
  assert.ok(await left.isEnabled());
  assert.ok(await shelf.evaluate(element => element.scrollLeft + element.clientWidth >= element.scrollWidth - 2));
  await shelf.evaluate(element => element.scrollTo({ left: 0, behavior: 'instant' }));

  for (const width of [1440, 390]) {
    await page.setViewportSize({ width, height: 900 });
    for (const scheme of ['light', 'dark']) {
      await page.emulateMedia({ colorScheme: scheme });
      await page.waitForFunction(dark => document.documentElement.classList.contains('dark') === dark, scheme === 'dark');
      await page.evaluate(() => document.fonts.ready.then(() => true));
      await assertFitsViewport(page, width);
      assert.ok(await shelf.evaluate(element => element.scrollWidth > element.clientWidth + 2));
      const title = shelf.getByText(longTitle, { exact: true });
      await assertWrappedTitle(title);
    }
  }
  assert.equal(await right.isVisible(), false);
  await shelf.evaluate(element => element.scrollTo({ left: element.scrollWidth, behavior: 'instant' }));
  assert.ok(await shelf.evaluate(element => element.scrollLeft + element.clientWidth >= element.scrollWidth - 2));
  await assertFitsViewport(page, 390);
});

test('Home renders provider artwork and persists imports in the selected local playlist', { timeout: 60_000 }, async t => {
  const fixture = populatedFixture(16);
  const page = await openHome(t, await startHomeBrowser(t), 390, fixture.respond);
  await page.getByRole('region', { name: 'Charts', exact: true }).getByRole('button', { name: 'Open playlist Fixture chart', exact: true }).waitFor();
  assert.equal(await page.getByRole('region', { name: 'Catalog playlists', exact: true }).getByRole('button', {
    name: 'Open playlist Fixture chart', exact: true,
  }).count(), 0);
  for (const [name, source] of [
    ['Fixture placeholder artist', '/branding/mark.svg'],
    ['Fixture covered artist', coverUrl],
  ]) {
    const card = page.getByRole('region', { name: 'Artists', exact: true })
      .getByRole('button', { name: `Open artist ${name}`, exact: true });
    await card.scrollIntoViewIfNeeded();
    const image = card.locator(`img[src="${source}"]`);
    await image.waitFor();
    assert.ok(await image.evaluate(async element => {
      await element.decode();
      return element.naturalWidth > 0 && element.getBoundingClientRect().width > 0;
    }));
  }
  assert.ok(fixture.artworkRequests.has(coverUrl));
  assert.equal(fixture.artworkRequests.has(placeholderUrl), false);

  const target = 'Import destination';
  const sibling = 'Other local playlist';
  for (const name of [target, sibling]) {
    await createPlaylist(page, name);
    await page.getByRole('dialog', { name, exact: true })
      .getByRole('button', { name: 'Close collection details' }).click();
  }
  await page.getByRole('region', { name: 'Catalog playlists', exact: true })
    .getByRole('button', { name: `Open playlist ${playlistName}`, exact: true }).click();
  const provider = page.getByRole('dialog', { name: playlistName, exact: true });
  await provider.getByText(fixture.imported[0].name, { exact: true }).waitFor();
  const dialogBounds = await provider.boundingBox();
  assert.ok(dialogBounds.x >= 0 && dialogBounds.x + dialogBounds.width <= 390);
  await assertFitsViewport(page, 390);
  await provider.getByRole('button', { name: 'Save to library' }).click();
  await provider.getByRole('button', { name: 'Remove from library' }).waitFor();
  await provider.getByRole('button', { name: 'Import to playlist' }).click();
  await provider.getByRole('button', { name: `${target} (0)`, exact: true }).click();
  await provider.getByText(`Added 2 tracks to “${target}”.`, { exact: true }).waitFor();
  assert.deepEqual([...fixture.playlistPages].sort(), ['0', '1']);
  await provider.getByRole('button', { name: 'View playlist' }).click();

  const importedDialog = page.getByRole('dialog', { name: target, exact: true });
  const expectedTitles = fixture.imported.map(track => track.name);
  const removeButtons = importedDialog.getByRole('button', { name: /^Remove .* from playlist$/ });
  const expectedRows = expectedTitles.map(title => `Remove ${title} from playlist`);
  const rowNames = () => removeButtons.evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label')));
  await importedDialog.getByRole('button', { name: expectedRows.at(-1), exact: true }).waitFor();
  assert.deepEqual(await rowNames(), expectedRows);

  await page.setViewportSize({ width: 1440, height: 900 });
  await page.reload();
  const sidebar = page.getByRole('complementary').first();
  await sidebar.getByRole('button', { name: new RegExp(target) }).click();
  await importedDialog.getByRole('button', { name: expectedRows.at(-1), exact: true }).waitFor();
  assert.deepEqual(await rowNames(), expectedRows);
  await importedDialog.getByRole('button', { name: 'Close collection details' }).click();
  await sidebar.getByRole('button', { name: new RegExp(sibling) }).click();
  const empty = page.getByRole('dialog', { name: sibling, exact: true });
  await empty.getByText(/Import an album or featured playlist/).waitFor();
  assert.equal(await empty.getByText(/^Fixture import/).count(), 0);
  await empty.getByRole('button', { name: 'Close collection details' }).click();
  await sidebar.getByRole('button', { name: new RegExp(playlistName) }).click();
  await provider.getByText(expectedTitles[0], { exact: true }).waitFor();
  assert.equal(await provider.getByRole('button', { name: 'Remove from library' }).getAttribute('aria-pressed'), 'true');
});

test('Collection sheet creates from a row and leaves the destination intact on failure or cancellation', { timeout: 60_000 }, async t => {
  const fixture = populatedFixture(16);
  const page = await openHome(t, await startHomeBrowser(t), 390, fixture.respond);
  const provider = page.getByRole('dialog', { name: playlistName, exact: true });
  const openProvider = () => page.getByRole('region', { name: 'Catalog playlists', exact: true })
    .getByRole('button', { name: `Open playlist ${playlistName}`, exact: true }).click();
  const closeDetails = dialog => dialog.getByRole('button', { name: 'Close collection details' }).click();
  const firstTrack = fixture.imported[0].name;
  const destination = 'Playlist from one row';

  await openProvider();
  await provider.getByRole('button', { name: `Add ${firstTrack} to playlist`, exact: true }).click();
  await provider.getByRole('textbox', { name: 'New playlist name' }).fill(`  ${destination}  `);
  await provider.getByRole('button', { name: 'Create & import' }).click();
  await provider.getByRole('status').getByText(`Added 1 track to “${destination}”.`, { exact: true }).waitFor();
  await provider.getByRole('button', { name: 'View playlist' }).click();
  const local = page.getByRole('dialog', { name: destination, exact: true });
  const removeRow = local.getByRole('button', { name: /^Remove .* from playlist$/ });
  await removeRow.waitFor();
  assert.equal(await removeRow.getAttribute('aria-label'), `Remove ${firstTrack} from playlist`);
  await closeDetails(local);

  await openProvider();
  const continuation = url => url.pathname === '/__local/vercel/api/playlists'
    && url.searchParams.get('id') === 'featured' && url.searchParams.get('page') === '1';
  await provider.getByRole('button', { name: 'Import to playlist' }).click();
  const pickerDestination = provider.getByRole('button', { name: `${destination} (1)`, exact: true });
  for (const closeSheet of [false, true]) {
    const releaseContinuation = Promise.withResolvers();
    await page.route(continuation, async route => {
      await releaseContinuation.promise;
      await route.abort();
    }, { times: 1 });
    try {
      await Promise.all([
        page.waitForRequest(request => continuation(new URL(request.url()))),
        pickerDestination.click(),
      ]);
      if (closeSheet) {
        await Promise.all([
          page.waitForEvent('requestfailed', request => continuation(new URL(request.url()))),
          closeDetails(provider),
        ]);
        await provider.waitFor({ state: 'hidden' });
      } else {
        await provider.getByRole('button', { name: 'Cancel import' }).click();
        await provider.getByRole('status').getByText('Import cancelled.', { exact: true }).waitFor();
        assert.equal(await pickerDestination.isEnabled(), true);
      }
    } finally {
      releaseContinuation.resolve();
    }
  }

  await openProvider();
  await provider.getByRole('button', { name: 'Import to playlist' }).click();
  await pickerDestination.waitFor();
  assert.equal(await pickerDestination.isEnabled(), true);
  assert.equal(await provider.getByRole('button', { name: 'Cancel import' }).count(), 0);

  // Return the invalid continuation last because the provider caches decoded pages.
  await page.route(continuation, route => {
    const response = fixture.respond(new URL(route.request().url()), new URL(page.url()).origin);
    response.json.meta.pagination.total += 1;
    return route.fulfill(response);
  }, { times: 1 });
  await pickerDestination.click();
  await provider.getByRole('status').getByText('Provider collection count changed during import', { exact: true }).waitFor();
  assert.equal(await provider.getByRole('button', { name: 'View playlist' }).count(), 0);
  await closeDetails(provider);
  await page.getByRole('button', { name: `Open playlist ${destination}`, exact: true }).click();
  await removeRow.waitFor();
  assert.equal(await removeRow.getAttribute('aria-label'), `Remove ${firstTrack} from playlist`);
});

test('Home search-backed Moods opens collections and queues a matching song', { timeout: 45_000 }, async t => {
  const app = await startHomeBrowser(t);
  const fixture = populatedFixture(2);
  const tracks = [song('romance-track', 'Tamil love song')];
  const album = { id: 'romance-album', name: 'Tamil romance classics', image: coverUrl, songCount: 1 };
  const playlist = { id: 'romance-playlist', name: 'Tamil romantic songs', image: coverUrl };
  const success = data => ({ json: { success: true, data, meta: { entitiesDecoded: true, pagination: { hasMore: false } } } });
  const page = await openHome(t, app, 1440, (url, origin) => {
    const path = url.pathname.replace(/^\/__local\/vercel\/api\//, '/');
    if (url.pathname.includes('/browse')) return { status: 503, body: '{}' };
    if (url.pathname.endsWith('/version') && url.pathname.includes('/jiosaavn/')) return { status: 404, body: '{}' };
    if (url.searchParams.get('query')?.endsWith('romantic')) {
      const results = {
        '/search/albums': [album],
        '/search/playlists': [playlist],
        '/search/songs': tracks,
      }[path] ?? [];
      return success({ results });
    }
    if (path === '/search/playlists') return success({ results: [] });
    if (url.pathname === '/api/search' && url.searchParams.get('catalog') === 'youtube') return { json: [] };
    if (path === '/albums' && url.searchParams.get('id') === album.id) return success({ ...album, songs: tracks });
    if (path === '/playlists' && url.searchParams.get('id') === playlist.id) return success({ ...playlist, songs: tracks });
    if (path === '/songs/romance-track') return success(tracks[0]);
    if (path === '/songs/romance-track/suggestions') return success([]);
    if (url.pathname.endsWith('/audio/romance-track')) return { status: 404, body: '{}' };
    return fixture.respond(url, origin);
  });
  const moods = page.getByRole('region', { name: 'Moods' }).last();
  for (const [kind, name] of [['album', album.name], ['playlist', playlist.name]]) {
    await moods.getByRole('button', { name: `Open ${kind} ${name}` }).click();
    await page.getByRole('dialog', { name }).waitFor();
    await page.getByRole('button', { name: 'Close collection details' }).click();
  }
  await moods.getByRole('button', { name: 'Play song Tamil love song' }).click();
  await page.waitForFunction(() => window.m14u?.queue.list().some(row => row.id === 'jiosaavn:romance-track'));
});

test('Home drills into artist albums and mobile Explore opens YouTube details with web playback disabled', { timeout: 45_000 }, async t => {
  const fixture = populatedFixture(2);
  const artist = { id: 'covered-artist', name: 'Fixture covered artist', image: coverUrl };
  const album = { id: 'artist-album', name: 'Fixture artist album', songCount: 1 };
  const artistTrack = song('artist-song', 'Fixture artist song');
  const moreArtistTrack = song('more-artist-song', 'Fixture artist continuation');
  const albumTrack = song('album-song', 'Fixture album song');
  const channel = { id: 'UC_fixture', name: 'Fixture channel', items: [
    { id: 'aaaaaaa0001', title: 'Fixture channel video', author: 'Fixture uploader' },
  ] };
  const galleryArtist = { id: 'UC_gallery_artist', name: 'Fixture gallery artist' };
  const galleryPlaylist = { id: 'PL_gallery', name: 'Fixture related playlist' };
  const success = (data, pagination = { hasMore: false }) => ({ json: { success: true, data, meta: { pagination } } });
  const page = await openHome(t, await startHomeBrowser(t), 1440, (url, origin) => {
    switch (url.pathname) {
      case '/__local/vercel/api/artists/covered-artist':
        return success({ ...artist, topAlbums: [album] });
      case '/__local/vercel/api/artists/covered-artist/songs':
        return url.searchParams.get('page') === '1'
          ? success({ songs: [moreArtistTrack] })
          : success({ songs: [artistTrack] }, { hasMore: true, nextPage: 1 });
      case '/__local/vercel/api/albums':
        assert.equal(url.searchParams.get('id'), album.id);
        return success({ ...album, songs: [albumTrack] });
      case '/api/channel':
        assert.equal(url.searchParams.get('id'), channel.id);
        return { json: channel };
      case '/api/gallery':
        assert.equal(url.searchParams.get('id'), galleryArtist.id);
        return { json: { userArtists: [galleryArtist], relatedArtists: [], relatedPlaylists: [galleryPlaylist] } };
      case '/api/artist':
        assert.equal(url.searchParams.get('id'), galleryArtist.id);
        return { json: galleryArtist };
      case '/api/music/artist-songs':
        return { json: { items: [], nextCursor: null, completeness: 'complete' } };
      default:
        return fixture.respond(url, origin);
    }
  });

  await page.getByRole('button', { name: `Open artist ${artist.name}` }).click();
  const artistDetails = page.getByRole('dialog', { name: artist.name });
  await artistDetails.getByText(artistTrack.name, { exact: true }).waitFor();
  await artistDetails.getByRole('button', { name: 'Load more', exact: true }).click();
  await artistDetails.getByText(moreArtistTrack.name, { exact: true }).waitFor();
  await artistDetails.getByRole('region', { name: 'Albums' }).getByRole('button', { name: `Open album ${album.name}` }).click();
  const albumDetails = page.getByRole('dialog', { name: album.name });
  await albumDetails.getByText(albumTrack.name, { exact: true }).waitFor();
  await albumDetails.getByRole('button', { name: 'Back', exact: true }).click();
  await artistDetails.getByText(artistTrack.name, { exact: true }).waitFor();
  await artistDetails.getByText(moreArtistTrack.name, { exact: true }).waitFor();
  await artistDetails.getByRole('button', { name: 'Close collection details' }).click();

  await page.getByRole('link', { name: 'Explore', exact: true }).click();
  await page.waitForURL('**/search');
  await page.setViewportSize({ width: 390, height: 844 });
  const search = page.getByRole('searchbox', { name: 'Search music', exact: true });
  await search.fill('Fixture channel');
  // Web search uses JioSaavn. Seed the normalized mixed-search row to exercise the UI on web.
  await page.evaluate(async channel => {
    const { useSearchStore } = await import('/src/lib/stores/search.ts');
    useSearchStore.setState({
      query: channel.name,
      searchOwner: 'ui',
      results: [{ type: 'channel', id: channel.id, name: channel.name, img: '' }],
    });
  }, channel);
  const galleryTarget = { kind: 'artistGallery', refs: [{ provider: 'youtube', kind: 'artist', id: galleryArtist.id }] };
  await page.getByRole('region', { name: 'YouTube channels' }).getByRole('button', { name: channel.name }).click();
  const channelDetails = page.getByRole('dialog', { name: channel.name });
  await channelDetails.getByText(channel.items[0].title, { exact: true }).waitFor();
  assert.equal(await channelDetails.getByRole('button', { name: 'Save to library' }).count(), 0);
  assert.equal(await channelDetails.getByRole('button', { name: 'Play loaded', exact: true }).isDisabled(), true);
  assert.equal(await channelDetails.getByRole('button', { name: `Play ${channel.items[0].title} by Fixture uploader` }).isDisabled(), true);
  await channelDetails.getByText('YouTube playback is available on the Android app.').waitFor();
  await channelDetails.getByRole('button', { name: 'Close collection details' }).click();

  await page.evaluate(target => window.m14u.music.openSavedDetail(target), galleryTarget);
  const galleryDetails = page.getByRole('dialog', { name: 'Your Library', exact: true });
  await galleryDetails.getByRole('region', { name: 'Related playlists' })
    .getByRole('button', { name: `Open playlist ${galleryPlaylist.name}` }).waitFor();
  await galleryDetails.getByRole('region', { name: 'Your artists' })
    .getByRole('button', { name: `Open artist ${galleryArtist.name}` }).click();
  const galleryArtistDetails = page.getByRole('dialog', { name: galleryArtist.name });
  await galleryArtistDetails.getByText('0 loaded tracks').waitFor();
  await galleryArtistDetails.getByRole('button', { name: 'Back', exact: true }).click();
  await galleryDetails.waitFor();
  assert.equal(await page.evaluate(() => window.m14u.state.list().currentList), null);
});

test('Batch D UI polish: modal focus, single /search box, Open Audio Home & NowPlaying tab sync', { timeout: 60_000 }, async t => {
  const openTracks = [
    { id: 'audius:open-1', title: 'Open Track One', author: 'Indie One', authorId: 'o1', duration: '3:01', type: 'song', licenseLabel: 'CC BY 4.0' },
    { id: 'openverse:open-2', title: 'Open Track Two', author: 'Indie Two', authorId: 'o2', duration: '2:45', type: 'song', licenseLabel: 'CC0' },
    { id: 'freetouse:open-3', title: 'Open Track Three', author: 'Indie Three', authorId: 'o3', duration: '3:20', type: 'song', licenseLabel: 'Free To Use' },
    { id: 'audius:open-4', title: 'Open Track Four', author: 'Indie Four', authorId: 'o4', duration: '4:00', type: 'song', licenseLabel: 'CC BY-SA 4.0' },
  ];
  const jioFixture = populatedFixture(4);
  const page = await openHome(t, await startHomeBrowser(t), 1440, (url, origin) => {
    if (url.origin === origin && url.pathname === '/api/search-discovery') {
      return { json: { openCatalog: true, tracks: openTracks } };
    }
    if (url.origin === 'https://lrclib.net') {
      return { status: 404, json: { message: 'Not found' } };
    }
    return jioFixture.respond(url, origin);
  });

  // 1. HelpDialog and CatalogDialog must not land initial focus on Close × button
  await page.getByRole('button', { name: 'Keyboard shortcuts and playback guide' }).click();
  await page.getByRole('dialog', { name: 'M14U Shortcuts & Guide' }).waitFor();
  assert.notEqual(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Close help',
  );
  await page.getByRole('button', { name: 'Close help' }).click();

  await page.getByRole('banner').getByRole('button', { name: 'Settings', exact: true }).click();
  const settingsDialog = page.getByRole('dialog', { name: 'Settings' });
  await settingsDialog.waitFor();
  assert.notEqual(
    await page.evaluate(() => document.activeElement?.getAttribute('aria-label')),
    'Close',
  );

  // Switch to Open Audio
  await settingsDialog.getByText('Open Audio', { exact: true }).click();
  await settingsDialog.getByRole('button', { name: 'Done', exact: true }).click();

  // 2. Open Audio Home: no Languages filter pill, no duplicate For You / Quick picks rows, no arrows on 2-card For You
  assert.equal(await page.getByRole('button', { name: /Tamil/ }).count(), 0);
  const forYouRegion = page.getByRole('region', { name: 'For You', exact: true });
  const quickPicksRegion = page.getByRole('region', { name: 'Quick picks', exact: true });
  await forYouRegion.getByText('Open Track One', { exact: true }).waitFor();
  await quickPicksRegion.getByText('Open Track Three', { exact: true }).waitFor();
  assert.equal(await forYouRegion.getByText('Open Track Three', { exact: true }).count(), 0);
  assert.equal(await quickPicksRegion.getByText('Open Track One', { exact: true }).count(), 0);
  assert.equal(await page.getByRole('button', { name: /^Scroll For You/ }).count(), 0);

  // 3. Mobile 390x844: header shows Open Audio badge and Quick picks subtitle does not clip mid-word
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Active catalog: Open Audio. Open settings' }).waitFor();
  const quickPicksSubtitleOk = await page.evaluate(() => {
    const heading = document.getElementById('heading-quick-picks');
    const subtitle = heading?.nextElementSibling;
    return Boolean(subtitle && subtitle.scrollHeight <= subtitle.clientHeight + 1);
  });
  assert.equal(quickPicksSubtitleOk, true);

  // 4. Desktop /search has only one searchbox
  await page.setViewportSize({ width: 1440, height: 900 });
  await page.getByRole('link', { name: 'Explore', exact: true }).click();
  await page.waitForURL('**/search');
  await page.getByRole('searchbox', { name: 'Search music', exact: true }).waitFor();
  assert.equal(await page.getByRole('searchbox').count(), 1);

  // 5. NowPlayingPage: Track ID label & openLyrics tab sync
  await page.evaluate(async track => {
    const { usePlayerStore } = await import('/src/stores/playerStore.ts');
    usePlayerStore.setState({ currentSong: track, playbackTrackId: track.id, isPlaying: false });
  }, openTracks[0]);
  await page.evaluate(() => window.m14u.route('/now-playing'));
  await page.waitForURL('**/now-playing');
  await page.getByRole('button', { name: 'Track info' }).click();
  await page.getByText('Track ID', { exact: true }).waitFor();
  assert.equal(await page.getByText('Video ID', { exact: true }).count(), 0);
  await page.setViewportSize({ width: 390, height: 844 });
  const info = page.getByRole('dialog', { name: 'Track & Stream Info' });
  const bounds = await info.boundingBox();
  assert.ok(bounds && bounds.x >= 0 && bounds.x + bounds.width <= 390);
  await page.mouse.click(4, 4);
  await info.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 1440, height: 900 });

  // Wait for unavailable-lyrics auto-fallback to Up Next, then openLyrics() must switch back to Synced Lyrics
  await page.waitForFunction(() => {
    const upNext = Array.from(document.querySelectorAll('[role="tab"]')).find(el => el.textContent?.includes('Up Next'));
    return upNext?.getAttribute('aria-selected') === 'true';
  });
  await page.evaluate(() => window.m14u.panels.openLyrics());
  assert.equal(await page.getByRole('tab', { name: /Synced Lyrics/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.getByRole('tab', { name: /Up Next/ }).getAttribute('aria-selected'), 'false');

  await page.evaluate(() => window.m14u.panels.openQueue());
  assert.equal(await page.getByRole('tab', { name: /Up Next/ }).getAttribute('aria-selected'), 'true');
  await page.evaluate(() => window.m14u.panels.openLyrics());
  assert.equal(await page.getByRole('tab', { name: /Synced Lyrics/ }).getAttribute('aria-selected'), 'true');
  assert.equal(await page.getByRole('tab', { name: /Up Next/ }).getAttribute('aria-selected'), 'false');
});
