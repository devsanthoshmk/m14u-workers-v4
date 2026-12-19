import assert from 'node:assert/strict';
import test from 'node:test';
import {
  buildLanguageCookie,
  createSaavnClient,
  parseLanguageCsv,
  UpstreamError,
} from '../core/client.mjs';
import {
  buildDownloadLinks,
  decryptMediaUrl,
  deriveDesSubkeys,
  desEcbDecryptBytes,
  selectAudioCandidates,
  validateAllowedCdnUrl,
} from '../core/des.mjs';
import {
  decodeEntities,
  decodeLegacyEntities,
  isValidBrowseChartsPayload,
  isValidBrowseModulePayload,
  isValidTrendingPayload,
  normalizeLegacyVercelSearchSongs,
  normalizeSearchAlbums,
  normalizeSearchArtists,
  normalizeSearchPlaylists,
  normalizeSearchSongs,
  normalizeTrendingResponse,
} from '../core/normalize.mjs';
import { createRouter, parseShareLinkToken, WORKER_CAPABILITIES } from '../core/routes.mjs';
import {
  HTML_JSON_HEADERS,
  SAMPLE_DECRYPTED_96,
  SAMPLE_ENCRYPTED,
  htmlJsonResponse,
  jsonResponse,
  makeLiveBrowseModules,
  makeLiveChannelDetails,
  makeLiveCharts,
  makeLiveLaunchData,
} from './fixtures/live-scrubbed.mjs';

const SAMPLE_DECRYPTED = SAMPLE_DECRYPTED_96;

test('decrypts standard FIPS DES block vector and multi-block Saavn vector', () => {
  const key = Buffer.from('133457799BBCDFF1', 'hex');
  const ciphertext = Buffer.from('85E813540F0AB405', 'hex');
  const expectedPlaintext = Buffer.from('0123456789ABCDEF', 'hex');
  const subkeys = deriveDesSubkeys(key);
  assert.deepEqual(Buffer.from(desEcbDecryptBytes(ciphertext, subkeys)), expectedPlaintext);

  assert.equal(decryptMediaUrl(SAMPLE_ENCRYPTED), SAMPLE_DECRYPTED);
});

test('rejects invalid Base64, non-canonical Base64, bad PKCS#7 padding, and invalid UTF-8', () => {
  assert.equal(decryptMediaUrl('not!base64!'), null);
  assert.equal(decryptMediaUrl('AAAA'), null);
  assert.equal(decryptMediaUrl('A'.repeat(2052)), null);
  // 8-byte block with non-canonical unused trailing base64 bits (same decoded bytes as AAAAAAAAAAA= ends in 0x00)
  assert.equal(decryptMediaUrl('AAAAAAAAAAB='), null);
  // Valid canonical Base64 but bad PKCS#7 padding (pad byte = 9)
  assert.equal(decryptMediaUrl('cadoWb8AVYs='), null);
  // Real DES-ECB ciphertext with valid PKCS#7 padding for invalid UTF-8 bytes [0xff, 0xfe]
  assert.equal(decryptMediaUrl('Qg8RB/F6AZg='), null);
  for (const bad of ['', '   ', 'Zg==', 'AAAAAAAAAAAA', 'ID2ieOjCrwf=']) {
    assert.equal(decryptMediaUrl(bad), null);
  }
});

test('strictly validates CDN URLs against host, port, userinfo, fragment, control, and backslash smuggling', () => {
  assert.ok(validateAllowedCdnUrl(SAMPLE_DECRYPTED));
  assert.ok(validateAllowedCdnUrl('https://aac.saavncdn.com/path/track.mp4?Expires=1&Signature=abc'));

  const rejected = [
    'http://aac.saavncdn.com/track_96.mp4',
    'https://aac.saavncdn.com.evil.com/track_96.mp4',
    'https://aac.saavncdn.com:443/track_96.mp4',
    'https://user@aac.saavncdn.com/track_96.mp4',
    'https://user:pass@aac.saavncdn.com/track_96.mp4',
    'https://aac.saavncdn.com/track_96.mp4#fragment',
    'https://aac.saavncdn.com/track_96.mp4\r\n',
    'https://aac.saavncdn.com\\@evil.com/track_96.mp4',
    'https://evil.com\\@aac.saavncdn.com/track_96.mp4',
  ];
  for (const url of rejected) {
    assert.equal(validateAllowedCdnUrl(url), null, `Expected rejection for ${url}`);
  }
});

const SAAVN_KEY = Buffer.from('38346591', 'utf8');

function desEcbEncryptString(plaintext) {
  const encryptSubkeys = [...deriveDesSubkeys(SAAVN_KEY)].reverse();
  const raw = Buffer.from(plaintext, 'utf8');
  const pad = 8 - (raw.length % 8);
  const padded = Buffer.concat([raw, Buffer.alloc(pad, pad)]);
  return Buffer.from(desEcbDecryptBytes(padded, encryptSubkeys)).toString('base64');
}

test('preserves 320 -> 160 -> 96 candidate order and never rewrites signed or non-_96 encrypted URLs', () => {
  const candidates = selectAudioCandidates({
    more_info: {
      '320kbps': 'true',
      '160kbps': 'true',
      encrypted_media_url: SAMPLE_ENCRYPTED,
    },
  });
  assert.deepEqual(
    candidates.map((c) => c.quality),
    ['320kbps', '160kbps', '96kbps'],
  );
  assert.equal(
    candidates[0].url,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4',
  );

  // Live song.getDetails omits 160kbps on 320kbps tracks while _160.mp4 exists on CDN
  const inferred160 = selectAudioCandidates({
    more_info: {
      '320kbps': 'true',
      encrypted_media_url: SAMPLE_ENCRYPTED,
    },
  });
  assert.deepEqual(
    inferred160.map((c) => c.quality),
    ['320kbps', '160kbps', '96kbps'],
  );
  assert.equal(
    inferred160[1].url,
    'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_160.mp4',
  );
  assert.deepEqual(
    selectAudioCandidates({ more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } }).map((c) => c.quality),
    ['96kbps'],
  );

  // Build download links for unsigned _96.mp4
  const links = buildDownloadLinks(SAMPLE_ENCRYPTED);
  assert.equal(links.length, 5);
  assert.equal(links[4].quality, '320kbps');

  // Encrypted signed query-bearing URL and encrypted non-_96 URL must NOT be rewritten
  const encryptedSigned = desEcbEncryptString('https://aac.saavncdn.com/492/track_96.mp4?Expires=1&Signature=abc');
  const encryptedNon96 = desEcbEncryptString('https://aac.saavncdn.com/492/track_160.mp4');
  assert.deepEqual(
    selectAudioCandidates({
      more_info: { '320kbps': 'true', '160kbps': 'true', encrypted_media_url: encryptedSigned },
    }),
    [{ quality: '96kbps', url: 'https://aac.saavncdn.com/492/track_96.mp4?Expires=1&Signature=abc' }],
  );
  assert.deepEqual(buildDownloadLinks(encryptedSigned), [
    { quality: '96kbps', url: 'https://aac.saavncdn.com/492/track_96.mp4?Expires=1&Signature=abc' },
  ]);
  assert.deepEqual(
    selectAudioCandidates({
      more_info: { '320kbps': 'true', encrypted_media_url: encryptedNon96 },
    }),
    [{ quality: '160kbps', url: 'https://aac.saavncdn.com/492/track_160.mp4' }],
  );
  assert.deepEqual(buildDownloadLinks(encryptedNon96), [
    { quality: '160kbps', url: 'https://aac.saavncdn.com/492/track_160.mp4' },
  ]);

  // Signed query-bearing or non-_96 URLs passed via downloadUrl are preserved without rewriting
  const signedCandidates = selectAudioCandidates({
    downloadUrl: [
      { quality: '96kbps', url: 'https://aac.saavncdn.com/492/track_96.mp4?sig=abc' },
      { quality: '320kbps', url: 'https://evil.example.com/track_320.mp4' },
    ],
  });
  assert.deepEqual(signedCandidates, [
    { quality: '96kbps', url: 'https://aac.saavncdn.com/492/track_96.mp4?sig=abc' },
  ]);
});

test('decodes HTML entities once for normalized/legacy-Vercel and leaves legacy-Render undecoded', () => {
  assert.equal(
    decodeEntities('A &amp;amp; B &lt;3 &quot;hi&quot; &#039;x&#39; &#39;y&#39;'),
    'A &amp; B <3 "hi" \'x\' \'y\'',
  );
  assert.equal(
    decodeLegacyEntities('A &amp;amp; B &quot;hi&quot; &#039;x&#039; &lt;3'),
    'A &amp; B "hi" \'x\' &lt;3',
  );

  const rawPayload = {
    total: '42',
    start: '0',
    results: [
      {
        id: 's1',
        title: 'Rock &amp;amp; Roll &#039;26&#39;',
        type: 'song',
        perma_url: 'https://www.jiosaavn.com/song/rock/s1?a=1&amp;b=2',
        image: 'http://c.saavncdn.com/1/art_150x150.jpg',
        language: 'english',
        more_info: {
          album: 'Hits &amp; More',
          duration: '185',
          encrypted_media_url: SAMPLE_ENCRYPTED,
          artistMap: {
            primary_artists: [{ id: 'a1', name: 'Tom &amp; Jerry', role: 'singer', image: '', perma_url: '' }],
            featured_artists: [],
            artists: [],
          },
        },
      },
    ],
  };

  const normalized = normalizeSearchSongs(rawPayload, 10, { decode: true });
  assert.equal(normalized.total, 42);
  assert.equal(normalized.results[0].name, "Rock &amp; Roll '26'");
  assert.equal(normalized.results[0].album.name, 'Hits & More');
  assert.equal(normalized.results[0].artists.primary[0].name, 'Tom & Jerry');
  assert.equal(normalized.results[0].url, 'https://www.jiosaavn.com/song/rock/s1?a=1&amp;b=2');
  assert.equal(normalized.results[0].duration, 185);

  const legacyRender = normalizeSearchSongs(rawPayload, 10, { decode: false, preserveTotals: true });
  assert.equal(legacyRender.total, '42');
  assert.equal(legacyRender.start, '0');
  assert.equal(legacyRender.results[0].name, 'Rock &amp;amp; Roll &#039;26&#39;');
  assert.equal(legacyRender.results[0].duration, 185);
  assert.deepEqual(Object.keys(legacyRender.results[0].artists), ['primary', 'featured', 'all']);

  const legacyVercel = normalizeLegacyVercelSearchSongs(rawPayload, 10);
  assert.equal(legacyVercel.results[0].name, "Rock &amp; Roll '26&#39;");
  assert.equal(legacyVercel.results[0].duration, '185');
  assert.deepEqual(legacyVercel.results[0].image, [{ url: 'http://c.saavncdn.com/1/art_150x150.jpg' }]);
  assert.deepEqual(Object.keys(legacyVercel.results[0].artists), ['primary']);
  assert.deepEqual(legacyVercel.results[0].album, { name: 'Hits & More' });
});

test('validates language CSV, share links, and bounds strictly', () => {
  assert.deepEqual(parseLanguageCsv(new URLSearchParams('language=Hindi,%20tamil%20,hindi')), ['hindi', 'tamil']);
  assert.equal(buildLanguageCookie(['hindi', 'tamil']), 'L=hindi%2Ctamil');
  assert.equal(buildLanguageCookie([]), null);

  for (const bad of [
    'language=hindi&languages=tamil',
    'language=hindi&language=tamil',
    'language=',
    'language=   ',
    'language=hindi,',
    'language=klingon',
    'language=hindi;admin=1',
    'language=hindi\r\n',
    'language=hindi,tamil,english,punjabi',
  ]) {
    assert.throws(() => parseLanguageCsv(new URLSearchParams(bad)), { status: 400 }, `Should reject ${bad}`);
  }

  assert.equal(
    parseShareLinkToken('https://www.jiosaavn.com/featured/its-indie/AMoxtXyKHoU_', 'playlist'),
    'AMoxtXyKHoU_',
  );
  assert.equal(
    parseShareLinkToken('https://saavn.com/s/playlist/userhash/mix-name/Tok3n_1', 'playlist'),
    'Tok3n_1',
  );
  assert.equal(parseShareLinkToken('https://evil.com/featured/x/AMoxtXyKHoU_', 'playlist'), null);
  assert.equal(parseShareLinkToken('https://www.jiosaavn.com:443/song/x/abc123', 'song'), null);
  assert.equal(parseShareLinkToken('https://user@www.jiosaavn.com/song/x/abc123', 'song'), null);
});

test('handles trending multi-language fan-out, strict discovery schemas, and webradio android ctx', async () => {
  const calls = [];
  const router = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async (url, init) => {
      const parsed = new URL(url);
      calls.push({
        call: parsed.searchParams.get('__call'),
        ctx: parsed.searchParams.get('ctx'),
        lang: parsed.searchParams.get('entity_language'),
        cookie: init.headers.cookie || null,
      });
      const op = parsed.searchParams.get('__call');
      if (op === 'content.getTrending') {
        const lang = parsed.searchParams.get('entity_language');
        if (!lang) {
          return jsonResponse({ error: 'entity_language required' }, 400);
        }
        if (lang === 'malayalam') {
          return htmlJsonResponse('unexpected-non-array');
        }
        return htmlJsonResponse([
          { id: `${lang}-1`, title: `Song ${lang}`, type: 'song', perma_url: 'https://www.jiosaavn.com/s/1' },
          { id: 'shared-1', title: 'Shared Song', type: 'song', language: lang, perma_url: 'https://www.jiosaavn.com/s/shared' },
          { id: 'wrong-lang-1', title: 'Contradicting Song', type: 'song', language: lang === 'hindi' ? 'tamil' : 'hindi', perma_url: 'https://www.jiosaavn.com/s/wrong' },
          { id: `${lang}-pl-1`, title: `Trending ${lang} Mix`, type: 'playlist', perma_url: `https://www.jiosaavn.com/featured/${lang}/1` },
        ]);
      }
      if (op === 'webapi.getLaunchData') {
        return jsonResponse(
          makeLiveLaunchData({
            language: 'hindi',
            newTrending: [
              { id: 'anon-s1', title: 'Anon &amp; Song', type: 'song', language: 'hindi', perma_url: 'https://www.jiosaavn.com/s/anon1' },
              { id: 'anon-p1', title: 'Anon Playlist', type: 'playlist', language: 'hindi', perma_url: 'https://www.jiosaavn.com/featured/p/anon-p1' },
            ],
            topPlaylists: [
              { id: 'anon-tp1', title: 'Top Playlist', language: 'hindi', perma_url: 'https://www.jiosaavn.com/featured/tp/anon-tp1' },
            ],
            newAlbums: [
              { id: 'anon-a1', title: 'Anon Album', language: 'hindi', perma_url: 'https://www.jiosaavn.com/album/a/anon-a1' },
            ],
          }),
        );
      }
      if (op === 'webradio.createEntityStation') {
        return Response.json({ stationid: 'st-123' });
      }
      if (op === 'webradio.getSong') {
        return Response.json({
          stationid: 'st-123',
          0: { song: { id: 'seed-1', title: 'Seed Song', type: 'song', perma_url: '', image: '', language: 'hindi' } },
          1: { song: { id: 'rec-1', title: 'Rec &amp; One', type: 'song', perma_url: '', image: '', language: 'hindi' } },
          2: { song: { id: 'rec-1', title: 'Dup Rec', type: 'song', perma_url: '', image: '', language: 'hindi' } },
          3: { song: { id: 'rec-2', title: 'Rec Two', type: 'song', perma_url: '', image: '', language: 'hindi' } },
        });
      }
      return Response.json({});
    },
  });

  // Partial fan-out success reports requestedLanguages, succeeded languages, failedLanguages, partial, and excludes contradicting items
  const trendingRes = await router.handle({ method: 'GET', url: '/api/trending?languages=hindi,malayalam,tamil' });
  assert.equal(trendingRes.status, 200);
  const trendingBody = JSON.parse(trendingRes.body);
  assert.deepEqual(trendingBody.data.requestedLanguages, ['hindi', 'malayalam', 'tamil']);
  assert.deepEqual(trendingBody.data.languages, ['hindi', 'tamil']);
  assert.deepEqual(trendingBody.data.failedLanguages, ['malayalam']);
  assert.equal(trendingBody.data.partial, true);
  assert.deepEqual(
    trendingBody.data.songs.map((s) => s.id),
    ['hindi-1', 'shared-1', 'tamil-1'],
  );
  assert.equal(trendingBody.data.songs[0].language, '');
  assert.equal(trendingBody.data.songs[1].language, 'hindi');
  assert.ok(calls.some((c) => c.call === 'content.getTrending' && c.lang === 'hindi' && c.cookie === 'L=hindi'));
  assert.ok(calls.some((c) => c.call === 'content.getTrending' && c.lang === 'tamil' && c.cookie === 'L=tamil'));

  // Anonymous /api/trending uses no-cookie webapi.getLaunchData (never content.getTrending without entity_language)
  const preAnonCalls = calls.length;
  const anonTrendingRes = await router.handle({ method: 'GET', url: '/api/trending' });
  assert.equal(anonTrendingRes.status, 200);
  const anonBody = JSON.parse(anonTrendingRes.body);
  assert.equal(anonBody.meta.entitiesDecoded, true);
  assert.deepEqual(anonBody.data.requestedLanguages, []);
  assert.deepEqual(anonBody.data.languages, []);
  assert.deepEqual(anonBody.data.failedLanguages, []);
  assert.equal(anonBody.data.partial, false);
  assert.deepEqual(anonBody.data.songs.map((s) => s.id), ['anon-s1']);
  assert.equal(anonBody.data.songs[0].name, 'Anon & Song');
  assert.deepEqual(anonBody.data.playlists.map((p) => p.id), ['anon-p1', 'anon-tp1']);
  assert.deepEqual(anonBody.data.albums.map((a) => a.id), ['anon-a1']);
  const anonCalls = calls.slice(preAnonCalls);
  assert.equal(anonCalls.some((c) => c.call === 'content.getTrending'), false);
  assert.ok(anonCalls.some((c) => c.call === 'webapi.getLaunchData' && c.cookie === null));

  const anonSongsOnly = JSON.parse((await router.handle({ method: 'GET', url: '/api/trending?type=songs' })).body);
  assert.deepEqual(anonSongsOnly.data.songs.map((s) => s.id), ['anon-s1']);
  assert.deepEqual(anonSongsOnly.data.playlists, []);
  assert.deepEqual(anonSongsOnly.data.albums, []);

  // Malformed anonymous launchData => 502
  const brokenAnonRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async () => Response.json({ unexpected: [] }),
  });
  assert.equal((await brokenAnonRouter.handle({ method: 'GET', url: '/api/trending' })).status, 502);

  // All trending calls returning unexpected non-array shape => 502
  const brokenTrendingRes = await router.handle({ method: 'GET', url: '/api/trending?language=malayalam' });
  assert.equal(brokenTrendingRes.status, 502);

  // Single-language query returning ONLY contradicting tagged songs is rejected (502 solo, failedLanguages in multi)
  const mismatchRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async (url) => {
      const lang = new URL(url).searchParams.get('entity_language');
      if (!lang) {
        return Response.json({ error: 'entity_language required' }, { status: 400 });
      }
      if (lang === 'hindi') {
        return Response.json([
          { id: 'ta-only', title: 'Tamil Song', type: 'song', language: 'tamil', perma_url: '' },
        ]);
      }
      return Response.json([
        { id: 'ta-ok', title: 'Tamil Ok', type: 'song', language: 'tamil', perma_url: '' },
      ]);
    },
  });
  assert.equal((await mismatchRouter.handle({ method: 'GET', url: '/api/trending?language=hindi' })).status, 502);
  const partialMismatch = JSON.parse(
    (await mismatchRouter.handle({ method: 'GET', url: '/api/trending?languages=hindi,tamil' })).body,
  );
  assert.deepEqual(partialMismatch.data.requestedLanguages, ['hindi', 'tamil']);
  assert.deepEqual(partialMismatch.data.languages, ['tamil']);
  assert.deepEqual(partialMismatch.data.failedLanguages, ['hindi']);
  assert.equal(partialMismatch.data.partial, true);
  assert.deepEqual(partialMismatch.data.songs.map((s) => s.id), ['ta-ok']);

  // Malformed/non-object browse module => 502
  const malformedBrowseRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'content.getBrowseModules') return Response.json('not-an-object');
      if (op === 'content.getCharts') return Response.json([]);
      return Response.json({});
    },
  });
  assert.equal((await malformedBrowseRouter.handle({ method: 'GET', url: '/api/browse' })).status, 502);

  // Upstream 503 on any required /api/browse sub-call (charts, browse modules, or launch data) must fail with 502, never 200 empty category
  for (const failingOp of ['content.getCharts', 'content.getBrowseModules', 'webapi.getLaunchData']) {
    const partialFailBrowseRouter = createRouter({
      mode: 'redirect',
      originProfile: 'vercel',
      enableDiscovery: true,
      fetch: async (url) => {
        const u = new URL(url);
        const op = u.searchParams.get('__call');
        if (op === failingOp) {
          return new Response('unavailable', { status: 503 });
        }
        if (op === 'content.getCharts') {
          return htmlJsonResponse(makeLiveCharts({ language: 'hindi' }));
        }
        if (op === 'content.getBrowseModules') {
          return htmlJsonResponse(makeLiveBrowseModules({ language: 'hindi' }));
        }
        if (op === 'channel.getDetails') {
          return htmlJsonResponse(makeLiveChannelDetails({ channelId: u.searchParams.get('channel_id'), language: 'hindi' }));
        }
        return jsonResponse(makeLiveLaunchData({ language: 'hindi' }));
      },
    });
    assert.equal(
      (await partialFailBrowseRouter.handle({ method: 'GET', url: '/api/browse?language=hindi' })).status,
      502,
      `Expected 502 when ${failingOp} returns 503`,
    );
    if (failingOp === 'content.getCharts') {
      assert.equal(
        (await partialFailBrowseRouter.handle({ method: 'GET', url: '/api/browse?language=hindi&type=moods' })).status,
        200,
      );
    }
  }

  // Live api.php quirks: HTTP 200 text/html JSON body, object/empty-id radio fields, untagged promo:vx:data:76 + editorial_language, and channel.getDetails browse enrichment
  const liveQuirkRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async (url) => {
      const u = new URL(url);
      const op = u.searchParams.get('__call');
      if (op === 'content.getCharts') {
        return htmlJsonResponse(makeLiveCharts({ language: 'tamil' }));
      }
      if (op === 'webapi.getLaunchData') {
        return jsonResponse(makeLiveLaunchData({ language: 'tamil' }));
      }
      if (op === 'content.getBrowseModules') {
        return htmlJsonResponse(makeLiveBrowseModules({ language: 'tamil' }));
      }
      if (op === 'channel.getDetails') {
        const cid = u.searchParams.get('channel_id');
        return htmlJsonResponse(makeLiveChannelDetails({ channelId: cid, language: 'tamil' }));
      }
      return jsonResponse({});
    },
  });
  const liveQuirkRes = await liveQuirkRouter.handle({ method: 'GET', url: '/api/browse?language=tamil' });
  assert.equal(liveQuirkRes.status, 200);
  const liveQuirkBody = JSON.parse(liveQuirkRes.body);
  assert.deepEqual(
    liveQuirkBody.data.charts.map((c) => [c.id, c.language]),
    [
      ['tamil_chart_1', 'tamil'],
      ['global_chart_untagged', null],
    ],
  );
  assert.equal(liveQuirkBody.data.featuredPlaylists[0].id, 'tamil_fp_1');
  assert.equal(liveQuirkBody.data.moods[0].items[0].id, 'ch_tamil_ch_mood_pl1');
  assert.equal(liveQuirkBody.data.genres[0].items[0].id, 'ch_tamil_ch_genre_pl1');

  // Legacy compatibility: tagged promo:vx:data:76 items still enrich mood/genre modules when channel.getDetails is absent
  const legacyPromoRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async (url) => {
      const op = new URL(url).searchParams.get('__call');
      if (op === 'content.getCharts') return htmlJsonResponse(makeLiveCharts({ language: 'tamil' }));
      if (op === 'webapi.getLaunchData') {
        return jsonResponse(makeLiveLaunchData({ language: 'tamil', includeLegacyTaggedPromo: true }));
      }
      if (op === 'content.getBrowseModules') {
        return htmlJsonResponse(makeLiveBrowseModules({ language: 'tamil', includeLegacyTags: true }));
      }
      return jsonResponse({});
    },
  });
  const legacyPromoBody = JSON.parse((await legacyPromoRouter.handle({ method: 'GET', url: '/api/browse?language=tamil' })).body);
  assert.equal(legacyPromoBody.data.moods[0].items[0].id, 'pm_legacy_tamil');

  // HTTP 200 text/html with actual HTML challenge page still triggers CHALLENGE -> 502
  const html200Client = createSaavnClient({
    fetch: async () =>
      new Response('<html><body>Verify you are human</body></html>', {
        status: 200,
        headers: HTML_JSON_HEADERS,
      }),
  });
  await assert.rejects(
    () => html200Client.call('content.getTrending', { entity_language: 'hindi' }),
    (err) => err instanceof UpstreamError && err.code === 'CHALLENGE',
  );

  const sugRes = await router.handle({
    method: 'GET',
    url: '/api/songs/seed-1/suggestions?limit=5&format=normalized',
  });
  assert.equal(sugRes.status, 200);
  const sugBody = JSON.parse(sugRes.body);
  assert.equal(sugBody.meta.entitiesDecoded, true);
  assert.deepEqual(
    sugBody.data.map((s) => s.id),
    ['rec-1', 'rec-2'],
  );
  assert.equal(sugBody.data[0].name, 'Rec & One');
  assert.ok(calls.filter((c) => c.call.startsWith('webradio.')).every((c) => c.ctx === 'android'));

  // normalizeTrendingResponse fallback to launchData
  const fallback = normalizeTrendingResponse({
    trendingPayloads: [{ language: 'hindi', payload: [] }],
    launchData: {
      new_trending: [{ id: 'lt1', title: 'Launch Song', type: 'song', perma_url: '' }],
      new_albums: [{ id: 'la1', title: 'Launch Album', perma_url: '' }],
    },
    languages: ['hindi'],
  });
  assert.equal(fallback.songs[0].id, 'lt1');
  assert.equal(fallback.songs[0].language, '');
  assert.equal(fallback.albums[0].id, 'la1');
  assert.equal(fallback.albums[0].language, null);
});

test('Cloudflare suggestions prefer radio and fall back to distinct songs credited to the seed artist', async () => {
  const methods = [];
  let radioMode = 'usable';
  const makeSong = (id, title, artist = 'Seed &amp; Artist', language = 'tamil') => ({
    id,
    title,
    type: 'song',
    language,
    more_info: { artistMap: { primary_artists: [{ name: artist }] } },
  });
  const seed = makeSong('seed', 'Seed Song');
  const router = createRouter({
    originProfile: 'cloudflare',
    mode: 'redirect',
    capabilities: WORKER_CAPABILITIES,
    fetch: async (input, init) => {
      const params = new URL(input).searchParams;
      const op = params.get('__call');
      methods.push(op);
      assert.match(init.headers.cookie, /tamil/);
      if (op === 'webradio.createEntityStation') {
        return jsonResponse(radioMode === 'failed' ? {} : { stationid: 'station' });
      }
      if (op === 'webradio.getSong') {
        return jsonResponse(radioMode === 'usable' ? {
          stationid: 'station',
          0: { song: seed },
          1: { song: makeSong('radio', 'Radio &amp; Song') },
        } : { stationid: 'station', error: { msg: 'No new song found for current radio.' } });
      }
      if (op === 'song.getDetails') return jsonResponse({ seed });
      if (op === 'search.getResults') {
        assert.equal(params.get('q'), 'Seed & Artist');
        const related = makeSong('related', 'Related &amp; Song');
        return jsonResponse({ results: radioMode === 'empty_search' ? [seed] : [
          seed,
          makeSong('seed-copy', 'Seed Song (From &quot;Film Title&quot;)'),
          makeSong('unrelated', 'Similar title', 'Other Artist'),
          makeSong('other-language', 'Different language', 'Seed &amp; Artist', 'hindi'),
          related,
          related,
          makeSong('related-copy', 'Related - Song (From Film Title)'),
          makeSong('second', 'Second Related Song'),
        ] });
      }
      throw new Error(`Unexpected operation: ${op}`);
    },
  });

  const version = await router.handle({ method: 'GET', url: '/api/version' });
  assert.ok(JSON.parse(version.body).data.capabilities.includes('suggestions'));
  const suggest = () => router.handle({
    method: 'GET',
    url: '/api/songs/seed/suggestions?languages=tamil&limit=2&format=normalized',
  });

  const radio = await suggest();
  assert.equal(radio.status, 200);
  assert.deepEqual(JSON.parse(radio.body).meta, { entitiesDecoded: true, suggestionSource: 'radio' });
  assert.deepEqual(JSON.parse(radio.body).data.map(({ id }) => id), ['radio']);
  assert.deepEqual(methods.splice(0), ['webradio.createEntityStation', 'webradio.getSong']);

  for (const mode of ['empty', 'failed']) {
    radioMode = mode;
    const fallback = await suggest();
    assert.equal(fallback.status, 200);
    const payload = JSON.parse(fallback.body);
    assert.deepEqual(payload.meta, { suggestionSource: 'artist-search', entitiesDecoded: true });
    assert.deepEqual(payload.data.map(({ id, name }) => [id, name]), [
      ['related', 'Related & Song'],
      ['second', 'Second Related Song'],
    ]);
    assert.deepEqual(methods.splice(0), [
      'webradio.createEntityStation',
      ...(mode === 'empty' ? ['webradio.getSong'] : []),
      'song.getDetails',
      'search.getResults',
    ]);
  }

  radioMode = 'empty_search';
  const empty = await suggest();
  assert.equal(empty.status, 404);
  assert.equal(JSON.parse(empty.body).message, 'no suggestions found for the given song');
});

test('non-retryable 429, 503 text/html challenge, and stalled body read under 10ms deadline', async () => {
  let count = 0;
  const client = createSaavnClient({
    fetch: async () => {
      count++;
      return new Response('<html><body>Just a moment... cf-chl</body></html>', {
        status: 503,
        headers: { 'content-type': 'text/html' },
      });
    },
  });
  await assert.rejects(
    () => client.call('search.getResults', { q: 'test', p: 0, n: 10 }),
    (err) => err instanceof UpstreamError && err.code === 'CHALLENGE',
  );
  assert.equal(count, 1);

  count = 0;
  const plain503Client = createSaavnClient({
    fetch: async () => {
      count++;
      return new Response('<html>cf-chl</html>', { status: 503 });
    },
  });
  await assert.rejects(
    () => plain503Client.call('search.getResults', { q: 'test', p: 0, n: 10 }),
    (err) => err instanceof UpstreamError && err.code === 'CHALLENGE',
  );
  assert.equal(count, 1);

  count = 0;
  const rateClient = createSaavnClient({
    fetch: async () => {
      count++;
      return new Response('rate limit', { status: 429, headers: { 'retry-after': '30' } });
    },
  });
  await assert.rejects(
    () => rateClient.call('search.getResults', { q: 'test', p: 0, n: 10 }),
    (err) => err instanceof UpstreamError && err.code === 'RATE_LIMITED' && err.retryAfter === '30',
  );
  assert.equal(count, 1);

  // Stalled body stream cancels immediately at the 10ms budget deadline
  let stalledCancelled = false;
  const stalledClient = createSaavnClient({
    deadlineMs: 10,
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull() {
            return new Promise(() => {});
          },
          cancel() {
            stalledCancelled = true;
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });
  const startedAt = Date.now();
  await assert.rejects(
    () => stalledClient.call('search.getResults', { q: 'test', p: 0, n: 10 }),
    (err) => err instanceof UpstreamError && err.code === 'TIMEOUT',
  );
  assert.equal(stalledCancelled, true);
  assert.ok(Date.now() - startedAt < 250, 'stalled body read should abort near 10ms deadline');
});

test('enforces exact lookup ID priority, strict discovery schemas, legacy search parity, and non-blocking cancel()', async () => {
  // 1. Lookup exact ID match priority & reject untagged objects
  const lookupRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    fetch: async (url) => {
      const pid = new URL(url).searchParams.get('pids');
      if (pid === 'exact-key') {
        return Response.json({
          songs: [{ title: 'Untagged' }],
          'exact-key': { id: 'exact-key', title: 'Direct Match', type: 'song', perma_url: '', image: '' },
        });
      }
      return Response.json({
        songs: [{ title: 'Untagged Only' }],
        untagged: { title: 'Also Untagged' },
      });
    },
  });
  const exactRes = await lookupRouter.handle({ method: 'GET', url: '/api/songs/exact-key' });
  assert.equal(exactRes.status, 200);
  assert.equal(JSON.parse(exactRes.body).data[0].name, 'Direct Match');
  assert.equal((await lookupRouter.handle({ method: 'GET', url: '/api/songs/untagged' })).status, 502);

  // 1b. Absent-song upstream { modules: { ... } } envelope -> 404, while { unexpected: [] } / { songs: [{}] } / invalid modules -> 502
  const absentModulesPayload = {
    modules: {
      reco: { source: 'reco.getreco', position: 1, source_params: { pid: '00000000', language: 'hindi' } },
      currentlyTrending: { source: 'content.getTrending', position: 2 },
    },
  };
  const absentModulesRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    fetch: async () => Response.json(absentModulesPayload),
  });
  for (const absentUrl of ['/api/songs/00000000', '/api/audio/00000000', '/api/songs?ids=00000000']) {
    const absentRes = await absentModulesRouter.handle({ method: 'GET', url: absentUrl });
    assert.equal(absentRes.status, 404, `Expected 404 for { modules } absent-song response on ${absentUrl}`);
  }
  const absentRelayRouter = createRouter({
    mode: 'relay',
    originProfile: 'render',
    fetch: async () => Response.json(absentModulesPayload),
  });
  const absentRelayLookup = await absentRelayRouter.handle({ method: 'GET', url: '/api/audio/00000000' });
  assert.equal(absentRelayLookup.relayLookup?.kind, 'not_found');

  for (const malformedPayload of [
    { unexpected: [] },
    { songs: [{}] },
    { modules: [] },
    { modules: null },
    { modules: absentModulesPayload.modules, unexpected: [] },
  ]) {
    const malformedRouter = createRouter({
      mode: 'redirect',
      originProfile: 'vercel',
      fetch: async () => Response.json(malformedPayload),
    });
    for (const targetUrl of ['/api/songs/00000000', '/api/audio/00000000', '/api/songs?ids=00000000']) {
      const res = await malformedRouter.handle({ method: 'GET', url: targetUrl });
      assert.equal(res.status, 502, `Expected 502 for ${JSON.stringify(malformedPayload)} on ${targetUrl}`);
    }
  }

  // 2. Strict discovery validators & launchData rejection
  assert.equal(isValidBrowseModulePayload({ foo: 'bar' }), false);
  assert.equal(isValidBrowseModulePayload({}), false);
  assert.equal(isValidBrowseModulePayload({ new_trending: [{ id: {}, title: 'Bad' }] }), false);
  assert.equal(isValidBrowseModulePayload({ new_trending: [{ id: '   ', title: 'Whitespace' }] }), false);
  assert.equal(isValidBrowseModulePayload({ radio: [{}] }), false);
  assert.equal(isValidBrowseModulePayload({ top_playlists: [{}] }), false);
  assert.equal(isValidBrowseModulePayload({ top_playlists: [{ id: 'pl1', title: 'Playlist One' }], radio: { featured_stations: [] } }), true);
  assert.equal(isValidBrowseModulePayload({ top_playlists: [{ id: 'pl1', title: 'Playlist One' }], radio: [{ id: '', title: 'Skip' }] }), true);
  assert.equal(isValidBrowseModulePayload({ charts: [{ id: 'c1', title: 'Top 50' }] }), true);
  assert.equal(isValidBrowseChartsPayload({ foo: 'bar' }), false);
  assert.equal(isValidBrowseChartsPayload([{ id: 'c1' }]), false);
  assert.equal(isValidBrowseChartsPayload([{ id: '\t\n', title: 'Whitespace' }]), false);
  assert.equal(isValidTrendingPayload([{ id: {}, title: 'Bad' }]), false);
  assert.equal(isValidTrendingPayload([{ id: '   ', title: 'Whitespace' }]), false);

  const radioBrowseRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    enableDiscovery: true,
    fetch: async () => Response.json({ radio: [{}] }),
  });
  assert.equal((await radioBrowseRouter.handle({ method: 'GET', url: '/api/browse' })).status, 502);
  assert.throws(
    () => normalizeTrendingResponse({ launchData: { new_trending: 'bad' } }),
    /Malformed launchData/,
  );
  assert.throws(
    () => normalizeTrendingResponse({ launchData: { new_trending: [{ id: {}, title: 'Bad' }] } }),
    /Malformed launchData/,
  );

  // 3. Legacy search parity: sequential ODSkyler decode, numeric duration, strict type=song, and Render omitted artists
  assert.equal(decodeLegacyEntities('&amp;quot;hi&amp;quot; &amp;#039;x&amp;#039;'), '"hi" \'x\'');
  const vercelSearch = normalizeLegacyVercelSearchSongs(
    {
      results: [
        { id: 'no-type', title: 'Skip', more_info: { duration: 100 } },
        { id: 'alb-1', type: 'album', title: 'Skip Album', more_info: { duration: 100 } },
        {
          id: 's-num',
          type: 'song',
          name: 'Ignored Name',
          title: '&amp;quot;Live&amp;quot;',
          more_info: {
            duration: 185,
            artists: { primary: [{ id: 'bad', name: 'Ignored Fallback' }] },
          },
        },
      ],
    },
    10,
  );
  assert.equal(vercelSearch.results.length, 1);
  assert.equal(vercelSearch.results[0].name, '"Live"');
  assert.strictEqual(vercelSearch.results[0].duration, 185);
  assert.deepEqual(vercelSearch.results[0].artists.primary, []);

  // Missing title does not fall back to song.name; artistMap.primary_artists is used directly
  const vercelNoTitle = normalizeLegacyVercelSearchSongs(
    {
      results: [
        {
          id: 's-notitle',
          type: 'song',
          name: 'Should Not Appear',
          more_info: {
            artistMap: { primary_artists: [{ id: 'a1', name: 'A &amp; B', perma_url: '/artist/a/a1' }] },
          },
        },
      ],
    },
    10,
  );
  assert.equal(vercelNoTitle.results[0].name, '');
  assert.equal(vercelNoTitle.results[0].artists.primary[0].name, 'A & B');

  const renderSearch = normalizeSearchSongs(
    {
      total: 2,
      start: 0,
      results: [
        { id: 's1', type: 'song', title: 'Track', language: ' hindi ', more_info: { artistMap: { primary_artists: [] } } },
        { id: 'alb-2', type: 'album', title: 'Album Row', language: ' tamil ' },
      ],
    },
    10,
    { decode: false, preserveTotals: true },
  );
  assert.equal(renderSearch.results.length, 2);
  assert.equal(renderSearch.results[0].language, ' hindi ');
  assert.equal(renderSearch.results[1].id, 'alb-2');
  assert.equal(renderSearch.results[1].language, ' tamil ');
  assert.deepEqual(Object.keys(renderSearch.results[0].artists), ['primary']);

  // format=normalized (decode: true) trims language and filters non-song rows
  const normSearchFiltered = normalizeSearchSongs(
    {
      total: 2,
      start: 0,
      results: [
        { id: 's1', type: 'song', title: 'Track', language: ' hindi ' },
        { id: 'alb-2', type: 'album', title: 'Album Row', language: ' tamil ' },
      ],
    },
    10,
    { decode: true },
  );
  assert.equal(normSearchFiltered.results.length, 1);
  assert.equal(normSearchFiltered.results[0].language, 'hindi');

  // 4. Never-settling stream cancel() must not hang readBoundedText or probeAudioCandidates past deadline
  const hangingCancelClient = createSaavnClient({
    deadlineMs: 15,
    fetch: async () =>
      new Response(
        new ReadableStream({
          pull() {
            return new Promise(() => {});
          },
          cancel() {
            return new Promise(() => {});
          },
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      ),
  });
  const t0 = Date.now();
  await assert.rejects(
    () => hangingCancelClient.call('search.getResults', { q: 'test', p: 0, n: 10 }),
    (err) => err instanceof UpstreamError && err.code === 'TIMEOUT',
  );
  assert.ok(Date.now() - t0 < 250);

  const hangingProbeRouter = createRouter({
    mode: 'redirect',
    originProfile: 'vercel',
    deadlineMs: 200,
    probeTimeoutMs: 50,
    fetch: async () =>
      Response.json({
        songs: [{ id: 's1', more_info: { encrypted_media_url: SAMPLE_ENCRYPTED } }],
      }),
    fetchMedia: async () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(new Uint8Array([0]));
          },
          cancel() {
            return new Promise(() => {});
          },
        }),
        { status: 206, headers: { 'content-type': 'audio/mp4', 'content-range': 'bytes 0-0/100' } },
      ),
  });
  const p0 = Date.now();
  const probeRes = await hangingProbeRouter.handle({ method: 'GET', url: '/api/audio/s1' });
  assert.equal(probeRes.status, 302);
  assert.ok(Date.now() - p0 < 150);

  // 5. Upstream HTTP 200 { error } / { status: 'failure' | 'error' } throws UPSTREAM_ERROR unconditionally (even with id/songs/results)
  for (const errPayload of [
    { error: { code: 'API_ERR', msg: 'bad' } },
    { error: { code: 'API_ERR', msg: 'bad' }, id: 'song1' },
    { error: 'Something went wrong' },
    { status: 'failure' },
    { status: 'failure', id: 'song1' },
    { status: 'failure', results: [{ id: 'r1' }] },
    { status: 'error', songs: [{ id: 's1' }] },
    { status: 'error', songs: [] },
  ]) {
    const errClient = createSaavnClient({ fetch: async () => Response.json(errPayload) });
    await assert.rejects(
      () => errClient.call('song.getDetails', { pids: 's1' }),
      (err) => err instanceof UpstreamError && err.code === 'UPSTREAM_ERROR' && err.status === 502,
    );
  }
  const okClient = createSaavnClient({
    fetch: async () => Response.json({ status: 'success', error: {}, songs: [{ id: 's1', title: 'Ok' }] }),
  });
  const okRes = await okClient.call('song.getDetails', { pids: 's1' });
  assert.equal(okRes.data.songs[0].id, 's1');
});

test('upstream client does not follow or retry redirects', async () => {
  let attempts = 0;
  const client = createSaavnClient({
    fetch: async (url, init) => {
      attempts += 1;
      assert.equal(new URL(url).hostname, 'www.jiosaavn.com');
      assert.equal(init.redirect, 'manual');
      return new Response(null, {
        status: 302,
        headers: { location: 'https://outside.example/api.php' },
      });
    },
  });
  await assert.rejects(client.call('song.getDetails', { pids: 'lyrics1' }), (error) =>
    error instanceof UpstreamError && error.code === 'HTTP_ERROR' && error.status === 302,
  );
  assert.equal(attempts, 1);
});

test('lyrics honor the explicit ID and fall back to the song ID for blank lyrics_id', async () => {
  const calls = [];
  const router = createRouter({
    extendedCatalog: true,
    fetch: async (url) => {
      const params = new URL(url).searchParams;
      const operation = params.get('__call');
      if (operation === 'song.getDetails') {
        const id = params.get('pids');
        return Response.json({ songs: [{
          id,
          more_info: {
            has_lyrics: id === 'explicit' ? 'true' : 'false',
            lyrics_id: id === 'explicit' ? 'lyric-id' : '',
          },
        }] });
      }
      assert.equal(operation, 'lyrics.getLyrics');
      calls.push(params.get('lyrics_id'));
      if (params.get('lyrics_id') === 'no-lyrics') {
        return Response.json({ status: 'failure', error: { msg: 'Something went wrong please try again' } });
      }
      return Response.json({ lyrics: 'Fixture line<br />A &amp; B', lyrics_copyright: 'Fixture copyright' });
    },
  });
  for (const id of ['explicit', 'same-id']) {
    const response = await router.handle({ url: `/api/songs/${id}/lyrics` });
    assert.equal(response.status, 200);
    assert.deepEqual(JSON.parse(response.body).data, {
      id, lyrics: 'Fixture line\nA & B', copyright: 'Fixture copyright',
    });
  }
  assert.equal((await router.handle({ url: '/api/songs/no-lyrics/lyrics' })).status, 404);
  assert.deepEqual(calls, ['lyric-id', 'same-id', 'no-lyrics']);
});

test('featured radio accepts names and artist-station queries as IDs', async () => {
  const router = createRouter({
    extendedCatalog: true,
    fetch: async () => Response.json([
      { id: 'Fixture Station', title: 'Featured &amp; Friends' },
      { id: '', title: 'Fixture Artist', more_info: { query: 'Fixture Artist' } },
    ]),
  });
  const response = await router.handle({ url: '/api/radio/stations' });
  assert.equal(response.status, 200);
  assert.deepEqual(JSON.parse(response.body).data.map(({ id, name }) => [id, name]), [
    ['Fixture Station', 'Featured & Friends'],
    ['Fixture Artist', 'Fixture Artist'],
  ]);
});

test('podcast endpoints resolve show and episode tokens without exposing media fields', async () => {
  const show = { id: '1', title: 'Fixture Show', perma_url: 'https://www.jiosaavn.com/shows/fixture/1/show-token' };
  const episode = {
    id: 'episode1',
    title: 'Fixture Episode',
    perma_url: 'https://www.jiosaavn.com/shows/fixture-episode/,episode-token',
    more_info: { duration: '199', encrypted_media_url: 'never serialize upstream media fields' },
  };
  const router = createRouter({
    extendedCatalog: true,
    fetch: async (url) => {
      const params = new URL(url).searchParams;
      if (params.get('__call') === 'content.getBrowseModules') return Response.json({ top_shows: { shows: [show] } });
      if (params.get('type') === 'episode') {
        assert.equal(params.get('token'), ',episode-token');
        return Response.json({ episodes: [episode] });
      }
      if (params.get('token') === 'missing') {
        return Response.json({ status: 'failure', message: 'season not available' });
      }
      assert.equal(params.get('token'), 'show-token');
      assert.equal(params.get('season_number'), '2');
      assert.equal(params.get('n'), '3');
      return Response.json({
        show_details: show,
        seasons: [{ id: 'season-2', title: 'Second Season', more_info: { season_number: '2' } }],
        episodes: [episode],
      });
    },
  });
  const list = JSON.parse((await router.handle({ url: '/api/podcasts' })).body);
  assert.equal(list.data.results[0].token, 'show-token');
  const details = JSON.parse((await router.handle({ url: '/api/podcasts/show?token=show-token&season=2&limit=3' })).body);
  assert.equal(details.data.episodes[0].token, ',episode-token');
  assert.equal(details.data.seasons[0].number, 2);
  const singleEpisode = JSON.parse((await router.handle({ url: '/api/podcasts/episode?token=%2Cepisode-token' })).body);
  assert.equal(singleEpisode.data.duration, 199);
  assert.equal(JSON.stringify(singleEpisode).includes('encrypted_media_url'), false);
  assert.equal((await router.handle({ url: '/api/podcasts/show?token=missing' })).status, 404);
  assert.equal((await router.handle({ url: '/api/podcasts/show?token=show-token&season=0' })).status, 400);
});

test('catalog pages preserve provider totals and expose route-specific continuation', async () => {
  const calls = [];
  const track = { id: 'track1', type: 'song', title: 'Track' };
  const router = createRouter({
    extendedCatalog: true,
    fetch: async (url) => {
      const params = new URL(url).searchParams;
      const operation = params.get('__call');
      calls.push([operation, params.get('p') ?? params.get('page'), params.get('n')]);
      switch (operation) {
        case 'playlist.getDetails':
        case 'webapi.get': {
          const id = params.get('listid') ?? params.get('token');
          const counts = { mix: '5', empty: 0, unknown: '', invalid: -1 };
          const list = id === 'empty' ? [] : [track, { ...track, id: 'track2' }];
          return jsonResponse({ id, title: 'Playlist', list_count: counts[id], list });
        }
        case 'search.getResults':
        case 'search.getAlbumResults':
        case 'search.getArtistResults':
        case 'search.getPlaylistResults':
          return jsonResponse({ start: '-1', results: [track] });
        case 'artist.getArtistMoreSong':
          return jsonResponse({ topSongs: { total: '30', last_page: false, songs: [track] } });
        case 'artist.getArtistMoreAlbum':
          return jsonResponse({ topAlbums: { total: '30', last_page: true, albums: [] } });
        default:
          throw new Error(operation);
      }
    },
  });
  const get = async (url) => {
    const response = await router.handle({ url });
    assert.equal(response.status, 200, url);
    return JSON.parse(response.body);
  };
  const first = await get('/api/playlists?id=mix&limit=1');
  assert.equal(first.data.songCount, 5);
  assert.equal(first.data.songs.length, 1);
  assert.deepEqual(first.meta.pagination, { page: 0, limit: 1, returnedCount: 1, total: 5, hasMore: true, nextPage: 2 });
  const link = 'https://www.jiosaavn.com/featured/my-mix/mix';
  const last = await get(`/api/playlists?link=${link}&limit=2&page=3&format=normalized`);
  assert.equal(last.meta.entitiesDecoded, true);
  assert.deepEqual(last.meta.pagination, { page: 3, limit: 2, returnedCount: 2, total: 5, hasMore: false, nextPage: null });
  assert.deepEqual(calls.slice(0, 2), [['playlist.getDetails', '0', '1'], ['webapi.get', '3', '2']]);

  const empty = await get('/api/playlists?id=empty');
  assert.equal(empty.data.songCount, 0);
  assert.deepEqual(empty.meta.pagination, { page: 0, limit: 10, returnedCount: 0, total: 0, hasMore: false, nextPage: null });
  for (const id of ['unknown', 'invalid']) {
    const unknown = await get(`/api/playlists?id=${id}`);
    assert.equal(unknown.data.songCount, null);
    assert.deepEqual(unknown.meta.pagination, { page: 0, limit: 10, returnedCount: 2, total: null, hasMore: null, nextPage: 2 });
  }

  for (const kind of ['songs', 'albums', 'artists', 'playlists']) {
    const search = await get(`/api/search/${kind}?query=track&page=2&limit=3&format=normalized`);
    assert.equal(search.data.total, 0);
    assert.deepEqual(search.meta.pagination, { page: 2, limit: 3, returnedCount: 1, total: null, hasMore: null, nextPage: 3 });
  }
  const songs = await get('/api/artists/artist1/songs?page=0');
  assert.deepEqual(songs.meta.pagination, { page: 0, limit: null, returnedCount: 1, total: 30, hasMore: true, nextPage: 1 });
  const albums = await get('/api/artists/artist1/albums?page=3');
  assert.deepEqual(albums.meta.pagination, { page: 3, limit: null, returnedCount: 0, total: 30, hasMore: false, nextPage: null });
  assert.equal((await get('/api/artists/artist1/songs?page=1000')).meta.pagination.nextPage, null);

  const callCount = calls.length;
  for (const url of [
    '/api/search/songs?query=track&page=-1',
    '/api/search/albums?query=track&page=1001',
    '/api/playlists?id=mix&page=0&page=1',
    '/api/artists/artist1/songs?page=1.5',
  ]) {
    assert.equal((await router.handle({ url })).status, 400);
  }
  assert.equal(calls.length, callCount);
});

test('oversized typed search requests use one supported 40-row pagination window', async () => {
  const requests = [];
  const router = createRouter({ extendedCatalog: true, fetch: async url => {
    const params = new URL(url).searchParams;
    requests.push({ operation: params.get('__call'), n: params.get('n'), p: params.get('p') });
    return jsonResponse({ total: 100, start: 1, results: [{ id: 'track1', type: 'song', title: 'Track' }] });
  } });
  for (const kind of ['songs', 'albums', 'artists', 'playlists']) {
    const response = await router.handle({ url: `/api/search/${kind}?query=test&limit=100&page=0&pagination=gateway-v1` });
    assert.equal(response.status, 200);
    const body = JSON.parse(response.body);
    assert.equal(body.meta.pagination.limit, 40);
    assert.equal(body.meta.pagination.nextPage, 2);
    assert.equal(requests.at(-1).n, '40');
    const legacy = await router.handle({ url: `/api/search/${kind}?query=test&limit=100&page=2` });
    assert.equal(legacy.status, 200);
    assert.equal(requests.at(-1).n, '100');
    assert.equal(requests.at(-1).p, '2');
  }
});

test('search endpoints send p >= 1, clamp negative start, and forward validated language cookies', async () => {
  const seenCalls = [];
  const songRow = { id: 's1', type: 'song', title: 'Song' };
  const router = createRouter({
    originProfile: 'cloudflare',
    capabilities: WORKER_CAPABILITIES,
    fetch: async (url, init) => {
      const params = new URL(url).searchParams;
      const op = params.get('__call');
      seenCalls.push({
        op,
        p: params.get('p'),
        n: params.get('n'),
        cookie: init.headers?.cookie ?? null,
      });
      return jsonResponse({
        total: '25',
        start: '-19',
        results: [songRow],
      });
    },
  });

  for (const kind of ['songs', 'albums', 'artists', 'playlists']) {
    // Omitted page -> upstream p=1, meta.pagination.page=0, clamped non-negative start
    const omitted = await router.handle({ url: `/api/search/${kind}?query=arijit&format=normalized` });
    assert.equal(omitted.status, 200);
    const omittedBody = JSON.parse(omitted.body);
    assert.equal(seenCalls.at(-1).p, '1');
    assert.equal(seenCalls.at(-1).cookie, null);
    assert.equal(omittedBody.meta.pagination.page, 0);
    assert.equal(omittedBody.meta.pagination.nextPage, 2);
    assert.equal(omittedBody.data.start, 0);

    // Explicit page=0 -> upstream p=1, meta.pagination.page=0
    const zero = await router.handle({ url: `/api/search/${kind}?query=arijit&page=0` });
    assert.equal(zero.status, 200);
    const zeroBody = JSON.parse(zero.body);
    assert.equal(seenCalls.at(-1).p, '1');
    assert.equal(zeroBody.meta.pagination.page, 0);
    assert.equal(zeroBody.data.start, 0);

    // Language CSV forwarding via `languages` and `language`
    const withLangs = await router.handle({
      url: `/api/search/${kind}?query=arijit&languages=Tamil,hindi&page=2&format=normalized`,
    });
    assert.equal(withLangs.status, 200);
    assert.equal(seenCalls.at(-1).p, '2');
    assert.equal(seenCalls.at(-1).cookie, 'L=tamil%2Chindi');

    // Invalid language parameters reject 400 before contacting upstream
    const callsBeforeInvalid = seenCalls.length;
    for (const bad of ['languages=klingon', 'language=hindi&languages=tamil', 'languages=']) {
      assert.equal((await router.handle({ url: `/api/search/${kind}?query=arijit&${bad}` })).status, 400);
    }
    assert.equal(seenCalls.length, callsBeforeInvalid);
  }

  // Normalizers never emit negative start even when preserveTotals is enabled
  assert.equal(normalizeSearchSongs({ total: '5', start: '-19', results: [] }, 10, { preserveTotals: true }).start, 0);
  assert.equal(normalizeSearchAlbums({ total: 5, start: -9, results: [] }, 10).start, 0);
  assert.equal(normalizeSearchArtists({ total: '5', start: '-9', results: [] }, 10, { preserveTotals: true }).start, 0);
  assert.equal(normalizeSearchPlaylists({ total: 5, start: -1, results: [] }, 10).start, 0);
});
