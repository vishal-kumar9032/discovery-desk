// Free-model adapters. Discovery Desk only uses models that are free to run:
//  - Groq free tier (gpt-oss-120b, open-weight)               GROQ_API_KEY, GROQ_MODEL
//  - Google Gemini API free tier (Gemini Flash-Lite)          GEMINI_API_KEY, GEMINI_MODEL
//  - OpenRouter free models (":free" models, openrouter/free)  OPENROUTER_API_KEY, OPENROUTER_MODEL
//  - Ollama on your own machine (any open-weight model)       OLLAMA_URL
// Every provider whose key is set joins a chain. A call goes to the first one
// that isn't resting; on a rate limit, quota, timeout or model error it moves
// to the next, and a rate-limited provider is skipped for a while.
// AI_PROVIDER_ORDER (e.g. "gemini,groq,openrouter") changes the order.
// No paid plan is needed or used. Keys stay on the server and are never logged.

import { parseJsonLoose } from '../public/engine/prompts.js';

const DEFAULTS = {
  // Groq retired the Llama 3.x models on Aug 16, 2026 and recommends gpt-oss.
  // Free tier: about 100 requests a day per model, so the fallback model adds its own 100.
  groq: { model: 'openai/gpt-oss-120b', fallbackModel: 'openai/gpt-oss-20b' },
  // Gemini 2.0 models are shut down and 2.5 is limited to earlier users.
  gemini: { model: 'gemini-3.5-flash-lite', fallbackModel: 'gemini-3.6-flash' },
  // openrouter/free picks a free model that can do what the request asks, JSON included.
  // Free models: 50 requests a day, or 1,000 once the account has bought 10 credits.
  openrouter: { model: 'openrouter/free', fallbackModel: 'qwen/qwen3.8-27b:free' },
  ollama: { model: 'llama3.1:8b' },
};

// Order when AI_PROVIDER_ORDER isn't set: most free requests a day first, as far as
// the providers publish them. Gemini Flash-Lite's free allowance is set per project,
// so it sits after Groq; OpenRouter's 50 a day without credits makes it the last resort.
const DEFAULT_ORDER = ['groq', 'gemini', 'openrouter', 'ollama'];
const PLAN = {
  groq: 'Groq free tier',
  gemini: 'Gemini API free tier',
  openrouter: 'OpenRouter free models',
  ollama: 'Ollama, local open-weight model',
};
const LABEL = { groq: 'Groq', gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama' };

export class LlmError extends Error {
  constructor(message, status = 502) {
    super(message);
    this.status = status;
  }
}

function make(name, env, key) {
  if (name === 'groq') return { name, key, model: env.GROQ_MODEL || DEFAULTS.groq.model, fallbackModel: env.GROQ_FALLBACK_MODEL || DEFAULTS.groq.fallbackModel };
  if (name === 'gemini') return { name, key, model: env.GEMINI_MODEL || DEFAULTS.gemini.model, fallbackModel: env.GEMINI_FALLBACK_MODEL || DEFAULTS.gemini.fallbackModel };
  if (name === 'openrouter') return { name, key, model: env.OPENROUTER_MODEL || DEFAULTS.openrouter.model, fallbackModel: env.OPENROUTER_FALLBACK_MODEL || DEFAULTS.openrouter.fallbackModel };
  return null;
}

/** Every provider this server has a key for, in the order to try them. */
export function resolveProviders(env = process.env) {
  const available = {
    groq: env.GROQ_API_KEY ? make('groq', env, env.GROQ_API_KEY) : null,
    gemini: env.GEMINI_API_KEY ? make('gemini', env, env.GEMINI_API_KEY) : null,
    openrouter: env.OPENROUTER_API_KEY ? make('openrouter', env, env.OPENROUTER_API_KEY) : null,
    ollama: env.OLLAMA_URL ? { name: 'ollama', url: env.OLLAMA_URL.replace(/\/$/, ''), model: env.OLLAMA_MODEL || DEFAULTS.ollama.model } : null,
  };
  const asked = String(env.AI_PROVIDER_ORDER || '').toLowerCase().split(/[\s,]+/).filter((n) => n in available);
  const order = [...new Set([...asked, ...DEFAULT_ORDER])];
  return order.map((n) => available[n]).filter(Boolean);
}

/** The first provider in the chain, or null. */
export function resolveProvider(env = process.env) {
  return resolveProviders(env)[0] || null;
}

export function describeProvider(p) {
  if (!p) return null;
  return { provider: p.name, label: LABEL[p.name], model: p.model, plan: PLAN[p.name] };
}

export function describeChain(providers) {
  if (!providers?.length) return null;
  const first = describeProvider(providers[0]);
  return {
    ...first,
    plan: providers.length > 1 ? `${providers.length} free providers, switching automatically` : first.plan,
    chain: providers.map((p) => ({ ...describeProvider(p), resting: restingFor(p.name) })),
  };
}

// ---- Switching between providers ----
// Remembered per server instance: which provider is resting after a rate limit, and until when.
const resting = new Map();

export function restingFor(name, now = Date.now()) {
  const until = resting.get(name) || 0;
  return until > now ? Math.ceil((until - now) / 1000) : 0;
}

export function resetResting() { resting.clear(); }

/** How long to skip a provider after this error, in ms. 0 means don't skip it later. */
export function restFor(err, now = Date.now()) {
  const msg = String(err?.detail || err?.message || '');
  const daily = /per day|daily|RPD|TPD|quota|exhausted|credits?\b/i.test(msg);
  if (err?.status === 429 || err?.status === 402 || (err?.status === 403 && daily)) {
    if (daily) {
      // Daily allowances reset at midnight UTC for these providers; cap the rest at 6 hours.
      const midnight = new Date(now);
      midnight.setUTCHours(24, 0, 0, 0);
      return Math.min(midnight - now, 6 * 3600_000);
    }
    return Math.max(err.retryAfterMs || 0, 60_000);
  }
  if (err?.status >= 500 || err?.name === 'AbortError') return 30_000;
  return 0;
}

/** Errors worth trying the next provider for. A bad request from us is not one of them. */
function switchable(err) {
  if (!err) return false;
  if (err.name === 'AbortError') return true;
  if ([401, 402, 403, 404, 408, 409, 429].includes(err.status) || err.status >= 500) return true;
  if (err.status === 400 && /model|decommission|not supported|unavailable/i.test(err.detail || '')) return true;
  return !!err.invalidReply;
}

/**
 * Try each provider in turn until one answers with a reply that passes `validate`.
 * @returns {Promise<{json:any, usage:object, provider:string, model:string, tried:Array}>}
 */
export async function chatJsonChain(providers, prompt, { fetchImpl = globalThis.fetch, validate, now = () => Date.now() } = {}) {
  if (!providers?.length) throw new LlmError('No free model is configured on this server.', 503);
  const t = now();
  // Providers that are resting go last rather than being dropped, so a run never fails
  // just because every provider hit a limit a while ago.
  const ordered = [...providers.filter((p) => !restingFor(p.name, t)), ...providers.filter((p) => restingFor(p.name, t))];
  const tried = [];
  let lastErr;
  for (let i = 0; i < ordered.length; i++) {
    const p = ordered[i];
    const more = i < ordered.length - 1;
    try {
      const r = await chatJson(p, prompt, { fetchImpl, retryRateLimit: !more });
      if (validate) {
        const v = validate(r.json);
        if (v === null || v === undefined) {
          const err = new LlmError('The model reply was missing the expected fields.', 502);
          err.invalidReply = true;
          throw err;
        }
        r.result = v;
      }
      resting.delete(p.name);
      return { ...r, tried };
    } catch (err) {
      lastErr = err;
      const rest = restFor(err, now());
      if (rest) resting.set(p.name, now() + rest);
      tried.push({ provider: p.name, model: p.model, error: String(err.message || err).slice(0, 160) });
      console.error(`[ai] ${p.name} failed: ${err.status || ''} ${String(err.message || '').slice(0, 200)}`);
      if (!switchable(err)) break;
    }
  }
  const names = tried.map((x) => LABEL[x.provider] || x.provider).join(', then ');
  const err = new LlmError(
    tried.length > 1 ? `Every model failed (${names}). Last error: ${lastErr?.message || 'unknown'}`.slice(0, 400) : (lastErr?.message || 'The model failed.'),
    lastErr?.status && lastErr.status !== 400 ? lastErr.status : 502,
  );
  err.tried = tried;
  throw err;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function withRetry(fn, { tries = 3, fetchImpl, retryRateLimit = true }) {
  let lastErr;
  for (let attempt = 0; attempt < tries; attempt++) {
    try {
      return await fn(fetchImpl);
    } catch (err) {
      lastErr = err;
      // With another provider waiting, a rate limit means "move on", not "wait here".
      const retryable = (err.status === 429 && retryRateLimit) || err.status >= 500 || err.name === 'AbortError';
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
      err.detail = String(msg);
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
export async function chatJson(provider, { system, user, maxTokens = 1200 }, { fetchImpl = globalThis.fetch, retryRateLimit = true } = {}) {
  if (!provider) throw new LlmError('No free model is configured on this server.', 503);
  const retry = { fetchImpl, retryRateLimit, tries: retryRateLimit ? 3 : 2 };

  // Try the main model, then the provider's smaller or free fallback model once.
  const withFallback = async (callModel) => {
    let model = provider.model;
    try {
      return { data: await callModel(model), model };
    } catch (err) {
      const fb = provider.fallbackModel;
      const canSwitch = err.status === 429 || err.status === 404 || (err.status === 400 && /model|decommission/i.test(err.detail || ''));
      console.error(`[${provider.name}] ${model} failed: ${err.status} ${String(err.message).slice(0, 200)}`);
      if (!canSwitch || !fb || model === fb) throw err;
      model = fb;
      return { data: await callModel(model), model };
    }
  };

  if (provider.name === 'groq' || provider.name === 'openrouter') {
    const url = provider.name === 'groq'
      ? 'https://api.groq.com/openai/v1/chat/completions'
      : 'https://openrouter.ai/api/v1/chat/completions';
    const headers = { authorization: `Bearer ${provider.key}` };
    if (provider.name === 'openrouter') {
      headers['http-referer'] = 'https://discovery-desk-ruby.vercel.app';
      headers['x-title'] = 'Discovery Desk';
    }
    const call = (model, { json = true } = {}) => withRetry((f) => postJson(f, url, {
      model,
      temperature: 0.1,
      // Reasoning models think before answering and the thinking counts toward this limit.
      max_completion_tokens: /gpt-oss|qwen|free|nemotron/i.test(model) ? maxTokens + 3000 : maxTokens,
      ...(provider.name === 'groq' && /gpt-oss/i.test(model) ? { reasoning_effort: 'low' } : {}),
      ...(provider.name === 'groq' && /qwen/i.test(model) ? { reasoning_format: 'hidden' } : {}),
      ...(provider.name === 'openrouter' ? { reasoning: { effort: 'low', exclude: true } } : {}),
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [{ role: 'system', content: system }, { role: 'user', content: user }],
    }, headers), retry);
    const tryModel = async (model) => {
      try {
        return await call(model);
      } catch (err) {
        // JSON mode can reject a reply the model almost got right; ask again without it and parse leniently.
        if (err.status === 400 && /json|response_format/i.test(err.detail || '')) return call(model, { json: false });
        throw err;
      }
    };
    const { data, model } = await withFallback(tryModel);
    if (data?.error) throw new LlmError(`Model provider error: ${data.error.message || 'unknown'}`.slice(0, 300), data.error.code || 502);
    const text = data?.choices?.[0]?.message?.content;
    // OpenRouter's router reports the free model it picked.
    const used = provider.name === 'openrouter' && data?.model ? data.model : model;
    return finish(text, { in: data?.usage?.prompt_tokens || 0, out: data?.usage?.completion_tokens || 0 }, provider.name, used);
  }

  if (provider.name === 'gemini') {
    const callModel = (model) => withRetry((f) => postJson(f, `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`, {
      systemInstruction: { parts: [{ text: system }] },
      contents: [{ role: 'user', parts: [{ text: user }] }],
      generationConfig: { temperature: 0.1, maxOutputTokens: maxTokens + 2000, responseMimeType: 'application/json' },
    }, { 'x-goog-api-key': provider.key }), retry);
    const { data, model } = await withFallback(callModel);
    const text = data?.candidates?.[0]?.content?.parts?.filter((p) => !p.thought).map((p) => p.text || '').join('');
    const u = data?.usageMetadata || {};
    return finish(text, { in: u.promptTokenCount || 0, out: u.candidatesTokenCount || 0 }, 'gemini', model);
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
  if (json === null) {
    const err = new LlmError('The model did not return valid JSON.', 502);
    err.invalidReply = true;
    throw err;
  }
  return { json, usage, provider, model };
}
