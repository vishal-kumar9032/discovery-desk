// Free-model adapters. Discovery Desk only uses models that are free to run:
//  - Groq free tier (Llama 3.3 70B, open-weight)            GROQ_API_KEY
//  - Google Gemini API free tier (Gemini Flash)              GEMINI_API_KEY
//  - Ollama on your own machine (any open-weight model)      OLLAMA_URL
// No paid plan is needed or used. Keys stay on the server and are never logged.

import { parseJsonLoose } from '../public/engine/prompts.js';

const DEFAULTS = {
  groq: { model: 'llama-3.3-70b-versatile', fallbackModel: 'llama-3.1-8b-instant' },
  gemini: { model: 'gemini-2.5-flash' },
  ollama: { model: 'llama3.1:8b' },
};

export class LlmError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

/** Pick a provider from the request (a founder's own free key) or the server's env. */
export function resolveProvider(env = process.env, userKey = '') {
  const key = String(userKey || '').trim();
  if (key) {
    if (/^gsk_[A-Za-z0-9]{20,}$/.test(key)) return { name: 'groq', key, model: env.GROQ_MODEL || DEFAULTS.groq.model, byoKey: true };
    if (/^AIza[0-9A-Za-z_-]{30,}$/.test(key)) return { name: 'gemini', key, model: env.GEMINI_MODEL || DEFAULTS.gemini.model, byoKey: true };
    throw new LlmError('That key does not look like a Groq (gsk_...) or Gemini (AIza...) key.', 400);
  }
  if (env.GROQ_API_KEY) return { name: 'groq', key: env.GROQ_API_KEY, model: env.GROQ_MODEL || DEFAULTS.groq.model };
  if (env.GEMINI_API_KEY) return { name: 'gemini', key: env.GEMINI_API_KEY, model: env.GEMINI_MODEL || DEFAULTS.gemini.model };
  if (env.OLLAMA_URL) return { name: 'ollama', url: env.OLLAMA_URL.replace(/\/$/, ''), model: env.OLLAMA_MODEL || DEFAULTS.ollama.model };
  return null;
}

export function describeProvider(p) {
  if (!p) return null;
  const plan = { groq: 'Groq free tier', gemini: 'Gemini API free tier', ollama: 'Ollama, local open-weight model' }[p.name];
  return { provider: p.name, model: p.model, plan, byoKey: !!p.byoKey };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(fn, { tries = 3, fetchImpl }) {
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn(fetchImpl);
    } catch (err) {
      lastErr = err;
      const retryable = err.status === 429 || err.status >= 500 || err.name === 'AbortError';
      if (!retryable || attempt === tries - 1) break;
      const wait = Math.min(15000, err.retryAfterMs || 1500 * 2 ** attempt);
      await sleep(wait);
    }
  }
  throw lastErr;
}

async function postJson(fetchImpl, url, body, headers, timeoutMs = 45000) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...headers },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    const text = await res.text();
    if (!res.ok) {
      let msg = `${res.status}`;
      try { msg = JSON.parse(text)?.error?.message || msg; } catch { /* keep status */ }
      const err = new LlmError(`Model provider error: ${msg}`.slice(0, 300), res.status);
      const ra = Number(res.headers.get('retry-after'));
      if (ra) err.retryAfterMs = ra * 1000;
      throw err;
    }
    return JSON.parse(text);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask a free model for a JSON answer.
 * @returns {Promise<{json:any, usage:{in:number,out:number}, provider:string, model:string}>}
 */
export async function chatJson(provider, { system, user, maxTokens = 1200 }, { fetchImpl = globalThis.fetch } = {}) {
  if (!provider) throw new LlmError('No free model is configured on this server.', 503);

  if (provider.name === 'groq') {
    const call = (model) => withRetry((f) => postJson(f, 'https://api.groq.com/openai/v1/chat/completions', {
      model,
      temperature: 0.1,
      max_tokens: maxTokens,
      response_format: { type: 'json_object' },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, { authorization: `Bearer ${provider.key}` }), { fetchImpl });
    let model = provider.model;
    let data;
    try {
      data = await call(model);
    } catch (err) {
      // Free-tier limits differ per model; the smaller open model often still has room.
      if (err.status !== 429 || !DEFAULTS.groq.fallbackModel || model === DEFAULTS.groq.fallbackModel) throw err;
      model = DEFAULTS.groq.fallbackModel;
      data = await call(model);
    }
    const text = data?.choices?.[0]?.message?.content;
    return finish(text, { in: data?.usage?.prompt_tokens || 0, out: data?.usage?.completion_tokens || 0 }, 'groq', model);
  }

  if (provider.name === 'gemini') {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(provider.model)}:generateContent`;
    const data = await withRetry((f) => postJson(f, url, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.1, maxOutputTokens: maxTokens, responseMimeType: 'application/json' },
    }, { 'x-goog-api-key': provider.key }), { fetchImpl });
    const text = data?.candidates?.[0]?.content?.parts?.map((p) => p.text || '').join('');
    const u = data?.usageMetadata || {};
    return finish(text, { in: u.promptTokenCount || 0, out: u.candidatesTokenCount || 0 }, 'gemini', provider.model);
  }

  if (provider.name === 'ollama') {
    const data = await withRetry((f) => postJson(f, `${provider.url}/api/chat`, {
      model: provider.model,
      stream: false,
      format: 'json',
      options: { temperature: 0.1, num_predict: maxTokens },
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, {}, 120000), { fetchImpl, tries: 2 });
    return finish(data?.message?.content, { in: data?.prompt_eval_count || 0, out: data?.eval_count || 0 }, 'ollama', provider.model);
  }

  throw new LlmError(`Unknown provider ${provider.name}`, 500);
}

function finish(text, usage, provider, model) {
  const json = parseJsonLoose(text);
  if (json === null) throw new LlmError('The model did not return valid JSON.', 502);
  return { json, usage, provider, model };
}
