// Request handling shared by the Vercel functions (api/) and the local server.

import { chatJsonChain, describeChain, LlmError, resolveProviders } from './llm.js';
import { groundQuote } from '../public/engine/ground.js';
import {
  LIMITS, extractPrompt, validateExtraction, groupPrompt, validateGroups, draftsPrompt, validateDrafts,
} from '../public/engine/prompts.js';

// A small per-instance limiter so one visitor can't use up the free quota for everyone.
const hits = new Map();
const WINDOW_MS = 60_000;
const MAX_PER_WINDOW = 40;

function rateLimited(ip) {
  const now = Date.now();
  const arr = (hits.get(ip) || []).filter((t) => now - t < WINDOW_MS);
  arr.push(now);
  hits.set(ip, arr);
  if (hits.size > 5000) hits.clear();
  return arr.length > MAX_PER_WINDOW;
}

export function status(env = process.env) {
  const ps = resolveProviders(env);
  return { ok: true, mode: ps.length ? 'ai' : 'none', ai: describeChain(ps), limits: LIMITS };
}

// A one-call health check: does the configured model answer, and do its quotes
// match the text word for word? Cached so a public URL can't burn the free quota.
const PROBE_TEXT = [
  'Interviewer: How do you get paid by clients today?',
  'Asha: I send a PDF invoice by email and then I wait. Most clients pay three or four weeks late.',
  'Interviewer: What do you do when they are late?',
  'Asha: I keep a spreadsheet and send reminder emails every Friday. It takes about two hours a week and I hate it.',
  'Interviewer: Would you pay for a tool that did that?',
  'Asha: Maybe 300 rupees a month, not more.',
].join('\n');
const probeCache = new Map();
const PROBE_TTL_MS = 10 * 60_000;

async function probeOne(providers, fetchImpl) {
  const started = Date.now();
  const prompt = extractPrompt({
    hypothesis: 'Freelancers lose hours chasing late invoices and would pay 499 rupees a month to automate reminders.',
    segment: '',
    interview: { id: 'P1', label: 'Asha, test interview', text: PROBE_TEXT },
  });
  try {
    const r = await chatJsonChain(providers, prompt, { fetchImpl, validate: validateExtraction });
    const findings = r.result || [];
    const matched = findings.filter((f) => groundQuote(f.quote, PROBE_TEXT).status !== 'ungrounded').length;
    return {
      ok: findings.length > 0 && matched === findings.length,
      provider: r.provider,
      model: r.model,
      findings: findings.length,
      quotesMatched: matched,
      ms: Date.now() - started,
      skipped: r.tried,
      sample: findings.slice(0, 3).map((f) => ({ type: f.type, quote: f.quote })),
    };
  } catch (err) {
    return { ok: false, provider: providers[0].name, model: providers[0].model, ms: Date.now() - started, error: err instanceof LlmError ? err.message : 'Unexpected error.', skipped: err.tried };
  }
}

/**
 * One real model call through the chain (or, with all, one per provider), checking
 * that every quote matches the text. Cached so a public URL can't burn the free quota.
 */
export async function probe({ env = process.env, fetchImpl, all = false } = {}) {
  const key = all ? 'all' : 'chain';
  const hit = probeCache.get(key);
  if (hit && Date.now() - hit.at < PROBE_TTL_MS) return { ...hit.result, cached: true };
  const providers = resolveProviders(env);
  if (!providers.length) return { ok: false, mode: 'none', error: 'No model key is set on this server.' };
  let result;
  if (all) {
    const each = [];
    for (const p of providers) each.push(await probeOne([p], fetchImpl));
    result = { ok: each.some((x) => x.ok), providers: each };
  } else {
    result = await probeOne(providers, fetchImpl);
  }
  result.at = new Date().toISOString();
  probeCache.set(key, { at: Date.now(), result });
  return result;
}

function bad(msg) {
  return new LlmError(msg, 400);
}

function str(v, max, name) {
  const s = String(v ?? '');
  if (s.length > max) throw bad(`${name} is too long (max ${max} characters).`);
  return s;
}

/**
 * @param {{task:string, payload:object}} body
 * @param {{ip?:string, env?:object, fetchImpl?:Function}} ctx
 */
export async function runAiTask(body, { ip = 'local', env = process.env, fetchImpl } = {}) {
  if (rateLimited(ip)) throw new LlmError('Too many requests from you in the last minute. Wait a moment and try again.', 429);
  const task = body?.task;
  const p = body?.payload || {};
  const providers = resolveProviders(env);
  if (!providers.length) throw new LlmError('No AI model is set up on this server. Add a free Groq, Gemini or OpenRouter key (see README).', 503);

  let prompt;
  let validate;
  if (task === 'extract') {
    const iv = p.interview || {};
    prompt = extractPrompt({
      hypothesis: str(p.hypothesis, LIMITS.maxHypothesisChars, 'Hypothesis'),
      segment: str(p.segment, 300, 'Segment'),
      interview: {
        id: str(iv.id, 20, 'Interview id'),
        label: str(iv.label, 120, 'Interview label'),
        text: str(iv.text, LIMITS.maxInterviewChars, 'Interview'),
      },
    });
    validate = validateExtraction;
  } else if (task === 'group') {
    const findings = Array.isArray(p.findings) ? p.findings.slice(0, LIMITS.maxInterviews * LIMITS.maxFindingsPerInterview) : [];
    prompt = groupPrompt({
      hypothesis: str(p.hypothesis, LIMITS.maxHypothesisChars, 'Hypothesis'),
      findings: findings.map((f) => ({
        id: str(f.id, 10, 'id'), type: str(f.type, 12, 'type'), stance: str(f.stance, 12, 'stance'), summary: str(f.summary, 200, 'summary'),
      })),
    });
    validate = validateGroups;
  } else if (task === 'drafts') {
    prompt = draftsPrompt({
      hypothesis: str(p.hypothesis, LIMITS.maxHypothesisChars, 'Hypothesis'),
      segment: str(p.segment, 300, 'Segment'),
      accepted: (p.accepted || []).slice(0, 60).map((a) => ({ title: str(a.title, 200, 'title'), count: Number(a.count) || 0, type: str(a.type, 12, 'type') })),
      against: (p.against || []).slice(0, 40).map((a) => ({ quote: str(a.quote, 500, 'quote'), response: str(a.response, 400, 'response') })),
      gaps: (p.gaps || []).slice(0, 12).map((g) => str(g, 300, 'gap')),
    });
    validate = validateDrafts;
  } else {
    throw bad('Unknown task.');
  }

  const r = await chatJsonChain(providers, prompt, { ...(fetchImpl ? { fetchImpl } : {}), validate });
  return { result: r.result, usage: r.usage, provider: r.provider, model: r.model, skipped: r.tried };
}

export function errorBody(err) {
  const status = err instanceof LlmError ? err.status : 500;
  const message = err instanceof LlmError ? err.message : 'Something went wrong on the server.';
  return { status, body: { ok: false, error: message } };
}
