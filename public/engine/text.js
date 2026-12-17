// Text helpers shared by the browser and the server. No dependencies.

const INTERVIEWER_LABELS = new Set([
  'interviewer', 'q', 'question', 'me', 'founder', 'us', 'we', 'host', 'moderator', 'int',
]);

/** Lower-case, unify quotes and dashes, collapse spaces. Returns the text and a map
 *  from each normalised character to its index in the original string. */
export function normalizeWithMap(text) {
  const out = [];
  const map = [];
  let lastSpace = true;
  for (let i = 0; i < text.length; i++) {
    let ch = text[i];
    if (/[‘’‚′`]/.test(ch)) ch = "'";
    else if (/[“”„″]/.test(ch)) ch = '"';
    else if (/[–—−]/.test(ch)) ch = '-';
    else if (/…/.test(ch)) ch = '.';
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      out.push(' ');
      map.push(i);
      lastSpace = true;
      continue;
    }
    out.push(ch.toLowerCase());
    map.push(i);
    lastSpace = false;
  }
  while (out.length && out[out.length - 1] === ' ') { out.pop(); map.pop(); }
  return { norm: out.join(''), map };
}

export function normalize(text) {
  return normalizeWithMap(String(text || '')).norm;
}

/** Split a transcript into speaker turns. Lines like "Name: text" start a turn.
 *  The interviewer is the label that looks like an interviewer, or failing that
 *  the first speaker who asks questions. Unlabelled text counts as the interviewee. */
export function parseTurns(text) {
  const src = String(text || '');
  const turns = [];
  const lineRe = /[^\n]*(\n|$)/g;
  let m;
  let current = null;
  while ((m = lineRe.exec(src)) && m[0].length) {
    const line = m[0];
    const start = m.index;
    const lab = /^\s*([A-Za-z][A-Za-z .'-]{0,30}?)\s*:\s+/.exec(line);
    if (lab) {
      if (current) turns.push(current);
      const speaker = lab[1].trim();
      const textStart = start + lab[0].length;
      current = { speaker, start: textStart, end: start + line.replace(/\n$/, '').length };
    } else if (current && line.trim()) {
      current.end = start + line.replace(/\n$/, '').length;
    } else if (!current && line.trim()) {
      current = { speaker: '', start, end: start + line.replace(/\n$/, '').length };
    }
  }
  if (current) turns.push(current);

  const labels = [...new Set(turns.map((t) => t.speaker).filter(Boolean))];
  let interviewer = labels.find((l) => INTERVIEWER_LABELS.has(l.toLowerCase())) || null;
  if (!interviewer && labels.length >= 2) {
    // The speaker whose turns most often end with a question mark.
    let best = null;
    let bestRate = -1;
    for (const l of labels) {
      const ts = turns.filter((t) => t.speaker === l);
      const rate = ts.filter((t) => src.slice(t.start, t.end).trim().endsWith('?')).length / ts.length;
      if (rate > bestRate) { best = l; bestRate = rate; }
    }
    if (bestRate >= 0.5) interviewer = best;
  }
  return turns.map((t) => ({
    ...t,
    text: src.slice(t.start, t.end),
    isInterviewer: interviewer !== null && t.speaker === interviewer,
  }));
}

/** Sentences spoken by the interviewee, with their offsets in the original text.
 *  Very short sentences ("Hardly any.", "For ₹499 a month?") are joined to the next
 *  one in the same turn so they keep their meaning. Each sentence also carries the
 *  interviewer's question it answers, which helps the rules engine. */
export function intervieweeSentences(text) {
  const out = [];
  let lastQuestion = '';
  for (const turn of parseTurns(text)) {
    if (turn.isInterviewer) { lastQuestion = turn.text; continue; }
    const re = /[^.!?\n]+(?:[.!?]+|$)/g;
    let m;
    const parts = [];
    while ((m = re.exec(turn.text))) {
      const raw = m[0];
      const lead = raw.length - raw.trimStart().length;
      const s = raw.trim();
      if (!s) continue;
      const start = turn.start + m.index + lead;
      parts.push({ start, end: start + s.length });
    }
    const merged = [];
    for (let i = 0; i < parts.length; i++) {
      let p = { ...parts[i] };
      while (i + 1 < parts.length && wordCount(text.slice(p.start, p.end)) < 5) {
        i++;
        p = { start: p.start, end: parts[i].end };
      }
      merged.push(p);
    }
    merged.forEach((p, k) => {
      const s = text.slice(p.start, p.end);
      if (wordCount(s) < 3) return;
      out.push({ text: s, start: p.start, end: p.end, speaker: turn.speaker, question: lastQuestion, firstInTurn: k === 0 });
    });
  }
  return out;
}

const STOP = new Set(`a an the and or but if then so to of in on at for with from by as is are was were be been being am
i me my we our you your he she they them their it its this that these those there here what which who whom how why when
do does did doing have has had having not no yes just really very also maybe probably would could should will can
about into than too more most some any all one two get got make makes like even only much many every each because while
after before over under again still now then out up down off sure ok okay yeah um uh honestly actually lot lots thing things
dont didnt doesnt im ive id youre theyre thats its isnt wasnt cant wont wouldnt`.split(/\s+/));

export function tokens(text) {
  return normalize(text)
    .replace(/'/g, '')
    .split(/[^a-z0-9ऀ-෿₹$€]+/)
    .filter((w) => w.length > 1 && !STOP.has(w))
    .map(stem);
}

export function stem(w) {
  if (w.length <= 4) return w;
  return w
    .replace(/(ies)$/, 'y')
    .replace(/(ing|ed|es|ly|er|s)$/, '')
    .replace(/(ment|ness)$/, '');
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

export function wordCount(s) {
  return String(s || '').trim().split(/\s+/).filter(Boolean).length;
}

/** "1 interview", "2 interviews". Pass the plural form when adding "s" is wrong. */
export function plural(n, word, many) {
  return `${n} ${n === 1 ? word : (many || `${word}s`)}`;
}
