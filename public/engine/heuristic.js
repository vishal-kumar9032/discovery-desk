// Offline engine: a rules-only extractor used when no free AI model is set up,
// or as a fallback when a model call fails. It is deliberately simple and is
// always labelled "rules" in the UI so nobody mistakes it for the AI's reading.

import { intervieweeSentences, tokens } from './text.js';
import { offeredPrices, hypothesisPrice } from './analysis.js';

const CUES = {
  pain: [
    [/\b(hate|worst|awful|horrible|miserable|nightmare|painful|frustrat\w*|annoy\w*|stress\w*|awkward|angry|mess)\b/i, 3],
    [/\b(waste[sd]?|eats?|lose|lost|forg[eo]t\w*|chas\w*|struggl\w*|difficult|hard|problem|issue|slow|late|delay\w*)\b/i, 2],
    [/\b\d+(\.\d+)?\s*(hours?|hrs?|days?|minutes?|mins?)\b/i, 2],
    [/\b(every (week|day|monday|month)|all the time|mental load|keep forgetting)\b/i, 2],
    // Hinglish: interviews in India often mix Hindi and English.
    [/\b(peeche bhaag\w*|pareshan\w*|pareshaani|dikkat|mushkil|tension|jhanjhat|sar ?dard|takleef|irritat\w*|bekaar|bahut bura|thak (jata|jati|gaya|gayi))\b/i, 3],
    [/\b(\d+(-\d+)?\s*(ghante|ghanta|din)|har (hafte|din|mahine)|bhool (jata|jati|gaya|gayi)|der se|time (lagta|jata|waste))\b/i, 2],
  ],
  workaround: [
    [/\b(spreadsheet|excel|google sheets?|notion|calendar|notes app|screenshots?|whatsapp|copy[- ]paste|templates?|trello|board)\b/i, 3],
    [/\b(i (just|usually|always|manually)|we (just|usually)|currently|today i|right now i|i keep|i set|i use|i tried|switched|moved)\b/i, 2],
    [/\b(zoho|razorpay|wise|paypal|stripe|tally|quickbooks|canva)\b/i, 2],
    [/\b(likhta|likhti|likh ke|note kar\w*|yaad dila\w*|khud hi|manually karta|manually karti)\b/i, 2],
  ],
  wtp: [
    [/(₹|rs\.?\s?|inr\s?|\$|€)\s?\d|\b\d[\d,]*\s?(rupees|dollars|euros|per month|a month|\/month)\b/i, 3],
    [/\b(hundred|thousand)\s+(rupees|dollars|euros)\b|\brupees\b/i, 3],
    [/\b(pay|paid|price|pricing|cost\w*|worth|budget|afford|expensive|cheap|subscription)\b/i, 2],
    [/\b(\d+\s*(rupaye|rupay|rupiya)|paise|paisa|dunga|dungi|de sakta|de sakti|denge|mehenga|sasta|kitna)\b/i, 2],
  ],
};

// What the interviewer just asked tells us what an answer is about.
const QUESTION_TOPIC = [
  ['wtp', /\b(would you pay|pay for|worth|price|pricing|cost|budget|how much would)\b/i],
  ['pain', /\b(problem|frustrat\w*|how much time|how long|how does it feel|worst|hard|dikkat|pareshani|mushkil|kitna time)\b/i],
  ['workaround', /\b(how do you|what do you do|tried|tool|handle|track|kaise (manage|karte|karti)|abhi kya)\b/i],
];

const NEGATIVE = [
  /\b(wouldn'?t|would not|won'?t|don'?t|do not|doesn'?t|didn'?t|never|not)\b[^.]{0,40}\b(pay|need|worth|help|use|bother|problem|work)/i,
  /\b(hardly any|almost never|not anymore|not a problem|isn'?t a problem|is not|doubt|no,|not worth|not today|too much for me)\b/i,
  /\b(happy with|works fine|goes away|does the job)\b/i,
  /\b(nahi(n)? (dunga|dungi|lunga|chahiye)|zaroorat nahi|koi (problem|dikkat) nahi|itna nahi)\b/i,
];

const EMOTION = /\b(hate|worst|awful|horrible|miserable|nightmare|painful|frustrat\w*|annoy\w*|stress\w*|awkward|angry|mess|embarrass\w*|mental load|peeche bhaag\w*|pareshan\w*|dikkat|mushkil|tension|jhanjhat|takleef|irritat\w*|bahut bura)\b/i;
const TIME = /\b\d+(\.\d+)?\s*(hours?|hrs?|days?|minutes?|mins?)\b|\b(every (week|day|monday|month)|all the time)\b|\b\d+(-\d+)?\s*(ghante|ghanta|din)\b|\bhar (hafte|din|mahine)\b/i;

function score(sentence, rules) {
  let s = 0;
  for (const [re, w] of rules) if (re.test(sentence)) s += w;
  return s;
}

function stanceFor(type, sentence, hypTokens, target) {
  const negative = NEGATIVE.some((re) => re.test(sentence));
  if (type === 'wtp' && target) {
    const named = offeredPrices(sentence).filter((p) => p.currency === target.currency);
    if (named.length && Math.max(...named.map((p) => p.amount)) < target.amount) return 'contradicts';
  }
  const overlap = tokens(sentence).filter((t) => hypTokens.has(t)).length;
  if (negative) return 'contradicts';
  if (type === 'pain' && (overlap >= 1 || EMOTION.test(sentence) || TIME.test(sentence))) return 'supports';
  if (type === 'wtp' && /\b(yes|happily|fine|would|probably|right|haan|dunga|dungi|de sakta|de sakti|chalega)\b/i.test(sentence)) return 'supports';
  return 'neutral';
}

function shorten(s, max = 90) {
  const t = s.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  return t.slice(0, max).replace(/\s+\S*$/, '') + '…';
}

/** @returns {Array<{type,summary,quote,stance,strength}>} */
export function extractHeuristic(interview, hypothesis) {
  const hypTokens = new Set(tokens(hypothesis));
  const target = hypothesisPrice(hypothesis);
  const sents = intervieweeSentences(interview.text);
  const scored = [];
  for (const s of sents) {
    const cues = Object.fromEntries(Object.entries(CUES).map(([k, rules]) => [k, score(s.text, rules)]));
    const scores = { ...cues };
    const topic = QUESTION_TOPIC.find(([, re]) => re.test(s.question || ''));
    if (topic) scores[topic[0]] += s.firstInTurn ? 3 : 1;
    const [type, best] = Object.entries(scores).sort((a, b) => b[1] - a[1])[0];
    // The sentence itself has to say something of that type; the question alone isn't enough.
    if (best < 3 || cues[type] < 2) continue;
    scored.push({ type, best, s });
  }
  const perType = { pain: [], workaround: [], wtp: [] };
  for (const item of scored.sort((a, b) => b.best - a.best)) {
    if (perType[item.type].length < 2) perType[item.type].push(item);
  }
  return Object.values(perType)
    .flat()
    .sort((a, b) => a.s.start - b.s.start)
    .map(({ type, best, s }) => ({
      type,
      summary: shorten(s.text),
      quote: s.text,
      stance: stanceFor(type, s.text, hypTokens, target),
      strength: best >= 6 ? 3 : best >= 4 ? 2 : 1,
    }));
}
