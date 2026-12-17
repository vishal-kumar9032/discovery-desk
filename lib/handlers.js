// Request handling shared by the Vercel functions (api/) and the local server.

import { chatJson, describeProvider, LlmError, resolveProvider } from './llm.js';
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
  const p = resolveProvider(env);
  return { ok: true, mode: p ? 'ai' : 'offline', ai: describeProvider(p), limits: LIMITS };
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
let probeCache = null;
const PROBE_TTL_MS = 10 * 60_000;

export async function probe({ env = process.env, fetchImpl } = {}) {
  if (probeCache && Date.now() - probeCache.at < PROBE_TTL_MS) return { ...probeCache.result, cached: true };
  const provider = resolveProvider(env);
  if (!provider) return { ok: false, mode: 'offline', error: 'No model key is set on this server.' };
  const started = Date.now();
  let result;
  try {
    const prompt = extractPrompt({
      hypothesis: 'Freelancers lose hours chasing late invoices and would pay 499 rupees a month to automate reminders.',
      segment: '',
      interview: { id: 'P1', label: 'Asha, test interview', text: PROBE_TEXT },
    });
    const r = await chatJson(provider, prompt, fetchImpl ? { fetchImpl } : undefined);
    const findings = validateExtraction(r.json) || [];
    const matched = findings.filter((f) => groundQuote(f.quote, PROBE_TEXT).status !== 'ungrounded').length;
    result = {
      ok: findings.length > 0 && matched === findings.length,
      provider: r.provider,
      model: r.model,
      findings: findings.length,
      quotesMatched: matched,
      ms: Date.now() - started,
      sample: findings.slice(0, 3).map((f) => ({ type: f.type, quote: f.quote })),
    };
  } catch (err) {
    result = { ok: false, provider: provider.name, model: provider.model, ms: Date.now() - started, error: err instanceof LlmError ? err.message : 'Unexpected error.' };
  }
  result.at = new Date().toISOString();
  probeCache = { at: Date.now(), result };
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
 * @param {{userKey?:string, ip?:string, env?:object, fetchImpl?:Function}} ctx
 */
export async function runAiTask(body, { userKey = '', ip = 'local', env = process.env, fetchImpl } = {}) {
  if (rateLimited(ip)) throw new LlmError('Too many requests from you in the last minute. Wait a moment and try again.', 429);
  const task = body?.task;
  const p = body?.payload || {};
  const provider = resolveProvider(env, userKey);
  if (!provider) throw new LlmError('No free model is set up on this server. Use offline mode or add your own free Groq key.', 503);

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

  const r = await chatJson(provider, prompt, fetchImpl ? { fetchImpl } : undefined);
  const result = validate(r.json);
  if (result === null) throw new LlmError('The model reply was missing the expected fields.', 502);
  return { result, usage: r.usage, provider: r.provider, model: r.model };
}

export function errorBody(err) {
  const status = err instanceof LlmError ? err.status : 500;
  const message = err instanceof LlmError ? err.message : 'Something went wrong on the server.';
  return { status, body: { ok: false, error: message } };
}
