// The agent loop. Runs in the browser so the founder sees each step happen;
// the `ai` function it is given calls our own server, which calls a free model.
//
//   read -> extract (per interview, AI or rules) -> check every quote -> group -> hand to founder
//
// Any AI step that fails falls back to the rules engine for that step and says so.

import { groundQuote } from './ground.js';
import { plural } from './text.js';
import { extractHeuristic } from './heuristic.js';
import { clusterFindings, applyGroups } from './cluster.js';
import { blindSpots, contradictions, offlineDrafts, verdict } from './analysis.js';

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
 * @param {'ai'|'offline'} o.mode
 * @param {(task:string, payload:object)=>Promise<{result:any, usage?:{in:number,out:number}, provider?:string, model?:string}>} [o.ai]
 * @param {(e:object)=>void} [o.onEvent]
 * @param {number} [o.concurrency]
 */
export async function runPipeline({ hypothesis, segment = '', interviews, mode, ai, onEvent = () => {}, concurrency = 2 }) {
  const t0 = Date.now();
  const calls = [];
  const notes = [];
  const useAi = mode === 'ai' && typeof ai === 'function';

  onEvent({ step: 'read', status: 'done', detail: `${plural(interviews.length, 'interview')}, ${interviews.reduce((a, i) => a + i.text.split(/\s+/).length, 0).toLocaleString('en-IN')} words` });
  onEvent({ step: 'extract', status: 'running' });

  const perInterview = await mapLimit(interviews, useAi ? concurrency : 4, async (iv) => {
    onEvent({ step: 'extract', interviewId: iv.id, status: 'running' });
    if (useAi) {
      const started = Date.now();
      try {
        const r = await ai('extract', { hypothesis, segment, interview: iv });
        calls.push({ step: 'extract', interviewId: iv.id, ok: true, ms: Date.now() - started, ...meta(r) });
        onEvent({ step: 'extract', interviewId: iv.id, status: 'done', source: 'ai', count: r.result.length });
        return r.result.map((f) => ({ ...f, interviewId: iv.id, source: 'ai' }));
      } catch (err) {
        calls.push({ step: 'extract', interviewId: iv.id, ok: false, ms: Date.now() - started, error: String(err.message || err) });
        notes.push(`AI extraction failed for ${iv.id} (${String(err.message || err)}); used the rules engine instead.`);
        const fs = extractHeuristic(iv, hypothesis);
        onEvent({ step: 'extract', interviewId: iv.id, status: 'fallback', source: 'rules', count: fs.length });
        return fs.map((f) => ({ ...f, interviewId: iv.id, source: 'rules' }));
      }
    }
    const fs = extractHeuristic(iv, hypothesis);
    onEvent({ step: 'extract', interviewId: iv.id, status: 'done', source: 'rules', count: fs.length });
    return fs.map((f) => ({ ...f, interviewId: iv.id, source: 'rules' }));
  });
  onEvent({ step: 'extract', status: 'done' });

  // Check every quote against the transcript it claims to come from.
  onEvent({ step: 'ground', status: 'running' });
  const findings = [];
  const dropped = [];
  let exact = 0;
  let repaired = 0;
  const seen = new Set();
  for (const f of perInterview.flat()) {
    const iv = interviews.find((i) => i.id === f.interviewId);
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
  onEvent({ step: 'ground', status: 'done', exact, repaired, dropped: dropped.length });

  // Group into themes.
  onEvent({ step: 'group', status: 'running' });
  let themes;
  let groupedBy = 'rules';
  if (useAi && findings.length > 1) {
    const started = Date.now();
    try {
      const r = await ai('group', { hypothesis, findings: findings.map(({ id, type, stance, summary }) => ({ id, type, stance, summary })) });
      calls.push({ step: 'group', ok: true, ms: Date.now() - started, ...meta(r) });
      const applied = applyGroups(r.result, findings);
      themes = applied.themes;
      groupedBy = 'ai';
      for (const p of applied.problems) notes.push(`Grouping check: ${p}.`);
    } catch (err) {
      calls.push({ step: 'group', ok: false, ms: Date.now() - started, error: String(err.message || err) });
      notes.push(`AI grouping failed (${String(err.message || err)}); grouped by rules instead.`);
    }
  }
  if (!themes) themes = clusterFindings(findings);
  onEvent({ step: 'group', status: 'done', themes: themes.length, by: groupedBy });

  const ms = Date.now() - t0;
  onEvent({ step: 'handoff', status: 'done' });
  return { findings, themes, dropped, log: { calls, notes, ms, exact, repaired, groupedBy } };
}

function meta(r) {
  return { provider: r.provider, model: r.model, in: r.usage?.in || 0, out: r.usage?.out || 0, ...(r.skipped?.length ? { skipped: r.skipped } : {}) };
}

/** Checkpoint 2 material. AI drafts if available, else templates. */
export async function generateDrafts(state, { mode, ai }) {
  if (mode === 'ai' && typeof ai === 'function') {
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
      const d = offlineDrafts(state);
      return { ...d, source: 'rules', call: { step: 'drafts', ok: false, ms: Date.now() - started, error: String(err.message || err) } };
    }
  }
  return { ...offlineDrafts(state), source: 'rules' };
}
