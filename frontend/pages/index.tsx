import { useState, CSSProperties, useEffect, useRef } from 'react';
import axios from 'axios';
import ScanDiagnostics, { Coverage } from '../components/ScanDiagnostics';
import StockUniverse from '../components/StockUniverse';
import type { ScanSummary } from '../lib/scan-results';

interface ScanResults {
  jobId?: string;
  startedAt?: string;
  strategy?: string;
  summary?: ScanSummary;
  total: number;
  pure?: number;
  retry?: number;
  symbols: string[];
  csvFile?: string;
  downloadUrl?: string;
}

// ─── Design tokens ────────────────────────────────────────────────────────────
const C = {
  bgVoid:       '#060A0D',
  bgBase:       '#0B1014',
  bgSurface:    '#0F161B',
  bgRaised:     '#141D23',
  bgElevated:   '#1A2530',
  borderDim:    '#1C2A33',
  borderStd:    '#213040',
  borderAccent: 'rgba(0, 255, 136, 0.35)',
  green:        '#00FF88',
  greenDim:     '#00CC6A',
  greenMuted:   'rgba(0, 255, 136, 0.12)',
  greenGlow:    'rgba(0, 255, 136, 0.18)',
  greenGlowLg:  'rgba(0, 255, 136, 0.08)',
  textPrimary:  '#D8EEE2',
  textSecondary:'#91AD9C',
  textMuted:    '#91AD9C',
  textLabel:    '#91AD9C',
  red:          '#FF4466',
  redBg:        'rgba(255, 68, 102, 0.08)',
  redBorder:    'rgba(255, 68, 102, 0.25)',
  fontDisplay:  "'Syne', sans-serif",
  fontMono:     "'Space Mono', monospace",
  fontUI:       '"Segoe UI", system-ui, -apple-system, Arial, sans-serif',
};

// ─── Dynamic anchor defaults per timeframe ───────────────────────────────────
const DEFAULT_ANCHORS: Record<string, string> = {
  daily:   '180,365,550,730,900',
  weekly:  '52,104,156,208,260',
  monthly: '12,36,60,84,120',
};

const styles: Record<string, CSSProperties> = {

  // ── Root: full viewport, no outer scroll ───────────────────────────────────
  page: {
    minHeight: '100vh', backgroundColor: C.bgVoid, color: C.textPrimary,
    fontFamily: C.fontUI, fontSize: '15px', lineHeight: 1.6,
  },

  // ── Top bar ────────────────────────────────────────────────────────────────
  topbar: {
    display: 'flex', alignItems: 'center', justifyContent: 'space-between',
    flexWrap: 'wrap', gap: '16px', padding: '20px clamp(16px, 4vw, 40px)',
    maxWidth: '1440px', margin: '0 auto',
  },
  topbarLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '12px',
  },
  logoMark: {
    width: '32px', height: '32px', border: `1px solid ${C.borderStd}`,
    borderRadius: '10px', backgroundColor: C.bgSurface, display: 'flex',
    alignItems: 'center', justifyContent: 'center', flexShrink: 0,
  },
  logoText: {
    fontFamily: C.fontDisplay, fontWeight: 700, fontSize: '21px',
    letterSpacing: '-0.02em', color: C.textPrimary,
  },
  logoSub: {
    fontSize: '13px', color: C.textSecondary,
  },
  topbarRight: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap',
    gap: '8px', fontSize: '14px', color: C.textSecondary,
  },
  statusDot: {
    width: '6px', height: '6px', borderRadius: '50%',
    backgroundColor: C.green, flexShrink: 0,
  },

  // ── Params bar: fixed, never scrolls ──────────────────────────────────────
  paramsBar: {
    backgroundColor: C.bgSurface, border: `1px solid ${C.borderStd}`,
    borderRadius: '10px', padding: '20px', margin: '0 auto',
    maxWidth: '1440px', width: '100%', boxSizing: 'border-box',
  },

  // Row 1: market / logic / timeframe / anchor / turnover / run
  paramsRow1: {
    display: 'flex', alignItems: 'flex-end', flexWrap: 'wrap', gap: '16px',
    width: '100%', padding: '0 0 16px',
  },

  // Row 2: logic-specific params
  paramsRow2: {
    display: 'flex', alignItems: 'flex-start', flexWrap: 'wrap',
    borderTop: `1px solid ${C.borderStd}`, paddingTop: '16px', marginTop: '4px',
    gap: '16px', color: C.textSecondary,
  },

  paramGroup: {
    display: 'flex', flexDirection: 'column', justifyContent: 'center',
    gap: '8px', minWidth: 0, maxWidth: '100%',
  },

  paramDivider: {
    display: 'none',
  },

  paramLabel: {
    fontSize: '14px', fontWeight: 500, color: C.textSecondary,
    fontFamily: C.fontUI,
  },

  // ── Inline segment control ─────────────────────────────────────────────────
  segInline: {
    display: 'flex', alignItems: 'center', flexWrap: 'wrap', gap: '4px',
    backgroundColor: C.bgRaised, border: `1px solid ${C.borderStd}`,
    borderRadius: '8px', padding: '4px',
  },

  segBtn: {
    padding: '8px 10px', border: 'none', borderRadius: '6px',
    backgroundColor: 'transparent', color: C.textSecondary, fontSize: '14px',
    fontFamily: C.fontUI, minHeight: '42px', fontWeight: 700, cursor: 'pointer',
    transition: 'background-color 150ms ease, color 150ms ease',
  },
  segBtnActive: {
    backgroundColor: C.bgElevated,
    color: C.green,
    boxShadow: `inset 0 0 0 1px ${C.borderAccent}`,
  },
  segBtnDisabled: {
    opacity: 0.28,
    cursor: 'not-allowed',
  },

  // ── Inline inputs ──────────────────────────────────────────────────────────
  inputInline: {
    padding: '9px 12px', backgroundColor: C.bgRaised,
    border: `1px solid ${C.borderStd}`, borderRadius: '8px',
    color: C.textPrimary, fontSize: '14px', fontFamily: C.fontUI,
    outline: 'none', width: '200px', maxWidth: '100%', height: '42px',
    transition: 'border-color 150ms ease, box-shadow 150ms ease', boxSizing: 'border-box',
  },
  inputInlineNarrow: {
    width: '140px',
  },

  // ── Run button inside params bar ───────────────────────────────────────────
  runButtonBar: {
    padding: '10px 20px', backgroundColor: C.green, color: C.bgVoid,
    border: 'none', borderRadius: '8px', fontSize: '14px', fontFamily: C.fontUI,
    fontWeight: 700, cursor: 'pointer', transition: 'opacity 150ms ease',
    display: 'flex', alignItems: 'center', justifyContent: 'center', gap: '8px', minHeight: '42px',
  },
  runButtonBarLoading: {
    backgroundColor: C.bgElevated,
    color: C.green,
    boxShadow: `inset 0 0 0 1px ${C.borderAccent}`,
    cursor: 'default',
  },

  // ── Results pane: scrollable, takes remaining height ──────────────────────
  resultsPane: {
    padding: '20px 16px 40px',
  },
  resultsPaneInner: {
    display: 'flex', flexDirection: 'column', gap: '16px',
    maxWidth: '1440px', margin: '0 auto',
  },

  // ── Panel (card style used in results) ────────────────────────────────────
  panel: {
    backgroundColor: C.bgSurface,
    border: `1px solid ${C.borderDim}`,
    borderRadius: '8px',
    overflow: 'hidden',
  },
  panelHeader: {
    padding: '12px 20px',
    borderBottom: `1px solid ${C.borderDim}`,
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
    backgroundColor: C.bgRaised,
  },
  panelHeaderDot: {
    width: '7px',
    height: '7px',
    borderRadius: '50%',
    backgroundColor: C.green,
    boxShadow: `0 0 8px ${C.greenGlow}`,
    flexShrink: 0,
  },
  panelTitle: {
    fontFamily: C.fontDisplay,
    fontWeight: 700,
    fontSize: '12px',
    letterSpacing: '0.04em',
    color: C.textPrimary,
    textTransform: 'uppercase' as const,
  },

  // ── Idle ──────────────────────────────────────────────────────────────────
  idleCard: {
    backgroundColor: C.bgSurface,
    border: `1px solid ${C.borderDim}`,
    borderRadius: '8px',
    padding: '60px 36px',
    display: 'flex',
    flexDirection: 'column' as const,
    alignItems: 'center',
    justifyContent: 'center',
    gap: '14px',
    textAlign: 'center' as const,
  },
  idleIcon: {
    width: '42px',
    height: '42px',
    border: `1px solid ${C.borderStd}`,
    borderRadius: '8px',
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    color: C.textMuted,
    fontSize: '18px',
    marginBottom: '4px',
  },
  idleTitle: {
    fontFamily: C.fontDisplay,
    fontWeight: 700,
    fontSize: '14px',
    color: C.textSecondary,
  },
  idleSub: {
    fontSize: '11px',
    color: C.textMuted,
    letterSpacing: '0.04em',
    maxWidth: '300px',
    lineHeight: '1.7',
  },

  // ── Loading ───────────────────────────────────────────────────────────────
  loadingCard: {
    backgroundColor: C.bgSurface, border: `1px solid ${C.borderStd}`,
    borderRadius: '10px', padding: '20px', display: 'flex',
    flexDirection: 'column', alignItems: 'center', gap: '16px',
  },
  loadingLabel: {
    fontFamily: C.fontDisplay, fontWeight: 700, fontSize: '18px', color: C.textPrimary,
  },
  loadingBar: {
    width: '100%',
    height: '2px',
    backgroundColor: C.bgElevated,
    borderRadius: '2px',
    overflow: 'hidden',
    position: 'relative' as const,
  },
  loadingBarFill: {
    position: 'absolute' as const,
    top: 0,
    left: '-40%',
    width: '40%',
    height: '100%',
    background: `linear-gradient(90deg, transparent, ${C.green}, transparent)`,
    animation: 'scan 1.6s ease-in-out infinite',
    boxShadow: `0 0 8px ${C.green}`,
  },
  loadingTime: {
    fontFamily: C.fontMono,
    fontSize: '28px',
    fontWeight: 700,
    color: C.green,
    letterSpacing: '-0.02em',
    fontVariantNumeric: 'tabular-nums',
  },
  loadingTimeSub: {
    fontSize: '13px', color: C.textSecondary,
  },

  // ── Error ──────────────────────────────────────────────────────────────────
  errorCard: {
    backgroundColor: C.bgSurface, border: `1px solid ${C.redBorder}`,
    borderRadius: '10px', padding: '16px', display: 'flex', gap: '12px', alignItems: 'flex-start',
  },
  errorIcon: {
    color: C.red,
    fontSize: '14px',
    flexShrink: 0,
    marginTop: '1px',
    letterSpacing: 0,
  },
  errorText: {
    fontSize: '14px',
    color: C.red,
    lineHeight: '1.6',
    fontFamily: C.fontUI,
  },

  // ── Results stats ──────────────────────────────────────────────────────────
  statsRow: {
    display: 'grid',
    gridTemplateColumns: 'repeat(3, 1fr)',
    gap: '10px',
  },
  statCard: {
    backgroundColor: C.bgRaised,
    border: `1px solid ${C.borderDim}`,
    borderRadius: '6px',
    padding: '14px 16px',
    display: 'flex',
    flexDirection: 'column' as const,
    gap: '4px',
  },
  statLabel: {
    fontSize: '10px',
    fontWeight: 700,
    letterSpacing: '0.1em',
    color: C.textMuted,
    textTransform: 'uppercase' as const,
  },
  statValue: {
    fontFamily: C.fontMono,
    fontSize: '26px',
    fontWeight: 700,
    color: C.green,
    letterSpacing: '-0.03em',
    fontVariantNumeric: 'tabular-nums',
    lineHeight: 1.1,
  },
  statValueNeutral: {
    color: C.textPrimary,
  },

  // ── Symbols panel ──────────────────────────────────────────────────────────
  symbolsHeader: {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    padding: '12px 20px',
    borderBottom: `1px solid ${C.borderDim}`,
    backgroundColor: C.bgRaised,
  },
  symbolsHeaderLeft: {
    display: 'flex',
    alignItems: 'center',
    gap: '10px',
  },
  symbolsBadge: {
    backgroundColor: C.greenMuted,
    border: `1px solid ${C.borderAccent}`,
    borderRadius: '4px',
    padding: '2px 8px',
    fontSize: '11px',
    fontFamily: C.fontMono,
    fontWeight: 700,
    color: C.green,
    letterSpacing: '0.04em',
  },
  symbolsTextarea: {
    width: '100%',
    minHeight: '110px',
    padding: '14px 16px',
    backgroundColor: C.bgVoid,
    border: 'none',
    borderBottom: `1px solid ${C.borderDim}`,
    color: C.green,
    fontFamily: C.fontMono,
    fontSize: '12px',
    lineHeight: '1.8',
    resize: 'none' as const,
    outline: 'none',
    letterSpacing: '0.03em',
  },
  symbolsActions: {
    display: 'grid',
    gridTemplateColumns: '1fr 1fr',
  },
  actionButton: {
    padding: '11px 16px', backgroundColor: 'transparent',
    border: 'none', borderTop: `1px solid ${C.borderDim}`, color: C.textSecondary,
    fontSize: '14px', fontFamily: C.fontUI, fontWeight: 600,
    letterSpacing: 0, textTransform: 'none', cursor: 'pointer',
    display: 'flex', alignItems: 'center', justifyContent: 'center',
    gap: '8px', transition: 'color 150ms ease',
  },
  actionButtonLeft: {
    borderRight: `1px solid ${C.borderDim}`,
  },
  noResults: {
    padding: '32px 20px',
    textAlign: 'center' as const,
    fontSize: '12px',
    color: C.textMuted,
    letterSpacing: '0.06em',
  },
};

// ─── Inline segment button ────────────────────────────────────────────────────
function SegBtn({
  label, value, current, onClick, disabled = false,
}: {
  label: string; value: string; current: string;
  onClick: (v: string) => void; disabled?: boolean;
}) {
  const isActive = value === current;
  return (
    <button
      type="button"
      disabled={disabled}
      aria-pressed={isActive}
      onClick={() => !disabled && onClick(value)}
      style={{
        ...styles.segBtn,
        ...(isActive ? styles.segBtnActive : {}),
        ...(disabled ? styles.segBtnDisabled : {}),
      }}
      onMouseEnter={e => {
        if (!isActive && !disabled)
          (e.currentTarget as HTMLButtonElement).style.color = C.textPrimary;
      }}
      onMouseLeave={e => {
        if (!isActive && !disabled)
          (e.currentTarget as HTMLButtonElement).style.color = C.textSecondary;
      }}
    >
      {label}
    </button>
  );
}

// ─── Inline input with focus glow ─────────────────────────────────────────────
function ParamInput({
  label, value, onChange, type = 'text', step, placeholder, narrow,
}: {
  label: string; value: string; onChange: (v: string) => void;
  type?: string; step?: string; placeholder?: string; narrow?: boolean;
}) {
  const [focused, setFocused] = useState(false);
  return (
    <div style={styles.paramGroup}>
      <label style={{ display: 'grid', gap: 8 }}>
        <span style={styles.paramLabel}>{label}</span>
        <input
          type={type}
          step={step}
          value={value}
          placeholder={placeholder}
          onChange={e => onChange(e.target.value)}
          onFocus={() => setFocused(true)}
          onBlur={() => setFocused(false)}
          style={{
            ...styles.inputInline,
            ...(narrow ? styles.inputInlineNarrow : {}),
            borderColor: focused ? C.borderAccent : C.borderStd,
            boxShadow: focused ? `0 0 0 3px ${C.greenGlowLg}` : 'none',
          }}
        />
        </label>
    </div>
  );
}

// ─── Persistence helpers ──────────────────────────────────────────────────────
const STORAGE_KEY = 'argus_last_scan';

function saveLastScan(scanResults: ScanResults, scanMarket: string, scanLogic: string, scanTimeframe: string): void {
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({ results: scanResults, market: scanMarket, logic: scanLogic, timeframe: scanTimeframe })
    );
  } catch (_) {}
}

function loadLastScan(): { results: ScanResults; market: string; logic: string; timeframe: string } | null {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    return raw ? JSON.parse(raw) : null;
  } catch (_) {
    return null;
  }
}

// ─── Published result presentation (never recalculates scanner signals) ───────
type WatchlistGroup = { label: string; symbols: string[] };
const unique = (symbols: string[]) => Array.from(new Set(symbols));
const count = (n?: number) => typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString('en-IN') : '—';
function reportGroups(scan: ScanResults): { groups: WatchlistGroup[]; published: boolean } {
  const watchlists = scan.summary?.watchlists;
  const valid = Array.isArray(watchlists) && watchlists.every(group =>
    group && typeof group.label === 'string' && Array.isArray(group.symbols) && group.symbols.every(symbol => typeof symbol === 'string'));
  if (!valid || (!watchlists.length && scan.symbols.length)) return { published: false, groups: [{ label: 'Main result', symbols: unique(scan.symbols) }] };
  const groups = watchlists.map(group => ({ label: group.label, symbols: unique(group.symbols) }));
  const covered = new Set(groups.flatMap(group => group.symbols));
  const remaining = unique(scan.symbols).filter(symbol => !covered.has(symbol));
  if (remaining.length) groups.push({ label: 'Main results outside published categories', symbols: remaining });
  return { groups, published: true };
}
function runTime(scan: ScanResults) {
  const ts = scan.startedAt ?? (/^\d{13}-/.test(scan.jobId ?? '') ? Number(scan.jobId?.split('-')[0]) : undefined);
  const date = ts === undefined ? null : new Date(ts);
  return date && Number.isFinite(date.getTime()) ? new Intl.DateTimeFormat('en-IN', {
    timeZone: 'Asia/Kolkata', day: 'numeric', month: 'short', year: 'numeric', hour: 'numeric', minute: '2-digit',
  }).format(date) + ' IST' : 'Run time unavailable';
}
function candleDates(scan: ScanResults) {
  return Object.entries(scan.summary?.latest_candle_dates ?? {}).filter(([day, n]) => /^\d{4}-\d{2}-\d{2}$/.test(day) && Number.isSafeInteger(n) && n >= 0)
    .sort(([a], [b]) => b.localeCompare(a));
}
function RunCard({ title, scan, selected, loading, unavailable, onSelect }: {
  title: string; scan: ScanResults | null; selected: boolean; loading: boolean; unavailable: boolean; onSelect: () => void;
}) {
  const report = scan ? reportGroups(scan) : null;
  const total = report ? unique(report.groups.flatMap(group => group.symbols)).length : 0;
  const coverage = scan?.summary?.coverage;
  const dates = scan ? candleDates(scan) : [];
  return <article className="argus-run-card" style={{ borderColor: selected ? C.borderAccent : C.borderStd }}>
    <div className="argus-card-head"><h3>{title}</h3><span className="argus-status-chip">{scan ? unavailable ? 'Last loaded' : 'Published' : loading ? 'Checking' : unavailable ? 'Unavailable' : 'Not published'}</span></div>
    {scan ? <>
      <div className="argus-card-total"><strong>{count(total)}</strong> <span>{report?.published ? 'unique published matches' : 'main matches'}</span></div>
      {report?.published && <div className="argus-muted">Main result: {count(scan.total)} · {count(report.groups.length)} categories</div>}
      <div className="argus-muted">Run: {runTime(scan)}</div>
      {coverage && <div>{count(coverage.evaluated)} / {count(coverage.requested)} evaluated · {count(coverage.skipped)} skipped</div>}
      <div className="argus-muted">{dates.length ? `Candle dates: ${dates.slice(0, 2).map(([day, n]) => `${day} (${count(n)})`).join(' · ')}${dates.length > 2 ? ` · +${dates.length - 2} dates` : ''}` : 'Candle date distribution unavailable'}</div>
      {coverage && <div className="argus-muted">{count(coverage.recovered_symbols ?? 0)} recovered · {count(coverage.incomplete_checks)} incomplete lookbacks</div>}
    </> : <p className="argus-muted">{loading ? 'Loading results…' : unavailable ? 'Feed unavailable' : 'No published result'}</p>}
    <button type="button" aria-pressed={selected} className="argus-btn" onClick={onSelect}>{selected ? 'Selected report' : 'View full report'}</button>
  </article>;
}
function RunReport({ scan, onDiagnostics }: { scan: ScanResults; onDiagnostics: (id?: string) => void }) {
  const [search, setSearch] = useState('');
  const [feedback, setFeedback] = useState('');
  const [fallback, setFallback] = useState('');
  const report = reportGroups(scan);
  const all = unique(report.groups.flatMap(group => group.symbols));
  const matches = (symbols: string[]) => symbols.filter(symbol => symbol.toLowerCase().includes(search.trim().toLowerCase()));
  const filtered = matches(all);
  const dates = candleDates(scan);
  const summary = scan.summary;
  const safeId = scan.jobId && /^[a-z0-9-]{1,80}$/.test(scan.jobId) ? scan.jobId : undefined;
  async function copy(symbols: string[], label: string) {
    const values = unique(symbols);
    const text = values.join(', ');
    try { await navigator.clipboard.writeText(text); setFallback(''); setFeedback(`Copied ${count(values.length)} symbols · ${label}`); }
    catch { setFallback(text); setFeedback(`Clipboard unavailable. Select and copy the symbols below · ${label}`); }
  }
  const renderSymbols = (symbols: string[]) => <ul className="argus-symbol-list">{symbols.map(symbol => <li key={symbol}>{symbol}</li>)}</ul>;
  return <>
    <p className="argus-muted">{runTime(scan)}{safeId && <span> · Scan ID <span className="argus-id">{safeId}</span></span>}</p>
    <div className="argus-report-toolbar">
      <label className="argus-search">Find stock <input type="search" value={search} onChange={event => setSearch(event.target.value)} placeholder="e.g. SBIN" /></label>
      <div className="argus-report-count">{count(filtered.length)} of {count(all.length)} unique matches · Main: {count(scan.total)}</div>
      <button className="argus-btn" type="button" disabled={!filtered.length} onClick={() => void copy(filtered, 'all displayed results')}>Copy all for TradingView</button>
      {safeId && <a className="argus-btn" href={`/api/scan-status?jobId=${encodeURIComponent(safeId)}&download=1`} download>Download main CSV</a>}
      <button className="argus-btn" type="button" disabled={!safeId} onClick={() => onDiagnostics(safeId)}>Check a stock</button>
    </div>
    <p className="argus-copy-feedback" role="status">{feedback}</p>
    {fallback && <label>Copy these symbols<textarea className="argus-copy-fallback" readOnly value={fallback} onFocus={event => event.currentTarget.select()} /></label>}
    {!report.published && <p className="argus-feed-note">This run contains only the main result. Supplementary published categories were not supplied.</p>}
    <div className="argus-category-grid">
      {report.groups.map((group, i) => {
        const found = matches(group.symbols);
        return <section key={`${i}-${group.label}`} className="argus-category">
          <div className="argus-card-head"><h3>{group.label} <span className="argus-group-count">{count(found.length)}{search.trim() ? ` / ${count(group.symbols.length)}` : ''}</span></h3>
            <button type="button" className="argus-btn" disabled={!found.length} onClick={() => void copy(found, group.label)} aria-label={`Copy ${group.label} for TradingView`}>Copy</button></div>
          {found.length ? renderSymbols(found) : <p className="argus-muted">{group.symbols.length ? 'No matching stocks' : 'No stocks in this category'}</p>}
        </section>;
      })}
    </div>
    {report.published && <details className="argus-detail"><summary>Main result only · {count(scan.total)} stocks</summary>
      <button className="argus-btn" type="button" disabled={!matches(scan.symbols).length} onClick={() => void copy(matches(scan.symbols), 'main result')}>Copy main result</button>
      {renderSymbols(matches(unique(scan.symbols)))}
    </details>}
    {summary && <details className="argus-detail"><summary>Data coverage, candle dates and scan settings</summary>
      {dates.length > 0 && <div><h3>Latest available candle by stock</h3><ul className="argus-date-list">{dates.map(([day, n]) => <li key={day}>{day}: {count(n)} stocks</li>)}</ul></div>}
      {summary.coverage && summary.settings && summary.universe && <Coverage summary={summary} />}
    </details>}
  </>;
}

// ─── Main component ───────────────────────────────────────────────────────────
export default function Home() {
  // ── Form state (unchanged) ─────────────────────────────────────────────────
  const [market, setMarket]                           = useState('NSE');
  const [logic, setLogic]                             = useState('breakout');
  const [timeframe, setTimeframe]                     = useState('daily');
  const [anchorPeriods, setAnchorPeriods]             = useState(DEFAULT_ANCHORS['daily']);
  const [toleranceBelowAvwap, setToleranceBelowAvwap] = useState('3');
  const [ceiling, setCeiling]                         = useState('7');
  const [sustainPeriods, setSustainPeriods]           = useState('3');
  const [maxFailedAttempts, setMaxFailedAttempts]     = useState('0');
  const [minTurnover, setMinTurnover]                 = useState('5000000');
  const [proximityLowPct, setProximityLowPct]         = useState('0.0');
  const [proximityHighPct, setProximityHighPct]       = useState('2.0');
  const [maxBriefCrosses, setMaxBriefCrosses]         = useState('3');
  const [minPeriodsOld, setMinPeriodsOld]             = useState('20');

  // ── UI state (unchanged) ───────────────────────────────────────────────────
  const [accessKey, setAccessKey] = useState('');
  const [presetDate, setPresetDate] = useState('');
  const [presetStatus, setPresetStatus] = useState('');
  const [presetBusy, setPresetBusy] = useState(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (pollTimer.current) clearTimeout(pollTimer.current); }, []);
  const [loading, setLoading]     = useState(false);
  const manualCompletedHere = useRef(false);
  const [scheduledResults, setScheduledResults] = useState<ScanResults[]>([]);
  const [usingSavedScan, setUsingSavedScan] = useState(false);
  const [results, setResults] = useState<ScanResults | null>(null);
  const [dashboardLoading, setDashboardLoading] = useState(true);
  const [scheduledUnavailable, setScheduledUnavailable] = useState(false);
  const [manualUnavailable, setManualUnavailable] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [panel, setPanel] = useState<'scheduled' | 'manual' | 'diagnostics' | 'universe'>('scheduled');
  const [selectedSlot, setSelectedSlot] = useState('daily-breakout');
  const [diagnosticId, setDiagnosticId] = useState<string | undefined>();
  const [dashboardRevision, setDashboardRevision] = useState(0);
  const [elapsed, setElapsed] = useState(0);
  const timerRef = useRef<ReturnType<typeof setInterval> | null>(null);

  useEffect(() => {
    if (dashboardRevision === 0) {
      const saved = loadLastScan();
      if (saved) { setResults(saved.results); setUsingSavedScan(true); }
    }
    const request = new AbortController();
    setDashboardLoading(true);

    type ResultPayload = Omit<ScanResults, 'symbols' | 'total' | 'pure' | 'retry'> & {
      results: Pick<ScanResults, 'symbols' | 'total' | 'pure' | 'retry'>;
    };
    const flatten = ({ results: scan, ...metadata }: ResultPayload): ScanResults => ({ ...scan, ...metadata });

    void axios.get('/api/scan-status', { params: { dashboard: '1' }, signal: request.signal })
      .then(({ data }) => {
        if (request.signal.aborted) return;
        if (!data.scheduledUnavailable && Array.isArray(data.scheduled)) setScheduledResults(data.scheduled.map(flatten));
        setScheduledUnavailable(data.scheduledUnavailable);
        if (!manualCompletedHere.current) {
          setManualUnavailable(data.manualUnavailable);
          if (data.manual) {
            setResults(flatten(data.manual));
            setUsingSavedScan(false);
          }
        }
      })
      .catch(() => {
        if (request.signal.aborted) return;
        setScheduledUnavailable(true);
        if (!manualCompletedHere.current) setManualUnavailable(true);
      })
      .finally(() => {
        if (!request.signal.aborted) setDashboardLoading(false);
      });
    return () => request.abort();
  }, [dashboardRevision]);

  useEffect(() => {
    if (loading) {
      setElapsed(0);
      timerRef.current = setInterval(() => setElapsed(s => s + 1), 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
    }
    return () => { if (timerRef.current) clearInterval(timerRef.current); };
  }, [loading]);

  const formatElapsed = (s: number) => {
    const m = Math.floor(s / 60);
    const sec = s % 60;
    return m > 0 ? `${m}:${sec.toString().padStart(2, '0')}` : `${sec}s`;
  };

  // ── Scan logic (unchanged) ─────────────────────────────────────────────────
  const number = (value: string) => value.trim() === '' ? NaN : Number(value);
  const scanParams = () => {
    const base = { min_turnover: number(minTurnover), anchor_periods: anchorPeriods.split(',').map(number) };
    return logic === 'breakout' ? {
      ...base, tolerance_below_avwap: number(toleranceBelowAvwap) / 100, ceiling: number(ceiling) / 100,
      sustain_periods: number(sustainPeriods), max_failed_attempts: number(maxFailedAttempts),
    } : {
      ...base, proximity_low_pct: number(proximityLowPct), proximity_high_pct: number(proximityHighPct),
      max_brief_crosses: number(maxBriefCrosses), min_periods_old: number(minPeriodsOld),
    };
  };

  const presetAction = async (mode: 'load' | 'load-override' | 'default' | 'override' | 'clear') => {
    setPresetBusy(true);
    setPresetStatus('');
    const headers = { 'x-argus-key': accessKey };
    try {
      const url = '/api/schedule-presets';
      const reading = mode === 'load' || mode === 'load-override';
      const { data } = reading
        ? await axios.get(url, { params: { logic, timeframe }, headers })
        : await axios.put(url, { logic, timeframe, mode, date: presetDate, params: scanParams() }, { headers });
      if (reading) {
        if (mode === 'load-override' && !data.override) {
          setPresetStatus('No dated override is saved for this preset.');
          return;
        }
        const config = mode === 'load-override' ? { ...data.defaults, ...data.override.params } : data.defaults;
        setMinTurnover(String(config.min_turnover));
        setAnchorPeriods(config.anchor_periods.join(', '));
        if (logic === 'breakout') {
          setToleranceBelowAvwap(String(Number((config.tolerance_below_avwap * 100).toFixed(8))));
          setCeiling(String(Number((config.ceiling * 100).toFixed(8))));
          setSustainPeriods(String(config.sustain_periods));
          setMaxFailedAttempts(String(config.max_failed_attempts));
        } else {
          setProximityLowPct(String(config.proximity_low_pct));
          setProximityHighPct(String(config.proximity_high_pct));
          setMaxBriefCrosses(String(config.max_brief_crosses));
          setMinPeriodsOld(String(config.min_periods_old));
        }
        setPresetDate(data.override?.date ?? '');
      }
      const message = reading ? 'Preset loaded into the scan form.' :
        mode === 'clear' ? 'Dated override cleared.' : 'Scheduled settings saved.';
      setPresetStatus(message + (data.override ? ` Override date: ${data.override.date} IST.` : ''));
    } catch (err) {
      setPresetStatus(axios.isAxiosError(err) ? err.response?.data?.error ?? 'Could not update preset.' : 'Could not update preset.');
    } finally {
      setPresetBusy(false);
    }
  };

  const handleRunScan = async (e: React.FormEvent) => {
    e.preventDefault();
    setLoading(true);
    setError(null);

    try {
      const response = await axios.post('/api/trigger-scan', { market, logic, timeframe, params: scanParams() });
      pollForResults(response.data.jobId);
    } catch (err: unknown) {
      setError(
        axios.isAxiosError(err)
          ? err.response?.data?.error || err.message
          : 'Error triggering scan'
      );
      setLoading(false);
    }
  };

  const pollForResults = (id: string) => {
    const deadline = Date.now() + 30 * 60 * 1000;
    const poll = async () => {
      try {
        const { data } = await axios.get('/api/scan-status', {
          params: { jobId: id },
        });
        if (data.status === 'completed') {
          const completed = { ...data.results, jobId: id, summary: data.summary, csvFile: data.csvFile, downloadUrl: data.downloadUrl };
          manualCompletedHere.current = true;
          setUsingSavedScan(false);
          setManualUnavailable(false);
          setResults(completed);
          saveLastScan(completed, market, logic, timeframe);
          setLoading(false);
          return;
        }
        if (data.status === 'failed') {
          setError(data.error || 'Scan failed');
          setLoading(false);
          return;
        }
      } catch (err) {
        if (axios.isAxiosError(err) && [400, 401, 404, 503].includes(err.response?.status ?? 0)) {
          setError(err.response?.data?.error ?? 'Could not check scan status.');
          setLoading(false);
          return;
        }
      }
      if (Date.now() >= deadline) {
        setError(`Stopped waiting for scan ${id}. Check the run in GitHub Actions.`);
        setLoading(false);
        return;
      }
      pollTimer.current = setTimeout(poll, 5000);
    };
    pollTimer.current = setTimeout(poll, 5000);
  };

  const openDiagnostics = (id?: string) => {
    setDiagnosticId(id);
    setPanel('diagnostics');
  };
  const slots = ['daily-breakout', 'daily-pullback', 'weekly-breakout', 'weekly-pullback'];
  const runFor = (slot: string) => scheduledResults.find((scan) =>
    `${scan.summary?.timeframe}-${scan.strategy}` === slot) ?? null;
  const activeRun = runFor(selectedSlot);
  const slotTitle = (slot: string) => slot.split('-').map(part => part.charAt(0).toUpperCase() + part.slice(1)).join(' ');
  const availableCount = slots.filter(slot => runFor(slot)).length;
  const dashboardStatus = dashboardLoading ? 'Checking published runs…' : scheduledUnavailable
    ? 'Scheduled feed unavailable' : `${availableCount} of 4 scheduled runs loaded`;

  const availableTimeframes = ['daily', 'weekly', 'monthly'];

  // ─── Render ────────────────────────────────────────────────────────────────
  return (
    <div className="argus" style={styles.page}>

      {/* ── Top bar ─────────────────────────────────────────────────────────── */}
      <header style={styles.topbar}>
        <div style={styles.topbarLeft}>
          <div style={styles.logoMark}>
            <svg width="12" height="12" viewBox="0 0 14 14" fill="none">
              <path d="M2 7 L7 2 L12 7 L7 12 Z" stroke="#00FF88" strokeWidth="1.5" fill="none"/>
              <path d="M7 4.5 L9.5 7 L7 9.5 L4.5 7 Z" fill="#00FF88"/>
            </svg>
          </div>
          <div>
            <div style={styles.logoText}>ARGUS</div>
            <div style={styles.logoSub}>AVWAP Screener</div>
          </div>
        </div>
        <div style={styles.topbarRight}>
          <div style={{ ...styles.statusDot, backgroundColor: scheduledUnavailable ? C.red : dashboardLoading ? C.textMuted : C.green }} />
          <span role="status">{dashboardStatus}</span>
          <span style={{ color: C.borderStd, margin: '0 6px' }}>·</span>
          <span style={{ color: C.textMuted }}>
            {loading ? 'Manual scan running' : 'NSE scheduled dashboard'}
          </span>
        </div>
      </header>

      <nav className="argus-nav" aria-label="Argus workspace">
        <SegBtn label="Scheduled results" value="scheduled" current={panel} onClick={() => setPanel('scheduled')} />
        <SegBtn label={loading ? 'Manual scan · Running' : 'Manual scan & presets'} value="manual" current={panel} onClick={() => setPanel('manual')} />
        <SegBtn label="Stock diagnostics" value="diagnostics" current={panel} onClick={() => openDiagnostics()} />
        <SegBtn label="Stock universe" value="universe" current={panel} onClick={() => setPanel('universe')} />
      </nav>
      <main style={styles.resultsPane}>
        <div style={styles.resultsPaneInner}>
          <section aria-label="Scheduled scans" hidden={panel !== 'scheduled'}>
            <div className="argus-section-head">
              <div><h1>Scheduled NSE results</h1><p>Daily and weekly AVWAP scans · published results and supplementary watchlists.</p></div>
              <button type="button" className="argus-btn" disabled={dashboardLoading} onClick={() => setDashboardRevision(v => v + 1)}>{dashboardLoading ? 'Checking…' : 'Refresh results'}</button>
            </div>
            {scheduledUnavailable && <p role="status" className="argus-feed-note">The scheduled feed could not be loaded. {availableCount ? 'Showing the last results loaded in this session.' : 'Try Refresh results.'}</p>}
            <div className="argus-run-grid">
              {slots.map(slot => <RunCard key={slot} title={slotTitle(slot)} scan={runFor(slot)} selected={selectedSlot === slot}
                unavailable={scheduledUnavailable} loading={dashboardLoading} onSelect={() => setSelectedSlot(slot)} />)}
            </div>
            <div className="argus-run-report" aria-label={`${slotTitle(selectedSlot)} details`}>
              <h2>{slotTitle(selectedSlot)} · full report</h2>
              {activeRun ? <RunReport key={activeRun.jobId ?? selectedSlot} scan={activeRun} onDiagnostics={openDiagnostics} /> :
                <p className="argus-feed-note">{dashboardLoading ? 'Loading published results…' : scheduledUnavailable ? 'Published results unavailable.' : 'No published result for this scan.'}</p>}
            </div>
          </section>
          <section aria-label="Manual scans and scheduled settings" hidden={panel !== 'manual'}>
      {/* ── Params bar: fixed, no scroll ────────────────────────────────────── */}
      <div style={styles.paramsBar}>
        <form onSubmit={handleRunScan}>
          <h2 style={{ fontFamily: C.fontDisplay, fontSize: 21, margin: '0 0 20px' }}>Manual scan settings</h2>

          {/* Row 1: core selectors + shared params + run button */}
          <div style={styles.paramsRow1}>

            {/* Market */}
            <div style={{ ...styles.paramGroup, paddingLeft: 0 }}>
              <span style={styles.paramLabel}>Market</span>
              <div style={styles.segInline}>
                {['NSE', 'BSE', 'NASDAQ', 'NYSE'].map(m => (
                  <SegBtn key={m} label={m} value={m} current={market} onClick={v => {
                    setMarket(v);
                  }} />
                ))}
              </div>
            </div>

            <div style={styles.paramDivider} />

            {/* Logic */}
            <div style={styles.paramGroup}>
              <span style={styles.paramLabel}>Logic</span>
              <div style={styles.segInline}>
                <SegBtn label="Breakout" value="breakout" current={logic} onClick={setLogic} />
                <SegBtn label="Pullback" value="pullback" current={logic} onClick={setLogic} />
              </div>
            </div>

            <div style={styles.paramDivider} />

            {/* Timeframe */}
            <div style={styles.paramGroup}>
              <span style={styles.paramLabel}>Timeframe</span>
              <div style={styles.segInline}>
                {['daily', 'weekly', 'monthly'].map(tf => (
                  <SegBtn
                    key={tf}
                    label={tf.charAt(0).toUpperCase() + tf.slice(1)}
                    value={tf}
                    current={timeframe}
                    disabled={!availableTimeframes.includes(tf)}
                    onClick={v => {
                      setTimeframe(v);
                      if (DEFAULT_ANCHORS[v]) setAnchorPeriods(DEFAULT_ANCHORS[v]);
                    }}
                  />
                ))}
              </div>
            </div>

            <div style={styles.paramDivider} />

            {/* Anchor Periods */}
            <ParamInput
              label="Anchor Lookbacks (candles)"
              value={anchorPeriods}
              onChange={setAnchorPeriods}
              placeholder="e.g. 52,156,260"
            />

            <div style={styles.paramDivider} />

            {/* Min Turnover */}
            <ParamInput
              label={market === 'NSE' || market === 'BSE' ? 'Min Turnover (₹)' : 'Min Turnover (USD)'}
              value={minTurnover}
              onChange={setMinTurnover}
              type="number"
              narrow
            />

            {/* Run button — pushed to right edge */}
            <div style={{ marginLeft: 'auto' }}>
              <button
                type="submit"
                disabled={loading || presetBusy}
                style={{
                  ...styles.runButtonBar,
                  ...(loading ? styles.runButtonBarLoading : {}),
                }}
              >
                {loading ? (
                  <>
                    <span style={{
                      display: 'inline-block', width: '7px', height: '7px',
                      borderRadius: '50%', backgroundColor: C.green,
                      animation: 'blink 1s ease infinite',
                    }} />
                    Scanning…
                  </>
                ) : (
                  <>▶ Run Scan</>
                )}
              </button>
            </div>
          </div>

          {/* Row 2: logic-specific params */}
          <div style={styles.paramsRow2}>
            {logic === 'breakout' ? (
              <>
                <ParamInput label="Tolerance Below AVWAP (%)" value={toleranceBelowAvwap} onChange={setToleranceBelowAvwap} type="number" step="0.01" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Ceiling Above AVWAP (%)" value={ceiling} onChange={setCeiling} type="number" step="0.01" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Sustain (candles)" value={sustainPeriods} onChange={setSustainPeriods} type="number" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Max Failed Attempts" value={maxFailedAttempts} onChange={setMaxFailedAttempts} type="number" narrow />
              </>
            ) : (
              <>
                <ParamInput label="Proximity Low (%)" value={proximityLowPct} onChange={setProximityLowPct} type="number" step="0.1" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Proximity High (%)" value={proximityHighPct} onChange={setProximityHighPct} type="number" step="0.1" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Max Brief Crosses" value={maxBriefCrosses} onChange={setMaxBriefCrosses} type="number" narrow />
                <div style={styles.paramDivider} />
                <ParamInput label="Minimum Anchor Age (candles)" value={minPeriodsOld} onChange={setMinPeriodsOld} type="number" narrow />
              </>
            )}
          </div>

          <div style={styles.paramsRow2}>
            <small>{logic === 'breakout'
              ? 'Uses the latest N candles at the selected timeframe. Tolerance applies after the sustain candles.'
              : 'Uses the latest N candles at the selected timeframe. A cross counts one stretch below AVWAP.'} Turnover uses the latest candle.</small>
          </div>
        </form>
      </div>

            <div className="argus-manual-content">
          {market === 'NSE' && timeframe !== 'monthly' && (
            <details style={{ margin: '12px 0' }}>
              <summary>Scheduled NSE settings · {timeframe} {logic}</summary>
              <p>Load the saved settings into the scan form, then edit the scan fields. Save them as the recurring default or choose one weekday for an override.</p>
              <div style={{ display: 'flex', gap: '8px', flexWrap: 'wrap', alignItems: 'center' }}>
            <label>ARGUS access key <input type="password" autoComplete="current-password" value={accessKey}
              onChange={(e) => setAccessKey(e.target.value)} disabled={loading || presetBusy} /></label>
                <button type="button" disabled={loading || presetBusy} onClick={() => presetAction('load')}>Load default</button>
                <button type="button" disabled={loading || presetBusy} onClick={() => presetAction('default')}>Save as default</button>
                <label>Override date (IST) <input type="date" value={presetDate} onChange={(e) => setPresetDate(e.target.value)} /></label>
                <button type="button" disabled={loading || presetBusy || !presetDate} onClick={() => presetAction('override')}>Save dated override</button>
                <button type="button" disabled={loading || presetBusy} onClick={() => presetAction('load-override')}>Load override</button>
                <button type="button" disabled={loading || presetBusy} onClick={() => presetAction('clear')}>Clear override</button>
              </div>
              {presetStatus && <p role="status">{presetStatus}</p>}
            </details>
          )}
          {/* Error */}
          {error && (
            <div style={{ ...styles.errorCard, animation: 'fadeIn 0.3s ease' }}>
              <span style={styles.errorIcon}>✕</span>
              <div>
                <div style={{ ...styles.errorText, fontWeight: 700, marginBottom: '4px' }}>Scan Error</div>
                <div style={styles.errorText}>{error}</div>
              </div>
            </div>
          )}

          {/* Loading */}
          {loading && (
            <div style={{ ...styles.loadingCard, animation: 'fadeIn 0.3s ease' }}>
              <div style={styles.loadingLabel}>Scanning {market} · {logic} · {timeframe}</div>
              <div style={styles.loadingBar}>
                <div style={styles.loadingBarFill} />
              </div>
              <div style={styles.loadingTime}>{formatElapsed(elapsed)}</div>
              <div style={styles.loadingTimeSub}>elapsed — polling every 5s</div>
            </div>
          )}

              <div className="argus-run-report">
                <h2>Latest manual result</h2>
                {usingSavedScan && <p className="argus-feed-note">Browser-saved scan</p>}
                {manualUnavailable && <p className="argus-feed-note">Published manual results unavailable. {results ? 'Showing available saved result.' : ''}</p>}
                {results ? <RunReport key={results.jobId ?? 'manual'} scan={results} onDiagnostics={openDiagnostics} /> :
                  <p className="argus-feed-note">{dashboardLoading ? 'Loading…' : 'Run a scan to view results.'}</p>}
              </div>
            </div>
          </section>
          <section aria-label="Stock universe" hidden={panel !== 'universe'}>
            {panel === 'universe' && <StockUniverse />}
          </section>
          <section aria-label="Stock diagnostics" hidden={panel !== 'diagnostics'} className="argus-run-report">
            {panel === 'diagnostics' && <ScanDiagnostics key={diagnosticId ?? 'lookup'} initialId={diagnosticId} />}
          </section>
        </div>
      </main>
      <style jsx global>{`
        html, body { margin: 0; background: ${C.bgVoid}; }
        .argus *, .argus *::before, .argus *::after { box-sizing: border-box; }
        .argus [hidden] { display: none !important; }
        .argus small { font-size: 13px; line-height: 1.7; }
        .argus button, .argus input, .argus select, .argus label { font-family: ${C.fontUI}; }
        .argus label { font-size: 14px; font-weight: 500; text-transform: none; letter-spacing: 0; margin-bottom: 0; color: ${C.textSecondary}; }
        .argus h1, .argus h2, .argus h3 { font-family: ${C.fontUI}; font-weight: 650; letter-spacing: 0; }
        .argus h1 { font-size: clamp(24px, 2.5vw, 30px); }
        .argus h2 { font-size: 20px; margin: 0 0 8px; }
        .argus h3 { font-size: 16px; margin: 0; }
        .argus-nav { display: flex; flex-wrap: wrap; gap: 8px; max-width: 1440px; margin: 0 auto; padding: 0 16px 6px; }
        .argus-section-head { display: flex; align-items: center; justify-content: space-between; flex-wrap: wrap; gap: 12px; margin-bottom: 16px; }
        .argus-section-head p, .argus-muted { color: ${C.textSecondary}; font-size: 14px; }
        .argus-run-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(min(100%, 285px), 1fr)); gap: 12px; }
        .argus-run-card, .argus-run-report { background: ${C.bgSurface}; border: 1px solid ${C.borderStd}; border-radius: 10px; padding: 18px; min-width: 0; }
        .argus-run-card { display: flex; flex-direction: column; gap: 9px; }
        .argus-run-card > button { margin-top: auto; }
        .argus-run-card > button[aria-pressed='true'] { background: ${C.bgElevated}; color: ${C.green}; border-color: ${C.borderAccent}; }
        .argus-card-head { display: flex; justify-content: space-between; gap: 10px; align-items: flex-start; flex-wrap: wrap; }
        .argus-status-chip { border: 1px solid ${C.borderStd}; color: ${C.textSecondary}; border-radius: 5px; padding: 2px 7px; font-size: 12px; white-space: nowrap; }
        .argus-card-total { display: flex; align-items: baseline; gap: 8px; flex-wrap: wrap; }
        .argus-card-total strong { font-family: ${C.fontMono}; font-size: 28px; color: ${C.green}; font-variant-numeric: tabular-nums; }
        .argus-card-total span { color: ${C.textPrimary}; font-size: 14px; }
        .argus-run-report { margin-top: 18px; }
        .argus-manual-content { display: grid; gap: 14px; margin-top: 16px; }
        .argus-btn { display: inline-flex; align-items: center; justify-content: center; min-height: 42px; padding: 9px 12px; border: 1px solid ${C.borderStd}; background: ${C.bgRaised}; color: ${C.textPrimary}; border-radius: 8px; text-decoration: none; font: 600 14px/1.3 ${C.fontUI}; cursor: pointer; text-align: center; }
        .argus-btn:focus-visible { outline: 2px solid ${C.green}; outline-offset: 3px; }
        .argus-report-toolbar { display: flex; align-items: end; flex-wrap: wrap; gap: 12px; margin: 16px 0 10px; }
        .argus-search { display: grid; gap: 5px; flex: 1 1 180px; min-width: 0; max-width: 320px; }
        .argus-search input, .argus-copy-fallback { color: ${C.textPrimary}; background: ${C.bgRaised}; border: 1px solid ${C.borderStd}; border-radius: 8px; min-height: 42px; padding: 10px 12px; font-size: 14px; width: 100%; }
        .argus-copy-fallback { min-height: 80px; font-family: ${C.fontMono}; }
        .argus-report-count { align-self: center; flex: 1 1 180px; color: ${C.textSecondary}; font-size: 14px; }
        .argus-copy-feedback { min-height: 1.5em; color: ${C.textSecondary}; font-size: 14px; margin-bottom: 6px; }
        .argus-category-grid { column-width: 540px; column-count: 2; column-gap: 12px; }
        .argus-category { display: inline-block; width: 100%; vertical-align: top; break-inside: avoid; margin: 0 0 12px; padding: 14px; border: 1px solid ${C.borderDim}; border-radius: 8px; min-width: 0; background: ${C.bgRaised}; }
        .argus-group-count { color: ${C.green}; font-family: ${C.fontMono}; font-size: 14px; }
        .argus-symbol-list { display: grid; grid-template-columns: repeat(auto-fill, minmax(min(100%, 145px), 1fr)); gap: 6px; list-style: none; margin: 10px 0 0; padding: 0; }
        .argus-symbol-list li { border: 1px solid ${C.borderDim}; border-radius: 5px; background: ${C.bgSurface}; padding: 6px 8px; font: 13px/1.4 ${C.fontMono}; overflow-wrap: anywhere; min-width: 0; }
        .argus-feed-note { color: ${C.textSecondary}; padding: 10px 0; }
        .argus-detail { margin-top: 14px; }
        .argus-date-list { padding-left: 20px; margin: 8px 0 12px; }
        .argus-id { font-family: ${C.fontMono}; font-size: 13px; overflow-wrap: anywhere; }
        .argus details {
          background: #0F161B; border: 1px solid #213040;
          border-radius: 10px; padding: 16px;
        }
        .argus summary {
          cursor: pointer; font-family: ${C.fontUI};
          font-size: 17px; font-weight: 650; color: #D8EEE2;
          overflow-wrap: anywhere;
        }
        .argus details[open] > summary { margin-bottom: 16px; }
        .argus details h2 { font-family: ${C.fontUI}; font-size: 18px; }
        .argus details p { color: #91AD9C; font-size: 14px; line-height: 1.7; }
        .argus details label, .argus [aria-label='Stock diagnostics'] label { display: inline-grid; gap: 8px; font-size: 14px; color: #91AD9C; max-width: 100%; }
        .argus details form, .argus [aria-label='Stock diagnostics'] form { display: flex; flex-wrap: wrap; align-items: end; gap: 12px; }
        .argus details input, .argus [aria-label='Stock diagnostics'] input, .argus [aria-label='Stock diagnostics'] select {
          background: #141D23; border: 1px solid #213040; border-radius: 8px;
          color: #D8EEE2; padding: 10px 12px !important; min-height: 42px;
          max-width: 100%; min-width: 0; font-family: ${C.fontUI}; font-size: 14px;
        }
        .argus details button, .argus [aria-label='Stock diagnostics'] button {
          background: #141D23; border: 1px solid #213040; border-radius: 8px;
          color: #D8EEE2; font-family: ${C.fontUI};
          font-size: 14px; padding: 10px 12px !important; min-height: 42px; cursor: pointer;
        }
        .argus button:disabled { opacity: .45; cursor: not-allowed; }
        .argus button:focus-visible, .argus summary:focus-visible, .argus input:focus-visible, .argus select:focus-visible {
          outline: 2px solid #00FF88; outline-offset: 3px;
        }
        .argus button:hover:not(:disabled) { filter: brightness(1.15); }
        .argus details section { min-width: 0; overflow-x: auto; }
        .argus table { border-collapse: collapse; font-size: 14px; }
        .argus th, .argus td { padding: 10px; border-bottom: 1px solid #213040; text-align: left; }
        @media (max-width: 600px) {
          .argus header { padding: 16px !important; }
          .argus details label, .argus details input, .argus [aria-label='Stock diagnostics'] input, .argus [aria-label='Stock diagnostics'] select { width: 100%; }
          .argus details button, .argus [aria-label='Stock diagnostics'] button { flex-grow: 1; }
        }
        @media (prefers-reduced-motion: reduce) {
          .argus *, .argus *::before, .argus *::after {
            animation: none !important; transition: none !important;
          }
        }
      `}</style>
    </div>
  );
}
