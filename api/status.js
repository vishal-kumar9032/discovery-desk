// Vercel serverless function: GET /api/status -> which free model (if any) is configured.
// GET /api/status?check=1 also makes one small test call through the provider chain;
// ?check=all tests each provider on its own. Both are cached for 10 minutes.
import { status, probe } from '../lib/handlers.js';

export default async function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  const m = /[?&]check=(1|all)\b/.exec(req.url || '');
  if (!m) return res.status(200).json(status());
  return res.status(200).json({ ...status(), check: await probe({ all: m[1] === 'all' }) });
}
