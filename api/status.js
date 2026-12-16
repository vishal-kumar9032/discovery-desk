// Vercel serverless function: GET /api/status -> which free model (if any) is configured.
import { status } from '../lib/handlers.js';

export default function handler(req, res) {
  res.setHeader('cache-control', 'no-store');
  return res.status(200).json(status());
}
