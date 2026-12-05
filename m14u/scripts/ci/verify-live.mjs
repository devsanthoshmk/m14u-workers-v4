import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';

const RETIRED_WORKER_ROUTES = ['saavn-recommendations'];

async function retry(fn, { attempts = 4, delayMs = 3000 } = {}) {
  let lastError;
  for (let i = 0; i < attempts; i++) {
    try {
      return await fn();
    } catch (error) {
      lastError = error;
      if (i < attempts - 1) await new Promise(resolve => setTimeout(resolve, delayMs));
    }
  }
  throw lastError;
}

async function fetchJson(fetchImpl, url, init) {
  const res = await fetchImpl(url, init);
  if (!res.ok) throw new Error(`${url} returned HTTP ${res.status}`);
  return res.json();
}

export async function verifyCloudflareLive({
  pagesOrigin = 'https://m14u.pages.dev',
  workerOrigin = 'https://m14u-api.sanpro.workers.dev',
  expectedManifestVersion,
  fetchImpl = fetch,
  retryOptions,
} = {}) {
  const bust = Date.now();
  const html = await retry(async () => {
    const res = await fetchImpl(`${pagesOrigin}/?_ci=${bust}`);
    if (!res.ok) throw new Error(`Pages root returned HTTP ${res.status}`);
    return res.text();
  }, retryOptions);

  const scriptMatch = html.match(/src="(\/assets\/[^"]+\.js)"/);
  assert.ok(scriptMatch, 'Pages HTML missing main /assets/*.js script tag');
  const bundleUrl = `${pagesOrigin}${scriptMatch[1]}`;
  const bundleRes = await fetchImpl(bundleUrl);
  if (!bundleRes.ok) throw new Error(`Pages bundle ${bundleUrl} returned HTTP ${bundleRes.status}`);
  const bundleText = await bundleRes.text();

  assert.ok(bundleText.includes(workerOrigin), `Pages bundle does not target ${workerOrigin}`);
  for (const retired of RETIRED_WORKER_ROUTES) {
    assert.ok(!bundleText.includes(retired), `Pages bundle still references retired Worker route "${retired}"`);
  }

  const pagesManifest = await retry(
    () => fetchJson(fetchImpl, `${pagesOrigin}/resolvers/v2/manifest.json?_ci=${bust}`),
    retryOptions,
  );
  const workerManifest = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/resolvers/v2/manifest.json?_ci=${bust}`),
    retryOptions,
  );
  if (expectedManifestVersion !== undefined) {
    assert.equal(pagesManifest.version, expectedManifestVersion, 'Pages resolver manifest version mismatch');
    assert.equal(workerManifest.version, expectedManifestVersion, 'Worker resolver manifest version mismatch');
  }

  const openSearch = await retry(() => fetchJson(fetchImpl, `${workerOrigin}/api/search?q=lofi`), retryOptions);
  assert.ok(Array.isArray(openSearch) && openSearch.length > 0, 'Worker Open Audio search returned no tracks');

  const discovery = await retry(() => fetchJson(fetchImpl, `${workerOrigin}/api/search-discovery`), retryOptions);
  assert.equal(discovery.openCatalog, true, 'Worker search-discovery openCatalog should be true');
  assert.ok(Array.isArray(discovery.tracks) && discovery.tracks.length > 0, 'Worker search-discovery returned no tracks');

  const openRecs = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/open-recommendations?id=audius:ng9rl`),
    retryOptions,
  );
  // A playable seed can have no eligible matches in the live provider catalogs.
  assert.ok(Array.isArray(openRecs), 'Worker open-recommendations must return a track array');
  assert.ok(openRecs.every(track => typeof track?.id === 'string' && track.id.length > 0),
    'Worker open-recommendations returned a track without an ID');

  const openStream = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/stream?id=audius:ng9rl`),
    retryOptions,
  );
  assert.ok(Array.isArray(openStream?.adaptiveFormats) && openStream.adaptiveFormats.length > 0, 'Worker stream missing formats');

  const ytSearch = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/search?q=Believer+Imagine+Dragons&catalog=youtube&f=song`),
    retryOptions,
  );
  assert.ok(Array.isArray(ytSearch) && ytSearch.length > 0, 'Worker YouTube search returned no tracks');

  const upNext = await retry(
    () => fetchJson(fetchImpl, `${workerOrigin}/api/up-next?id=${encodeURIComponent(ytSearch[0].id)}`),
    retryOptions,
  );
  assert.ok(Array.isArray(upNext) && upNext.length > 0, 'Worker up-next returned no tracks');

  const retiredRes = await fetchImpl(`${workerOrigin}/api/saavn-recommendations?id=seed&title=Song&artist=Artist`);
  assert.equal(retiredRes.status, 404, 'Retired /api/saavn-recommendations should return 404');

  return {
    bundlePath: scriptMatch[1],
    manifestVersion: pagesManifest.version,
    openRecsCount: openRecs.length,
    upNextCount: upNext.length,
  };
}

export async function verifyJioSaavnLive({
  origin,
  mode,
  runId = String(Date.now()),
  fetchImpl = fetch,
  retryOptions,
} = {}) {
  if (mode === 'render') {
    const health = await retry(
      () => fetchJson(fetchImpl, `${origin}/healthz`),
      retryOptions,
    );
    assert.equal(health.ok, true, 'Render /healthz did not return ok: true');
  }

  const searchPayload = await retry(
    () => fetchJson(fetchImpl, `${origin}/api/search/songs?query=hello&limit=1&verify=${encodeURIComponent(runId)}`),
    retryOptions,
  );
  assert.equal(searchPayload.success, true, 'JioSaavn search success !== true');
  assert.ok(Array.isArray(searchPayload.data?.results) && searchPayload.data.results.length === 1, 'JioSaavn search expected 1 result');
  const songId = searchPayload.data.results[0].id;
  assert.match(songId, /^[A-Za-z0-9_-]{1,64}$/, 'Invalid JioSaavn song ID');

  if (mode === 'vercel') {
    const redirectRes = await retry(async () => {
      const res = await fetchImpl(`${origin}/api/audio/${songId}`, { redirect: 'manual' });
      if (res.status !== 302) throw new Error(`Vercel /api/audio/${songId} returned ${res.status}`);
      return res;
    }, retryOptions);
    const cdnUrl = redirectRes.headers.get('location') || '';
    assert.match(cdnUrl, /^https:\/\/aac\.saavncdn\.com\//, 'Vercel audio Location must point to aac.saavncdn.com');

    const rangeRes = await retry(async () => {
      const res = await fetchImpl(cdnUrl, { headers: { Range: 'bytes=0-1023' } });
      if (res.status !== 206) throw new Error(`CDN audio range returned ${res.status}`);
      return res;
    }, retryOptions);
    assert.match(rangeRes.headers.get('content-range') || '', /^bytes 0-1023\//);
    assert.match(rangeRes.headers.get('content-type') || '', /^audio\//);
    await rangeRes.body?.cancel();
  } else if (mode === 'render') {
    const preflight = await fetchImpl(`${origin}/api/audio/${songId}`, { method: 'OPTIONS' });
    assert.equal(preflight.status, 204, 'Render OPTIONS preflight should return 204');
    assert.equal(preflight.headers.get('access-control-allow-origin'), '*', 'Render CORS header missing');

    const rangeRes = await retry(async () => {
      const res = await fetchImpl(`${origin}/api/audio/${songId}`, { headers: { Range: 'bytes=0-1023' } });
      if (res.status !== 206) throw new Error(`Render /api/audio/${songId} returned ${res.status}`);
      return res;
    }, retryOptions);
    assert.match(rangeRes.headers.get('content-range') || '', /^bytes 0-1023\//);
    assert.match(rangeRes.headers.get('content-type') || '', /^audio\//);
    await rangeRes.body?.cancel();
  }

  return { songId };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const target = process.argv[2];
  if (target === 'cloudflare') {
    const result = await verifyCloudflareLive();
    console.log('Cloudflare live verification passed:', JSON.stringify(result));
  } else if (target === 'vercel') {
    const result = await verifyJioSaavnLive({ origin: 'https://m14u-jiosaavn.vercel.app', mode: 'vercel' });
    console.log('Vercel live verification passed:', JSON.stringify(result));
  } else if (target === 'render') {
    const result = await verifyJioSaavnLive({ origin: 'https://m14u-jiosaavn.onrender.com', mode: 'render' });
    console.log('Render live verification passed:', JSON.stringify(result));
  } else {
    console.error('Usage: node scripts/ci/verify-live.mjs <cloudflare|vercel|render>');
    process.exit(1);
  }
}
