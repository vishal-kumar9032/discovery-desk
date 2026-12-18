// Prompts and output checks for the three AI steps. The model only ever does
// language work (reading, grouping, drafting). Counting, quote checks and the
// verdict are plain code.

export const LIMITS = {
  maxInterviews: 15,
  maxInterviewChars: 20000,
  maxHypothesisChars: 600,
  maxFindingsPerInterview: 8,
};

const TYPES = ['pain', 'workaround', 'wtp'];
const STANCES = ['supports', 'contradicts', 'neutral'];

export function extractPrompt({ hypothesis, segment, interview }) {
  const system = `You are the extraction step of Discovery Desk, a tool that helps a startup founder learn from customer interviews.
You read ONE interview and pull out evidence relevant to the founder's hypothesis.

Evidence types:
- "pain": a problem, cost, frustration or time sink the interviewee describes.
- "workaround": how they cope today (tools, habits, people, hacks), including fixes that make the problem go away.
- "wtp": anything about paying: prices named, budgets, "I would/wouldn't pay", what it would be worth.

For each piece of evidence give:
- "type": one of pain, workaround, wtp
- "quote": the interviewee's exact words, copied character for character from the transcript. 1 or 2 sentences, at most 40 words. Never quote the interviewer. Never fix grammar, translate or shorten words inside the quote.
- "summary": the finding in plain words, at most 12 words, e.g. "Spends about 3 hours a week writing reminders".
- "stance": "supports" if it backs the hypothesis, "contradicts" if it argues against it (including "I wouldn't pay", "not a problem for me", "already solved"), otherwise "neutral".
- "strength": 1 (passing mention), 2 (clear), 3 (strong, specific or emotional).

Be fair to the hypothesis: report evidence against it as carefully as evidence for it.
Return at most ${LIMITS.maxFindingsPerInterview} items. If nothing is relevant, return an empty list.
Reply with JSON only, in this shape: {"findings":[{"type":"pain","quote":"...","summary":"...","stance":"supports","strength":2}]}`;
  const user = `Founder's hypothesis: ${hypothesis}
${segment ? `Customer segment: ${segment}\n` : ''}
Interview ${interview.id}${interview.label ? ` (${interview.label})` : ''}:
"""
${interview.text}
"""`;
  return { system, user, maxTokens: 1400 };
}

export function validateExtraction(json) {
  const list = Array.isArray(json?.findings) ? json.findings : Array.isArray(json) ? json : [];
  const out = [];
  for (const f of list.slice(0, LIMITS.maxFindingsPerInterview)) {
    if (!f || typeof f !== 'object') continue;
    const type = String(f.type || '').toLowerCase().replace(/[^a-z]/g, '');
    const normType = type === 'willingnesstopay' ? 'wtp' : type;
    if (!TYPES.includes(normType)) continue;
    const quote = String(f.quote || '').trim();
    const summary = String(f.summary || '').replace(/\s+/g, ' ').trim().slice(0, 120);
    if (!quote || !summary) continue;
    const stance = STANCES.includes(String(f.stance).toLowerCase()) ? String(f.stance).toLowerCase() : 'neutral';
    const strength = Math.min(3, Math.max(1, Math.round(Number(f.strength) || 2)));
    out.push({ type: normType, quote: quote.slice(0, 400), summary, stance, strength });
  }
  return out;
}

export function groupPrompt({ hypothesis, findings }) {
  const system = `You are the grouping step of Discovery Desk. You get a list of findings from several customer interviews.
Group findings that describe the same underlying pattern so the founder can see how many people said it.
Rules:
- Only group findings of the same type (pain, workaround or wtp).
- Group by the underlying point, not the wording: findings a founder would count as the same thing (for example "spends 3 hours a week chasing" and "loses evenings following up") belong together. Aim for broad groups, usually 2 to 6 per type, and leave a finding alone only when it really matches nothing else.
- Every finding id must appear in exactly one group. A finding that matches nothing gets its own group.
- Keep "for" and "against" evidence apart: a finding that argues against the hypothesis should not share a group with one that supports it, unless they describe the same fact.
- Give each group a title of at most 8 words that states the pattern, e.g. "Writing reminders takes hours every week".
Reply with JSON only: {"groups":[{"title":"...","ids":["F1","F4"]}]}`;
  const lines = findings.map((f) => `${f.id} | ${f.type} | ${f.stance} | ${f.summary}`).join('\n');
  const user = `Hypothesis: ${hypothesis}\n\nFindings (id | type | stance | summary):\n${lines}`;
  return { system, user, maxTokens: 1200 };
}

export function validateGroups(json) {
  const list = Array.isArray(json?.groups) ? json.groups : [];
  return list
    .filter((g) => g && Array.isArray(g.ids))
    .map((g) => ({ title: String(g.title || '').slice(0, 90), ids: g.ids.map(String) }));
}

export function draftsPrompt({ hypothesis, segment, accepted, against, gaps }) {
  const system = `You are the drafting step of Discovery Desk. The founder has reviewed the evidence from customer interviews.
Write follow-up material the founder will edit and send THEMSELVES. You never send anything.
1. "questions": 4 to 6 follow-up interview questions. Each must target a gap or a piece of counter-evidence below, ask about past behaviour rather than opinions about the future, and avoid leading the interviewee. Add a one-line "why" for each.
2. "email": a short, warm email (under 120 words) asking a past interviewee for a 15-minute follow-up call. Use {first name} and {your name} as placeholders. No hype, no claims about the product.
Reply with JSON only: {"questions":[{"question":"...","why":"..."}],"email":{"subject":"...","body":"..."}}`;
  const user = `Hypothesis: ${hypothesis}
${segment ? `Segment: ${segment}\n` : ''}
Evidence the founder accepted:
${accepted.map((t) => `- ${t.title} (${t.count} interviews, ${t.type})`).join('\n') || '- none'}

Evidence against the hypothesis, with the founder's response:
${against.map((a) => `- "${a.quote}" -> ${a.response}`).join('\n') || '- none'}

Gaps:
${gaps.map((g) => `- ${g}`).join('\n') || '- none'}`;
  return { system, user, maxTokens: 1200 };
}

export function validateDrafts(json) {
  const qs = (Array.isArray(json?.questions) ? json.questions : [])
    .map((q) => (typeof q === 'string' ? { question: q, why: '' } : q))
    .filter((q) => q && q.question)
    .slice(0, 8)
    .map((q) => ({ question: String(q.question).trim().slice(0, 300), why: String(q.why || '').trim().slice(0, 200) }));
  const e = json?.email || {};
  const email = { subject: String(e.subject || 'Quick follow-up').slice(0, 120), body: String(e.body || '').slice(0, 2000) };
  if (!qs.length && !email.body) return null;
  return { questions: qs, email };
}

/** Pull the first JSON object out of a model reply (handles ``` fences and chatter). */
export function parseJsonLoose(text) {
  const s = String(text || '').trim();
  try { return JSON.parse(s); } catch { /* fall through */ }
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(s);
  if (fenced) { try { return JSON.parse(fenced[1]); } catch { /* fall through */ } }
  const first = s.indexOf('{');
  const last = s.lastIndexOf('}');
  if (first >= 0 && last > first) { try { return JSON.parse(s.slice(first, last + 1)); } catch { /* fall through */ } }
  return null;
}
