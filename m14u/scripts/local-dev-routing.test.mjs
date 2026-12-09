import assert from 'node:assert/strict';
import { once } from 'node:events';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import {
  GOLDEN_SONG_RAW,
  createGoldenCatalogFetch,
  createLiveCdnResponder,
  makeLiveBrowseModules,
  makeLiveChannelDetails,
  makeLiveCharts,
  makeLiveLaunchData,
} from '../jiosaavn/test/fixtures/live-scrubbed.mjs';

test('Vite serves distinct local JioSaavn profiles and preserves client failover order', async (t) => {
  globalThis.localStorage = { getItem: () => null };
  globalThis.Audio = EventTarget;
  t.after(() => {
    delete globalThis.localStorage;
    delete globalThis.Audio;
  });
  const server = await createServer({
    configFile: fileURLToPath(new URL('../web/vite.dev.config.ts', import.meta.url)),
    optimizeDeps: { noDiscovery: true },
    server: { host: '127.0.0.1', watch: null, ws: false },
    define: Object.fromEntries([
      'VITE_API_URL',
      'VITE_JIOSAAVN_API_URL',
      'VITE_JIOSAAVN_WORKER_URL',
      'VITE_JIOSAAVN_FALLBACK_URL',
    ].map(key => [`import.meta.env.${key}`, JSON.stringify('https://hosted.example.test')])),
  });
  t.after(() => server.close());
  const listening = once(server.httpServer, 'listening');
  server.httpServer.listen(0, '127.0.0.1');
  await listening;
  const origin = `http://127.0.0.1:${server.httpServer.address().port}`;
  const primary = '/__local/vercel/api';
  const worker = '/api/jiosaavn';
  const relay = '/__local/render/api';
  const request = (path, init) => fetch(`${origin}${path}`, init);
  const fetchLoopback = globalThis.fetch;
  const catalogFixture = createGoldenCatalogFetch();
  const mediaFixture = createLiveCdnResponder();
  const clientCalls = [];
  let wrongPrimaryCommit = false;

  t.mock.method(globalThis, 'fetch', async (input, init) => {
    if (typeof input === 'string' && input.startsWith('/')) {
      clientCalls.push(input);
      const response = await fetchLoopback(new URL(input, origin), init);
      if (wrongPrimaryCommit && input === `${primary}/version`) {
        const version = await response.json();
        version.data.commit = 'wrong-commit';
        return Response.json(version);
      }
      return response;
    }
    const url = new URL(input);
    if (url.origin === origin) return fetchLoopback(url, init);
    if (url.hostname === 'aac.saavncdn.com') return mediaFixture(url, init);
    assert.equal(url.origin, 'https://www.jiosaavn.com');
    assert.equal(url.pathname, '/api.php');
    const language = 'tamil';
    switch (url.searchParams.get('__call')) {
      case 'content.getCharts': return Response.json(makeLiveCharts({ language }));
      case 'webapi.getLaunchData': return Response.json(makeLiveLaunchData({ language }));
      case 'content.getBrowseModules': return Response.json(makeLiveBrowseModules({ language }));
      case 'channel.getDetails':
        return Response.json(makeLiveChannelDetails({ channelId: url.searchParams.get('channel_id'), language }));
      default: return catalogFixture(url, init);
    }
  });

  for (const base of [primary, worker]) {
    const version = (await (await request(`${base}/version`)).json()).data;
    assert.equal(version.contractVersion, 1);
    assert.equal(version.mode, 'redirect');
    for (const capability of ['trending', 'browse', 'suggestions', 'podcasts']) {
      assert.ok(version.capabilities.includes(capability));
    }
  }
  const relayVersion = (await (await request(`${relay}/version`)).json()).data;
  assert.equal(relayVersion.mode, 'relay');
  assert.deepEqual(relayVersion.capabilities, ['audio', 'version']);
  assert.equal((await request(`${relay}/browse`)).status, 404);
  assert.equal((await request('/api/not-an-api-route')).status, 404);

  const saavn = await server.ssrLoadModule('/src/services/jiosaavn/jiosaavn.ts');
  const { appMusicOrigins, createAppPlaybackPort } = await server.ssrLoadModule('/src/services/music/appAdapters.ts');
  const origins = appMusicOrigins();
  assert.equal(origins.youtube('search', {}), '/api/search');
  assert.equal(origins.jiosaavnPrimary('version', {}), `${primary}/version`);
  assert.equal(origins.jiosaavnWorker('version', {}), `${worker}/version`);
  assert.equal(saavn.hasReleaseApprovalForHomeDiscovery(), true);
  const browseOptions = { requireRolloutGate: true, languages: ['tamil'] };
  const browse = await saavn.getJioSaavnBrowse(browseOptions);
  assert.ok(browse.charts.length && browse.moods.length && browse.genres.length);
  assert.deepEqual(clientCalls.splice(0), [`${primary}/version`, `${primary}/browse?languages=tamil`]);

  wrongPrimaryCommit = true;
  saavn.resetJioSaavnVersionCacheForTest();
  assert.ok(await saavn.getJioSaavnBrowse(browseOptions));
  assert.deepEqual(clientCalls, [`${primary}/version`, `${worker}/version`, `${worker}/browse?languages=tamil`]);

  const track = `jiosaavn:${GOLDEN_SONG_RAW.id}`;
  const urls = [
    saavn.jioSaavnAudioUrl(track),
    saavn.jioSaavnWorkerAudioUrl(track),
    saavn.jioSaavnFallbackAudioUrl(track),
  ];
  assert.deepEqual(urls, [primary, worker, relay].map(base => `${base}/audio/${GOLDEN_SONG_RAW.id}`));
  const result = await createAppPlaybackPort().resolve(
    { provider: 'jiosaavn', id: GOLDEN_SONG_RAW.id }, new AbortController().signal,
  );
  assert.equal(result.ok, true);
  assert.deepEqual(result.data.sources.map(source => source.url), urls);

  for (const url of urls.slice(0, 2)) {
    const redirect = await request(url, { method: 'HEAD', redirect: 'manual' });
    assert.equal(redirect.status, 302);
    assert.equal(new URL(redirect.headers.get('location')).hostname, 'aac.saavncdn.com');
  }
  const range = await request(urls[2], { headers: { Range: 'bytes=1-2', 'If-Range': '"live-scrubbed-etag"' } });
  assert.equal(range.status, 206);
  assert.equal(range.headers.get('content-range'), 'bytes 1-2/4096');
  assert.deepEqual([...new Uint8Array(await range.arrayBuffer())], [1, 2]);
  const head = await request(urls[2], { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), '4096');
  assert.equal(await head.text(), '');
});
