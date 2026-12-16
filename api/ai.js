// Vercel serverless function: POST /api/ai  { task: 'extract'|'group'|'drafts', payload }
import { runAiTask, errorBody } from '../lib/handlers.js';

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    res.setHeader('allow', 'POST');
    return res.status(405).json({ ok: false, error: 'Use POST.' });
  }
  try {
    const body = typeof req.body === 'string' ? JSON.parse(req.body || '{}') : req.body || {};
    const ip = String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || 'unknown';
    const out = await runAiTask(body, { userKey: req.headers['x-user-model-key'], ip });
    res.setHeader('cache-control', 'no-store');
    return res.status(200).json({ ok: true, ...out });
  } catch (err) {
    const { status, body } = errorBody(err);
    return res.status(status).json(body);
  }
}
