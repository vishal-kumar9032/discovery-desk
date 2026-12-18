// The agent loop. Runs in the browser so the founder sees each step happen;
// the `ai` function it is given calls our own server, which calls a free model
// (Groq, then Gemini, then OpenRouter).
//
//   read -> extract (AI, per interview) -> check every quote -> group (AI) -> hand to founder
//
// Every reading step is done by a model. If a call fails, the run stops with a
// RunError that names what failed; results that did come back are kept in
// `cache`, so "Try again" only repeats the calls that failed.

import { groundQuote } from './ground.js';
import { plural } from './text.js';
import { singleThemes, applyGroups } from './cluster.js';
import { blindSpots, contradictions, verdict } from './analysis.js';

export class RunError extends Error {
  constructor(message, { step, failed = [], calls = [] } = {}) {
    super(message);
    this.name = 'RunError';
    this.step = step;
    this.failed = failed;
    this.calls = calls;
  }
}

async function mapLimit(items, limit, fn) {
  const out = new Array(items.length);
  let next = 0;
  async function worker() {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  }
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return out;
}

/**
 * @param {object} o
 * @param {string} o.hypothesis
 * @param {string} [o.segment]
 * @param {Array<{id,label,text}>} o.interviews
 * @param {(task:string, payload:object)=>Promise<{result:any, usage?:{in:number,out:number}, provider?:string, model?:string}>} o.ai
 * @param {(e:object)=>void} [o.onEvent]
 * @param {number} [o.concurrency]
 * @param {{extract?:object, group?:object}} [o.cache] results kept from an earlier try of the same run
 */
export async function runPipeline({ hypothesis, segment = '', interviews, ai, onEvent = () => {}, concurrency = 2, cache = {} }) {
  if (typeof ai !== 'function') throw new RunError('AI models are not set up on this server.', { step: 'setup' });
  const t0 = Date.now();
  const calls = [];
  const notes = [];
  cache.extract = cache.extract || {};

  onEvent({ step: 'read', status: 'done', detail: `${plural(interviews.length, 'interview')}, ${interviews.reduce((a, i) => a + i.text.split(/\s+/).length, 0).toLocaleString('en-IN')} words` });
  onEvent({ step: 'extract', status: 'running' });

  const failed = [];
  await mapLimit(interviews, concurrency, async (iv) => {
    const kept = cache.extract[iv.id];
    if (kept) {
      calls.push(kept.call);
      onEvent({ step: 'extract', interviewId: iv.id, status: 'done', source: 'ai', count: kept.findings.length });
      return;
    }
    onEvent({ step: 'extract', interviewId: iv.id, status: 'running' });
    const started = Date.now();
    try {
      const r = await ai('extract', { hypothesis, segment, interview: iv });
      const call = { step: 'extract', interviewId: iv.id, ok: true, ms: Date.now() - started, ...meta(r) };
      calls.push(call);
      cache.extract[iv.id] = { call, findings: r.result.map((f) => ({ ...f, interviewId: iv.id, source: 'ai' })) };
      onEvent({ step: 'extract', interviewId: iv.id, status: 'done', source: 'ai', count: r.result.length });
    } catch (err) {
      const error = String(err.message || err);
      calls.push({ step: 'extract', interviewId: iv.id, ok: false, ms: Date.now() - started, error });
      failed.push({ id: iv.id, label: iv.label, error });
      onEvent({ step: 'extract', interviewId: iv.id, status: 'failed', error });
    }
  });
  if (failed.length) {
    onEvent({ step: 'extract', status: 'failed' });
    const which = failed.length === interviews.length ? 'any interview' : plural(failed.length, 'interview');
    throw new RunError(`The AI models couldn't read ${which}.`, { step: 'extract', failed, calls });
  }
  onEvent({ step: 'extract', status: 'done' });

  // Check every quote against the transcript it claims to come from.
  onEvent({ step: 'ground', status: 'running' });
  const findings = [];
  const dropped = [];
  let exact = 0;
  let repaired = 0;
  const seen = new Set();
  for (const iv of interviews) {
    for (const f of cache.extract[iv.id].findings) {
      const g = groundQuote(f.quote, iv.text);
      if (g.status === 'ungrounded') {
        dropped.push({ ...f, reason: g.reason });
        continue;
      }
      const key = `${f.interviewId}:${g.start}:${g.end}:${f.type}`;
      if (seen.has(key)) continue; // same span, same type: keep one
      seen.add(key);
      if (g.status === 'exact') exact++; else repaired++;
      findings.push({
        ...f,
        id: `F${findings.length + 1}`,
        quote: g.quote,
        proposedQuote: g.status === 'repaired' ? f.quote : undefined,
        grounding: g.status,
        span: [g.start, g.end],
      });
    }
  }
  onEvent({ step: 'ground', status: 'done', exact, repaired, dropped: dropped.length });

  // Group into themes. One finding needs no grouping.
  onEvent({ step: 'group', status: 'running' });
  let themes;
  let groupedBy = 'ai';
  if (findings.length > 1) {
    const key = findings.map((f) => f.id + f.summary).join('|');
    let r = cache.group?.key === key ? cache.group.r : null;
    const started = Date.now();
    if (!r) {
      try {
        r = await ai('group', { hypothesis, findings: findings.map(({ id, type, stance, summary }) => ({ id, type, stance, summary })) });
        cache.group = { key, r, call: { step: 'group', ok: true, ms: Date.now() - started, ...meta(r) } };
      } catch (err) {
        const error = String(err.message || err);
        calls.push({ step: 'group', ok: false, ms: Date.now() - started, error });
        onEvent({ step: 'group', status: 'failed', error });
        throw new RunError("The AI models couldn't group the findings into themes.", { step: 'group', failed: [{ id: 'group', error }], calls });
      }
    }
    calls.push(cache.group.call);
    const applied = applyGroups(r.result, findings);
    themes = applied.themes;
    for (const p of applied.problems) notes.push(`Grouping check: ${p}.`);
  } else {
    themes = singleThemes(findings);
    groupedBy = findings.length ? 'single' : 'none';
  }
  onEvent({ step: 'group', status: 'done', themes: themes.length, by: groupedBy });

  const ms = Date.now() - t0;
  onEvent({ step: 'handoff', status: 'done' });
  return { findings, themes, dropped, log: { calls, notes, ms, exact, repaired, groupedBy } };
}

function meta(r) {
  return { provider: r.provider, model: r.model, in: r.usage?.in || 0, out: r.usage?.out || 0, ...(r.skipped?.length ? { skipped: r.skipped } : {}) };
}

/** Checkpoint 2 material: follow-up questions and an email, written by the model. Throws on failure. */
export async function generateDrafts(state, { ai }) {
  if (typeof ai !== 'function') throw new RunError('AI models are not set up on this server.', { step: 'drafts' });
  const v = verdict(state);
  const accepted = state.themes
    .filter((t) => t.status === 'accepted')
    .map((t) => ({ title: t.title, count: t.interviewIds.length, type: t.type }));
  const against = contradictions(state).map(({ finding }) => {
    const r = state.responses?.[finding.id];
    const resp = !r ? 'no response' : r.kind === 'dismiss' ? `dismissed: ${r.reason}` : r.kind === 'changes' ? 'founder says this changes the plan' : 'founder noted it';
    return { quote: finding.quote, response: resp };
  });
  const gaps = blindSpots(state).map((s) => s.text).concat(v.rules);
  const started = Date.now();
  try {
    const r = await ai('drafts', { hypothesis: state.hypothesis, segment: state.segment, accepted, against, gaps });
    return { ...r.result, source: 'ai', call: { step: 'drafts', ok: true, ms: Date.now() - started, ...meta(r) } };
  } catch (err) {
    const error = String(err.message || err);
    throw new RunError("The AI models couldn't write the follow-ups.", { step: 'drafts', failed: [{ id: 'drafts', error }], calls: [{ step: 'drafts', ok: false, ms: Date.now() - started, error }] });
  }
}
