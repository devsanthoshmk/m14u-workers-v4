import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runOperations } from './youtube-live.mjs';

const song = id => ({ ref: { provider: 'youtube', kind: 'song', id } });
const page = (items, nextCursor = null) => ({
  ok: true,
  warnings: [],
  data: { items, pageCount: items.length, nextCursor, completeness: nextCursor ? 'partial' : 'complete' },
});

async function probe(search, operations = ['page-song']) {
  const records = [];
  const exit = await runOperations(operations, { search }, { signal: new AbortController().signal }, [],
    record => records.push(record));
  return { exit, records };
}

test('the live probe follows an opaque cursor and reports only public evidence', async () => {
  const calls = [];
  const result = await probe(async query => {
    calls.push(query);
    return query.cursor ? page([song('two')]) : page([song('one')], 'opaque/cursor');
  });
  assert.equal(result.exit, 0);
  assert.equal(calls[1].cursor, 'opaque/cursor');
  assert.deepEqual(calls[0].locale, calls[1].locale);
  assert.deepEqual(result.records[0].counts, [1, 1]);
  assert.ok(!JSON.stringify(result.records).includes('opaque/cursor'));
});

test('the probe retries sparse controls and reports missing continuation separately', async () => {
  const queries = [];
  const { exit, records } = await probe(async ({ query }) => {
    queries.push(query);
    return page([song('one')]);
  });
  assert.equal(exit, 2);
  assert.deepEqual(queries, ['Imagine Dragons', 'Coldplay']);
  assert.equal(records[0].reason, 'no-continuation');
  assert.equal(records[0].outcome, 'unavailable');
});

test('contract failures take precedence over unavailable evidence', async () => {
  const { exit, records } = await probe(async ({ kind, cursor }) => {
    if (kind === 'artist') return { ok: false, error: { status: 429, code: 'rate-limited' } };
    return cursor ? page([song('one')]) : page([song('one')], 'first');
  }, ['search-artist', 'page-song']);
  assert.equal(exit, 1);
  assert.deepEqual(records.map(record => record.outcome), ['unavailable', 'contract-failure']);
  assert.equal(records[0].status, 429);
});
