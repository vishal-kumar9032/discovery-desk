import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatJson, resolveProvider } from '../lib/llm.js';
import { runAiTask, status } from '../lib/handlers.js';
import { validateExtraction, parseJsonLoose } from '../public/engine/prompts.js';
import { createServer } from '../server.js';

const reply = (content, status = 200, headers = {}) => new Response(
  status === 200 ? JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }) : JSON.stringify({ error: { message: 'slow down' } }),
  { status, headers },
);

test('resolveProvider: env order and own-key formats', () => {
  assert.equal(resolveProvider({}), null);
  assert.equal(resolveProvider({ GEMINI_API_KEY: 'x' }).name, 'gemini');
  assert.equal(resolveProvider({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x' }).name, 'groq');
  assert.equal(resolveProvider({ OLLAMA_URL: 'http://localhost:11434/' }).url, 'http://localhost:11434');
  assert.equal(resolveProvider({}, 'gsk_' + 'a'.repeat(52)).byoKey, true);
  assert.throws(() => resolveProvider({}, 'sk-paid-openai-key'), /Groq/);
});

test('chatJson (Groq) retries a 429 and falls back to the smaller free model', async () => {
  const models = [];
  const fetchImpl = async (url, opts) => {
    const m = JSON.parse(opts.body).model;
    models.push(m);
    if (m === 'openai/gpt-oss-120b') return reply('', 429, { 'retry-after': '0' });
    return reply('```json\n{"findings":[]}\n```');
  };
  const p = resolveProvider({ GROQ_API_KEY: 'k' });
  assert.equal(p.model, 'openai/gpt-oss-120b');
  const r = await chatJson(p, { system: 's', user: 'u' }, { fetchImpl });
  assert.deepEqual(r.json, { findings: [] });
  assert.equal(r.model, 'openai/gpt-oss-20b');
  assert.equal(r.usage.in, 50);
  assert.equal(models.filter((m) => m === 'openai/gpt-oss-120b').length, 3);
});

test('chatJson (Groq) moves to the fallback when a model is retired, and reads GROQ_MODEL', async () => {
  const bodies = [];
  const fetchImpl = async (url, opts) => {
    const b = JSON.parse(opts.body);
    bodies.push(b);
    if (b.model === 'old-model') return new Response(JSON.stringify({ error: { message: 'The model `old-model` has been decommissioned' } }), { status: 400 });
    return reply('{"findings":[]}');
  };
  const p = resolveProvider({ GROQ_API_KEY: 'k', GROQ_MODEL: 'old-model' });
  const r = await chatJson(p, { system: 's', user: 'u', maxTokens: 100 }, { fetchImpl });
  assert.equal(r.model, 'openai/gpt-oss-20b');
  assert.equal(bodies[1].reasoning_effort, 'low');
  assert.ok(bodies[1].max_completion_tokens > 100, 'room for the model to think');
});

test('chatJson (Gemini) sends the key in a header, not the URL', async () => {
  let seen;
  const fetchImpl = async (url, opts) => {
    seen = { url, opts };
    return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: '{"groups":[]}' }] } }], usageMetadata: { promptTokenCount: 7, candidatesTokenCount: 3 } }));
  };
  const r = await chatJson({ name: 'gemini', key: 'AIzaSECRET', model: 'gemini-2.5-flash' }, { system: 's', user: 'u' }, { fetchImpl });
  assert.ok(!seen.url.includes('AIzaSECRET'));
  assert.equal(seen.opts.headers['x-goog-api-key'], 'AIzaSECRET');
  assert.deepEqual(r.usage, { in: 7, out: 3 });
});

test('validateExtraction cleans model output', () => {
  const out = validateExtraction({ findings: [
    { type: 'Willingness to pay', quote: ' ₹499 is fine ', summary: 'ok', stance: 'SUPPORTS', strength: 9 },
    { type: 'opinion', quote: 'x', summary: 'y' },
    { type: 'pain', quote: '', summary: 'no quote' },
  ] });
  assert.equal(out.length, 1);
  assert.deepEqual(out[0], { type: 'wtp', quote: '₹499 is fine', summary: 'ok', stance: 'supports', strength: 3 });
  assert.deepEqual(parseJsonLoose('Sure! {"a":1} hope that helps'), { a: 1 });
});

test('runAiTask rejects oversize input and unknown tasks before calling a model', async () => {
  const env = { GROQ_API_KEY: 'k' };
  const never = async () => { throw new Error('should not call'); };
  await assert.rejects(runAiTask({ task: 'nope' }, { env, fetchImpl: never, ip: 'a' }), /Unknown task/);
  await assert.rejects(
    runAiTask({ task: 'extract', payload: { hypothesis: 'h', interview: { id: 'I1', text: 'x'.repeat(20001) } } }, { env, fetchImpl: never, ip: 'b' }),
    /too long/,
  );
  await assert.rejects(runAiTask({ task: 'extract', payload: {} }, { env: {}, ip: 'c' }), /No free model/);
});

test('status reports offline mode with no keys', () => {
  assert.equal(status({}).mode, 'offline');
  assert.equal(status({ GROQ_API_KEY: 'k' }).ai.plan, 'Groq free tier');
});

test('local server serves the app and blocks path traversal', async () => {
  const srv = createServer().listen(0);
  await new Promise((r) => srv.once('listening', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  try {
    const home = await fetch(`${base}/`);
    assert.equal(home.status, 200);
    assert.match(await home.text(), /Discovery Desk/);
    const js = await fetch(`${base}/engine/ground.js`);
    assert.match(js.headers.get('content-type'), /javascript/);
    const trav = await fetch(`${base}/..%2f..%2fpackage.json`);
    assert.ok([403, 404].includes(trav.status));
    const st = await (await fetch(`${base}/api/status`)).json();
    assert.equal(st.ok, true);
    const bad = await fetch(`${base}/api/ai`, { method: 'POST', body: 'not json' });
    assert.equal(bad.status, 400);
  } finally {
    srv.close();
  }
});
