import { test } from 'node:test';
import assert from 'node:assert/strict';
import { groundQuote } from '../public/engine/ground.js';
import { parseTurns, intervieweeSentences } from '../public/engine/text.js';
import { extractHeuristic } from '../public/engine/heuristic.js';
import { applyGroups, clusterFindings } from '../public/engine/cluster.js';
import { pricePoints, verdict, blindSpots, contradictions, reportMarkdown } from '../public/engine/analysis.js';
import { runPipeline } from '../public/engine/pipeline.js';
import { sample } from '../public/samples/invoices.js';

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

test('rules engine finds willingness to pay, including prices below the target as counter-evidence', () => {
  const kabir = sample.interviews.find((i) => i.id === 'I6');
  const fs = extractHeuristic(kabir, sample.hypothesis);
  const low = fs.find((f) => /three hundred/.test(f.quote));
  assert.ok(low, 'finds the price Kabir named');
  assert.equal(low.type, 'wtp');
  assert.equal(low.stance, 'contradicts');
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

test('offline pipeline on the sample grounds every quote and groups by type', async () => {
  const r = await runPipeline({ ...sample, mode: 'offline' });
  assert.ok(r.findings.length > 15);
  assert.equal(r.dropped.length, 0);
  for (const f of r.findings) {
    const iv = sample.interviews.find((i) => i.id === f.interviewId);
    assert.equal(iv.text.slice(f.span[0], f.span[1]), f.quote);
  }
  const covered = r.themes.flatMap((t) => t.findingIds);
  assert.equal(covered.length, r.findings.length);
  assert.ok(r.themes.some((t) => t.interviewIds.length > 1), 'some themes span interviews');
});

test('AI pipeline drops invented quotes and falls back per interview when a call fails', async () => {
  const ivs = sample.interviews.slice(0, 3);
  const ai = async (task, p) => {
    if (task === 'extract') {
      if (p.interview.id === 'I2') throw new Error('rate limited');
      return { result: [
        { type: 'pain', quote: 'It eats about three hours every week', summary: 'Three hours a week chasing', stance: 'supports', strength: 3 },
        { type: 'pain', quote: 'Chasing payments ruins my life', summary: 'Invented', stance: 'supports', strength: 3 },
      ].filter(() => p.interview.id === 'I1'), usage: { in: 100, out: 20 }, provider: 'groq', model: 'm' };
    }
    if (task === 'group') return { result: [{ title: 'Hours lost', ids: p.findings.map((f) => f.id) }], usage: { in: 10, out: 5 }, provider: 'groq', model: 'm' };
    throw new Error('unexpected');
  };
  const r = await runPipeline({ hypothesis: sample.hypothesis, interviews: ivs, mode: 'ai', ai });
  assert.equal(r.dropped.length, 1);
  assert.equal(r.dropped[0].summary, 'Invented');
  assert.ok(r.findings.some((f) => f.interviewId === 'I2' && f.source === 'rules'));
  assert.ok(r.log.notes.some((n) => /I2/.test(n)));
  assert.equal(r.log.calls.filter((c) => c.ok).length, 3);
});

test('verdict counts interviews, uses only accepted evidence, and respects dismissals', async () => {
  const r = await runPipeline({ ...sample, mode: 'offline' });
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

test('rules engine reads Hinglish pain and price statements', async () => {
  const { extractHeuristic } = await import('../public/engine/heuristic.js');
  const text = 'Interviewer: Sabse badi dikkat kya hai?\nRohit: Haan, bahut… client ke peeche bhaagna padta hai.\nInterviewer: Would you pay for this?\nRohit: Shayad 100 rupaye tak, bas.';
  const fs = extractHeuristic({ id: 'H1', text }, 'Designers chase late invoices and would pay ₹499 a month');
  const pain = fs.find((f) => f.type === 'pain');
  assert.ok(pain && /peeche bhaagna/.test(pain.quote), 'the Hinglish pain is found');
  assert.equal(pain.stance, 'supports');
  const wtp = fs.find((f) => f.type === 'wtp');
  assert.equal(wtp.stance, 'contradicts', '100 rupees is below the target price');
});

test('prices other tools charge are not counted as what the person would pay', async () => {
  const { offeredPrices } = await import('../public/engine/analysis.js');
  assert.deepEqual(offeredPrices('they cost like $15 a month which is too much for me'), []);
  assert.deepEqual(offeredPrices("Zoho charges ₹1,200 a month but I'd pay ₹300").map((p) => p.amount), [300]);
  assert.deepEqual(offeredPrices("I'd happily pay five hundred rupees a month").map((p) => p.amount), [500]);
});
