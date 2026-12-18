import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportAnalysis, importAnalysis, sanitizeAnalysis, displayName, summary } from '../public/library.js';
import { runPipeline } from '../public/engine/pipeline.js';
import { reportMarkdown } from '../public/engine/analysis.js';
import { sample } from '../public/samples/invoices.js';
import { standInAi } from './stand-in-ai.mjs';

const ai = async (task, payload) => standInAi(task, payload);

async function finished() {
  const r = await runPipeline({ ...sample, ai });
  const themes = r.themes.map((t, i) => ({ ...t, status: i === 1 ? 'rejected' : 'accepted' }));
  return {
    id: 'a1', name: '', ...sample, ...r, themes, runLog: { ...r.log, engineLabel: 'Groq', mode: 'ai', at: '2026-12-16T10:00:00Z' },
    responses: { [r.findings.find((f) => f.stance === 'contradicts').id]: { kind: 'dismiss', reason: 'Not our segment' } },
    drafts: { questions: [{ question: 'Q1?', why: 'w', keep: true }], email: { subject: 'Hi', body: 'Body' }, source: 'ai' },
    step: 'decide', maxStep: 4, timing: { runMs: 40, reviewMs: 60000, finishedAt: 1 }, baselineMin: 20, events: {},
  };
}

test('an exported analysis imports back to the same report', async () => {
  const s = await finished();
  const back = importAnalysis(JSON.stringify(exportAnalysis(s)));
  assert.equal(back.step, 'decide');
  assert.equal(back.findings.length, s.findings.length);
  assert.equal(reportMarkdown(back), reportMarkdown(s));
});

test('import refuses other files with a clear message', () => {
  assert.throws(() => importAnalysis('not json'), /not valid JSON/);
  assert.throws(() => importAnalysis('{"format":"x"}'), /not a Discovery Desk analysis/);
  assert.throws(() => importAnalysis('{"format":"discovery-desk-analysis","version":99,"analysis":{}}'), /newer version/);
});

test('import cleans values that reach the page', async () => {
  const s = await finished();
  s.themes[0].status = 'accepted" onmouseover="alert(1)';
  s.themes[0].type = '<img src=x>';
  s.findings[0].interviewId = 'I999';
  s.step = 'decide"><script>';
  s.responses.F1 = { kind: 'hack' };
  const clean = sanitizeAnalysis(JSON.parse(JSON.stringify(s)));
  assert.equal(clean.themes.find((t) => t.id === s.themes[0].id)?.status ?? 'pending', 'pending');
  for (const t of clean.themes) {
    assert.ok(['pending', 'accepted', 'rejected'].includes(t.status));
    assert.ok(['pain', 'workaround', 'wtp'].includes(t.type));
  }
  assert.ok(!clean.findings.some((f) => f.interviewId === 'I999'), 'findings for unknown interviews are dropped');
  assert.ok(['setup', 'run', 'review', 'challenge', 'decide'].includes(clean.step));
  assert.equal(clean.responses.F1, undefined);
});

test('an analysis without a finished run opens at setup', () => {
  const clean = sanitizeAnalysis({ step: 'decide', maxStep: 4, hypothesis: 'h', interviews: [{ id: 'I1', label: 'A', text: 'hello there' }] });
  assert.equal(clean.step, 'setup');
  assert.equal(clean.maxStep, 0);
});

test('display names fall back to the hypothesis', () => {
  assert.equal(displayName({ name: 'Round 1' }), 'Round 1');
  assert.equal(displayName({ hypothesis: 'Short idea' }), 'Short idea');
  assert.match(displayName({ hypothesis: 'x '.repeat(80) }), /…$/);
  assert.equal(displayName({}), 'Untitled analysis');
  assert.equal(summary({ id: 'a', step: 'review', interviews: [1, 2], updatedAt: 5 }).interviews, 2);
});
