import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const locale = { language: 'en', region: 'US' };
const controls = ['Imagine Dragons', 'Coldplay'];
const defaultPlaylists = ['PLx0sYbCqOb8TBPRdmBHs5Iftvv9TPboYG', 'PLFgquLnL59alCl_2TQvOiD5Vgm1hCaGSI'];
const searchKinds = ['song', 'artist', 'album', 'playlist'];
const operations = [
  ...searchKinds.map(kind => `search-${kind}`),
  ...searchKinds.map(kind => `page-${kind}`),
  'playlist', 'playlist-page', 'playlist-full', 'chart', 'artist-page', 'album', 'song', 'suggest', 'legacy-search', 'up-next',
];

class ProbeFailure extends Error {
  constructor(outcome, reason, status) {
    super(reason);
    this.outcome = outcome;
    this.status = status;
  }
}

function check(condition, reason) {
  if (!condition) throw new ProbeFailure('contract-failure', reason);
}

function evidence(condition, reason) {
  if (!condition) throw new ProbeFailure('unavailable', reason);
}

function resultData(result, controlMayDisappear = false) {
  if (result.ok) return result.data;
  const { code, status } = result.error;
  const unavailable = [403, 408, 429].includes(status) || status >= 500 ||
    ['rate-limited', 'timeout', 'cancelled', 'unavailable'].includes(code) ||
    (controlMayDisappear && code === 'not-found');
  throw new ProbeFailure(unavailable ? 'unavailable' : 'contract-failure', code, status);
}

async function withBackup(options, probe) {
  for (const [index, option] of options.entries()) {
    try {
      return { control: option, ...await probe(option) };
    } catch (error) {
      const replaceable = ['empty-page', 'no-continuation', 'not-found'].includes(error.message);
      if (index === options.length - 1 || error.outcome !== 'unavailable' || !replaceable) {
        if (error instanceof ProbeFailure) error.control = option;
        throw error;
      }
    }
  }
}

function inspectPage(page, kind) {
  check(page && Array.isArray(page.items) && page.pageCount === page.items.length, 'invalid-page-count');
  check(['partial', 'complete', 'unknown'].includes(page.completeness) &&
    (page.completeness === 'partial' ? typeof page.nextCursor === 'string' && page.nextCursor.length > 0
      : page.nextCursor === null), 'invalid-page-completeness');
  check(page.items.every(({ ref }) => ref?.provider === 'youtube' && ref.kind === kind && ref.id), 'invalid-page-reference');
  return page;
}

function nextPage(result, first, kind) {
  const page = inspectPage(resultData(result), kind);
  check(!result.warnings.includes('pagination-stalled') && (!page.nextCursor || page.nextCursor !== first.nextCursor),
    'pagination-stalled');
  return page;
}

function requireNewRows(first, next) {
  const firstIds = new Set(first.items.map(item => item.ref.id));
  evidence(next.items.length > 0, 'empty-page');
  check(next.items.some(item => !firstIds.has(item.ref.id)), 'continuation-returned-no-new-ids');
}

async function probeOperation(operation, gateway, context, playlistIds) {
  const search = async (kind, query, cursor) => gateway.search({ kind, query, locale, cursor }, context);
  async function searchPage(kind, query) {
    const result = await search(kind, query);
    const page = inspectPage(resultData(result), kind);
    check(!result.warnings.includes('pagination-stalled'), 'pagination-stalled');
    evidence(page.items.length > 0, 'empty-page');
    return page;
  }

  const kind = operation.split('-')[1];
  if (searchKinds.includes(kind) && /^(search|page)-/.test(operation)) {
    const queries = operation === 'page-artist' ? ['love', 'music'] : controls;
    return withBackup(queries, async query => {
      const first = await searchPage(kind, query);
      if (operation.startsWith('search-')) return { counts: [first.pageCount] };
      evidence(first.nextCursor, 'no-continuation');
      const next = nextPage(await search(kind, query, first.nextCursor), first, kind);
      requireNewRows(first, next);
      return { counts: [first.pageCount, next.pageCount] };
    });
  }

  async function playlist(ref, mode) {
    const get = cursor => gateway.getPlaylist(ref, { locale, cursor }, context);
    const firstResult = await get();
    const first = resultData(firstResult, true);
    check(first.ref.id === ref.id && first.name, 'invalid-playlist-identity');
    check(!firstResult.warnings.includes('pagination-stalled'), 'pagination-stalled');
    let page = inspectPage(first.tracks, 'song');
    evidence(page.items.length > 0, 'empty-page');
    const counts = [page.pageCount];
    if (mode === 'playlist') return { id: ref.id, counts };
    evidence(page.nextCursor, 'no-continuation');
    const seen = new Set();
    while (page.nextCursor && counts.length < (mode === 'playlist-full' ? 20 : 2)) {
      check(!seen.has(page.nextCursor), 'repeated-cursor');
      seen.add(page.nextCursor);
      const result = await get(page.nextCursor);
      const detail = resultData(result);
      check(detail.ref.id === ref.id && detail.name === first.name && detail.artwork === first.artwork,
        'playlist-identity-changed');
      const next = nextPage({ ...result, data: detail.tracks }, page, 'song');
      // Playlist rows are ordered occurrences. Repeated track IDs are valid.
      page = next;
      counts.push(page.pageCount);
    }
    evidence(counts.slice(1).some(Boolean), 'empty-page');
    if (mode === 'playlist-full') evidence(page.completeness === 'complete', 'exhaustion-unverified');
    return { id: ref.id, counts };
  }

  if (operation === 'playlist') {
    return withBackup(controls, async query => playlist((await searchPage('playlist', query)).items[0].ref, operation));
  }
  if (operation === 'playlist-page' || operation === 'playlist-full') {
    return withBackup(playlistIds, id => playlist({ provider: 'youtube', kind: 'playlist', id }, operation));
  }
  if (operation === 'chart') {
    const charts = inspectPage(resultData(await gateway.chartPlaylists('ZZ', context)), 'playlist');
    evidence(charts.items.length, 'empty-page');
    const detail = await playlist(charts.items[0].ref, 'playlist');
    return { ...detail, control: 'ZZ', counts: [charts.pageCount, ...detail.counts] };
  }
  if (operation === 'artist-page') {
    return withBackup(controls, async query => {
      const { ref } = (await searchPage('artist', query)).items[0];
      const get = cursor => gateway.getArtistSongs(ref, { locale, cursor }, context);
      const result = await get();
      const first = inspectPage(resultData(result, true), 'song');
      check(!result.warnings.includes('pagination-stalled'), 'pagination-stalled');
      evidence(first.nextCursor, 'no-continuation');
      const next = nextPage(await get(first.nextCursor), first, 'song');
      requireNewRows(first, next);
      return { id: ref.id, counts: [first.pageCount, next.pageCount] };
    });
  }
  if (operation === 'song' || operation === 'album' || operation === 'up-next') {
    return withBackup(controls, async query => {
      const { ref } = (await searchPage(operation === 'album' ? 'album' : 'song', query)).items[0];
      if (operation === 'up-next') {
        const page = inspectPage(resultData(await gateway.recommend(ref, context)), 'song');
        evidence(page.items.length, 'empty-page');
        check(page.items.every(item => item.ref.id !== ref.id), 'recommendations-include-seed');
        return { id: ref.id, counts: [page.pageCount] };
      }
      const detail = resultData(await (operation === 'album' ? gateway.getAlbum(ref, context) : gateway.getSong(ref, context)), true);
      check(detail.ref.id === ref.id && detail.ref.kind === ref.kind && detail.name, 'invalid-detail-identity');
      if (operation === 'album') {
        evidence(detail.tracks, 'album-tracks-unavailable');
        return { id: ref.id, counts: [inspectPage(detail.tracks, 'song').pageCount] };
      }
      return { id: ref.id, counts: [1] };
    });
  }
  return withBackup(controls, async query => {
    const items = resultData(await (operation === 'suggest' ? gateway.suggest(query, context)
      : gateway.searchBlended(query, 'song', context)));
    evidence(items.length, 'empty-page');
    return { counts: [items.length] };
  });
}

export async function runOperations(selected, gateway, context, playlistIds, report) {
  let exit = 0;
  for (const operation of selected) {
    const start = performance.now();
    let record;
    try {
      evidence(!context.signal.aborted, 'probe-deadline');
      record = { outcome: 'pass', ...await probeOperation(operation, gateway, context, playlistIds) };
    } catch (error) {
      if (!(error instanceof ProbeFailure)) throw error;
      record = { outcome: error.outcome, reason: error.message, status: error.status, control: error.control };
      if (error.outcome === 'contract-failure') exit = 1;
      else if (exit === 0) exit = 2;
    }
    report({ operation, ...record, durationMs: Math.round(performance.now() - start) });
  }
  return exit;
}

async function main() {
  const { values } = parseArgs({ options: {
    candidate: { type: 'boolean' },
    origin: { type: 'string' },
    revision: { type: 'string' },
    op: { type: 'string', multiple: true },
    'playlist-id': { type: 'string', multiple: true },
  } });
  const selected = [...new Set(values.op)];
  const playlistIds = values['playlist-id'] ?? defaultPlaylists;
  if (Boolean(values.candidate) === Boolean(values.origin) || !/^[0-9a-f]{40}$/.test(values.revision ?? '') ||
      !selected.length || selected.some(op => !operations.includes(op)) ||
      playlistIds.length > 2 || playlistIds.some(id => !/^[\w-]{2,128}$/.test(id))) {
    console.error(`Usage: --candidate OR --origin <https://worker> --revision <full SHA> --op <operation> (repeatable) [--playlist-id <id>]\nOperations: ${operations.join(', ')}`);
    return 1;
  }
  const target = new URL(values.origin ?? 'http://youtube-live.local');
  check(!values.origin || (target.protocol === 'https:' && !target.username && !target.password &&
    target.href === `${target.origin}/`), 'invalid-worker-origin');

  let dirty = false;
  if (values.candidate) {
    const head = execFileSync('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    check(head === values.revision, 'candidate-revision-mismatch');
    dirty = Boolean(execFileSync('git', ['status', '--porcelain', '--', '.'], { encoding: 'utf8' }).trim());
    process.env.M14U_WORKER_COMMIT_SHA = head;
  }

  const signal = AbortSignal.timeout(120_000);
  const { createServer } = await import('vite');
  const vite = await createServer({
    configFile: false,
    optimizeDeps: { noDiscovery: true },
    server: { middlewareMode: true, watch: null, ws: false },
    resolve: { alias: { '@': fileURLToPath(new URL('../web/src', import.meta.url)) } },
  });
  const realFetch = globalThis.fetch;
  let blockedStatus;
  function blocked(response) {
    if ([403, 429].includes(response.status) || response.headers.get('cf-mitigated') === 'challenge') {
      blockedStatus = response.status === 429 ? 429 : 403;
    }
    return blockedStatus;
  }

  if (values.candidate) {
    globalThis.fetch = async (input, init) => {
      if (blockedStatus) throw new Error('Live upstream blocked');
      const response = await realFetch(input, init);
      if (blocked(response)) {
        await response.body?.cancel();
        throw new Error('Live upstream blocked');
      }
      return response;
    };
  }
  try {
    const { androidMusicPolicy, apiOrigin, createHttpMusicGateway, emptyLibrary } =
      await vite.ssrLoadModule('/web/src/services/music/index.ts');
    const worker = values.candidate ? (await vite.ssrLoadModule('/web/src/backend/worker.ts')).default : null;
    const request = (url, requestSignal) => worker
      ? worker.fetch(new Request(url, { signal: requestSignal }), {})
      : fetch(url, { signal: requestSignal, cache: 'no-store', redirect: 'manual' });
    const version = await request(`${target.origin}/api/jiosaavn/version?probe=${Date.now()}`,
      AbortSignal.any([signal, AbortSignal.timeout(8000)]));
    if (blocked(version)) {
      console.log(JSON.stringify({ revision: values.revision, origin: target.origin, outcome: 'unavailable', status: blockedStatus }));
      return 2;
    }
    check(version.ok && (await version.json())?.data?.commit === values.revision, 'worker-revision-unverified');
    const origin = apiOrigin(`${target.origin}/api`);
    const gateway = createHttpMusicGateway({
      policy: androidMusicPolicy,
      repository: { read: async () => emptyLibrary() },
      origins: { youtube: origin, jiosaavnPrimary: origin, jiosaavnWorker: origin },
      transport: async (url, requestSignal) => {
        if (blockedStatus) return { status: blockedStatus, body: null };
        const response = await request(url, requestSignal);
        if (blocked(response)) {
          await response.body?.cancel();
          return { status: blockedStatus, body: null };
        }
        const body = await response.json().catch(() => null);
        const path = new URL(url).pathname;
        const paged = ['/api/music/search', '/api/music/playlist', '/api/music/artist-songs'].includes(path);
        if (response.ok && paged && (!Array.isArray(body?.items) || body.pageCount !== body.items.length)) {
          return { status: response.status, body: null };
        }
        return { status: response.status, body };
      },
    });
    return await runOperations(selected, gateway, { signal }, playlistIds, record =>
      console.log(JSON.stringify({ revision: values.revision, origin: values.origin ? target.origin : 'candidate',
        ...(values.candidate ? { candidate: dirty ? 'working-tree' : 'clean' } : {}), locale, ...record })));
  } finally {
    globalThis.fetch = realFetch;
    await vite.close();
  }
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  try {
    process.exitCode = await main();
  } catch (error) {
    // Transport errors can include request URLs carrying continuation tokens.
    console.error(error instanceof ProbeFailure ? error.message : 'YouTube probe setup or execution failed');
    process.exitCode = 1;
  }
}
