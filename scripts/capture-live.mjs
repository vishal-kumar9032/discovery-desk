// Records the answers the live models give for the sample, so the demo video and
// the screenshots can replay real output. Nothing is invented: every answer in
// the file is what the deployed /api/ai returned.
//
//   node scripts/capture-live.mjs https://discovery-desk-ruby.vercel.app out.json
//   node scripts/capture-live.mjs <base> out.json drafts-payload.json   (adds the drafts answer)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { runPipeline } from '../public/engine/pipeline.js';
import { sample } from '../public/samples/invoices.js';

const [base, out, draftsPayload] = process.argv.slice(2);
if (!base || !out) { console.error('usage: capture-live.mjs <base url> <out.json> [drafts-payload.json]'); process.exit(2); }
const file = existsSync(out) ? JSON.parse(readFileSync(out, 'utf8')) : { base, answers: {} };

async function call(task, payload) {
  const res = await fetch(new URL('api/ai', base), { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ task, payload }) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok || !body.ok) throw new Error(body.error || `HTTP ${res.status}`);
  const { result, usage, provider, model, skipped } = body;
  const key = task === 'extract' ? `extract:${payload.interview.id}` : task;
  file.answers[key] = { result, usage, provider, model, ...(skipped?.length ? { skipped } : {}), at: new Date().toISOString() };
  console.log(`${key}: ${provider} ${model}`);
  return body;
}

if (draftsPayload) {
  const p = JSON.parse(readFileSync(draftsPayload, 'utf8'));
  for (let i = 0; ; i++) {
    try { await call('drafts', p); break; } catch (e) { console.log(`drafts failed: ${e.message}`); if (i > 4) throw e; await new Promise((r) => setTimeout(r, 20000)); }
  }
} else {
  const cache = {};
  for (let i = 0; ; i++) {
    try {
      const r = await runPipeline({ ...sample, ai: call, cache, concurrency: 2 });
      console.log(`${r.findings.length} findings, ${r.themes.length} themes, ${r.dropped.length} dropped`);
      break;
    } catch (e) {
      console.log(`try ${i + 1} stopped: ${e.message} ${JSON.stringify(e.failed || [])}`);
      if (i > 5) throw e;
      await new Promise((r) => setTimeout(r, 20000));
    }
  }
}
file.capturedAt = new Date().toISOString();
writeFileSync(out, JSON.stringify(file, null, 1));
