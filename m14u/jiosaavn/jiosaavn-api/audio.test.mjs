import assert from 'node:assert/strict';
import test from 'node:test';
import handler, { decryptMediaUrl } from './api/audio/[id].js';

async function request(method, query = {}, url = undefined) {
  const headers = {};
  const output = { headers };
  const res = {
    setHeader(name, value) { headers[name.toLowerCase()] = value; },
    status(code) { output.code = code; return this; },
    json(body) { output.body = body; return this; },
    end() { return this; },
  };
  await handler({ method, query, url }, res);
  return output;
}

test('decrypts JioSaavn media URL and redirects to highest allowed bitrate CDN URL', async t => {
  const sampleEncrypted = 'ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyTWrUwuHXjMMcXND7DnB3C5v5B08HlbdfsVtiIilAEQnqtQKUDxHFlhw7tS9a8Gtq';
  assert.equal(
    decryptMediaUrl(sampleEncrypted),
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_96.mp4',
  );

  t.mock.method(globalThis, 'fetch', async (url, init) => {
    const parsed = new URL(url);
    assert.equal(parsed.searchParams.get('pids'), 'A6Sj39O_');
    assert.equal(init.redirect, 'error');
    return Response.json({
      songs: [{
        id: 'A6Sj39O_',
        more_info: {
          '320kbps': true,
          encrypted_media_url: sampleEncrypted,
        },
      }],
    });
  });

  const res = await request('GET', { id: 'A6Sj39O_' });
  assert.equal(res.code, 302);
  assert.equal(res.headers['access-control-allow-origin'], '*');
  assert.equal(
    res.headers.location,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4',
  );

  const headRes = await request('HEAD', {}, '/api/audio/A6Sj39O_');
  assert.equal(headRes.code, 302);
  assert.equal(
    headRes.headers.location,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4',
  );
});

test('rejects invalid IDs, conflicting IDs, malformed Base64/padding, disallowed CDN hosts, and timeouts', async t => {
  assert.equal(decryptMediaUrl('not!base64!'), null);
  assert.equal(decryptMediaUrl('AAAA'), null);
  assert.equal(decryptMediaUrl('A'.repeat(2052)), null);

  const fetchMock = t.mock.method(globalThis, 'fetch', async () => Response.json({ songs: [] }));

  const postRes = await request('POST', { id: 'abc123' });
  assert.equal(postRes.code, 405);
  assert.equal(postRes.headers.allow, 'GET, HEAD, OPTIONS');
  assert.equal((await request('GET', { id: '../secret' })).code, 400);
  assert.equal((await request('GET', { id: 'other' }, '/api/audio/abc123')).code, 400);
  assert.equal(fetchMock.mock.callCount(), 0);

  assert.equal((await request('GET', { id: 'missing1' })).code, 404);

  t.mock.method(globalThis, 'fetch', async () => Response.json({
    songs: [{ id: 'badpad', more_info: { encrypted_media_url: 'AAAAAAAAAAAA' } }],
  }));
  assert.equal((await request('GET', { id: 'badpad' })).code, 502);

  // Real DES-ECB ciphertext for "https://evil.example.com/audio_96.mp4" (disallowed CDN host)
  const evilEncrypted = 'ID2ieOjCrweBDYef8HfYDR+VfhSPp28iGllGvzQ+nF+QPNKUa/7R1A==';
  assert.equal(decryptMediaUrl(evilEncrypted), 'https://evil.example.com/audio_96.mp4');
  t.mock.method(globalThis, 'fetch', async () => Response.json({
    songs: [{ id: 'evil1', more_info: { '320kbps': true, encrypted_media_url: evilEncrypted } }],
  }));
  assert.equal((await request('GET', { id: 'evil1' })).code, 502);

  // Streaming chunked upstream body exceeding 512 KiB is cancelled early and rejected with 502
  let streamCancelled = false;
  t.mock.method(globalThis, 'fetch', async () => new Response(new ReadableStream({
    pull(controller) {
      controller.enqueue(new Uint8Array(256 * 1024));
    },
    cancel() {
      streamCancelled = true;
    },
  })));
  assert.equal((await request('GET', { id: 'huge1' })).code, 502);
  assert.equal(streamCancelled, true);

  t.mock.method(globalThis, 'fetch', async () => new Response('down', { status: 503 }));
  assert.equal((await request('GET', { id: 'abc123' })).code, 502);

  t.mock.method(globalThis, 'fetch', async () => {
    const err = new Error('timed out');
    err.name = 'TimeoutError';
    throw err;
  });
  assert.equal((await request('GET', { id: 'abc123' })).code, 504);
});
