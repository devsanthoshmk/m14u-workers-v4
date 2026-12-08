import assert from 'node:assert/strict';
import test from 'node:test';
import { UpstreamError } from '../core/client.mjs';
import { createRouter, WORKER_CAPABILITIES } from '../core/routes.mjs';

for (const originProfile of ['vercel', 'cloudflare']) {
  test(`${originProfile}: invalid input, missing songs, empty search, and upstream failures stay distinct`, async () => {
    let upstreamCalls = 0;
    const router = createRouter({
      originProfile,
      capabilities: originProfile === 'cloudflare' ? WORKER_CAPABILITIES : null,
      client: {
        async call(operation, params) {
          upstreamCalls++;
          if (operation === 'song.getDetails') return { data: { songs: [] } };
          assert.equal(operation, 'search.getResults');
          if (params.q === 'empty') return { data: { results: [] } };
          if (params.q === 'malformed') return { data: { results: [{}] } };
          throw new UpstreamError('TIMEOUT', 'JioSaavn upstream timed out');
        },
      },
    });

    const handle = (url) => router.handle({ method: 'GET', url });
    assert.equal((await handle('/api/search/songs?query=')).status, 400);
    assert.equal(upstreamCalls, 0);
    assert.equal((await handle('/api/songs/missing')).status, 404);
    const empty = await handle('/api/search/songs?query=empty&format=normalized');
    assert.equal(empty.status, 200);
    assert.deepEqual(JSON.parse(empty.body).data.results, []);
    assert.equal((await handle('/api/search/songs?query=malformed')).status, 502);
    assert.equal((await handle('/api/search/songs?query=timeout')).status, 504);
  });
}
