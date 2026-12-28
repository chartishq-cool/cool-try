import axios from 'axios';
import { getGitHubAuthHeaders } from './github';

export type ScanSlot = 'daily-breakout' | 'daily-pullback' | 'weekly-breakout' | 'weekly-pullback';
export type SavedScan = {
  jobId: string;
  slot: ScanSlot;
  date: string;
  archiveDate: string;
  dateSource: 'workflow' | 'archive';
  startedAt?: string;
};
export type ScanHistory = { scans: SavedScan[]; ambiguousFolders: number };

type TreeEntry = { path: string; type: string; sha: string };
type WorkflowRun = { id: number; created_at?: string; run_started_at?: string };
const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
const ARCHIVE_CSV = /^nse_(breakout|pullback)_(daily|weekly)_(\d{2})([a-z]{3})(\d{4})\.csv$/;
const JOB_ID = /^(\d{1,20})-(breakout|pullback)$/;
const INDIA_DATE = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Kolkata', year: 'numeric', month: '2-digit', day: '2-digit' });
const MAX_WORKFLOW_PAGES = 4;
const CACHE_MS = 60_000;

function archiveDate(day: string, month: string, year: string): string | undefined {
  const index = MONTHS.indexOf(month);
  const y = Number(year), d = Number(day);
  if (index < 0 || y < 2000 || y > 9999 || d < 1 || d > 31) return undefined;
  const date = new Date(Date.UTC(y, index, d));
  if (date.getUTCMonth() !== index || date.getUTCDate() !== d) return undefined;
  return date.toISOString().slice(0, 10);
}
function indiaDate(timestamp: string): string {
  const parts = INDIA_DATE.formatToParts(new Date(timestamp));
  const value = (type: string) => parts.find(p => p.type === type)?.value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

/** Build dates/names only from actual run folders containing reports, summaries and ticker diagnostics.
 * A legacy dated CSV outside a run folder does not contain ticker diagnostics. */
export function savedScansFromTree(tree: TreeEntry[]): ScanHistory {
  type Folder = { summary: boolean; diagnostic: boolean; reports: Array<{ slot: ScanSlot; date: string }> };
  const folders = new Map<string, Folder>();
  for (const entry of tree) {
    if (entry.type !== 'blob' || typeof entry.path !== 'string') continue;
    const [jobId, filename, ...rest] = entry.path.split('/');
    const job = JOB_ID.exec(jobId);
    if (!job || !filename || rest.length) continue;
    let folder = folders.get(jobId);
    if (!folder) { folder = { summary: false, diagnostic: false, reports: [] }; folders.set(jobId, folder); }
    if (filename === 'summary.json') folder.summary = true;
    if (/^tickers-\d{1,6}\.json$/.test(filename)) folder.diagnostic = true;
    const match = ARCHIVE_CSV.exec(filename);
    if (!match || match[1] !== job[2]) continue;
    const date = archiveDate(match[3], match[4], match[5]);
    if (date) folder.reports.push({ slot: `${match[2]}-${match[1]}` as ScanSlot, date });
  }
  const scans: SavedScan[] = [];
  let ambiguousFolders = 0;
  folders.forEach((folder, jobId) => {
    if (!folder.summary || !folder.diagnostic) return;
    // A re-run can leave multiple dated CSVs under the same ID. Do not guess which
    // one the current summary/diagnostics describe; caller resolves these if needed.
    if (folder.reports.length !== 1) { if (folder.reports.length > 1) ambiguousFolders++; return; }
    const { date, slot } = folder.reports[0];
    scans.push({ jobId, slot, date, archiveDate: date, dateSource: 'archive' });
  });
  return { scans, ambiguousFolders };
}

function sortScans(a: SavedScan, b: SavedScan) {
  const date = b.date.localeCompare(a.date); if (date) return date;
  const slot = a.slot.localeCompare(b.slot); if (slot) return slot;
  if (a.startedAt && b.startedAt) { const time = b.startedAt.localeCompare(a.startedAt); if (time) return time; }
  const x = a.jobId.split('-')[0], y = b.jobId.split('-')[0];
  return y.length - x.length || y.localeCompare(x);
}

/** Use original run-start timestamps to resolve the saved scan day in India time.
 * Older runs can outlive GitHub Actions metadata: keep their actual recorded CSV date, labelled accordingly. */
export function withWorkflowDates(history: ScanHistory, workflow: WorkflowRun[]): ScanHistory {
  const dates = new Map<number, string>();
  for (const run of workflow) {
    const timestamp = run.run_started_at || run.created_at;
    if (typeof timestamp !== 'string' || !Number.isFinite(Date.parse(timestamp))) continue;
    dates.set(run.id, new Date(timestamp).toISOString());
  }
  const scans = history.scans.map(scan => {
    const timestamp = dates.get(Number(scan.jobId.split('-')[0]));
    // Rerun metadata may refer to a different attempt. A large date mismatch must
    // not misfile the saved archive, and CSV date remains available for inspection.
    if (!timestamp) return scan;
    const date = indiaDate(timestamp);
    const difference = Math.abs(Date.parse(date) - Date.parse(scan.archiveDate));
    return difference <= 86_400_000 ? { ...scan, date, dateSource: 'workflow' as const, startedAt: timestamp } : scan;
  }).sort(sortScans);
  return { ...history, scans };
}

async function loadArchive(repo: string, token: string): Promise<ScanHistory> {
  const base = `https://api.github.com/repos/${repo}`;
  const headers = getGitHubAuthHeaders(token);
  const options = { headers, timeout: 10_000 };
  const backend = await axios.get<Array<{ name: string; type: string; sha: string }>>(`${base}/contents/backend`, { ...options, params: { ref: 'main' } });
  const resultsSha = backend.data.find(entry => entry.name === 'results' && entry.type === 'dir')?.sha;
  if (!resultsSha) throw new Error('Missing archive directory');
  const results = await axios.get<{ tree: TreeEntry[]; truncated?: boolean }>(`${base}/git/trees/${resultsSha}`, options);
  if (results.data.truncated) throw new Error('Archive directory listing incomplete');
  const runsSha = results.data.tree.find(entry => entry.path === 'runs' && entry.type === 'tree')?.sha;
  if (!runsSha) throw new Error('Missing run history');
  const runs = await axios.get<{ tree: TreeEntry[]; truncated?: boolean }>(`${base}/git/trees/${runsSha}`, { ...options, params: { recursive: '1' }, maxContentLength: 24_000_000 });
  if (runs.data.truncated || !Array.isArray(runs.data.tree)) throw new Error('Archive listing incomplete');
  const history = savedScansFromTree(runs.data.tree);
  if (!history.scans.length) return history;
  const wanted = new Set(history.scans.map(scan => Number(scan.jobId.split('-')[0])));
  async function workflow(event: string): Promise<WorkflowRun[]> {
    const matched: WorkflowRun[] = [];
    for (let page = 1; page <= MAX_WORKFLOW_PAGES; page++) {
      try {
        const { data } = await axios.get<{ workflow_runs: WorkflowRun[] }>(`${base}/actions/workflows/screener.yml/runs`, {
          ...options, params: { branch: 'main', status: 'success', event, per_page: 100, page },
        });
        if (!Array.isArray(data.workflow_runs)) break;
        matched.push(...data.workflow_runs.filter(run => wanted.has(run.id)));
        if (data.workflow_runs.length < 100 || matched.length === wanted.size) break;
      } catch { break; } // Archive is usable even after original Actions history expires/unavailable.
    }
    return matched;
  }
  const [scheduled, dispatch] = await Promise.all([workflow('schedule'), workflow('workflow_dispatch')]);
  return withWorkflowDates(history, [...scheduled, ...dispatch]);
}

let cached: { repo: string; until: number; history: ScanHistory } | undefined;
let inFlight: { repo: string; promise: Promise<ScanHistory> } | undefined;
export function getScanHistory(repo: string, token: string): Promise<ScanHistory> {
  if (cached?.repo === repo && cached.until > Date.now()) return Promise.resolve(cached.history);
  if (inFlight?.repo === repo) return inFlight.promise;
  const promise = loadArchive(repo, token).then(history => {
    cached = { repo, until: Date.now() + CACHE_MS, history };
    return history;
  }).finally(() => { if (inFlight?.promise === promise) inFlight = undefined; });
  inFlight = { repo, promise };
  return promise;
}
