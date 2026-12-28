/* Run with: node --test tests/universe-status.test.cjs */
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const fs = require('node:fs');
const axios = require('axios');
require.extensions['.ts'] = (module, file) => module._compile(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText, file
);
const { describeMarket, latestDue, getUniverseStatus } = require('../lib/universe-status');
const now = Date.parse('2026-12-28T12:00:00Z');
const snap = (refreshedAt = '2026-12-27T20:35:00Z') => ({
  stocks: ['ABC.NS','BCD.NS'], refresh: {
    source: 'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv',
    refreshed_at: refreshedAt, added: ['ABC.NS'], removed: ['NEW.NS'], unmapped: [],
  },
});
test('weekday deadline honors weekends and a two-hour grace period', () => {
  assert.equal(new Date(latestDue('NSE', Date.parse('2026-12-27T21:00:00Z'))).toISOString(), '2026-12-24T20:00:00.000Z');
  assert.equal(new Date(latestDue('NSE', now)).toISOString(), '2026-12-27T20:00:00.000Z');
  assert.equal(new Date(latestDue('BSE', now)).toISOString(), '2026-12-26T20:15:00.000Z');
  assert.equal(describeMarket('NSE', snap(), false, undefined, now).freshness, 'fresh');
  assert.equal(describeMarket('NSE', snap('2026-11-20T01:30:28Z'), false, undefined, now).freshness, 'stale');
});
test('legacy snapshots, bundled lists, failed attempts, and malformed statuses', () => {
  const list = describeMarket('NSE', snap(), false, { attempted_at: '2026-12-28T01:45:00Z', outcome: 'failure', reason: 'source_unavailable' }, now);
  assert.equal(list.freshness, 'failed');
  assert.equal(list.count, 2);
  assert.equal(list.refreshedAt, '2026-12-27T20:35:00.000Z');
  assert.deepEqual(list.removed, ['NEW.NS']);
  const bundled = describeMarket('BSE', { bse_stocks: ['A','A.BO','B.BO'] }, true, undefined, now);
  assert.equal(bundled.freshness, 'bundled'); assert.equal(bundled.count, 2); assert.equal(bundled.refreshedAt, null);
  const priorAttempt = describeMarket('NSE', snap(), false, { attempted_at: '2026-12-25T01:00:00Z', outcome: 'failure' }, now);
  assert.equal(priorAttempt.freshness, 'fresh');
  const inconsistent = describeMarket('NSE', snap(), false, { attempted_at: '2026-12-28T01:00:00Z', outcome: 'success' }, now);
  assert.equal(inconsistent.attemptUnavailable, true);
  assert.throws(() => describeMarket('NSE', { stocks: [] }, false, undefined, now), /Empty/);
  assert.throws(() => describeMarket('NSE', snap('not a date'), false, undefined, now), /timestamp/);
});
test('coalesced reads use a coherent immutable directory listing; partial failure is not cached', async () => {
  const original = axios.get;
  const fixtures = [
    ['nse_latest.json', snap('2026-01-01T00:00:00Z')],
    ['bse_stocks.json', { bse_stocks: ['A.BO','B.BO','C.BO'] }],
    ['nasdaq_latest.json', { ...snap('2026-01-01T00:00:00Z'), stocks: ['AA','BB','CC','DD'] }],
    ['nyse_latest.json', { ...snap('2026-01-01T00:00:00Z'), stocks: ['AA','BB','CC','DD','EE'] }],
  ];
  const entries = fixtures.map(([name], i) => ({ name, type: 'file', sha: i.toString(16).padStart(40, '0') }));
  const blobs = new Map(entries.map((e,i) => [e.sha, JSON.stringify(fixtures[i][1])]));
  let calls = 0, broken = false;
  axios.get = async url => {
    calls++;
    if (url.endsWith('/contents/backend/stock_lists')) return { data: entries };
    const blob = blobs.get(url.split('/').at(-1));
    if (!blob || (broken && url.endsWith(entries.find(e => e.name === 'bse_stocks.json').sha))) throw Error('offline');
    return { data: { encoding: 'base64', content: Buffer.from(blob).toString('base64') } };
  };
  try {
    const [a,b] = await Promise.all([getUniverseStatus('fixture/repo','x'), getUniverseStatus('fixture/repo','x')]);
    assert.deepEqual(a, b); assert.equal(calls, 5);
    assert.deepEqual(a.markets.map(m => [m.market,m.count]), [['NSE',2],['BSE',3],['NASDAQ',4],['NYSE',5]]);
    assert.equal(a.markets[1].freshness,'bundled');
    await getUniverseStatus('fixture/repo','x'); assert.equal(calls,5);
    broken = true;
    const partial = await getUniverseStatus('broken/repo','x');
    assert.equal(partial.markets[1].freshness,'unavailable');
    assert.equal(partial.markets[0].count,2);
    const before = calls;
    await getUniverseStatus('broken/repo','x'); assert.ok(calls > before);
  } finally { axios.get = original; }
});
test('endpoint refuses non-GET requests before any remote work', async () => {
  const handler = require('../pages/api/universe-status').default;
  const headers = {};
  const response = { setHeader(k,v) { headers[k] = v; }, status(n) { this.code = n; return this; }, end() {} };
  await handler({ method: 'POST' }, response);
  assert.equal(response.code, 405); assert.equal(headers.Allow, 'GET');
});
