/* Run with: node --test tests/scan-history.test.cjs */
const assert = require('node:assert/strict');
const test = require('node:test');
const ts = require('typescript');
const fs = require('node:fs');
const axios = require('axios');
// The app's TS is compiled by Next.js; transpile only test imports on demand.
require.extensions['.ts'] = (module, file) => module._compile(
  ts.transpileModule(fs.readFileSync(file, 'utf8'), { compilerOptions: {
    module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2020, esModuleInterop: true,
  } }).outputText, file
);
const { savedScansFromTree, withWorkflowDates, getScanHistory } = require('../lib/scan-history');
const folder = (id, timeframe, strategy, day = '25nov2026') =>
  ['summary.json', 'tickers-00.json', 'nse_' + strategy + '_' + timeframe + '_' + day + '.csv']
    .map(filename => ({ path: id + '/' + filename, type: 'blob', sha: 'fixture' }));
const nov25 = [
  ...folder('45554875323-breakout', 'daily', 'breakout'),
  ...folder('45554875323-pullback', 'daily', 'pullback'),
  ...folder('45555435385-breakout', 'weekly', 'breakout'),
  ...folder('45555435385-pullback', 'weekly', 'pullback'),
];
test('historical Nov 25 reports map all four scan names to their archived IDs', () => {
  const result = withWorkflowDates(savedScansFromTree(nov25), [
    { id: 45554875323, run_started_at: '2026-11-25T05:37:32Z' },
    { id: 45555435385, run_started_at: '2026-11-25T05:42:29Z' },
  ]);
  assert.deepEqual(result.scans.map(s => [s.slot, s.date, s.jobId]), [
    ['daily-breakout', '2026-11-25', '45554875323-breakout'],
    ['daily-pullback', '2026-11-25', '45554875323-pullback'],
    ['weekly-breakout', '2026-11-25', '45555435385-breakout'],
    ['weekly-pullback', '2026-11-25', '45555435385-pullback'],
  ]);
  assert.ok(result.scans.every(s => s.dateSource === 'workflow'));
});
test('invalid, incomplete, conflicting, non-numeric and mismatched folders are excluded', () => {
  const entries = [
    ...nov25,
    ...folder('1-breakout', 'daily', 'breakout', '31nov2026'),
    ...folder('2-breakout', 'daily', 'pullback'),
    ...folder('3-breakout', 'daily', 'breakout').slice(1),
    ...folder('4-breakout', 'daily', 'breakout').filter(e => !e.path.includes('tickers-')),
    ...folder('legacy-breakout', 'daily', 'breakout'),
    ...folder('5-breakout', 'daily', 'breakout'),
    ...folder('5-breakout', 'daily', 'breakout', '26nov2026').slice(-1),
  ];
  const result = savedScansFromTree(entries);
  assert.equal(result.scans.length, 4);
  assert.equal(result.ambiguousFolders, 1);
});
test('latest-by-ID is deterministic even without metadata; IST date and fallback are explicit', () => {
  const entries = [
    ...folder('999-breakout', 'daily', 'breakout'), ...folder('1000-breakout', 'daily', 'breakout'),
    ...folder('1001-breakout', 'daily', 'breakout'), ...folder('1002-breakout', 'daily', 'breakout'),
  ];
  const result = withWorkflowDates(savedScansFromTree(entries), [
    { id: 1001, run_started_at: '2026-11-25T20:00:00Z' },
    { id: 1002, run_started_at: '2026-12-25T20:00:00Z' },
  ]);
  assert.deepEqual(result.scans.map(s => s.jobId), ['1001-breakout', '1002-breakout', '1000-breakout', '999-breakout']);
  assert.equal(result.scans[0].date, '2026-11-26');
  assert.equal(result.scans[0].archiveDate, '2026-11-25');
  assert.equal(result.scans[1].dateSource, 'archive');
});
test('truncated archive fails, workflow failure remains usable, successful history is coalesced and cached', async () => {
  const original = axios.get;
  let truncate = true, requests = 0;
  axios.get = async (url, config) => {
    requests++;
    if (url.includes('/contents/backend')) return { data: [{ name: 'results', sha: 'results', type: 'dir' }] };
    if (url.endsWith('/git/trees/results')) return { data: { tree: [{ path: 'runs', sha: 'runs', type: 'tree' }] } };
    if (url.endsWith('/git/trees/runs')) return { data: { tree: nov25, truncated: truncate } };
    if (url.includes('/actions/')) throw Error('Actions unavailable');
    throw Error('Unexpected request ' + url);
  };
  try {
    await assert.rejects(getScanHistory('test/repo', 'test'), /incomplete/);
    truncate = false;
    const [a, b] = await Promise.all([getScanHistory('test/repo', 'test'), getScanHistory('test/repo', 'test')]);
    assert.equal(a.scans.length, 4);
    assert.deepEqual(a, b);
    assert.ok(a.scans.every(s => s.dateSource === 'archive'));
    const before = requests;
    await getScanHistory('test/repo', 'test');
    assert.equal(requests, before);
  } finally { axios.get = original; }
});
