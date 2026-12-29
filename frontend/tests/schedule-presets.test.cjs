/* Run with: node --test tests/schedule-presets.test.cjs */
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
const { scheduledDefaults, settingsError } = require('../lib/scan-settings');
const handler = require('../pages/api/schedule-presets').default;

test('all scheduled visible defaults match the dispatcher', () => {
  for (const timeframe of ['daily', 'weekly']) {
    const common = { min_turnover: 10000000, anchor_periods: timeframe === 'daily'
      ? [180, 365, 550, 730, 900] : [52, 104, 156, 208, 260] };
    assert.deepEqual(scheduledDefaults('breakout', timeframe), {
      ...common, tolerance_below_avwap: 0.05, ceiling: 0.1,
      sustain_periods: timeframe === 'daily' ? 3 : 2, max_failed_attempts: 0,
    });
    assert.deepEqual(scheduledDefaults('pullback', timeframe), {
      ...common, proximity_low_pct: 0, proximity_high_pct: 2,
      max_brief_crosses: 3, min_periods_old: timeframe === 'daily' ? 20 : 5,
    });
    assert.equal(settingsError('breakout', timeframe, scheduledDefaults('breakout', timeframe)), undefined);
    assert.equal(settingsError('pullback', timeframe, scheduledDefaults('pullback', timeframe)), undefined);
  }
});

test('actual preset handler preserves effective defaults and explicit hidden controls without changing auth', async () => {
  const original = { get: axios.get, put: axios.put };
  const env = Object.fromEntries(['GITHUB_TOKEN', 'NEXT_PUBLIC_GITHUB_REPO', 'ARGUS_ACCESS_KEY'].map(key => [key, process.env[key]]));
  Object.assign(process.env, { GITHUB_TOKEN: 'test-token', NEXT_PUBLIC_GITHUB_REPO: 'test/repo', ARGUS_ACCESS_KEY: 'test-key' });
  let repo = {}, writes = 0;
  axios.get = async (url, options) => {
    assert.match(url, /\/contents\/backend\/schedule_presets\.json$/);
    assert.equal(options.params.ref, 'main');
    return { data: { sha: 'test-sha', content: Buffer.from(JSON.stringify(repo)).toString('base64') } };
  };
  axios.put = async (url, body) => {
    assert.match(url, /\/contents\/backend\/schedule_presets\.json$/);
    assert.equal(body.branch, 'main');
    assert.equal(body.sha, 'test-sha');
    repo = JSON.parse(Buffer.from(body.content, 'base64').toString('utf8'));
    writes++;
    return { data: {} };
  };
  const call = async (method, fields, key = 'test-key') => {
    const req = { method, headers: { 'x-argus-key': key }, query: fields, body: fields };
    const res = { code: 200, setHeader() {}, status(code) { this.code = code; return this; },
      json(data) { this.data = data; return this; }, end() { return this; } };
    await handler(req, res);
    return res;
  };
  try {
    for (const logic of ['breakout', 'pullback']) {
      for (const timeframe of ['daily', 'weekly']) {
        const request = { logic, timeframe };
        const loaded = await call('GET', request);
        assert.equal(loaded.code, 200);
        assert.deepEqual(loaded.data.defaults, scheduledDefaults(logic, timeframe));
        const saved = await call('PUT', { ...request, mode: 'default', params: loaded.data.defaults });
        assert.equal(saved.code, 200);
        assert.deepEqual(repo[timeframe + '-' + logic].defaults, loaded.data.defaults);
      }
    }
    const logic = 'pullback', timeframe = 'weekly';
    const request = { logic, timeframe };
    const visible = scheduledDefaults(logic, timeframe);
    const date = new Date();
    date.setUTCDate(date.getUTCDate() + 14);
    while ([0, 6].includes(date.getUTCDay())) date.setUTCDate(date.getUTCDate() + 1);
    const day = date.toISOString().slice(0, 10);
    date.setUTCDate(date.getUTCDate() + 7);
    const nextDay = date.toISOString().slice(0, 10);
    repo['weekly-pullback'] = {
      defaults: { ...visible, min_periods_old: 8, max_spell_candles: 7 },
      override: { date: day, params: { ...visible, min_periods_old: 9, max_spell_candles: 4 } },
    };
    const loaded = await call('GET', request);
    assert.equal(loaded.data.defaults.min_periods_old, 8);
    assert.equal(loaded.data.override.params.min_periods_old, 9);
    const saved = await call('PUT', { ...request, mode: 'default', params: visible });
    assert.equal(saved.code, 200);
    assert.equal(repo['weekly-pullback'].defaults.max_spell_candles, 7);
    assert.equal(repo['weekly-pullback'].override.params.max_spell_candles, 4);
    const updated = await call('PUT', { ...request, mode: 'override', date: day, params: visible });
    assert.equal(updated.code, 200);
    assert.equal(repo['weekly-pullback'].override.params.max_spell_candles, 4);
    const moved = await call('PUT', { ...request, mode: 'override', date: nextDay, params: visible });
    assert.equal(moved.code, 200);
    assert.equal(repo['weekly-pullback'].override.params.max_spell_candles, undefined);
    const clear = await call('PUT', { ...request, mode: 'clear' });
    assert.equal(clear.code, 200);
    assert.equal(repo['weekly-pullback'].override, undefined);
    assert.equal(repo['weekly-pullback'].defaults.max_spell_candles, 7);
    repo['weekly-breakout'].defaults.fresh_confirmed_bars = 5;
    const breakout = await call('PUT', { logic: 'breakout', timeframe, mode: 'default', params: scheduledDefaults('breakout', timeframe) });
    assert.equal(breakout.code, 200);
    assert.equal(repo['weekly-breakout'].defaults.fresh_confirmed_bars, 5);
    const prior = writes;
    assert.equal((await call('PUT', { ...request, mode: 'default', params: { ...visible, min_periods_old: -1 } })).code, 400);
    assert.equal((await call('GET', request, 'wrong-key')).code, 401);
    assert.equal(writes, prior);
  } finally {
    Object.assign(axios, original);
    for (const [key, value] of Object.entries(env)) value === undefined ? delete process.env[key] : process.env[key] = value;
  }
});
