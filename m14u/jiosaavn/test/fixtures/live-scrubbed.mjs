export const HTML_JSON_HEADERS = Object.freeze({
  'content-type': 'text/html; charset=UTF-8',
});

export const JSON_HEADERS = Object.freeze({
  'content-type': 'application/json; charset=utf-8',
});

export const SAMPLE_ENCRYPTED =
  'ID2ieOjCrwfgWvL5sXl4B1ImC5QfbsDyTWrUwuHXjMMcXND7DnB3C5v5B08HlbdfsVtiIilAEQnqtQKUDxHFlhw7tS9a8Gtq';
export const SAMPLE_DECRYPTED_96 =
  'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_96.mp4';
export const SAMPLE_DECRYPTED_160 =
  'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_160.mp4';
export const SAMPLE_DECRYPTED_320 =
  'https://aac.saavncdn.com/492/dd1ec018cd423c146070a80942d37257_320.mp4';

export function htmlJsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...HTML_JSON_HEADERS, ...extraHeaders },
  });
}

export function jsonResponse(payload, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { ...JSON_HEADERS, ...extraHeaders },
  });
}

export function makeLiveSongRaw({
  id = 'track-01',
  title = 'Test &amp; Song',
  language = 'hindi',
  duration = '180',
  albumId = 'alb-1',
  album = 'Album &amp; One',
  artistMap = { primary_artists: [], featured_artists: [], artists: [] },
  moreInfo = {},
  ...rest
} = {}) {
  return {
    id,
    title,
    subtitle: 'Artist',
    header_desc: 'Desc',
    type: 'song',
    perma_url: `https://www.jiosaavn.com/song/test/${id}`,
    image: 'http://c.saavncdn.com/1/art_150x150.jpg',
    language,
    year: '2025',
    play_count: '100',
    explicit_content: '0',
    ...rest,
    more_info: {
      album_id: albumId,
      album,
      album_url: `https://www.jiosaavn.com/album/a/${albumId}`,
      duration,
      '320kbps': 'true',
      encrypted_media_url: SAMPLE_ENCRYPTED,
      artistMap,
      ...moreInfo,
    },
  };
}

export const GOLDEN_ARTIST_RAW = Object.freeze({
  id: 'g-ar-1',
  name: 'Tom &amp; Jerry',
  role: 'singer',
  image: 'http://c.saavncdn.com/1/ar_50x50.jpg',
  type: 'artist',
  perma_url: 'https://www.jiosaavn.com/artist/tj/g-ar-1',
});

export const GOLDEN_SONG_RAW = Object.freeze({
  id: 'g-song-1',
  title: 'A &amp;amp; B &#039;26&#039;',
  type: 'song',
  year: '2025',
  perma_url: 'https://www.jiosaavn.com/song/ab/g-song-1',
  image: 'http://c.saavncdn.com/1/song_150x150.jpg',
  language: ' hindi ',
  play_count: '420',
  explicit_content: '1',
  more_info: {
    release_date: '2025-01-15',
    duration: '185',
    label: 'Label &amp; Co',
    has_lyrics: 'true',
    lyrics_id: 'lyr-1',
    copyright_text: 'Copyright &amp; 2025',
    album_id: 'g-alb-1',
    album: 'Album &amp; One',
    album_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
    encrypted_media_url: SAMPLE_ENCRYPTED,
    artistMap: {
      primary_artists: [GOLDEN_ARTIST_RAW],
      featured_artists: [],
      // artists omitted intentionally to verify missing-vs-empty artist group parity
    },
  },
});

export function makeLiveLaunchData({
  language = 'hindi',
  topPlaylists = null,
  newTrending = null,
  newAlbums = null,
  includeLegacyTaggedPromo = false,
} = {}) {
  const promoEntries = [
    {
      id: `promo_${language}_1`,
      title: `Editorial ${language} Mix`,
      type: 'playlist',
      perma_url: `https://www.jiosaavn.com/featured/editorial/promo_${language}_1`,
      image: 'http://c.saavncdn.com/1/promo_150x150.jpg',
      more_info: { editorial_language: language, song_count: '20' },
    },
  ];
  if (includeLegacyTaggedPromo) {
    promoEntries.push({
      id: `pm_legacy_${language}`,
      title: `Legacy Chill ${language}`,
      type: 'playlist',
      perma_url: '',
      image: '',
      more_info: { tags: { mood: ['chill'] }, language },
    });
  }

  return {
    top_playlists: topPlaylists ?? [
      {
        id: `${language}_fp_1`,
        title: `${language} Featured`,
        type: 'playlist',
        language,
        perma_url: `https://www.jiosaavn.com/featured/fp/${language}_fp_1`,
        image: 'http://c.saavncdn.com/1/fp_150x150.jpg',
      },
    ],
    new_trending: newTrending ?? [
      makeLiveSongRaw({
        id: `launch_${language}_s1`,
        title: `Anon &amp; Song ${language}`,
        language,
      }),
      {
        id: `launch_${language}_p1`,
        title: `Launch Playlist ${language}`,
        type: 'playlist',
        language,
        perma_url: `https://www.jiosaavn.com/featured/p/launch_${language}_p1`,
        image: 'http://c.saavncdn.com/1/lp_150x150.jpg',
      },
    ],
    new_albums: newAlbums ?? [
      {
        id: `launch_${language}_a1`,
        title: `Launch Album ${language}`,
        type: 'album',
        language,
        perma_url: `https://www.jiosaavn.com/album/a/launch_${language}_a1`,
        image: 'http://c.saavncdn.com/1/la_150x150.jpg',
      },
    ],
    'promo:vx:data:76': promoEntries,
    // Live api.php edge case: empty-id entry inside launchData.radio
    radio: [{ id: '', title: 'Featured Radio Station' }],
  };
}

export function makeLiveBrowseModules({ language = 'hindi', includeLegacyTags = false } = {}) {
  return {
    // Live content.getBrowseModules returns radio as a plain object { featured_stations: [...] }
    radio: {
      featured_stations: [
        {
          id: `st_feat_${language}_1`,
          title: 'Featured Station',
          image: 'http://c.saavncdn.com/1/st_150x150.jpg',
        },
      ],
    },
    // Live browse_discover channels omit embedded items[]; playlists live behind channel.getDetails
    browse_discover: [
      {
        id: `${language}_ch_mood`,
        title: 'Romance',
        type: 'channel',
        more_info: {
          sub_type: 'mood',
          tags: { mood: includeLegacyTags ? ['chill', 'Romantic'] : ['Romantic'] },
        },
      },
      {
        id: `${language}_ch_genre`,
        title: 'Party',
        type: 'channel',
        more_info: {
          sub_type: 'genre',
          tags: { situation: ['Party'] },
        },
      },
      {
        id: 'mp1',
        title: 'JioSaavn Pro',
        type: 'channel',
        more_info: { sub_type: 'music_plus' },
      },
    ],
  };
}

export function makeLiveChannelDetails({ channelId, language = 'hindi' } = {}) {
  return {
    id: channelId,
    title: `Channel ${channelId}`,
    top_playlists: [
      {
        id: `ch_${channelId}_pl1`,
        title: `${language} Channel ${channelId} Mix`,
        type: 'playlist',
        language,
        perma_url: `https://www.jiosaavn.com/featured/ch/ch_${channelId}_pl1`,
        image: 'http://c.saavncdn.com/1/ch_150x150.jpg',
      },
    ],
  };
}

export function makeLiveCharts({ language = 'hindi', includeMissingLanguage = true } = {}) {
  const charts = [
    {
      id: `${language}_chart_1`,
      title: `${language} Top 50`,
      type: 'playlist',
      language,
      perma_url: `https://www.jiosaavn.com/featured/chart/${language}_chart_1`,
      image: 'http://c.saavncdn.com/1/c_150x150.jpg',
    },
  ];
  if (includeMissingLanguage) {
    charts.push({
      id: 'global_chart_untagged',
      title: 'Trending Today',
      type: 'playlist',
      perma_url: 'https://www.jiosaavn.com/featured/chart/global_chart_untagged',
      image: 'http://c.saavncdn.com/1/c2_150x150.jpg',
    });
  }
  return charts;
}

export function makeLiveTrending({
  language = 'hindi',
  includeUntaggedPlaylist = true,
  contradictingLanguage = null,
} = {}) {
  const items = [
    makeLiveSongRaw({
      id: `tr_${language}_1`,
      title: `Trending ${language}`,
      language,
    }),
  ];
  if (includeUntaggedPlaylist) {
    items.push({
      id: `tr_${language}_pl1`,
      title: `${language} Trending Mix`,
      type: 'playlist',
      perma_url: `https://www.jiosaavn.com/featured/tr/tr_${language}_pl1`,
      image: 'http://c.saavncdn.com/1/tp_150x150.jpg',
    });
  }
  if (contradictingLanguage) {
    items.push(
      makeLiveSongRaw({
        id: `tr_wrong_${contradictingLanguage}`,
        title: `Contradicting ${contradictingLanguage}`,
        language: contradictingLanguage,
      }),
    );
  }
  return items;
}

export function createLiveCdnResponder({
  bytes = null,
  etag = '"live-scrubbed-etag"',
  backend = 'azure',
  outOfRangeMode = backend === 'pop' ? '416-audio-no-cr' : '200',
} = {}) {
  const audioBytes = bytes ?? Uint8Array.from({ length: 4096 }, (_, i) => i % 251);
  const totalLen = audioBytes.length;

  return (url, init = {}) => {
    const method = String(init.method || 'GET').toUpperCase();
    const headers = init.headers || {};
    const range = headers.range || headers.Range || '';
    const ifRange = headers['if-range'] || headers['If-Range'] || '';

    if (method === 'HEAD') {
      return new Response(null, {
        status: 200,
        headers: {
          'content-type': 'audio/mp4',
          'content-length': String(totalLen),
          'accept-ranges': 'bytes',
          etag,
        },
      });
    }

    if (!range) {
      return new Response(audioBytes, {
        status: 200,
        headers: {
          'content-type': 'audio/mp4',
          'content-length': String(totalLen),
          'accept-ranges': 'bytes',
          etag,
        },
      });
    }

    // Azure Blob honors stale If-Range by returning 200 full representation;
    // certain CDN PoPs ignore If-Range and still serve 206 with the matching strong ETag.
    if (backend === 'azure' && ifRange && ifRange !== etag) {
      return new Response(audioBytes, {
        status: 200,
        headers: {
          'content-type': 'audio/mp4',
          'content-length': String(totalLen),
          'accept-ranges': 'bytes',
          etag,
        },
      });
    }

    const match = String(range).trim().match(/^bytes=(\d*)-(\d*)$/i);
    if (!match || (!match[1] && !match[2])) {
      return new Response(null, {
        status: 416,
        headers: { 'content-type': 'audio/mp4', 'content-length': '0' },
      });
    }

    let start;
    let end;
    if (!match[1]) {
      const suffix = Number(match[2]);
      start = Math.max(0, totalLen - suffix);
      end = totalLen - 1;
    } else {
      start = Number(match[1]);
      end = match[2] ? Math.min(Number(match[2]), totalLen - 1) : totalLen - 1;
    }

    if (start >= totalLen || start > end) {
      if (outOfRangeMode === '200') {
        return new Response(audioBytes, {
          status: 200,
          headers: {
            'content-type': 'audio/mp4',
            'content-length': String(totalLen),
            'accept-ranges': 'bytes',
            etag,
          },
        });
      }
      if (outOfRangeMode === '416-audio-no-cr') {
        return new Response(null, {
          status: 416,
          headers: { 'content-type': 'audio/mp4', 'content-length': '0' },
        });
      }
      return new Response('Range Not Satisfiable', {
        status: 416,
        headers: { 'content-type': 'text/plain', 'content-range': `bytes */${totalLen}` },
      });
    }

    const slice = audioBytes.subarray(start, end + 1);
    return new Response(slice, {
      status: 206,
      headers: {
        'content-type': 'audio/mp4',
        'content-range': `bytes ${start}-${end}/${totalLen}`,
        'content-length': String(slice.byteLength),
        'accept-ranges': 'bytes',
        etag,
      },
    });
  };
}

export function createGoldenCatalogFetch({
  songRaw = GOLDEN_SONG_RAW,
  artistRaw = GOLDEN_ARTIST_RAW,
  includeAutocompleteSections = false,
  onSearchParams = null,
  onTrendingCall = null,
} = {}) {
  const albumRaw = {
    id: 'g-alb-1',
    title: 'A &amp;amp; B Album',
    header_desc: 'Desc &amp; 1',
    type: 'album',
    year: '2025',
    play_count: '50',
    language: ' tamil ',
    explicit_content: '0',
    perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
    image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
    more_info: { song_count: '1', artistMap: { primary_artists: [artistRaw], featured_artists: [] } },
  };
  const playlistRaw = {
    id: 'g-pl-1',
    title: 'Hits &amp; Mix',
    header_desc: 'Best &amp; Hits',
    type: 'playlist',
    year: '2025',
    play_count: '99',
    language: ' hindi ',
    explicit_content: '0',
    perma_url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
    image: 'http://c.saavncdn.com/1/pl_150x150.jpg',
    list_count: '1',
    list: [songRaw],
    more_info: { artists: [artistRaw] },
  };
  const artistPageRaw = {
    artistId: 'g-ar-1',
    name: 'Tom &amp; Jerry',
    urls: { overview: 'https://www.jiosaavn.com/artist/tj/g-ar-1' },
    type: 'artist',
    follower_count: '12',
    image: 'http://c.saavncdn.com/1/ar_50x50.jpg',
    topSongs: [songRaw],
    topAlbums: [
      {
        id: 'g-alb-1',
        title: 'A &amp;amp; B Album',
        header_desc: 'Desc &amp; 1',
        type: 'album',
        perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
        image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
        more_info: { song_count: '1', artistMap: {} },
      },
    ],
    singles: [],
    similarArtists: [],
  };

  return async (url, init = {}) => {
    const u = new URL(url);
    const op = u.searchParams.get('__call');
    onSearchParams?.({ op, params: Object.fromEntries(u.searchParams) });

    if (op === 'search.getResults') {
      return jsonResponse({ total: '42', start: '0', results: [songRaw] });
    }
    if (op === 'autocomplete.get') {
      return jsonResponse({
        topquery: {
          data: [
            {
              id: 'tq1',
              title: 'A &amp;amp; B',
              image: 'http://c.saavncdn.com/1/tq_150x150.jpg',
              perma_url: 'https://www.jiosaavn.com/song/tq/tq1',
              type: 'song',
              description: 'Desc &amp; More',
              more_info: { album: 'Alb &amp; 1', language: ' hindi ', primary_artists: 'A &amp; B', singers: 'A &amp; B' },
            },
          ],
          position: 0,
        },
        songs: {
          data: includeAutocompleteSections
            ? [
                {
                  id: 'sq1',
                  title: 'Search Song',
                  image: 'http://c.saavncdn.com/1/sq_150x150.jpg',
                  perma_url: 'https://www.jiosaavn.com/song/s/sq1',
                  type: 'song',
                  more_info: { album: 'Alb', language: 'hindi', primary_artists: 'Artist', singers: 'Artist' },
                },
              ]
            : [],
          position: 1,
        },
        albums: {
          data: includeAutocompleteSections
            ? [
                {
                  id: 'sa1',
                  title: 'Search Album',
                  image: 'http://c.saavncdn.com/1/sa_150x150.jpg',
                  perma_url: 'https://www.jiosaavn.com/album/sa/sa1',
                  type: 'album',
                  more_info: { music: 'Composer', year: '2024', song_pids: 's1', language: 'hindi' },
                },
              ]
            : [],
          position: 2,
        },
        artists: {
          data: includeAutocompleteSections
            ? [
                {
                  id: 'sar1',
                  title: 'Search Artist',
                  image: 'http://c.saavncdn.com/1/sar_150x150.jpg',
                  type: 'artist',
                  description: 'Singer',
                  position: 0,
                },
              ]
            : [],
          position: 3,
        },
        playlists: {
          data: includeAutocompleteSections
            ? [
                {
                  id: 'spl1',
                  title: 'Search Playlist',
                  image: 'http://c.saavncdn.com/1/spl_150x150.jpg',
                  perma_url: 'https://www.jiosaavn.com/featured/pl/spl1',
                  type: 'playlist',
                  more_info: { language: 'hindi' },
                },
              ]
            : [],
          position: 4,
        },
      });
    }
    if (op === 'search.getAlbumResults') {
      return jsonResponse({ total: 1, start: 0, results: [albumRaw] });
    }
    if (op === 'search.getArtistResults') {
      return jsonResponse({ total: '7', start: '0', results: [artistRaw] });
    }
    if (op === 'search.getPlaylistResults') {
      return jsonResponse({
        total: 1,
        start: 0,
        results: [
          {
            id: 'g-pl-1',
            title: 'Hits &amp; Mix',
            type: 'playlist',
            image: 'http://c.saavncdn.com/1/pl_150x150.jpg',
            perma_url: 'https://www.jiosaavn.com/featured/hits/g-pl-1',
            explicit_content: '1',
            more_info: { song_count: '10', language: ' hindi ' },
          },
        ],
      });
    }
    if (op === 'song.getDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'song')) {
      return jsonResponse({ songs: [songRaw] });
    }
    if (op === 'content.getAlbumDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'album')) {
      return jsonResponse({ ...albumRaw, list: [songRaw] });
    }
    if (op === 'playlist.getDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'playlist')) {
      return jsonResponse(playlistRaw);
    }
    if (op === 'artist.getArtistPageDetails' || (op === 'webapi.get' && u.searchParams.get('type') === 'artist')) {
      return jsonResponse(artistPageRaw);
    }
    if (op === 'artist.getArtistMoreSong') {
      return jsonResponse({ topSongs: { total: 1, songs: [songRaw] } });
    }
    if (op === 'artist.getArtistMoreAlbum') {
      return jsonResponse({
        topAlbums: {
          total: 1,
          albums: [
            {
              id: 'g-alb-1',
              title: 'A &amp;amp; B Album',
              header_desc: 'Desc &amp; 1',
              type: 'album',
              language: ' tamil ',
              perma_url: 'https://www.jiosaavn.com/album/one/g-alb-1',
              image: 'http://c.saavncdn.com/1/alb_150x150.jpg',
              more_info: { song_count: '1', artistMap: {} },
            },
          ],
        },
      });
    }
    if (op === 'webradio.createEntityStation') {
      const entityId = JSON.parse(u.searchParams.get('entity_id') || '[]')[0];
      if (entityId === 'fail-station') return jsonResponse({});
      if (entityId === 'empty-station') return jsonResponse({ stationid: 'st-empty' });
      return jsonResponse({ stationid: entityId === 'seed-1' ? 'st-compat' : 'st-g' });
    }
    if (op === 'webradio.getSong') {
      const sid = u.searchParams.get('stationid');
      if (sid === 'st-empty') return jsonResponse({ stationid: 'st-empty' });
      if (sid === 'st-compat') {
        return jsonResponse({
          stationid: 'st-compat',
          0: { song: { ...songRaw, id: 'seed-1', title: 'Seed' } },
          1: { song: { ...songRaw, id: 'rec-1', title: 'First &amp; Rec' } },
          2: { song: { ...songRaw, id: 'rec-1', title: 'Dup Rec' } },
        });
      }
      return jsonResponse({ stationid: sid, 0: { song: songRaw } });
    }
    if (op === 'content.getTrending') {
      const lang = u.searchParams.get('entity_language');
      onTrendingCall?.({ op, lang, cookie: init?.headers?.cookie || null });
      if (!lang) return jsonResponse({ error: 'entity_language required' }, 400);
      return htmlJsonResponse([{ ...songRaw, language: lang }]);
    }
    if (op === 'webapi.getLaunchData') {
      onTrendingCall?.({ op, lang: null, cookie: init?.headers?.cookie || null });
      return jsonResponse(
        makeLiveLaunchData({
          language: 'hindi',
          newTrending: [songRaw],
          topPlaylists: [{ id: 'g-pl-1', title: 'Hits &amp; Mix', perma_url: '', image: '', language: 'hindi' }],
          newAlbums: [{ id: 'g-alb-1', title: 'Album &amp; One', perma_url: '', image: '', language: 'hindi' }],
        }),
      );
    }
    return jsonResponse({});
  };
}
