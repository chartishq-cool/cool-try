import axios from 'axios';
import { getGitHubAuthHeaders } from './github';

export const MARKET_NAMES = ['NSE', 'BSE', 'NASDAQ', 'NYSE'] as const;
export type MarketName = typeof MARKET_NAMES[number];
export type UniverseMarket = {
  market: MarketName;
  count: number | null;
  source: string;
  refreshedAt: string | null;
  attemptedAt: string | null;
  attemptOutcome: 'success' | 'failure' | null;
  attemptReason: string | null;
  freshness: 'fresh' | 'stale' | 'failed' | 'bundled' | 'unavailable';
  added: string[];
  removed: string[];
  unmapped: string[];
  attemptUnavailable?: boolean;
};
export type UniverseStatus = { markets: UniverseMarket[] };

const CACHE_MS = 60_000;
const HOUR = 3_600_000;
const SOURCE_LABELS: Record<string, string> = {
  'https://nsearchives.nseindia.com/content/equities/EQUITY_L.csv': 'Official NSE equity directory',
  'https://api.bseindia.com/BseIndiaAPI/api/ListofScripData_new/w?Group=&Scripcode=&segment=Equity&status=Active&scripName=': 'Official BSE active-equity directory',
  'https://assets.upstox.com/market-quote/instruments/exchange/BSE.json.gz': 'Validated Upstox BSE fallback',
  'https://www.nasdaqtrader.com/dynamic/symdir/nasdaqlisted.txt': 'Nasdaq Trader listed directory',
  'https://www.nasdaqtrader.com/dynamic/symdir/otherlisted.txt': 'Nasdaq Trader NYSE directory',
};

type JsonObject = Record<string, unknown>;
function object(value: unknown): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('Invalid stock-list data');
  return value as JsonObject;
}
function strings(value: unknown): string[] {
  if (!Array.isArray(value) || value.some(s => typeof s !== 'string' || !s.trim() || s.length > 100)) {
    throw Error('Invalid symbol list');
  }
  return Array.from(new Set(value));
}
function timestamp(value: unknown, now: number): string | null {
  if (typeof value !== 'string') return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && time > 0 && time <= now + 5 * 60_000 ? new Date(time).toISOString() : null;
}

// GitHub schedules are UTC. Give scheduled runs two hours of queue/processing
// grace; weekends do not make the Friday NSE snapshot stale on their own.
export function latestDue(market: MarketName, now: number): number {
  const threshold = now - 2 * HOUR;
  const day = new Date(threshold);
  for (let back = 0; back <= 7; back++) {
    const slot = new Date(Date.UTC(day.getUTCFullYear(), day.getUTCMonth(), day.getUTCDate() - back, 20, market === 'NSE' ? 0 : 15));
    const weekday = slot.getUTCDay();
    if ((market === 'NSE' ? weekday <= 4 : weekday === 6) && slot.getTime() <= threshold) return slot.getTime();
  }
  throw Error('Could not resolve stock-list schedule');
}
function unavailable(market: MarketName): UniverseMarket {
  return { market, count: null, source: 'Unavailable', refreshedAt: null, attemptedAt: null,
    attemptOutcome: null, attemptReason: null, freshness: 'unavailable', added: [], removed: [], unmapped: [] };
}
export function describeMarket(market: MarketName, payload: unknown, bundled: boolean,
  attemptPayload: unknown, now: number, attemptUnavailable = false): UniverseMarket {
  const data = object(payload);
  const list = strings(data.stocks ?? data[market.toLowerCase() + '_stocks']);
  if (!list.length) throw Error('Empty saved stock list');
  const suffix = typeof data.suffix === 'string' ? data.suffix : market === 'NSE' ? '.NS' : market === 'BSE' ? '.BO' : '';
  const count = new Set(list.map(s => suffix && !s.endsWith(suffix) ? s + suffix : s)).size;
  const refresh = !bundled ? object(data.refresh) : {};
  const refreshedAt = timestamp(refresh.refreshed_at, now);
  if (!bundled && !refreshedAt) throw Error('Missing successful refresh timestamp');
  let attemptedAt = refreshedAt;
  let attemptOutcome: UniverseMarket['attemptOutcome'] = refreshedAt ? 'success' : null;
  let attemptReason: string | null = null;
  if (attemptPayload !== undefined) {
    try {
      const attempt = object(attemptPayload);
      const time = timestamp(attempt.attempted_at, now);
      if (!time || (attempt.outcome !== 'success' && attempt.outcome !== 'failure')) throw Error('Invalid attempt');
      if (!refreshedAt || Date.parse(time) >= Date.parse(refreshedAt)) {
        // A "success" status cannot claim success without the corresponding snapshot.
        if (attempt.outcome === 'success' && time !== refreshedAt) throw Error('Inconsistent attempt');
        attemptedAt = time;
        attemptOutcome = attempt.outcome;
        attemptReason = typeof attempt.reason === 'string' ? attempt.reason : null;
      }
    } catch { attemptUnavailable = true; }
  }
  const freshness = attemptOutcome === 'failure' ? 'failed' : !refreshedAt ? 'bundled'
    : Date.parse(refreshedAt) < latestDue(market, now) ? 'stale' : 'fresh';
  return {
    market, count, source: bundled ? 'Original bundled list' : SOURCE_LABELS[String(refresh.source)] || 'Recorded exchange source',
    refreshedAt, attemptedAt, attemptOutcome, attemptReason, freshness, attemptUnavailable,
    added: bundled ? [] : strings(refresh.added),
    removed: bundled ? [] : strings(refresh.removed),
    unmapped: bundled ? [] : strings(refresh.unmapped),
  };
}

async function loadStatus(repo: string, token: string): Promise<UniverseStatus> {
  const base = 'https://api.github.com/repos/' + repo;
  const options = { headers: getGitHubAuthHeaders(token), timeout: 10_000, maxContentLength: 2_000_000 };
  const { data: directory } = await axios.get<Array<{ name: string; type: string; sha: string }>>(
    base + '/contents/backend/stock_lists', { ...options, params: { ref: 'main' } });
  if (!Array.isArray(directory)) throw Error('Invalid stock-list directory');
  const files = new Map(directory.filter(f => f.type === 'file' && /^[a-f0-9]{40}$/i.test(f.sha)).map(f => [f.name, f.sha]));
  async function read(sha: string): Promise<unknown> {
    const { data } = await axios.get<{ encoding: string; content: string }>(base + '/git/blobs/' + sha, options);
    if (data.encoding !== 'base64' || typeof data.content !== 'string') throw Error('Invalid blob');
    return JSON.parse(Buffer.from(data.content, 'base64').toString('utf8').replace(/^\uFEFF/, ''));
  }
  const now = Date.now();
  const markets = await Promise.all(MARKET_NAMES.map(async market => {
    try {
      const key = market.toLowerCase();
      const latest = files.get(key + '_latest.json');
      const sha = latest || files.get(key + '_stocks.json');
      if (!sha) return unavailable(market);
      const statusSha = files.get(key + '_status.json');
      // Read by immutable blob SHA from the same main-branch directory listing.
      const [stock, attempt] = await Promise.all([
        read(sha), statusSha ? read(statusSha).then(value => ({ value, error: false })).catch(() => ({ value: undefined, error: true }))
          : Promise.resolve({ value: undefined, error: false }),
      ]);
      return describeMarket(market, stock, !latest, attempt.value, now, attempt.error);
    } catch { return unavailable(market); }
  }));
  if (markets.every(m => m.freshness === 'unavailable')) throw Error('All stock lists unavailable');
  return { markets };
}

let cached: { repo: string; until: number; status: UniverseStatus } | undefined;
let inFlight: { repo: string; promise: Promise<UniverseStatus> } | undefined;
export function getUniverseStatus(repo: string, token: string): Promise<UniverseStatus> {
  if (cached?.repo === repo && cached.until > Date.now()) return Promise.resolve(cached.status);
  if (inFlight?.repo === repo) return inFlight.promise;
  const promise = loadStatus(repo, token).then(status => {
    if (status.markets.every(m => m.freshness !== 'unavailable' && !m.attemptUnavailable)) {
      cached = { repo, until: Date.now() + CACHE_MS, status };
    }
    return status;
  }).finally(() => { if (inFlight?.promise === promise) inFlight = undefined; });
  inFlight = { repo, promise };
  return promise;
}
