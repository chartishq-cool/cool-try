import type { NextApiRequest, NextApiResponse } from 'next';
import { getGitHubConfig } from '../../lib/github';
import { getScanHistory } from '../../lib/scan-history';

/** Read only: discover saved date/name reports without starting a scan. */
export default async function handler(req: NextApiRequest, res: NextApiResponse) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') { res.setHeader('Allow', 'GET'); return res.status(405).end(); }
  const { token, repo, error } = getGitHubConfig();
  if (!token || !repo || error) return res.status(503).json({ error: 'Saved scan history is temporarily unavailable.' });
  try {
    return res.json(await getScanHistory(repo, token));
  } catch {
    return res.status(502).json({ error: 'Could not load the saved run archive. Try again or use a scan ID.' });
  }
}
