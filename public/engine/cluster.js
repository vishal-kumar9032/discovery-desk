// Grouping findings into themes. Two paths:
//  - applyGroups(): checks a model's proposed grouping (every finding used once,
//    no mixing of types) and turns it into themes.
//  - clusterFindings(): a no-model fallback: named rule buckets first, then
//    TF-IDF + average-linkage for whatever fits no bucket.

import { tokens } from './text.js';

export const TYPE_ORDER = ['pain', 'workaround', 'wtp'];

// Broad concepts common in discovery interviews. Adding the concept as an extra
// token lets "Monday mornings" and "three hours a week" land near each other.
const CONCEPTS = [
  ['~time', /^(hour|minut|week|day|monday|tuesday|wednesday|thursday|friday|saturday|sunday|morning|evening|month|time|weekend)/],
  ['~chase', /^(chas|remind|reminder|follow|nudg|escalat|call)/],
  ['~late', /^(late|delay|slow|overdue|wait)/],
  ['~track', /^(spreadsheet|sheet|excel|notion|calendar|notes|screenshot|board|column|track)/],
  ['~message', /^(whatsapp|email|mail|message|sms|phone)/],
  ['~money', /^(₹|\$|€|rupee|dollar|euro|price|cost|pay|paid|worth|budget|hundred|thousand|\d)/],
  ['~feel', /^(hate|awkward|angry|stress|miserabl|horribl|worst|frustrat|annoy|mess)/],
];

function withConcepts(ts) {
  const extra = [];
  for (const t of ts) for (const [c, re] of CONCEPTS) if (re.test(t)) extra.push(c);
  return ts.concat(extra);
}

function vectorize(docs) {
  const df = new Map();
  const toks = docs.map((d) => withConcepts(tokens(d)));
  for (const t of toks) for (const w of new Set(t)) df.set(w, (df.get(w) || 0) + 1);
  const n = docs.length;
  return toks.map((t) => {
    const tf = new Map();
    for (const w of t) tf.set(w, (tf.get(w) || 0) + 1);
    const v = new Map();
    let norm = 0;
    for (const [w, c] of tf) {
      const x = c * Math.log(1 + n / (df.get(w) || 1));
      v.set(w, x);
      norm += x * x;
    }
    norm = Math.sqrt(norm) || 1;
    for (const [w, x] of v) v.set(w, x / norm);
    return v;
  });
}

function cosine(a, b) {
  let s = 0;
  const [small, big] = a.size < b.size ? [a, b] : [b, a];
  for (const [w, x] of small) if (big.has(w)) s += x * big.get(w);
  return s;
}

/** Average-linkage clustering of findings of one type. Returns arrays of finding ids. */
function clusterOneType(findings, threshold) {
  const vecs = vectorize(findings.map((f) => `${f.summary} ${f.summary} ${f.quote}`));
  let groups = findings.map((f, i) => ({ ids: [f.id], idx: [i] }));
  for (;;) {
    let best = null;
    for (let i = 0; i < groups.length; i++) {
      for (let j = i + 1; j < groups.length; j++) {
        let s = 0;
        for (const a of groups[i].idx) for (const b of groups[j].idx) s += cosine(vecs[a], vecs[b]);
        s /= groups[i].idx.length * groups[j].idx.length;
        if (!best || s > best.s) best = { i, j, s };
      }
    }
    if (!best || best.s < threshold) break;
    const merged = {
      ids: [...groups[best.i].ids, ...groups[best.j].ids],
      idx: [...groups[best.i].idx, ...groups[best.j].idx],
    };
    groups = groups.filter((_, k) => k !== best.i && k !== best.j).concat([merged]);
  }
  return groups.map((g) => g.ids);
}

// Rule buckets for the offline engine: a finding goes to the first bucket whose
// test it passes, so themes get plain names instead of a raw quote. Anything that
// fits no bucket is grouped by text similarity.
const BUCKETS = {
  pain: [
    ['Not a real problem for them', (f) => f.stance === 'contradicts'],
    ['Keeps having to follow up or remind people', (f) => /\b(chas\w*|remind\w*|follow(ing|s|ed)? up|forg[eo]t\w*|nudg\w*|peeche bhaag\w*|yaad dila\w*|bhool\w*)\b/i.test(f.quote)],
    ['Things come in late', (f) => /\b(late|delay\w*|overdue|wait\w*|pay after|\d+ days)\b/i.test(f.quote)],
    ['Stressful or unpleasant to deal with', (f) => /\b(hate|worst|awful|horrible|miserable|nightmare|painful|frustrat\w*|annoy\w*|stress\w*|awkward|angry|mess|embarrass\w*|mental load|pareshan\w*|dikkat|mushkil|tension|jhanjhat|takleef|irritat\w*)\b/i.test(f.quote)],
    ['Takes real time', (f) => /\b\d+(\.\d+)?\s*(hours?|hrs?|minutes?|mins?)\b|\b(every (week|day|monday|month)|all the time|har (hafte|din|mahine))\b|\b\d+(-\d+)?\s*(ghante|ghanta)\b/i.test(f.quote)],
    ['Costs them money', (f) => /(₹|\$|€)\s?\d|\b(rupees|dollars|euros|lose money|cash)\b/i.test(f.quote)],
  ],
  workaround: [
    ['Has already given up on the problem', (f) => f.stance === 'contradicts'],
    ['Tried another tool or changed how they work', (f) => /\b(tried|switched|moved|changed|signed up|zoho|razorpay|stripe|paypal|quickbooks|tally|app for)\b/i.test(f.quote)],
    ['Tracks it by hand in a spreadsheet, notes or board', (f) => /\b(spreadsheet|excel|sheets?|notion|board|notes?( app)?|screenshots?|calendar|trello|list)\b/i.test(f.quote)],
    ['Handles it manually with emails or messages', (f) => /\b(e-?mails?|whatsapp|messages?|texts?|calls?|copy[- ]paste)\b/i.test(f.quote)],
  ],
  wtp: [
    ['Would pay at or near your price', (f) => f.stance === 'supports'],
    ["Won't pay, or wants a lower price", (f) => f.stance === 'contradicts'],
    ['Talked about price, no clear answer', () => true],
  ],
};

export function clusterFindings(findings, { threshold = 0.22 } = {}) {
  const groups = [];
  for (const type of TYPE_ORDER) {
    const ofType = findings.filter((f) => f.type === type);
    const buckets = new Map();
    const rest = [];
    for (const f of ofType) {
      const hit = (BUCKETS[type] || []).find(([, test]) => test(f));
      if (!hit) { rest.push(f); continue; }
      if (!buckets.has(hit[0])) buckets.set(hit[0], []);
      buckets.get(hit[0]).push(f.id);
    }
    for (const [title, ids] of buckets) groups.push({ ids, title });
    for (const ids of clusterOneType(rest, threshold)) groups.push({ ids, title: null });
  }
  return buildThemes(groups, findings, 'rules');
}

/** Check a model's grouping and fill any gaps so no finding is lost or duplicated. */
export function applyGroups(proposed, findings) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const used = new Set();
  const groups = [];
  const problems = [];
  for (const g of Array.isArray(proposed) ? proposed : []) {
    const ids = (Array.isArray(g.ids) ? g.ids : []).map(String).filter((id) => {
      if (!byId.has(id)) { problems.push(`unknown id ${id}`); return false; }
      if (used.has(id)) { problems.push(`${id} used twice`); return false; }
      used.add(id);
      return true;
    });
    if (!ids.length) continue;
    // Never mix types inside one theme: split if the model did.
    for (const type of TYPE_ORDER) {
      const part = ids.filter((id) => byId.get(id).type === type);
      if (!part.length) continue;
      if (part.length !== ids.length) problems.push(`theme "${g.title}" mixed types and was split`);
      groups.push({ ids: part, title: part.length === ids.length ? cleanTitle(g.title) : null });
    }
  }
  const missing = findings.filter((f) => !used.has(f.id));
  if (missing.length) {
    problems.push(`${missing.length} finding(s) left out by the model were grouped by rules`);
    const extra = clusterFindings(missing);
    for (const t of extra) groups.push({ ids: t.findingIds, title: t.title });
  }
  return { themes: buildThemes(groups, findings, 'ai'), problems };
}

function cleanTitle(t) {
  const s = String(t || '').replace(/\s+/g, ' ').trim().replace(/^["']|["']$/g, '');
  return s ? s.slice(0, 90) : null;
}

function majority(values) {
  const c = {};
  for (const v of values) c[v] = (c[v] || 0) + 1;
  return Object.entries(c).sort((a, b) => b[1] - a[1])[0]?.[0];
}

function buildThemes(groups, findings, method) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const themes = groups.map((g, k) => {
    const fs = g.ids.map((id) => byId.get(id));
    const interviews = [...new Set(fs.map((f) => f.interviewId))];
    const stances = fs.map((f) => f.stance);
    const contra = stances.filter((s) => s === 'contradicts').length;
    const sup = stances.filter((s) => s === 'supports').length;
    const stance = contra && sup ? 'mixed' : contra ? 'contradicts' : sup ? 'supports' : majority(stances) || 'neutral';
    // Title: the model's if given, else the summary most similar to the rest.
    let title = g.title;
    if (!title) {
      const vecs = vectorize(fs.map((f) => f.summary));
      let best = 0;
      let bestScore = -1;
      vecs.forEach((v, i) => {
        const s = vecs.reduce((acc, w, j) => acc + (i === j ? 0 : cosine(v, w)), 0);
        if (s > bestScore) { bestScore = s; best = i; }
      });
      title = fs[best].summary;
    }
    return {
      id: `T${k + 1}`,
      type: fs[0].type,
      title,
      originalTitle: title,
      findingIds: g.ids,
      interviewIds: interviews,
      stance,
      method,
      status: 'pending',
    };
  });
  return themes.sort(
    (a, b) => TYPE_ORDER.indexOf(a.type) - TYPE_ORDER.indexOf(b.type) || b.interviewIds.length - a.interviewIds.length,
  ).map((t, i) => ({ ...t, id: `T${i + 1}` }));
}

/** Recount a theme after the founder removed or moved evidence. */
export function refreshTheme(theme, findings) {
  const byId = new Map(findings.map((f) => [f.id, f]));
  const fs = theme.findingIds.map((id) => byId.get(id)).filter(Boolean);
  const stances = fs.map((f) => f.stance);
  const contra = stances.includes('contradicts');
  const sup = stances.includes('supports');
  return {
    ...theme,
    findingIds: fs.map((f) => f.id),
    interviewIds: [...new Set(fs.map((f) => f.interviewId))],
    stance: contra && sup ? 'mixed' : contra ? 'contradicts' : sup ? 'supports' : 'neutral',
  };
}
