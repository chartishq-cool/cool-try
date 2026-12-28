import { useEffect, useState } from 'react';
import axios from 'axios';
import type { UniverseMarket, UniverseStatus } from '../lib/universe-status';

const statusLabels: Record<UniverseMarket['freshness'], string> = {
  fresh: 'Current', stale: 'Refresh overdue', failed: 'Last refresh failed', bundled: 'Bundled list', unavailable: 'Unavailable',
};
const reasons: Record<string, string> = {
  source_unavailable: 'The exchange feed could not be reached.',
  directory_rejected: 'The downloaded list did not pass validation.',
  refresh_error: 'The refresh could not be completed.',
};
const indiaTime = (value: string) => new Intl.DateTimeFormat('en-IN', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata',
}).format(new Date(value)) + ' IST';

function MarketCard({ market }: { market: UniverseMarket }) {
  const failed = market.freshness === 'failed';
  return (
    <article className="argus-run-card">
      <div className="argus-card-head">
        <h3>{market.market}</h3>
        <span className="argus-status-chip" style={{ color: market.freshness === 'fresh' ? '#00FF88'
          : failed || market.freshness === 'unavailable' ? '#FF4466' : undefined }}>
          {statusLabels[market.freshness]}
        </span>
      </div>
      <div className="argus-card-total">
        <strong>{market.count === null ? '—' : market.count.toLocaleString('en-IN')}</strong>
        <span>saved symbols</span>
      </div>
      <div className="argus-muted">Source: {market.source}</div>
      <div>Last successful refresh: {market.refreshedAt ? indiaTime(market.refreshedAt) : 'No verified refresh'}</div>
      {market.attemptedAt && (!market.refreshedAt || market.attemptedAt !== market.refreshedAt || failed)
        && <div>Last attempt: {indiaTime(market.attemptedAt)}</div>}
      {market.attemptUnavailable && <div className="argus-muted">Latest attempt status could not be verified.</div>}
      {failed && <div className="argus-muted">{reasons[market.attemptReason ?? ''] ?? 'The refresh could not be completed.'}
        {' '}{market.refreshedAt ? 'Using the previous successful list.' : 'Using the original bundled list.'}</div>}
      <div className="argus-muted">Schedule: {market.market === 'NSE' ? 'Mon–Fri, 1:30 AM IST' : 'Sunday, 1:45 AM IST'}</div>
      {market.refreshedAt && <div style={{ display: 'grid', gap: 8, overflowWrap: 'anywhere' }}>
        <div>Last successful refresh changes: <strong style={{ color: '#00FF88' }}>+{market.added.length}</strong>
          {' · '}<strong style={{ color: '#FF4466' }}>−{market.removed.length}</strong>
          {' · '}{market.unmapped.length} unsupported</div>
        {([['added', 'Added'], ['removed', 'Removed'], ['unmapped', 'Unsupported formats']] as const).map(([key, label]) =>
          market[key].length > 0 ? <details key={key}><summary>{label} ({market[key].length})</summary>
            <div className="argus-id" style={{ maxHeight: '220px', overflowY: 'auto' }}>{market[key].join(', ')}</div>
          </details> : null)}
      </div>}
    </article>
  );
}

export default function StockUniverse() {
  const [data, setData] = useState<UniverseStatus>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(false);
  const [revision, setRevision] = useState(0);
  useEffect(() => {
    const request = new AbortController();
    setBusy(true);
    setError(false);
    void axios.get<UniverseStatus>('/api/universe-status', { signal: request.signal }).then(({ data }) => {
      if (!request.signal.aborted) {
        if (!Array.isArray(data?.markets) || data.markets.length !== 4) throw Error('Invalid universe status');
        setData(data);
      }
    }).catch(() => { if (!request.signal.aborted) setError(true); })
      .finally(() => { if (!request.signal.aborted) setBusy(false); });
    return () => request.abort();
  }, [revision]);
  return (
    <>
      <div className="argus-section-head">
        <div><h1>Stock universe</h1><p>Current exchange lists used by new scans, not the historical list saved with a scan report.</p></div>
        <button type="button" className="argus-btn" disabled={busy} onClick={() => setRevision(v => v + 1)}>
          {busy ? 'Checking…' : 'Refresh displayed status'}
        </button>
      </div>
      <p className="argus-muted">NSE refreshes before the weekday scheduled scans. BSE, NASDAQ and NYSE refresh weekly.
        {' '}GitHub may queue jobs; overdue status allows a two-hour grace period. Failed refreshes leave the previous list intact.
        {' '}This page is read-only; checking status never starts a scan or updates an exchange list.</p>
      {error && <p className="argus-feed-note" role="status">Could not load the saved lists. {data ? 'Showing the last status loaded in this session.' : 'Try refreshing displayed status.'}</p>}
      {busy && !data && <p className="argus-feed-note" role="status">Checking saved stock lists…</p>}
      {data && <div className="argus-run-grid" aria-label="Exchange stock lists">
        {data.markets.map(market => <MarketCard key={market.market} market={market} />)}
      </div>}
    </>
  );
}
