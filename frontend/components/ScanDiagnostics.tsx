import { FormEvent, useEffect, useRef, useState } from 'react';
import axios from 'axios';
import type { ScanSummary, TickerDiagnostic } from '../lib/scan-results';
import type { ScanHistory, ScanSlot } from '../lib/scan-history';

const labels: Record<string, string> = {
  passed: 'Matched',
  not_in_universe: 'Ticker was outside this scan’s stock list',
  wrong_market: 'Ticker belongs to a different market',
  no_data: 'Yahoo returned no usable price data',
  incomplete_candle: 'Yahoo returned incomplete candle data after retry',
  fetch_error: 'Price download failed',
  rate_limited: 'Price download may have been throttled',
  insufficient_history: 'Insufficient history for this lookback',
  anchor_age_excludes_window: 'Minimum anchor age excludes the entire lookback',
  no_post_anchor_data: 'No candle after the anchor',
  avwap_unavailable: 'AVWAP unavailable',
  calculation_error: 'Could not evaluate this lookback',
  no_sustained_breakout: 'No breakout met the sustain and tolerance rules',
  failed_attempts: 'Too many failed attempts',
  turnover: 'Turnover below minimum',
  outside_ceiling: 'Latest close outside the breakout range',
  crosses: 'Too many separate stretches below AVWAP',
  outside_proximity: 'Latest close outside the pullback band',
};
const fmt = (value?: number | null) => typeof value === 'number' ? value.toLocaleString('en-IN', { maximumFractionDigits: 4 }) : '—';
const button = { margin: '4px 8px 4px 0', padding: '6px 10px', cursor: 'pointer' };
const field = { margin: '4px 8px 4px 0', padding: '6px', maxWidth: '100%' };

export function Coverage({ summary }: { summary: ScanSummary }) {
  const { coverage, universe, settings } = summary;
  return (
    <div style={{ margin: '10px 0', lineHeight: 1.6 }}>
      <div>{coverage.evaluated} of {coverage.requested} tickers evaluated · {coverage.skipped} skipped</div>
      {Boolean(coverage.incomplete_candle || coverage.recovered_symbols) &&
        <div>{coverage.incomplete_candle ?? 0} tickers skipped for incomplete candles · {coverage.recovered_symbols ?? 0} recovered
          {Boolean(coverage.nse_recovered_symbols) && ` · ${coverage.nse_recovered_symbols} from official NSE candles`}</div>}
      {(coverage.skipped > 0 || coverage.incomplete_checks > 0) &&
        <div>Partial coverage · {coverage.incomplete_checks} evaluated tickers had incomplete lookbacks.</div>}
      <details>
        <summary>Settings used and stock list changes</summary>
        <ul>
          {Object.entries(settings).map(([key, value]) => (
            <li key={key}>{key.replace(/_/g, ' ')}{' '}
              {Array.isArray(value) ? value.join(', ') :
                (key === 'ceiling' || key === 'tolerance_below_avwap') && typeof value === 'number'
                  ? `${fmt(value * 100)}%` : value}</li>
          ))}
        </ul>
        <div>{universe.refreshed_at ? `Exchange list refreshed ${universe.refreshed_at}` : 'Using the bundled stock list'}</div>
        <div style={{ overflowWrap: 'anywhere' }}>
          {(['added', 'removed', 'unmapped'] as const).map((key) => universe[key]?.length ? (
            <details key={key}><summary>{universe[key]?.length} {key}</summary>{universe[key]?.join(', ')}</details>
          ) : null)}
        </div>
      </details>
    </div>
  );
}

const slotNames: Record<ScanSlot, string> = {
  'daily-breakout': 'Daily Breakout', 'daily-pullback': 'Daily Pullback',
  'weekly-breakout': 'Weekly Breakout', 'weekly-pullback': 'Weekly Pullback',
};
const slotOrder = Object.keys(slotNames) as ScanSlot[];
const dateLabel = (date: string) => new Date(date + 'T00:00:00Z').toLocaleDateString('en-GB', {
  day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC',
});
const timeLabel = (timestamp: string) => new Date(timestamp).toLocaleTimeString('en-IN', {
  hour: '2-digit', minute: '2-digit', second: '2-digit', timeZone: 'Asia/Kolkata',
});

export default function ScanDiagnostics({ initialId }: { initialId?: string }) {
  const [manualId, setManualId] = useState(initialId ?? '');
  const [mode, setMode] = useState<'history' | 'direct'>(initialId ? 'direct' : 'history');
  const [history, setHistory] = useState<ScanHistory>();
  const [historyLoading, setHistoryLoading] = useState(true);
  const [historyError, setHistoryError] = useState('');
  const [revision, setRevision] = useState(0);
  const [date, setDate] = useState('');
  const [slot, setSlot] = useState<ScanSlot>();
  const [selectedId, setSelectedId] = useState('');
  const directTouched = useRef(false);
  const [ticker, setTicker] = useState('');
  const [result, setResult] = useState<{ diagnostic: TickerDiagnostic; summary: ScanSummary }>();
  const [error, setError] = useState('');
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setHistoryLoading(true);
    setHistoryError('');
    axios.get<ScanHistory>('/api/scan-history').then(({ data }) => {
      if (cancelled) return;
      if (!data || !Array.isArray(data.scans)) throw new Error('Invalid history response');
      setHistory(data);
      const linked = data.scans.find(scan => scan.jobId === initialId);
      const first = linked ?? data.scans[0];
      if (first) {
        setDate(first.date);
        setSlot(first.slot);
        setSelectedId(first.jobId);
      }
      // Keep an explicit report-card ID usable even when no archive entry exists.
      if (linked && !directTouched.current) setMode('history');
    }).catch(() => {
      if (!cancelled) setHistoryError('Could not load saved scan dates. Retry or enter a known scan ID.');
    }).finally(() => {
      if (!cancelled) setHistoryLoading(false);
    });
    return () => { cancelled = true; };
    // Retry and a newly opened linked report reload the archive.
  }, [revision, initialId]);

  const scans = history?.scans ?? [];
  const dates = Array.from(new Set(scans.map(scan => scan.date)));
  const availableSlots = slotOrder.filter(name => scans.some(scan => scan.date === date && scan.slot === name));
  const choices = scans.filter(scan => scan.date === date && scan.slot === slot);
  const selected = choices.find(scan => scan.jobId === selectedId) ?? choices[0];
  const id = mode === 'direct' ? manualId.trim() : selected?.jobId ?? '';
  function resetResult() { setResult(undefined); setError(''); }
  function chooseDate(value: string) {
    setDate(value);
    const candidates = scans.filter(scan => scan.date === value);
    const nextSlot = slot && candidates.some(scan => scan.slot === slot) ? slot : slotOrder.find(name => candidates.some(scan => scan.slot === name));
    setSlot(nextSlot);
    setSelectedId(candidates.find(scan => scan.slot === nextSlot)?.jobId ?? '');
    resetResult();
  }
  function chooseSlot(value: ScanSlot) {
    setSlot(value);
    setSelectedId(scans.find(scan => scan.date === date && scan.slot === value)?.jobId ?? '');
    resetResult();
  }

  async function lookup(event: FormEvent) {
    event.preventDefault();
    if (!id || !ticker.trim()) return;
    directTouched.current = true;
    setLoading(true);
    setError('');
    setResult(undefined);
    try {
      const response = await axios.get('/api/ticker-check', {
        params: { jobId: id.trim(), ticker: ticker.trim() },
      });
      setResult(response.data);
    } catch (err) {
      setError(axios.isAxiosError(err) ? err.response?.data?.error ?? 'Could not load the report.' : 'Could not load the report.');
    } finally {
      setLoading(false);
    }
  }

  const diagnostic = result?.diagnostic;
  const settings = result?.summary.settings;
  const isPullback = settings && 'proximity_low_pct' in settings;
  const units = result?.summary.lookback_unit === 'candles' || isPullback ? 'candles' : result?.summary.timeframe === 'daily' ? 'calendar days'
    : result?.summary.timeframe === 'weekly' ? 'calendar weeks' : 'calendar months';
  const currency = result && ['NYSE', 'NASDAQ'].includes(result.summary.market) ? 'USD' : 'INR';
  return (
    <section style={{ padding: '12px 0', lineHeight: 1.5 }}>
      <h2>Why did this stock miss?</h2>
      <form onSubmit={lookup}>
        {mode === 'history' ? <>
          <label>Saved scan date <select required value={date} disabled={historyLoading || loading || !dates.length} onChange={e => chooseDate(e.target.value)}>
            {!dates.length && <option value="">{historyLoading ? 'Loading dates…' : 'No saved dates'}</option>}
            {dates.map(value => <option key={value} value={value}>{dateLabel(value)}</option>)}
          </select></label>
          <label>Scan name <select required value={slot ?? ''} disabled={historyLoading || loading || !availableSlots.length} onChange={e => chooseSlot(e.target.value as ScanSlot)}>
            {!availableSlots.length && <option value="">Choose a saved date</option>}
            {availableSlots.map(name => <option key={name} value={name}>{slotNames[name]}</option>)}
          </select></label>
          {choices.length > 1 && <label>Saved run <select value={selected?.jobId ?? ''} disabled={loading} onChange={e => { setSelectedId(e.target.value); resetResult(); }}>
            {choices.map((scan, i) => <option key={scan.jobId} value={scan.jobId}>{scan.startedAt ? timeLabel(scan.startedAt) + ' IST' : 'Archived run ' + (choices.length - i)}{i === 0 ? ' (latest)' : ''}</option>)}
          </select></label>}
        </> : <label>Scan ID <input required disabled={loading} style={field} value={manualId} onChange={e => { directTouched.current = true; setManualId(e.target.value); resetResult(); }} /></label>}
        <label>Ticker <input required disabled={loading} style={field} value={ticker} placeholder="NSE:SBIN" onChange={e => { setTicker(e.target.value); resetResult(); }} /></label>
        <button style={button} disabled={loading || !id || !ticker.trim()}>{loading ? 'Checking…' : 'Check ticker'}</button>
      </form>
      {mode === 'history' && selected && <p>{dateLabel(selected.date)} · {slotNames[selected.slot]}{selected.startedAt ? ' · ' + timeLabel(selected.startedAt) + ' IST' : ' · Recorded report date'}{selected.archiveDate !== selected.date && ' (CSV date ' + dateLabel(selected.archiveDate) + ')'}. Uses saved diagnostics, not a new scan.</p>}
      {historyError && <p role="alert">{historyError} <button type="button" disabled={historyLoading || loading} onClick={() => setRevision(value => value + 1)}>Retry dates</button></p>}
      {!historyLoading && !historyError && !scans.length && <p>No archived dated diagnostics are available yet. Use a known scan ID if you have one.</p>}
      <p><button type="button" disabled={loading} onClick={() => { directTouched.current = true; setMode(mode === 'history' ? 'direct' : 'history'); if (mode === 'history' && selected) setManualId(selected.jobId); resetResult(); }}>{mode === 'history' ? 'Use scan ID instead (advanced)' : 'Choose by saved date & scan name'}</button></p>
      {mode === 'history' && Boolean(history?.ambiguousFolders) && <p>Some archived scans have conflicting report dates and are not listed. Use their known scan ID to inspect them directly.</p>}
      {error && <p role="alert">{error}</p>}
      {diagnostic && settings && result && (
        <div aria-live="polite">
          {diagnostic.candle_issue && (
            <p>
              {diagnostic.candle_recovery_source === 'nse' ? 'Recovered from the official NSE candle.' :
                diagnostic.candle_recovered ? 'Recovered on retry.' : 'Incomplete candle.'}
              {' '}{diagnostic.candle_issue.date} · Invalid fields {diagnostic.candle_issue.invalid_fields.join(', ')}
              {' '}· Raw close {fmt(diagnostic.candle_issue.raw_close)} · Adjusted close {fmt(diagnostic.candle_issue.adjusted_close)}
              {' '}· Volume {fmt(diagnostic.candle_issue.volume)}
            </p>
          )}
          {diagnostic.status !== 'evaluated' ? <p>{labels[diagnostic.status] ?? diagnostic.status}</p> : (
            <>
              <p>{diagnostic.bars} candles available{diagnostic.latest_candle && ` through ${diagnostic.latest_candle}`}. Each row shows the first rule that blocked the match.</p>
              <div style={{ overflowX: 'auto' }}>
                <table style={{ minWidth: '580px', width: '100%', textAlign: 'left' }}>
                  <thead><tr><th>Lookback</th><th>Outcome</th><th>Price / AVWAP</th><th>Turnover ({currency})</th><th>{isPullback ? 'Crosses' : 'Failed attempts'}</th></tr></thead>
                  <tbody>{Object.entries(diagnostic.periods ?? {}).map(([period, check]) => (
                    <tr key={period}>
                      <td>{period} {units}{check.history_short && ' (short history)'}</td>
                      <td>{labels[check.status] ?? check.status}{check.anchor && <div>Anchor {check.anchor}</div>}
                        {check.status === 'no_sustained_breakout' && typeof check.crossings === 'number' &&
                          <small>{check.crossings} crossings · {check.sustain_failures} failed sustain · {check.tolerance_failures} failed tolerance · {check.pending_crossings} too recent</small>}
                      </td>
                      <td>{fmt(check.close)} / {fmt(check.avwap)}
                        {typeof check.distance_pct === 'number' && <div>{fmt(check.distance_pct)}%</div>}</td>
                      <td>{fmt(check.turnover)} <small>min {fmt(Number(settings.min_turnover))}</small></td>
                      <td>{fmt(isPullback ? check.crosses : check.failed_attempts)} <small>max {fmt(Number(isPullback ? settings.max_brief_crosses : settings.max_failed_attempts))}</small></td>
                    </tr>
                  ))}</tbody>
                </table>
              </div>
              <p>{isPullback
                ? `Range ${settings.proximity_low_pct}% to ${settings.proximity_high_pct}% · Minimum anchor age ${settings.min_periods_old} candles`
                : `Sustain ${settings.sustain_periods} candles · Tolerance ${fmt(Number(settings.tolerance_below_avwap) * 100)}% · Latest close above AVWAP and within ${fmt(Number(settings.ceiling) * 100)}%`}</p>
            </>
          )}
          <Coverage summary={result.summary} />
        </div>
      )}
    </section>
  );
}
