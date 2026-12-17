// Local server: serves the app and the same /api routes as the Vercel deployment.
// Run: node server.js   (optional env: GROQ_API_KEY, GEMINI_API_KEY or OLLAMA_URL; PORT)
import http from 'node:http';
import { readFile, stat } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runAiTask, status, probe, errorBody } from './lib/handlers.js';

const root = join(fileURLToPath(new URL('.', import.meta.url)), 'public');
const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json', '.ico': 'image/x-icon', '.txt': 'text/plain; charset=utf-8',
};

async function loadEnvFile() {
  try {
    const txt = await readFile(new URL('.env', import.meta.url), 'utf8');
    for (const line of txt.split('\n')) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m && !process.env[m[1]]) process.env[m[1]] = m[2].replace(/^["']|["']$/g, '');
    }
  } catch { /* no .env file */ }
}

function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'content-type': type, 'cache-control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}

async function readBody(req, limit = 1_000_000) {
  let size = 0;
  const chunks = [];
  for await (const c of req) {
    size += c.length;
    if (size > limit) throw Object.assign(new Error('Request too large'), { status: 413 });
    chunks.push(c);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export function createServer() {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    try {
      if (url.pathname === '/api/status') return send(res, 200, ['1', 'all'].includes(url.searchParams.get('check')) ? { ...status(), check: await probe({ all: url.searchParams.get('check') === 'all' }) } : status());
      if (url.pathname === '/api/ai') {
        if (req.method !== 'POST') return send(res, 405, { ok: false, error: 'Use POST.' });
        let body;
        try { body = JSON.parse((await readBody(req)) || '{}'); } catch (e) { return send(res, e.status || 400, { ok: false, error: e.status ? e.message : 'Invalid JSON.' }); }
        try {
          const out = await runAiTask(body, { ip: req.socket.remoteAddress });
          return send(res, 200, { ok: true, ...out });
        } catch (err) {
          const { status: code, body: b } = errorBody(err);
          return send(res, code, b);
        }
      }
      let p = decodeURIComponent(url.pathname);
      if (p.endsWith('/')) p += 'index.html';
      const file = normalize(join(root, p));
      if (!file.startsWith(root + sep) && file !== root) return send(res, 403, 'Forbidden', 'text/plain');
      const st = await stat(file).catch(() => null);
      if (!st || !st.isFile()) return send(res, 404, 'Not found', 'text/plain');
      res.writeHead(200, { 'content-type': TYPES[extname(file)] || 'application/octet-stream' });
      res.end(await readFile(file));
    } catch (err) {
      send(res, 500, { ok: false, error: 'Server error' });
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await loadEnvFile();
  const port = Number(process.env.PORT) || 3000;
  createServer().listen(port, () => {
    const s = status();
    console.log(`Discovery Desk running at http://localhost:${port}`);
    console.log(s.ai ? `AI mode: ${s.ai.model} (${s.ai.plan})` : 'No model key set: the app runs in offline (rules) mode. See README to add a free key.');
  });
}
