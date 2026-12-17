// Vercel serverless function: GET /api/status -> which free model (if any) is configured.
// GET /api/status?check=1 also makes one small test call (cached for 10 minutes).
import { status, probe } from '../lib/handlers.js';

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const check = /[?&]check=1\b/.test(req.url || '');
  if (!check) return res.status(200).json(status());
  return res.status(200).json({ ...status(), check: await probe() });
}
