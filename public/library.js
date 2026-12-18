// Saved analyses: export, import and clean-up of an analysis object.
// Pure functions, so they run in Node tests as well as in the browser.
import { LIMITS } from './engine/prompts.js';

export const EXPORT_FORMAT = 'discovery-desk-analysis';
export const EXPORT_VERSION = 1;

const STEPS = ['setup', 'run', 'review', 'challenge', 'decide'];
const TYPES = ['pain', 'workaround', 'wtp'];
const STANCES = ['supports', 'contradicts', 'mixed', 'neutral'];
const STATUSES = ['pending', 'accepted', 'rejected'];
const RESPONSES = ['noted', 'changes', 'dismiss'];
const EVENT_STATUS = ['running', 'done', 'fallback', 'error', 'failed'];

const oneOf = (v, list, dflt) => (list.includes(v) ? v : dflt);
const str = (v, max = 2000) => (v == null ? '' : String(v)).slice(0, max);
const num = (v, dflt = 0) => (Number.isFinite(Number(v)) ? Number(v) : dflt);
const arr = (v, max = 1000) => (Array.isArray(v) ? v.slice(0, max) : []);
const obj = (v) => (v && typeof v === 'object' && !Array.isArray(v) ? v : {});
const idLike = (v, prefix) => (new RegExp(`^${prefix}\\d{1,4}$`).test(String(v)) ? String(v) : null);

export function newId() {
  const rand = Math.random().toString(36).slice(2, 8);
  return `a${Date.now().toString(36)}${rand}`;
}

export function displayName(state) {
  const n = str(state?.name, 80).trim();
  if (n) return n;
  const hyp = str(state?.hypothesis, 400).trim().replace(/\s+/g, ' ');
  if (!hyp) return 'Untitled analysis';
  return hyp.length > 60 ? `${hyp.slice(0, 57).replace(/\s+\S*$/, '')}…` : hyp;
}

export function summary(state) {
  return {
    id: state.id,
    name: displayName(state),
    step: oneOf(state.step, STEPS, 'setup'),
    interviews: arr(state.interviews).length,
    updatedAt: num(state.updatedAt, Date.now()),
    finished: Boolean(state.timing?.finishedAt),
  };
}

/** Wraps an analysis for download. The model key is never part of state. */
export function exportAnalysis(state) {
  const { editing, dismissing, ...rest } = state;
  return { format: EXPORT_FORMAT, version: EXPORT_VERSION, exportedAt: new Date().toISOString(), analysis: rest };
}

/**
 * Parses an exported file and rebuilds a clean analysis from it. Unknown fields
 * are dropped and every value that reaches the page is checked against an
 * allowed list or turned into plain text, because the file may come from anyone.
 */
export function importAnalysis(text) {
  let data;
  try { data = JSON.parse(text); } catch { throw new Error('This file is not valid JSON.'); }
  if (data?.format !== EXPORT_FORMAT || !data.analysis) throw new Error('This is not a Discovery Desk analysis file.');
  if (num(data.version) > EXPORT_VERSION) throw new Error('This file was made by a newer version of Discovery Desk.');
  return sanitizeAnalysis(data.analysis);
}

export function sanitizeAnalysis(raw) {
  const s = obj(raw);
  const interviews = [];
  for (const iv of arr(s.interviews, LIMITS.maxInterviews)) {
    const id = idLike(iv?.id, 'I');
    if (!id || interviews.some((x) => x.id === id)) continue;
    interviews.push({ id, label: str(iv.label, 100) || `Interview ${id.slice(1)}`, text: str(iv.text, LIMITS.maxInterviewChars) });
  }
  const ivIds = new Set(interviews.map((i) => i.id));

  const findings = [];
  for (const f of arr(s.findings, 2000)) {
    const id = idLike(f?.id, 'F');
    if (!id || !ivIds.has(f.interviewId) || findings.some((x) => x.id === id)) continue;
    const span = Array.isArray(f.span) && f.span.length === 2 ? [num(f.span[0]), num(f.span[1])] : null;
    findings.push({
      id,
      interviewId: f.interviewId,
      type: oneOf(f.type, TYPES, 'pain'),
      stance: oneOf(f.stance, STANCES, 'neutral'),
      quote: str(f.quote, 1000),
      proposedQuote: str(f.proposedQuote, 1000),
      summary: str(f.summary, 300),
      strength: Math.max(1, Math.min(3, num(f.strength, 2))),
      grounding: oneOf(f.grounding, ['exact', 'repaired'], 'exact'),
      span,
      source: oneOf(f.source, ['ai', 'rules'], 'rules'),
      price: f.price && typeof f.price === 'object' ? { amount: num(f.price.amount), currency: str(f.price.currency, 5) } : undefined,
    });
  }
  const fIds = new Set(findings.map((f) => f.id));

  const themes = [];
  const used = new Set();
  for (const t of arr(s.themes, 1000)) {
    const id = idLike(t?.id, 'T');
    if (!id || themes.some((x) => x.id === id)) continue;
    const findingIds = arr(t.findingIds).filter((x) => fIds.has(x) && !used.has(x));
    if (!findingIds.length) continue;
    findingIds.forEach((x) => used.add(x));
    themes.push({
      id,
      type: oneOf(t.type, TYPES, 'pain'),
      title: str(t.title, 140) || 'Untitled finding',
      originalTitle: str(t.originalTitle, 140),
      note: str(t.note, 240),
      findingIds,
      interviewIds: [...new Set(findingIds.map((x) => findings.find((f) => f.id === x).interviewId))],
      stance: oneOf(t.stance, STANCES, 'neutral'),
      method: oneOf(t.method, ['ai', 'rules', 'manual', 'founder', 'single'], 'rules'),
      status: oneOf(t.status, STATUSES, 'pending'),
    });
  }

  const responses = {};
  for (const [k, r] of Object.entries(obj(s.responses))) {
    if (!fIds.has(k) || !RESPONSES.includes(r?.kind)) continue;
    responses[k] = { kind: r.kind, ...(r.kind === 'dismiss' ? { reason: str(r.reason, 400) } : {}) };
  }

  let drafts = null;
  if (s.drafts && typeof s.drafts === 'object') {
    drafts = {
      questions: arr(s.drafts.questions, 12).map((q) => ({ question: str(q?.question, 400), why: str(q?.why, 300), keep: q?.keep !== false })),
      email: { subject: str(s.drafts.email?.subject, 200), body: str(s.drafts.email?.body, 4000) },
      source: oneOf(s.drafts.source, ['ai', 'rules'], 'rules'),
    };
  }

  let runLog = null;
  if (s.runLog && typeof s.runLog === 'object') {
    const l = s.runLog;
    runLog = {
      calls: arr(l.calls, 100).map((c) => ({
        step: str(c?.step, 20), interviewId: ivIds.has(c?.interviewId) ? c.interviewId : undefined, ok: Boolean(c?.ok),
        model: str(c?.model, 80), provider: str(c?.provider, 40), in: num(c?.in), out: num(c?.out), ms: num(c?.ms), error: str(c?.error, 300),
      })),
      notes: arr(l.notes, 100).map((n) => str(n, 400)),
      ms: num(l.ms), exact: num(l.exact), repaired: num(l.repaired),
      groupedBy: oneOf(l.groupedBy, ['ai', 'rules', 'single', 'none'], 'rules'),
      engineLabel: str(l.engineLabel, 120), mode: oneOf(l.mode, ['ai', 'offline'], 'offline'),
      at: str(l.at, 40) || new Date().toISOString(),
    };
  }

  const events = {};
  for (const [k, e] of Object.entries(obj(s.events))) {
    if (!['read', 'extract', 'ground', 'group', 'handoff'].includes(k)) continue;
    const per = {};
    for (const [ivId, x] of Object.entries(obj(e?.per))) {
      if (ivIds.has(ivId)) per[ivId] = { status: oneOf(x?.status, EVENT_STATUS, 'done'), source: oneOf(x?.source, ['ai', 'rules'], 'rules'), count: num(x?.count) };
    }
    events[k] = {
      status: oneOf(e?.status, EVENT_STATUS, 'done'), detail: str(e?.detail, 200),
      exact: num(e?.exact), repaired: num(e?.repaired), dropped: num(e?.dropped), themes: num(e?.themes), by: oneOf(e?.by, ['ai', 'rules', 'single', 'none'], 'rules'), per,
    };
  }

  const timing = obj(s.timing);
  const stepIdx = Math.max(0, STEPS.indexOf(s.step));
  const hasRun = Boolean(runLog && themes.length);
  const maxStep = hasRun ? Math.min(num(s.maxStep, stepIdx), 4) : 0;
  return {
    name: str(s.name, 80),
    hypothesis: str(s.hypothesis, LIMITS.maxHypothesisChars),
    segment: str(s.segment, 200),
    interviews,
    findings,
    themes,
    dropped: arr(s.dropped, 200).map((d) => ({ interviewId: ivIds.has(d?.interviewId) ? d.interviewId : '', quote: str(d?.quote, 1000), summary: str(d?.summary, 300), reason: str(d?.reason, 200) })),
    runLog,
    events,
    responses,
    drafts,
    timing: { runMs: num(timing.runMs), reviewMs: num(timing.reviewMs), finishedAt: num(timing.finishedAt) || undefined },
    baselineMin: Math.max(1, Math.min(240, num(s.baselineMin, 20))),
    step: hasRun ? STEPS[Math.min(stepIdx, maxStep)] : 'setup',
    maxStep,
    filter: 'all',
  };
}
