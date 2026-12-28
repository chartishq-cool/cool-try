import type { NextApiRequest, NextApiResponse } from 'next';
import { getGitHubConfig } from '../../lib/github';
import { getUniverseStatus } from '../../lib/universe-status';

/** Read-only current stock-list metadata; never starts a scan or refresh. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
  const { token, repo, error } = getGitHubConfig();
  if (!token || !repo || error) return res.status(503).json({ error: 'Stock universe is temporarily unavailable.' });
  try { return res.json(await getUniverseStatus(repo, token)); }
  catch { return res.status(502).json({ error: 'Could not load the saved stock lists.' }); }
}
