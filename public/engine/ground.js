// Quote grounding: every quote the agent proposes must be found in the
// interviewee's own words. This check is plain code, not AI, so a model can't
// invent evidence that reaches the founder.

import { normalizeWithMap, parseTurns, intervieweeSentences, tokens } from './text.js';

const REPAIR_THRESHOLD = 0.72;

/**
 * @returns {{status:'exact'|'repaired'|'ungrounded', quote?:string, start?:number, end?:number, reason?:string, score?:number}}
 */
export function groundQuote(quote, text) {
  const q = String(quote || '').trim().replace(/^["'“”‘’]+|["'“”‘’]+$/g, '').trim();
  if (q.length < 8) return { status: 'ungrounded', reason: 'Quote is too short to check' };

  const { norm, map } = normalizeWithMap(text);
  const nq = normalizeWithMap(q).norm.replace(/[.,;:!?]+$/, '');
  const turns = parseTurns(text);

  let from = 0;
  let sawInterviewerOnly = false;
  while (nq.length) {
    const idx = norm.indexOf(nq, from);
    if (idx < 0) break;
    const start = map[idx];
    const end = map[idx + nq.length - 1] + 1;
    const turn = turns.find((t) => start >= t.start && start < t.end + 1);
    if (turn && turn.isInterviewer) {
      sawInterviewerOnly = true;
      from = idx + 1;
      continue;
    }
    return { status: 'exact', quote: text.slice(start, end), start, end, score: 1 };
  }

  // Near match: the model trimmed or slightly reworded a sentence. Match it to the
  // closest interviewee sentence (or pair of sentences) and use the source text.
  const sents = intervieweeSentences(text);
  const qt = new Set(tokens(q));
  if (qt.size >= 3) {
    let best = null;
    const candidates = [];
    for (let i = 0; i < sents.length; i++) {
      candidates.push({ start: sents[i].start, end: sents[i].end });
      if (i + 1 < sents.length && sents[i + 1].start - sents[i].end < 4) {
        candidates.push({ start: sents[i].start, end: sents[i + 1].end });
      }
    }
    for (const c of candidates) {
      const ct = new Set(tokens(text.slice(c.start, c.end)));
      if (!ct.size) continue;
      let hit = 0;
      for (const t of qt) if (ct.has(t)) hit++;
      const recall = hit / qt.size; // how much of the quote is in the source span
      const precision = hit / ct.size; // how much of the span is the quote
      const score = 0.75 * recall + 0.25 * precision;
      if (!best || score > best.score) best = { ...c, score };
    }
    if (best && best.score >= REPAIR_THRESHOLD) {
      return {
        status: 'repaired',
        quote: text.slice(best.start, best.end),
        start: best.start,
        end: best.end,
        score: Math.round(best.score * 100) / 100,
      };
    }
  }

  return {
    status: 'ungrounded',
    reason: sawInterviewerOnly ? "These are the interviewer's words, not the customer's" : 'Not found in the interview',
  };
}
