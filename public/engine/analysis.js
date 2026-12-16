// Rule-based analysis over the evidence the founder accepted. No AI here: the
// verdict must be something the founder can recompute by hand.

const WORD_NUM = { hundred: 100, thousand: 1000 };
const SMALL = { one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10 };

/** Price points mentioned in a quote, e.g. "₹499", "five hundred rupees", "$15 a month". */
export function pricePoints(text) {
  const out = [];
  const s = String(text || '');
  const re = /(₹|rs\.?\s?|inr\s?|\$|€)\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*)\s?(rupees|dollars|euros)/gi;
  let m;
  while ((m = re.exec(s))) {
    const num = Number((m[2] || m[3]).replace(/,/g, ''));
    const sym = (m[1] || m[4] || '').toLowerCase();
    const cur = sym.startsWith('$') || sym.startsWith('dollar') ? 'USD' : sym.startsWith('€') || sym.startsWith('euro') ? 'EUR' : 'INR';
    if (num > 0) out.push({ amount: num, currency: cur });
  }
  const words = /\b(?:(one|two|three|four|five|six|seven|eight|nine|ten)\s+)?(hundred|thousand)(?:\s+(rupees|dollars|euros))?/gi;
  while ((m = words.exec(s))) {
    if (!m[1] && !m[3]) continue;
    const num = (SMALL[(m[1] || 'one').toLowerCase()] || 1) * WORD_NUM[m[2].toLowerCase()];
    const cur = /dollar/i.test(m[3] || '') ? 'USD' : /euro/i.test(m[3] || '') ? 'EUR' : 'INR';
    out.push({ amount: num, currency: cur });
  }
  return out;
}

/** The price named in the hypothesis, if any. */
export function hypothesisPrice(hypothesis) {
  return pricePoints(hypothesis)[0] || null;
}

export function acceptedEvidence(state) {
  const accepted = state.themes.filter((t) => t.status === 'accepted');
  const ids = new Set(accepted.flatMap((t) => t.findingIds));
  return state.findings.filter((f) => ids.has(f.id));
}

/** Every grounded quote that argues against the hypothesis, whatever the founder
 *  did with its theme. Rejecting a theme doesn't hide its counter-evidence. */
export function contradictions(state) {
  const themeOf = new Map();
  for (const t of state.themes) for (const id of t.findingIds) themeOf.set(id, t);
  return state.findings
    .filter((f) => f.stance === 'contradicts')
    .map((f) => ({ finding: f, theme: themeOf.get(f.id) || null }));
}

/** Gaps a careful founder would want to know about before deciding. */
export function blindSpots(state) {
  const spots = [];
  const ivs = state.interviews;
  const all = state.findings;
  const n = ivs.length;
  const label = (id) => ivs.find((i) => i.id === id)?.label || id;

  const noWtp = ivs.filter((iv) => !all.some((f) => f.interviewId === iv.id && f.type === 'wtp'));
  if (noWtp.length) {
    spots.push({
      kind: 'missing-price',
      text: `${noWtp.length} of ${n} interviews say nothing about price.`,
      detail: noWtp.map((i) => label(i.id)).join(', '),
    });
  }

  const silent = ivs.filter((iv) => !all.some((f) => f.interviewId === iv.id && f.stance === 'supports'));
  if (silent.length) {
    spots.push({
      kind: 'no-support',
      text: `${silent.length} of ${n} interviews give no support to the hypothesis at all.`,
      detail: silent.map((i) => label(i.id)).join(', '),
    });
  }

  const target = hypothesisPrice(state.hypothesis);
  if (target) {
    const quoted = all.filter((f) => f.type === 'wtp').flatMap((f) =>
      pricePoints(f.quote).filter((p) => p.currency === target.currency).map((p) => ({ ...p, interviewId: f.interviewId })),
    );
    const below = [...new Set(quoted.filter((p) => p.amount < target.amount).map((p) => p.interviewId))];
    if (below.length) {
      spots.push({
        kind: 'price-below',
        text: `${below.length} interviewee${below.length > 1 ? 's' : ''} named a price below your ${fmtPrice(target)}.`,
        detail: below.map(label).join(', '),
      });
    }
  }

  const solved = all.filter((f) => f.type === 'workaround' && f.stance === 'contradicts');
  if (solved.length) {
    const who = [...new Set(solved.map((f) => label(f.interviewId)))];
    spots.push({
      kind: 'already-solved',
      text: `${who.length} interviewee${who.length > 1 ? 's have' : ' has'} a workaround that already removes the problem.`,
      detail: who.join(', '),
    });
  }

  if (n < 5) {
    spots.push({ kind: 'small-sample', text: `Only ${n} interviews. Treat any pattern as a lead, not a result.`, detail: '' });
  }
  return spots;
}

export function fmtPrice(p) {
  const sym = p.currency === 'USD' ? '$' : p.currency === 'EUR' ? '€' : '₹';
  return `${sym}${p.amount.toLocaleString('en-IN')}`;
}

/**
 * Verdict from accepted evidence only. Counts interviews, not quotes, so one
 * talkative person can't outweigh three quiet ones.
 */
export function verdict(state) {
  const n = state.interviews.length;
  const ev = acceptedEvidence(state);
  const dismissed = new Set(
    Object.entries(state.responses || {})
      .filter(([, r]) => r.kind === 'dismiss')
      .map(([id]) => id),
  );
  const contra = state.findings.filter((f) => f.stance === 'contradicts' && !dismissed.has(f.id));

  const pain = new Set(ev.filter((f) => f.type === 'pain' && f.stance === 'supports').map((f) => f.interviewId));
  const payYes = new Set(ev.filter((f) => f.type === 'wtp' && f.stance === 'supports').map((f) => f.interviewId));
  const against = new Set(contra.map((f) => f.interviewId));
  const payNo = new Set(contra.filter((f) => f.type === 'wtp').map((f) => f.interviewId));

  const painShare = n ? pain.size / n : 0;
  const payShare = n ? payYes.size / n : 0;
  const againstShare = n ? against.size / n : 0;

  let level;
  let headline;
  if (n < 3 || ev.length === 0) {
    level = 'insufficient';
    headline = 'Not enough accepted evidence to judge';
  } else if (painShare >= 0.6 && payShare >= 0.5 && againstShare <= 0.25) {
    level = 'supported';
    headline = 'Supported by most interviews';
  } else if (painShare >= 0.4 || payShare >= 0.4) {
    level = 'mixed';
    headline = 'Partly supported: the evidence is mixed';
  } else {
    level = 'weak';
    headline = 'Not supported by these interviews';
  }

  const rules = [
    `Pain confirmed in ${pain.size} of ${n} interviews (needs 60% for "supported").`,
    `Willing to pay in ${payYes.size} of ${n} (needs 50%); ${payNo.size} said no to paying.`,
    `${against.size} of ${n} interviews contain counter-evidence you didn't dismiss (must be 25% or fewer).`,
  ];
  return {
    level, headline, rules,
    counts: { n, pain: pain.size, payYes: payYes.size, payNo: payNo.size, against: against.size, accepted: ev.length },
  };
}

/** Template follow-ups for offline mode, built from the gaps above. */
export function offlineDrafts(state) {
  const v = verdict(state);
  const spots = blindSpots(state);
  const qs = [];
  for (const s of spots) {
    if (s.kind === 'missing-price') qs.push({ question: 'If this were solved for you, what would you expect to pay each month, and what would make it worth that?', why: s.text });
    if (s.kind === 'price-below') qs.push({ question: 'You mentioned a lower price. What would the tool need to do for you to pay more than that?', why: s.text });
    if (s.kind === 'already-solved') qs.push({ question: 'How did you set up the way you avoid this problem today, and what would make you switch?', why: s.text });
    if (s.kind === 'no-support') qs.push({ question: 'Tell me about the last time this happened. What did it cost you in time or money?', why: s.text });
  }
  const topPain = state.themes.find((t) => t.status === 'accepted' && t.type === 'pain');
  if (topPain) qs.push({ question: `Several people said "${topPain.title.replace(/[.!?…]+$/, '')}". When did that last happen to you, and what did you do?`, why: `Checks the top accepted pain with a story, not an opinion.` });
  qs.push({ question: 'Would you try an early version for two weeks if I set it up for you?', why: 'Turns stated interest into a commitment you can observe.' });

  const subject = 'Quick follow-up on our chat';
  const body = [
    'Hi {first name},',
    '',
    `Thanks again for talking to me about ${state.segment ? state.segment.toLowerCase() : 'your work'}. What you shared helped a lot.`,
    '',
    `A few people told me similar things, and I'd like to check two details with you: ${qs.slice(0, 2).map((q) => q.question.replace(/\?$/, '').toLowerCase()).join('; and ')}.`,
    '',
    'Would you have 15 minutes this week or next?',
    '',
    '{your name}',
  ].join('\n');
  return { questions: qs.slice(0, 6), email: { subject, body }, verdictLevel: v.level };
}

/** Markdown evidence report the founder can keep or share. */
export function reportMarkdown(state) {
  const v = verdict(state);
  const label = (id) => state.interviews.find((i) => i.id === id)?.label || id;
  const byId = new Map(state.findings.map((f) => [f.id, f]));
  const typeName = { pain: 'Pains', workaround: 'Workarounds', wtp: 'Willingness to pay' };
  const lines = [];
  lines.push(`# Discovery Desk evidence report`, '');
  lines.push(`**Hypothesis:** ${state.hypothesis}`, '');
  if (state.segment) lines.push(`**Segment:** ${state.segment}`, '');
  lines.push(`**Interviews:** ${state.interviews.length} · **Engine:** ${state.runLog?.engineLabel || ''}`, '');
  lines.push(`## Verdict (rule-based): ${v.headline}`, '', ...v.rules.map((r) => `- ${r}`), '');
  for (const type of ['pain', 'workaround', 'wtp']) {
    const ts = state.themes.filter((t) => t.type === type && t.status === 'accepted');
    if (!ts.length) continue;
    lines.push(`## ${typeName[type]}`, '');
    for (const t of ts) {
      lines.push(`### ${t.title} (${t.interviewIds.length} of ${state.interviews.length} interviews)`);
      if (t.note) lines.push(`_Founder note: ${t.note}_`);
      for (const id of t.findingIds) {
        const f = byId.get(id);
        if (f) lines.push(`- "${f.quote}" (${label(f.interviewId)})`);
      }
      lines.push('');
    }
  }
  const cs = contradictions(state);
  if (cs.length) {
    lines.push(`## What argues against the hypothesis`, '');
    for (const { finding: f } of cs) {
      const r = state.responses?.[f.id];
      const resp = r ? ` → **${{ noted: 'Noted, keeping the hypothesis', changes: 'Changes the plan', dismiss: 'Dismissed' }[r.kind]}**${r.reason ? `: ${r.reason}` : ''}` : '';
      lines.push(`- "${f.quote}" (${label(f.interviewId)})${resp}`);
    }
    lines.push('');
  }
  const rejected = state.themes.filter((t) => t.status === 'rejected');
  if (rejected.length) {
    lines.push(`## Rejected by the founder`, '', ...rejected.map((t) => `- ${t.title}${t.note ? ` (${t.note})` : ''}`), '');
  }
  if (state.drafts) {
    lines.push(`## Follow-up questions (reviewed by the founder)`, '');
    state.drafts.questions.filter((q) => q.keep !== false).forEach((q, i) => lines.push(`${i + 1}. ${q.question}`));
    lines.push('');
    if (state.drafts.email?.body) {
      lines.push(`## Outreach email draft (not sent)`, '', `**Subject:** ${state.drafts.email.subject || ''}`, '', state.drafts.email.body, '');
    }
  }
  lines.push(`---`, `Generated with Discovery Desk. Every quote above was checked against the interview text; the founder accepted, edited or rejected every finding.`);
  return lines.join('\n');
}

