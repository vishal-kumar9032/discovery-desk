import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chatJson, chatJsonChain, resolveProvider, resolveProviders, resetResting, restingFor, restFor } from '../lib/llm.js';
import { runAiTask, status } from '../lib/handlers.js';
import { validateExtraction, parseJsonLoose } from '../public/engine/prompts.js';
import { createServer } from '../server.js';

const reply = (content, status = 200, headers = {}) => new Response(
  status === 200 ? JSON.stringify({ choices: [{ message: { content } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }) : JSON.stringify({ error: { message: 'slow down' } }),
  { status, headers },
);

test('resolveProviders: every provider with a key joins the chain, in order', () => {
  assert.equal(resolveProvider({}), null);
  assert.equal(resolveProvider({ GEMINI_API_KEY: 'x' }).name, 'gemini');
  assert.equal(resolveProvider({ OLLAMA_URL: 'http://localhost:11434/' }).url, 'http://localhost:11434');
  const all = { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x', OPENROUTER_API_KEY: 'o' };
  assert.deepEqual(resolveProviders(all).map((p) => p.name), ['groq', 'gemini', 'openrouter']);
  assert.deepEqual(resolveProviders({ ...all, AI_PROVIDER_ORDER: 'openrouter, gemini' }).map((p) => p.name), ['openrouter', 'gemini', 'groq']);
  assert.equal(resolveProviders({ OPENROUTER_API_KEY: 'o' })[0].model, 'openrouter/free');
  assert.equal(resolveProviders({ GEMINI_API_KEY: 'x', GEMINI_MODEL: 'gemini-x' })[0].model, 'gemini-x');
  // A visitor can't pass their own key any more; only the server's keys are used.
  assert.equal(resolveProviders({}, 'gsk_' + 'a'.repeat(52)).length, 0);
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
  const r = await chatJson({ name: 'gemini', key: 'AIzaSECRET', model: 'gemini-3.5-flash-lite' }, { system: 's', user: 'u' }, { fetchImpl });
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
  const st = status({ GROQ_API_KEY: 'k', OPENROUTER_API_KEY: 'o' });
  assert.deepEqual(st.ai.chain.map((c) => c.label), ['Groq', 'OpenRouter']);
  assert.match(st.ai.plan, /switching automatically/);
  assert.equal('byoKey' in st.ai, false);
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

// ---- Switching between providers ----
const geminiOk = (text) => new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text }] } }], usageMetadata: { promptTokenCount: 5, candidatesTokenCount: 2 } }));
const findingsJson = JSON.stringify({ findings: [{ type: 'pain', quote: 'It takes hours', summary: 'Takes time', stance: 'supports', strength: 2 }] });

test('chain: Groq at its daily limit moves straight to Gemini, and Groq rests until it resets', async () => {
  resetResting();
  const hosts = [];
  const fetchImpl = async (url) => {
    const host = new URL(url).host;
    hosts.push(host);
    if (host === 'api.groq.com') return new Response(JSON.stringify({ error: { message: 'Rate limit reached for model on requests per day (RPD): Limit 100' } }), { status: 429 });
    return geminiOk(findingsJson);
  };
  const providers = resolveProviders({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x' });
  const t0 = Date.now();
  const r = await chatJsonChain(providers, { system: 's', user: 'u' }, { fetchImpl, validate: validateExtraction });
  assert.equal(r.provider, 'gemini');
  assert.equal(r.result.length, 1);
  assert.equal(r.tried[0].provider, 'groq');
  // Both Groq models were tried once each, with no waiting on the rate limit.
  assert.equal(hosts.filter((h) => h === 'api.groq.com').length, 2);
  assert.ok(Date.now() - t0 < 1000, 'did not sleep on a rate limit');
  assert.ok(restingFor('groq') > 60, 'Groq rests after a daily limit');

  // The next call skips Groq entirely.
  hosts.length = 0;
  const r2 = await chatJsonChain(providers, { system: 's', user: 'u' }, { fetchImpl, validate: validateExtraction });
  assert.equal(r2.provider, 'gemini');
  assert.deepEqual(hosts, ['generativelanguage.googleapis.com']);
  resetResting();
});

test('chain: a bad reply from one provider falls through to OpenRouter, which reports the model it picked', async () => {
  resetResting();
  let orBody;
  let orHeaders;
  const fetchImpl = async (url, opts) => {
    const host = new URL(url).host;
    if (host === 'api.groq.com') return new Response('upstream broke', { status: 503 });
    if (host === 'generativelanguage.googleapis.com') return geminiOk('not json at all');
    orBody = JSON.parse(opts.body);
    orHeaders = opts.headers;
    return new Response(JSON.stringify({ model: 'qwen/qwen3.8-27b:free', choices: [{ message: { content: findingsJson } }], usage: { prompt_tokens: 9, completion_tokens: 4 } }));
  };
  const providers = resolveProviders({ GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x', OPENROUTER_API_KEY: 'sk-or-secret' });
  const r = await chatJsonChain(providers, { system: 's', user: 'u' }, { fetchImpl, validate: validateExtraction });
  assert.equal(r.provider, 'openrouter');
  assert.equal(r.model, 'qwen/qwen3.8-27b:free');
  assert.equal(orBody.model, 'openrouter/free');
  assert.equal(orHeaders.authorization, 'Bearer sk-or-secret');
  assert.deepEqual(r.tried.map((x) => x.provider), ['groq', 'gemini']);
  resetResting();
});

test('chain: when every provider fails, the error names them all; a bad request stops at once', async () => {
  resetResting();
  const down = async () => new Response(JSON.stringify({ error: { message: 'quota exceeded' } }), { status: 429 });
  const providers = resolveProviders({ GROQ_API_KEY: 'g', OPENROUTER_API_KEY: 'o' });
  await assert.rejects(
    chatJsonChain(providers, { system: 's', user: 'u' }, { fetchImpl: down }),
    (err) => /Every model failed \(Groq, then OpenRouter\)/.test(err.message) && err.tried.length === 2,
  );
  resetResting();
  let calls = 0;
  const badReq = async () => { calls += 1; return new Response(JSON.stringify({ error: { message: 'messages: field required' } }), { status: 400 }); };
  await assert.rejects(chatJsonChain(providers, { system: 's', user: 'u' }, { fetchImpl: badReq }));
  assert.equal(calls, 1, 'our own bad request is not retried on other providers');
  resetResting();
});

test('restFor: per-minute limits rest a minute, daily limits rest until midnight UTC (max 6 hours)', () => {
  const now = Date.UTC(2026, 11, 17, 22, 0, 0);
  assert.equal(restFor({ status: 429, message: 'Too many requests' }, now), 60_000);
  assert.equal(restFor({ status: 429, message: 'limit on requests per day' }, now), 2 * 3600_000);
  assert.equal(restFor({ status: 429, message: 'daily quota exceeded' }, Date.UTC(2026, 11, 17, 1, 0, 0)), 6 * 3600_000);
  assert.equal(restFor({ status: 400, message: 'bad' }, now), 0);
});

test('runAiTask uses the chain and says which providers it skipped', async () => {
  resetResting();
  const fetchImpl = async (url) => (new URL(url).host === 'api.groq.com'
    ? new Response(JSON.stringify({ error: { message: 'Rate limit reached' } }), { status: 429 })
    : geminiOk(findingsJson));
  const out = await runAiTask(
    { task: 'extract', payload: { hypothesis: 'Freelancers lose hours', interview: { id: 'I1', label: 'x', text: 'Customer: It takes hours.' } } },
    { env: { GROQ_API_KEY: 'g', GEMINI_API_KEY: 'x' }, fetchImpl, ip: 'chain-test' },
  );
  assert.equal(out.provider, 'gemini');
  assert.equal(out.skipped[0].provider, 'groq');
  resetResting();
});
