// A stand-in for the free models, for tests only. It quotes real sentences from
// each interview, so the quote check keeps them, and with invent: true it also
// makes up one quote for I1, so tests can prove the quote check drops it.
export function standInAi(task, payload, { invent = false } = {}) {
  const usage = { in: 700, out: 120 };
  const who = { provider: 'groq', model: 'stand-in model' };
  if (task === 'extract') {
    const sentences = payload.interview.text.split('\n')
      .filter((l) => !/^interviewer:/i.test(l))
      .map((l) => l.replace(/^[^:]{1,30}:\s*/, ''))
      .filter((l) => l.split(' ').length > 6);
    const result = sentences.slice(0, 3).map((q, i) => ({
      type: ['pain', 'workaround', 'wtp'][i],
      quote: q.split(/(?<=[.?!])\s/)[0],
      summary: q.slice(0, 80),
      stance: /\b(not|no|never|wouldn't|don't)\b/i.test(q) ? 'contradicts' : 'supports',
      strength: 2,
    }));
    if (invent && payload.interview.id === 'I1') result.push({ type: 'pain', quote: 'I would pay anything to never chase a client again', summary: 'Invented by the model', stance: 'supports', strength: 3 });
    return { ok: true, result, usage, ...who };
  }
  if (task === 'group') {
    // One theme per type, so themes span interviews.
    const byType = {};
    for (const f of payload.findings) (byType[f.type] = byType[f.type] || []).push(f.id);
    return { ok: true, result: Object.entries(byType).map(([type, ids]) => ({ title: `Stand-in ${type} theme`, ids })), usage, ...who };
  }
  if (task === 'drafts') {
    return { ok: true, result: { questions: [{ question: 'What did you do the last time a client paid late?', why: 'Story, not opinion' }, { question: 'What would make ₹499 a month worth it?', why: 'Tests price' }], email: { subject: 'Follow-up', body: 'Hi, could we talk for 15 minutes?' } }, usage, ...who };
  }
  return { ok: false, error: 'unknown task' };
}
