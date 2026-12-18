import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundQuote } from '../public/engine/ground.js';
import { parseTurns, intervieweeSentences } from '../public/engine/text.js';
import { applyGroups } from '../public/engine/cluster.js';
import { pricePoints, verdict, blindSpots, contradictions, reportMarkdown } from '../public/engine/analysis.js';
import { runPipeline, generateDrafts, RunError } from '../public/engine/pipeline.js';
import { sample } from '../public/samples/invoices.js';
import { standInAi } from './stand-in-ai.mjs';

const ai = async (task, payload) => standInAi(task, payload);

const T = `Interviewer: How do you get paid?
Priya: I send a PDF invoice and then I wait. Honestly the waiting is the worst part.
Interviewer: Would you pay ₹499 a month?
Priya: Yes, I'd happily pay five hundred rupees a month.`;

test('parseTurns finds the interviewer by label', () => {
  const turns = parseTurns(T);
  assert.equal(turns.length, 4);
  assert.equal(turns[0].isInterviewer, true);
  assert.equal(turns[1].isInterviewer, false);
});

test('intervieweeSentences skips interviewer lines and keeps the question asked', () => {
  const s = intervieweeSentences(T);
  assert.ok(s.every((x) => x.speaker === 'Priya'));
  assert.match(s.at(-1).question, /pay/);
});

test('groundQuote: exact match, ignoring curly quotes and spacing', () => {
  const g = groundQuote('honestly the waiting   is the worst part', T);
  assert.equal(g.status, 'exact');
  assert.equal(T.slice(g.start, g.end), g.quote);
});

test('groundQuote: near match is repaired to the source sentence', () => {
  const g = groundQuote('I send the PDF invoice and then I just wait', T);
  assert.equal(g.status, 'repaired');
  assert.match(g.quote, /^I send a PDF invoice/);
});

test('groundQuote: invented quotes and interviewer words are rejected', () => {
  assert.equal(groundQuote('I would pay anything to stop chasing clients', T).status, 'ungrounded');
  const g = groundQuote('Would you pay ₹499 a month?', T);
  assert.equal(g.status, 'ungrounded');
  assert.match(g.reason, /interviewer/);
});

test('pricePoints reads symbols, digits and words', () => {
  assert.deepEqual(pricePoints('₹499 is fine').map((p) => p.amount), [499]);
  assert.deepEqual(pricePoints('two to three hundred rupees').map((p) => p.amount), [300]);
  assert.deepEqual(pricePoints('cost like $15 a month').map((p) => [p.amount, p.currency]), [[15, 'USD']]);
});

test('applyGroups never loses, duplicates or mixes findings', () => {
  const findings = [
    { id: 'F1', type: 'pain', stance: 'supports', summary: 'a', quote: 'a', interviewId: 'I1' },
    { id: 'F2', type: 'pain', stance: 'supports', summary: 'b', quote: 'b', interviewId: 'I2' },
    { id: 'F3', type: 'wtp', stance: 'contradicts', summary: 'c', quote: 'c', interviewId: 'I2' },
    { id: 'F4', type: 'workaround', stance: 'neutral', summary: 'd', quote: 'd', interviewId: 'I3' },
  ];
  const { themes, problems } = applyGroups([
    { title: 'Pain and price', ids: ['F1', 'F2', 'F3'] },
    { title: 'Dup', ids: ['F1', 'F99'] },
  ], findings);
  const ids = themes.flatMap((t) => t.findingIds).sort();
  assert.deepEqual(ids, ['F1', 'F2', 'F3', 'F4']);
  for (const t of themes) assert.equal(new Set(t.findingIds.map((id) => findings.find((f) => f.id === id).type)).size, 1);
  assert.ok(problems.some((p) => /mixed types/.test(p)));
  assert.ok(problems.some((p) => /unknown id F99/.test(p)));
  assert.ok(problems.some((p) => /left out/.test(p)));
});

test('pipeline on the sample grounds every quote and groups by type', async () => {
  const r = await runPipeline({ ...sample, ai });
  assert.ok(r.findings.length > 15);
  assert.equal(r.dropped.length, 0);
  for (const f of r.findings) {
    const iv = sample.interviews.find((i) => i.id === f.interviewId);
    assert.equal(iv.text.slice(f.span[0], f.span[1]), f.quote);
    assert.equal(f.source, 'ai');
  }
  const covered = r.themes.flatMap((t) => t.findingIds);
  assert.equal(covered.length, r.findings.length);
  assert.ok(r.themes.some((t) => t.interviewIds.length > 1), 'some themes span interviews');
  assert.equal(r.log.calls.length, sample.interviews.length + 1);
});

test('pipeline drops invented quotes', async () => {
  const r = await runPipeline({ hypothesis: sample.hypothesis, interviews: sample.interviews.slice(0, 3), ai: async (t, p) => standInAi(t, p, { invent: true }) });
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].summary, 'Invented by the model');
});

test('a failed call stops the run, and a retry only repeats what failed', async () => {
  const ivs = sample.interviews.slice(0, 3);
  const seen = [];
  let down = true;
  const flaky = async (task, p) => {
    seen.push(task === 'extract' ? p.interview.id : task);
    if (down && task === 'extract' && p.interview.id === 'I2') throw new Error('rate limited');
    return standInAi(task, p);
  };
  const cache = {};
  await assert.rejects(runPipeline({ hypothesis: sample.hypothesis, interviews: ivs, ai: flaky, cache }), (err) => {
    assert.ok(err instanceof RunError);
    assert.equal(err.step, 'extract');
    assert.deepEqual(err.failed.map((f) => f.id), ['I2']);
    assert.match(err.failed[0].error, /rate limited/);
    return true;
  });
  assert.ok(!seen.includes('group'), 'no grouping after a failed read');
  down = false;
  seen.length = 0;
  const r = await runPipeline({ hypothesis: sample.hypothesis, interviews: ivs, ai: flaky, cache });
  assert.deepEqual(seen, ['I2', 'group'], 'only the failed interview is read again');
  assert.ok(r.findings.some((f) => f.interviewId === 'I1'));
  assert.ok(r.findings.every((f) => f.source === 'ai'));
});

test('a failed grouping call stops the run instead of grouping by keywords', async () => {
  const noGroup = async (task, p) => { if (task === 'group') throw new Error('quota'); return standInAi(task, p); };
  await assert.rejects(runPipeline({ hypothesis: sample.hypothesis, interviews: sample.interviews.slice(0, 2), ai: noGroup }), (err) => err.step === 'group');
});

test('no AI on the server: runs and drafts refuse with a clear error', async () => {
  await assert.rejects(runPipeline({ ...sample }), /not set up/);
  await assert.rejects(generateDrafts({ themes: [], findings: [], interviews: [], hypothesis: 'x' }, {}), /not set up/);
});

test('verdict counts interviews, uses only accepted evidence, and respects dismissals', async () => {
  const r = await runPipeline({ ...sample, ai });
  const none = { ...sample, ...r, themes: r.themes.map((t) => ({ ...t, status: 'rejected' })), responses: {} };
  assert.equal(verdict(none).level, 'insufficient');
  const all = { ...none, themes: r.themes.map((t) => ({ ...t, status: 'accepted' })) };
  const v1 = verdict(all);
  assert.ok(['mixed', 'weak', 'supported'].includes(v1.level));
  const cs = contradictions(all);
  assert.ok(cs.length > 0, 'sample has counter-evidence');
  const responses = Object.fromEntries(cs.map(({ finding }) => [finding.id, { kind: 'dismiss', reason: 'test' }]));
  const v2 = verdict({ ...all, responses });
  assert.equal(v2.counts.against, 0);
  assert.ok(blindSpots(all).length > 0);
  assert.match(reportMarkdown({ ...all, responses }), /Dismissed/);
});

test('prices other tools charge are not counted as what the person would pay', async () => {
  const { offeredPrices } = await import('../public/engine/analysis.js');
  assert.deepEqual(offeredPrices('they cost like $15 a month which is too much for me'), []);
  assert.deepEqual(offeredPrices("Zoho charges ₹1,200 a month but I'd pay ₹300").map((p) => p.amount), [300]);
  assert.deepEqual(offeredPrices("I'd happily pay five hundred rupees a month").map((p) => p.amount), [500]);
});
