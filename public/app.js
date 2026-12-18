// Discovery Desk front end. Plain JavaScript modules, no build step.
import { escapeHtml as h, parseTurns, wordCount, plural } from './engine/text.js';
import { runPipeline, generateDrafts } from './engine/pipeline.js';
import { refreshTheme, TYPE_ORDER } from './engine/cluster.js';
import {
  blindSpots, contradictionGroups, verdict, reportMarkdown, offeredPrices, fmtPrice, hypothesisPrice,
} from './engine/analysis.js';
import { LIMITS } from './engine/prompts.js';
import { sample } from './samples/invoices.js';
import { newId, displayName, summary, exportAnalysis, importAnalysis } from './library.js';

const LEGACY_KEY = 'discovery-desk:v1';
const INDEX_KEY = 'discovery-desk:index:v1';
const A_KEY = (id) => `discovery-desk:analysis:${id}`;
const STEPS = [
  { id: 'setup', label: 'Interviews' },
  { id: 'run', label: 'Analysis' },
  { id: 'review', label: 'Review', human: true },
  { id: 'challenge', label: 'Challenge' },
  { id: 'decide', label: 'Decide', human: true },
];
const TYPE_NAME = { pain: 'Pain', workaround: 'Workaround', wtp: 'Willingness to pay' };
const TYPE_PLURAL = { pain: 'Pains', workaround: 'Workarounds', wtp: 'Willingness to pay' };
const STANCE_NAME = { supports: 'Supports', contradicts: 'Argues against', mixed: 'Mixed', neutral: 'Neutral' };

const $ = (sel, el = document) => el.querySelector(sel);
const main = $('#main');

let server = { mode: 'loading', ai: null, limits: LIMITS };
let running = false;

function freshState() {
  return {
    id: newId(),
    name: '',
    createdAt: Date.now(),
    updatedAt: Date.now(),
    step: 'setup',
    maxStep: 0,
    hypothesis: '',
    segment: '',
    interviews: [],
    findings: [],
    themes: [],
    dropped: [],
    runLog: null,
    events: {},
    responses: {},
    drafts: null,
    timing: {},
    baselineMin: 20,
    filter: 'all',
    editing: null,
    dismissing: null,
  };
}

let state = load() || freshState();

/* ---------- Saved analyses (this browser only) ---------- */

function readIndex() {
  try {
    const x = JSON.parse(localStorage.getItem(INDEX_KEY) || 'null');
    return x && Array.isArray(x.items) ? x : { currentId: null, items: [] };
  } catch { return { currentId: null, items: [] }; }
}
function readAnalysis(id) {
  try {
    const s = JSON.parse(localStorage.getItem(A_KEY(id)) || 'null');
    if (!s || !s.step) return null;
    const out = { ...freshState(), ...s, id, editing: null, dismissing: null };
    // A run interrupted by a reload can't resume: go back to setup.
    if (out.step === 'run' && !out.runLog) { out.step = 'setup'; out.maxStep = 0; }
    return out;
  } catch { return null; }
}
function load() {
  const idx = readIndex();
  if (idx.currentId) {
    const s = readAnalysis(idx.currentId);
    if (s) return s;
  }
  try { // Move an analysis saved by the first version into the library.
    const old = JSON.parse(localStorage.getItem(LEGACY_KEY) || 'null');
    localStorage.removeItem(LEGACY_KEY);
    if (old && old.step) return { ...freshState(), ...old, editing: null, dismissing: null };
  } catch { /* ignore */ }
  const latest = [...idx.items].sort((a, b) => b.updatedAt - a.updatedAt)[0];
  return latest ? readAnalysis(latest.id) : null;
}
let storageWarned = false;
function save() {
  const idx = readIndex();
  const known = idx.items.some((i) => i.id === state.id);
  const empty = !state.hypothesis.trim() && !state.interviews.length && !state.name.trim();
  state.updatedAt = Date.now();
  try {
    if (!empty || known) {
      const { editing, dismissing, ...keep } = state;
      localStorage.setItem(A_KEY(state.id), JSON.stringify(keep));
      idx.items = [summary(state), ...idx.items.filter((i) => i.id !== state.id)];
    }
    idx.currentId = state.id;
    localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
    storageWarned = false;
  } catch {
    if (!storageWarned) {
      storageWarned = true;
      toast('Your browser storage is full, so changes are not being saved. Delete old analyses or export this one.', 6000);
    }
  }
}
function switchTo(next) {
  if (running) { toast('Wait for the analysis to finish first.'); return false; }
  state = next;
  save();
  closeModal();
  window.scrollTo({ top: 0 });
  render();
  return true;
}
function ago(ts) {
  const m = Math.round((Date.now() - ts) / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  if (m < 60 * 24) return `${Math.round(m / 60)} h ago`;
  return new Date(ts).toLocaleDateString();
}
function fileSlug(name) {
  return (name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'analysis');
}
function exportFile(s) {
  download(`${fileSlug(displayName(s))}.discovery-desk.json`, JSON.stringify(exportAnalysis(s), null, 2), 'application/json');
}
function openLibrary() {
  const items = [...readIndex().items].sort((a, b) => b.updatedAt - a.updatedAt);
  const stepLabel = Object.fromEntries(STEPS.map((s) => [s.id, s.label]));
  openModal('Your analyses', `
    <p class="muted" style="margin-top:0">Each analysis saves itself as you work, in this browser only. Export one to keep a copy or to share it with a teammate.</p>
    <div class="row">
      <button class="btn primary sm" data-action="lib-new" type="button">New analysis</button>
      <label class="btn sm" for="import-file">Import analysis (.json)</label>
      <input type="file" id="import-file" accept=".json,application/json" hidden />
    </div>
    <ul class="lib-list">
      ${items.length ? items.map((it) => `
      <li class="lib-item ${it.id === state.id ? 'current' : ''}">
        <div class="lib-main">
          <b>${h(it.name)}</b>
          <small>${h(stepLabel[it.step] || 'Interviews')} · ${it.interviews} interview${it.interviews === 1 ? '' : 's'}${it.finished ? ' · finished' : ''} · ${h(ago(it.updatedAt))}</small>
        </div>
        <div class="row">
          ${it.id === state.id ? '<span class="chip supports">Open now</span>' : `<button class="btn sm" data-action="lib-open" data-id="${h(it.id)}" type="button">Open</button>`}
          <button class="btn sm" data-action="lib-export" data-id="${h(it.id)}" type="button" title="Download this analysis as a file">Export</button>
          <button class="btn bad sm" data-action="lib-delete" data-id="${h(it.id)}" type="button">Delete</button>
        </div>
      </li>`).join('') : '<li class="lib-empty muted">Nothing saved yet. Add a hypothesis or an interview and it saves itself.</li>'}
    </ul>`);
}
function set(patch, { render: doRender = true } = {}) {
  state = { ...state, ...patch };
  save();
  if (doRender) render();
}

function toast(msg, ms = 2600) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toast.timer);
  toast.timer = setTimeout(() => t.classList.remove('show'), ms);
}

function engineLabel() {
  if (server.mode === 'loading') return 'Checking the AI models…';
  if (server.mode !== 'ai' || !server.ai) return 'AI models not set up';
  const chain = server.ai.chain || [server.ai];
  return chain.length > 1 ? `${chain.map((c) => c.label || c.provider).join(' → ')}` : `${server.ai.label || server.ai.provider} · ${shortModel(server.ai.model)}`;
}

const PROVIDER_LABEL = { groq: 'Groq', gemini: 'Gemini', openrouter: 'OpenRouter', ollama: 'Ollama' };

/** Which free providers this server has, in the order it tries them. */
function chainText() {
  const chain = server.ai?.chain || (server.ai ? [server.ai] : []);
  if (chain.length < 2) return `${h(chain[0]?.label || chain[0]?.provider || '')} ${h(shortModel(chain[0]?.model))}, free tier.`;
  return `Tries ${chain.map((c) => `<b>${h(c.label || c.provider)}</b> (${h(shortModel(c.model))})`).join(', then ')}. When one hits its free limit, the next one answers.`;
}

/** "openai/gpt-oss-120b" reads as "gpt-oss-120b" in tight spots. */
function shortModel(m) { return String(m || '').replace(/^[a-z-]+\//, ''); }

/** Which models read the interviews in the last run. */
function runInfo(log = state.runLog) {
  if (!log) return null;
  // Runs saved before the keyword engine was removed.
  if (log.mode && log.mode !== 'ai') return { kind: 'legacy', label: 'Older keyword run' };
  if ((log.calls || []).some((c) => c.step === 'extract' && !c.ok)) return { kind: 'legacy', label: 'Older run, partly keyword rules' };
  const okCalls = (log.calls || []).filter((c) => c.ok && c.model);
  const who = [...new Set(okCalls.map((c) => PROVIDER_LABEL[c.provider] || c.provider).filter(Boolean))];
  const model = who.length > 1
    ? who.join(' + ')
    : `${who[0] ? `${who[0]} · ` : ''}${shortModel(okCalls[0]?.model || log.model || 'AI')}`;
  return { kind: 'ai', label: model, model };
}

/** Shown on runs saved before every run went through the AI models. */
function legacyNote() {
  const r = runInfo();
  if (!r || r.kind !== 'legacy') return '';
  return `<div class="note warn ai-failed"><span><b>This run was read by the old keyword rules, not the AI models.</b> Run it again to have the AI read every interview.</span> <button class="btn sm" data-action="retry-ai" type="button">Run with the AI</button></div>`;
}

async function ai(task, payload) {
  const headers = { 'content-type': 'application/json' };
  const res = await fetch('api/ai', { method: 'POST', headers, body: JSON.stringify({ task, payload }) });
  let body = null;
  try { body = await res.json(); } catch { /* not JSON */ }
  if (!res.ok || !body?.ok) throw new Error(body?.error || `Server returned ${res.status}`);
  return body;
}

/* ---------- Header ---------- */

function renderHeader() {
  const cur = STEPS.findIndex((s) => s.id === state.step);
  $('#stepper').innerHTML = STEPS.map((s, i) => {
    const cls = i === cur ? 'current' : i <= state.maxStep ? 'done' : '';
    const sep = i ? '<span class="step-sep" aria-hidden="true"></span>' : '';
    return `${sep}<button class="step ${cls}" data-goto="${s.id}" type="button" ${i <= state.maxStep && !running ? '' : 'disabled'} ${i === cur ? 'aria-current="step"' : ''}>
      <span class="num">${i < cur || (i <= state.maxStep && i !== cur) ? '✓' : i + 1}</span>${h(s.label)}${s.human ? ' <span class="you" title="You decide at this step">you</span>' : ''}
    </button>`;
  }).join('');
  const pill = $('#engine-pill');
  const r = state.step !== 'setup' && !running ? runInfo() : null;
  const kind = r ? (r.kind === 'legacy' ? 'warn' : r.kind) : server.mode === 'ai' ? 'ai' : server.mode === 'loading' ? '' : 'failed';
  pill.className = `pill ${kind}`;
  const text = r ? r.label : engineLabel();
  pill.innerHTML = `<span class="dot"></span><span class="pill-text">${h(text)}</span>`;
  pill.title = `${r ? 'Which AI models read the interviews in this run' : 'Which AI models will read your interviews'}: ${text}`;
}

/* ---------- Step 1: setup ---------- */

function renderSetup() {
  const ivs = state.interviews;
  const canRun = state.hypothesis.trim().length >= 10 && ivs.length > 0;
  const aiAvail = server.mode === 'ai';
  const aiDown = server.mode !== 'ai' && server.mode !== 'loading';
  const calls = ivs.length ? ivs.length + 2 : 0;
  return `
  <section class="hero">
    <h1>Check a startup idea against your customer interviews</h1>
    <p>Paste your interview notes and the idea you're testing. You get pains, workarounds and prices, each tied to an exact quote and counted by interview. You approve every finding, and you see what argues against you.</p>
  </section>
  <div class="grid-2">
    <div class="stack">
      <div class="card">
        <div class="card-head"><h2>1. What are you testing?</h2></div>
        <label class="field">Name this analysis <small>(optional)</small>
          <input type="text" id="analysis-name" maxlength="80" value="${h(state.name)}" placeholder="e.g. Invoice chasing, round 1" />
        </label>
        <label class="field">Hypothesis
          <textarea id="hypothesis" rows="3" maxlength="${LIMITS.maxHypothesisChars}" placeholder="e.g. Freelance designers lose 3+ hours a week chasing late invoices and would pay ₹499 a month to automate follow-ups.">${h(state.hypothesis)}</textarea>
          <small>Name the problem, who has it, and the price if you have one in mind. Discovery Desk looks for evidence for and against it.</small>
        </label>
        <label class="field">Customer segment <small>(optional)</small>
          <input type="text" id="segment" maxlength="300" value="${h(state.segment)}" placeholder="e.g. Independent designers billing Indian and overseas clients" />
        </label>
      </div>

      <div class="card dropzone" id="dropzone">
        <div class="card-head">
          <h2>2. Interviews <span class="faint" style="font-weight:500">(${ivs.length}/${LIMITS.maxInterviews})</span></h2>
          <button class="btn sm" data-action="load-sample" type="button">Load sample: 8 interviews</button>
        </div>
        ${ivs.length ? `<div class="iv-list">${ivs.map((iv) => `
          <div class="iv-item">
            <span class="iv-id">${h(iv.id)}</span>
            <div style="min-width:0">
              <div class="iv-label">${h(iv.label || 'Untitled interview')} <span class="faint" style="font-weight:400">· ${wordCount(iv.text)} words</span></div>
              <div class="iv-preview">${h(iv.text.slice(0, 160))}</div>
            </div>
            <div class="row">
              <button class="icon-btn" data-action="view-iv" data-id="${h(iv.id)}" type="button" title="Read the interview">View</button>
              <button class="icon-btn" data-action="remove-iv" data-id="${h(iv.id)}" type="button" title="Remove" aria-label="Remove ${h(iv.id)}">Remove</button>
            </div>
          </div>`).join('')}</div>`
        : `<div class="empty"><b>No interviews yet.</b><br/>Paste notes or transcripts, drop .txt or .md files here, or load the sample set.</div>`}
        <div class="row">
          <button class="btn" data-action="paste-iv" type="button">Paste interview</button>
          <label class="btn" style="cursor:pointer">Upload .txt or .md<input type="file" id="files" accept=".txt,.md,text/plain,text/markdown" multiple hidden /></label>
          ${ivs.length ? '<span class="spacer"></span><button class="btn ghost sm" data-action="clear-iv" type="button">Clear all</button>' : ''}
        </div>
        <p class="faint" style="margin:10px 0 0;font-size:.82rem">Label speakers like <code>Interviewer:</code> and <code>Priya:</code> so only the customer's words are quoted.</p>
      </div>
    </div>

    <div class="stack">
      <div class="card">
        <div class="card-head"><h2>3. Who reads them</h2></div>
        <div class="engine-box ${aiDown ? 'down' : ''}">
          <b>${aiDown ? "The AI models aren't set up on this server" : 'Free AI models'}</b>
          <small>${aiAvail ? chainText() : aiDown ? 'Add a free Groq, Gemini or OpenRouter key to the server to run an analysis. The README says how.' : 'Checking which models are available…'}</small>
        </div>
        <div class="note" style="margin-top:12px">
          <span>${calls} model calls for ${ivs.length ? plural(ivs.length, 'interview') : 'your interviews'}: one per interview, one to group, one to draft follow-ups. Quote checks, counting and the verdict are plain code, so you can see why each number is what it is.</span>
        </div>
      </div>
      <div class="card">
        <div class="row between">
          <div>
            <b>Run</b>
            <div class="muted" style="font-size:.88rem">${!canRun ? 'Add a hypothesis and at least one interview.' : aiDown ? "Can't run until the AI models are set up." : `${plural(ivs.length, 'interview')} · ${h(engineLabel())}`}</div>
          </div>
          <button class="btn primary lg" data-action="run" type="button" ${canRun && aiAvail ? '' : 'disabled'}>Analyze interviews</button>
        </div>
        <p class="faint" style="font-size:.8rem;margin:12px 0 0">Your interviews go only to the free AI models listed above, and your work is saved in this browser. Nothing else is sent anywhere.</p>
      </div>
    </div>
  </div>`;
}

function nextInterviewId() {
  let n = 1;
  const used = new Set(state.interviews.map((i) => i.id));
  while (used.has(`I${n}`)) n++;
  return `I${n}`;
}

function addInterviews(items) {
  const room = LIMITS.maxInterviews - state.interviews.length;
  if (room <= 0) { toast(`You can add up to ${LIMITS.maxInterviews} interviews.`); return; }
  const added = [];
  let ivs = [...state.interviews];
  for (const it of items.slice(0, room)) {
    const full = String(it.text || '').trim();
    if (full.length > LIMITS.maxInterviewChars) toast(`"${String(it.label || 'An interview').slice(0, 40)}" was cut to ${LIMITS.maxInterviewChars.toLocaleString()} characters.`, 5000);
    const text = full.slice(0, LIMITS.maxInterviewChars);
    if (wordCount(text) < 15) continue;
    state = { ...state, interviews: ivs };
    const id = nextInterviewId();
    ivs = [...ivs, { id, label: (it.label || '').trim().slice(0, 100) || `Interview ${id.slice(1)}`, text }];
    added.push(id);
  }
  if (items.length > room) toast(`Only the first ${room} were added (limit ${LIMITS.maxInterviews}).`);
  if (!added.length) { toast('Nothing added: each interview needs at least 15 words.'); return; }
  set({ interviews: ivs });
  toast(`Added ${added.length} interview${added.length > 1 ? 's' : ''}.`);
}

function openPasteModal() {
  openModal('Paste an interview', `
    <label class="field">Who was it? <small>(optional)</small>
      <input type="text" id="paste-label" placeholder="e.g. Priya, brand designer, Bengaluru" maxlength="100" />
    </label>
    <label class="field">Notes or transcript
      <textarea id="paste-text" rows="12" placeholder="Interviewer: How do you get paid today?&#10;Priya: I send a PDF invoice and then I wait..."></textarea>
      <small>Several interviews at once? Separate them with a line containing only <code>---</code>.</small>
    </label>
    <div class="row end"><button class="btn primary" data-action="paste-save" type="button">Add</button></div>`);
  setTimeout(() => $('#paste-text')?.focus(), 30);
}

/* ---------- Step 2: run ---------- */

const RUN_STEPS = [
  { id: 'read', title: 'Read the interviews' },
  { id: 'extract', title: 'Extract pains, workarounds and willingness to pay' },
  { id: 'ground', title: 'Check every quote against the transcript' },
  { id: 'group', title: 'Group findings and count who said what' },
  { id: 'handoff', title: 'Hand over to you for review' },
];

function renderRun() {
  const ev = state.events || {};
  const done = !running && state.runLog;
  const err = !running && !done ? runError : null;
  return `
  <section class="hero">
    <h1>${done ? 'Analysis finished' : err ? 'The run stopped' : 'Reading your interviews…'}</h1>
    <p>${h(done && runInfo() ? runInfo().label : engineLabel())}. Any quote that isn't found word for word in its interview is dropped before you see it.</p>
  </section>
  ${done ? legacyNote() : ''}
  <div class="grid-2">
    <div class="card">
      <ol class="timeline">
        ${RUN_STEPS.map((s) => {
          const e = ev[s.id] || {};
          const st = e.status === 'done' ? 'done' : e.status === 'running' && !err ? 'running' : e.status === 'failed' ? 'failed' : '';
          let detail = h(e.detail || '');
          if (s.id === 'extract') {
            const chips = state.interviews.map((iv) => {
              const x = (e.per || {})[iv.id] || {};
              const cls = x.status || '';
              const txt = x.status === 'done' ? `${iv.id} · ${x.count}` : x.status === 'fallback' ? `${iv.id} · ${x.count} (rules)` : x.status === 'failed' ? `${iv.id} · failed` : iv.id;
              return `<span class="iv-chip ${cls}" title="${h(iv.label)}">${h(txt)}</span>`;
            }).join('');
            detail = `<div class="iv-chips">${chips}</div>`;
          }
          if (s.id === 'ground' && e.status === 'done') detail = `${e.exact} exact · ${e.repaired} matched to the source sentence · <b>${e.dropped} dropped</b> as not found`;
          if (s.id === 'group' && e.status === 'done') detail = `${plural(e.themes, 'theme')}, ${e.by === 'ai' ? 'grouped by the model, then checked by code' : 'nothing to group'}`;
          if (s.id === 'handoff' && e.status === 'done') detail = 'Nothing counts until you accept it.';
          return `<li class="tl-item ${st}"><span class="tl-icon">${st === 'done' ? '✓' : st === 'failed' ? '✕' : st === 'running' ? '' : '·'}</span>
            <div><div class="tl-title">${h(s.title)}</div><div class="tl-detail">${detail}</div></div></li>`;
        }).join('')}
      </ol>
    </div>
    <div class="stack">
      ${done ? `
      <div class="card">
        <div class="stats">
          <div class="stat"><b>${state.findings.length}</b><span>${state.findings.length === 1 ? 'quote' : 'quotes'} kept</span></div>
          <div class="stat"><b>${state.themes.length}</b><span>${state.themes.length === 1 ? 'finding' : 'findings'} to review</span></div>
          <div class="stat"><b>${state.dropped.length}</b><span>${state.dropped.length === 1 ? 'quote' : 'quotes'} dropped</span></div>
          <div class="stat"><b>${fmtMs(state.runLog.ms)}</b><span>run time</span></div>
        </div>
        ${state.runLog.notes.length && runInfo()?.kind !== 'legacy' ? `<div class="note warn" style="margin-top:12px"><span>${state.runLog.notes.length} note${state.runLog.notes.length > 1 ? 's' : ''} from the run, for example: ${h(state.runLog.notes[0])} <button class="linkish" data-action="open-log" type="button">See run log</button></span></div>` : ''}
        <div class="row end" style="margin-top:16px">
          <button class="btn primary lg" data-goto="review" type="button">Review ${plural(state.themes.length, 'finding')}</button>
        </div>
      </div>` : `
      ${err ? runErrorCard(err) : '<div class="card"><div class="note"><span>Free-tier models can be slow when busy. If one is at its limit, the next one in the list answers.</span></div></div>'}`}
    </div>
  </div>`;
}

function runErrorCard(err) {
  const list = err.step === 'extract' ? err.failed || [] : [];
  const reason = err.failed?.[0]?.error || '';
  const kept = err.step === 'extract' ? state.interviews.length - (err.failed || []).length : 0;
  return `
      <div class="card run-error" role="alert">
        <h2 style="margin:0 0 6px">${h(err.message)}</h2>
        <p class="muted" style="margin:0 0 10px">Groq, Gemini and OpenRouter were all tried${reason ? `. The last answer was: ${h(reason)}` : ''}. Free models sometimes hit their limits for a few minutes.</p>
        ${list.length ? `<p style="margin:0 0 10px;font-size:.9rem">Failed: ${list.map((f) => `<b>${h(f.id)}</b>`).join(', ')}.${kept ? ` The ${plural(kept, 'interview')} that worked ${kept === 1 ? 'is' : 'are'} kept, so trying again only repeats what failed.` : ''}</p>` : ''}
        <div class="row">
          <button class="btn primary" data-action="retry-run" type="button">Try again</button>
          <button class="btn" data-goto="setup" type="button">Back to interviews</button>
        </div>
      </div>`;
}

/** Results kept from the last try, so Try again only repeats the failed calls. */
let runCache = null;
let runError = null;
let draftError = null;

function inputsKey() {
  return JSON.stringify([state.hypothesis.trim(), state.segment.trim(), state.interviews.map((i) => [i.id, i.label, i.text])]);
}

async function startRun({ retry = false } = {}) {
  if (running) return;
  if (server.mode !== 'ai') { toast("The AI models aren't set up on this server, so nothing can run yet."); return; }
  running = true;
  runError = null;
  const key = inputsKey();
  if (!retry || !runCache || runCache.key !== key) runCache = { key, data: {} };
  set({ step: 'run', maxStep: 1, events: {}, findings: [], themes: [], dropped: [], runLog: null, responses: {}, drafts: null, timing: {}, filter: 'all' });
  const events = {};
  const onEvent = (e) => {
    if (e.interviewId) {
      events.extract = events.extract || { status: 'running', per: {} };
      events.extract.per = { ...(events.extract.per || {}), [e.interviewId]: e };
    } else {
      events[e.step] = { ...(events[e.step] || {}), ...e };
    }
    state.events = { ...events };
    if (state.step === 'run') render();
  };
  try {
    const r = await runPipeline({
      hypothesis: state.hypothesis.trim(),
      segment: state.segment.trim(),
      interviews: state.interviews,
      ai,
      onEvent,
      cache: runCache.data,
    });
    running = false;
    runCache = null;
    set({
      findings: r.findings,
      themes: r.themes,
      dropped: r.dropped,
      events: { ...events },
      runLog: { ...r.log, engineLabel: engineLabel(), mode: 'ai', model: server.ai?.model, at: new Date().toISOString() },
      timing: { runMs: r.log.ms },
    });
  } catch (err) {
    running = false;
    runError = { message: err.message || 'The run failed.', step: err.step, failed: err.failed || [] };
    set({ events: { ...events } });
  }
}

/* ---------- Step 3: review (checkpoint 1) ---------- */

function themeCard(t) {
  const byId = new Map(state.findings.map((f) => [f.id, f]));
  const n = state.interviews.length;
  const same = state.themes.filter((o) => o.type === t.type && o.id !== t.id && o.status !== 'rejected');
  const editing = state.editing === t.id;
  return `
  <article class="theme ${t.status}" id="theme-${h(t.id)}">
    <div class="theme-top">
      <span class="chip ${t.type}">${h(TYPE_NAME[t.type])}</span>
      <span class="chip ${t.stance}" title="Relative to your hypothesis">${h(STANCE_NAME[t.stance])}</span>
      <span class="count"><span class="dots">${state.interviews.map((iv) => `<i class="${t.interviewIds.includes(iv.id) ? 'on' : ''}" title="${h(iv.id)}"></i>`).join('')}</span>${t.interviewIds.length} of ${plural(n, 'interview')}</span>
      <span class="spacer"></span>
      ${t.status !== 'pending' ? `<span class="chip ${t.status === 'accepted' ? 'supports' : 'contradicts'}">${t.status === 'accepted' ? 'Accepted' : 'Rejected'}</span>` : ''}
    </div>
    ${editing ? `
      <div class="edit-box">
        <input type="text" id="edit-title" value="${h(t.title)}" maxlength="140" aria-label="Finding" />
        <input type="text" id="edit-note" value="${h(t.note || '')}" maxlength="240" placeholder="Note for yourself (optional), e.g. only true for agency clients" />
        <div class="row"><button class="btn primary sm" data-action="save-edit" data-id="${h(t.id)}" type="button">Save and accept</button><button class="btn sm" data-action="cancel-edit" type="button">Cancel</button></div>
      </div>` : `
      <div class="theme-title">${h(t.title)}${t.title !== t.originalTitle ? '<span class="edited">edited by you</span>' : ''}</div>
      ${t.note ? `<div class="muted" style="font-size:.86rem;margin:-4px 0 8px">Note: ${h(t.note)}</div>` : ''}`}
    <div class="ev-list">
      ${t.findingIds.map((id) => byId.get(id)).filter(Boolean).map((f) => {
        const iv = state.interviews.find((i) => i.id === f.interviewId);
        return `<div class="ev">
          <div>
            <q>${h(f.quote)}</q>
            <div class="meta">
              <button class="linkish" data-action="source" data-finding="${h(f.id)}" type="button" title="Open the interview at this quote">${h(f.interviewId)} · ${h(iv?.label || '')}</button>
              <span class="chip ${f.stance}">${h(STANCE_NAME[f.stance])}</span>
              <span class="chip src" title="${f.grounding === 'exact' ? 'Found word for word in the interview' : `The model's wording differed slightly, so the source sentence is shown instead. Model wrote: ${h(f.proposedQuote || '')}`}">${f.grounding === 'exact' ? 'exact quote' : 'matched to source'}</span>
              <span class="chip src">${f.source === 'ai' ? 'AI' : 'rules'}</span>
            </div>
          </div>
          ${t.findingIds.length > 1 ? `<button class="icon-btn" data-action="split" data-theme="${h(t.id)}" data-finding="${h(f.id)}" type="button" title="This quote doesn't belong here: make it its own finding">Split out</button>` : ''}
        </div>`;
      }).join('')}
    </div>
    ${editing ? '' : `<div class="theme-actions">
      <button class="btn good sm ${t.status === 'accepted' ? 'on' : ''}" data-action="accept" data-id="${h(t.id)}" type="button">Accept</button>
      <button class="btn sm" data-action="edit" data-id="${h(t.id)}" type="button">Edit</button>
      <button class="btn bad sm ${t.status === 'rejected' ? 'on' : ''}" data-action="reject" data-id="${h(t.id)}" type="button">Reject</button>
      ${same.length ? `<select data-action="merge" data-id="${h(t.id)}" aria-label="Merge into another finding">
        <option value="">Merge into…</option>
        ${same.map((o) => `<option value="${h(o.id)}">${h(o.title.slice(0, 60))}</option>`).join('')}
      </select>` : ''}
    </div>`}
  </article>`;
}

function renderReview() {
  if (!state.themes.length) {
    return `<div class="card"><h2>No findings</h2><p class="muted">Nothing in these interviews matched your hypothesis. Check the hypothesis wording or add interviews.</p><button class="btn" data-goto="setup" type="button">Back to interviews</button></div>`;
  }
  const counts = Object.fromEntries(TYPE_ORDER.map((t) => [t, state.themes.filter((x) => x.type === t).length]));
  const shown = state.themes.filter((t) => state.filter === 'all' || t.type === state.filter);
  const decided = state.themes.filter((t) => t.status !== 'pending').length;
  const total = state.themes.length;
  return `
  <div class="checkpoint">
    <div><strong>Your call: which findings count</strong>
    <span class="muted">Accept, edit, merge or reject each one. Only accepted findings feed the verdict. Click a quote to read it in the interview.</span></div>
  </div>
  ${legacyNote()}
  <div class="row between" style="margin-bottom:6px">
    <div class="tabs" role="tablist">
      <button class="tab ${state.filter === 'all' ? 'on' : ''}" data-filter="all" type="button">All ${total}</button>
      ${TYPE_ORDER.map((t) => `<button class="tab ${state.filter === t ? 'on' : ''}" data-filter="${t}" type="button">${TYPE_PLURAL[t]} ${counts[t]}</button>`).join('')}
    </div>
    <span class="muted" style="font-size:.85rem">Hypothesis: <i>${h(state.hypothesis.slice(0, 110))}${state.hypothesis.length > 110 ? '…' : ''}</i></span>
  </div>
  ${shown.map(themeCard).join('')}
  <div class="bottom-bar"><div class="bottom-inner">
    <b>${decided} of ${total} decided</b>
    <div class="progress" aria-hidden="true"><div style="width:${total ? (decided / total) * 100 : 0}%"></div></div>
    <span class="spacer"></span>
    ${decided < total ? `<button class="btn sm" data-action="accept-rest" type="button">${decided === 0 ? `Accept all ${total}` : total - decided === 1 ? 'Accept the last one' : `Accept the other ${total - decided}`}</button>` : ''}
    <button class="btn primary" data-action="to-challenge" type="button" ${decided < total ? 'disabled' : ''}>Next: counter-evidence</button>
  </div></div>`;
}

/* ---------- Step 4: challenge ---------- */

function renderChallenge() {
  const groups = contradictionGroups(state);
  const spots = blindSpots(state);
  const answered = groups.filter((g) => state.responses[g.id]).length;
  const left = groups.length - answered;
  return `
  <section class="hero">
    <h1>What argues against you</h1>
    <p>These quotes push back on your hypothesis. They stay here even if you rejected their finding. Respond to each one before you decide.</p>
  </section>
  <div class="grid-2">
    <div>
      ${groups.length ? groups.map((g) => {
        const r = state.responses[g.id];
        const f = g.findings[0];
        const ids = g.ids.join(',');
        const iv = state.interviews.find((i) => i.id === f.interviewId);
        const dismissing = state.dismissing === g.id;
        return `<div class="contra ${r ? 'answered' : ''}">
          ${g.findings.map((x) => `<blockquote>“${h(x.quote)}”</blockquote>`).join('')}
          ${g.findings.length > 1 ? `<div class="faint" style="font-size:.8rem;margin:-4px 0 8px">${g.findings.length === 2 ? 'Both quotes are' : 'These quotes are'} from the same person on the same point, so you answer them once.</div>` : ''}
          <div class="row" style="font-size:.82rem;margin-bottom:10px">
            <button class="linkish" data-action="source" data-finding="${h(f.id)}" type="button">${h(f.interviewId)} · ${h(iv?.label || '')}</button>
            <span class="chip ${f.type}">${h(TYPE_NAME[f.type])}</span>
            ${g.theme ? `<span class="faint">in “${h(g.theme.title.slice(0, 50))}” (${g.theme.status})</span>` : ''}
          </div>
          ${dismissing ? `<div class="edit-box">
              <input type="text" id="dismiss-reason" maxlength="240" placeholder="Why doesn't this apply? e.g. not our target segment" />
              <div class="row"><button class="btn bad sm" data-action="dismiss-save" data-id="${h(g.id)}" data-ids="${h(ids)}" type="button">Dismiss with this reason</button><button class="btn sm" data-action="dismiss-cancel" type="button">Cancel</button></div>
            </div>` : `<div class="row">
              <button class="btn sm ${r?.kind === 'noted' ? 'good on' : ''}" data-action="respond" data-kind="noted" data-id="${h(g.id)}" data-ids="${h(ids)}" type="button">Noted, I keep my hypothesis</button>
              <button class="btn sm ${r?.kind === 'changes' ? 'good on' : ''}" data-action="respond" data-kind="changes" data-id="${h(g.id)}" data-ids="${h(ids)}" type="button">This changes my plan</button>
              <button class="btn sm ${r?.kind === 'dismiss' ? 'bad on' : ''}" data-action="dismiss" data-id="${h(g.id)}" type="button">Dismiss…</button>
            </div>
            ${r?.kind === 'dismiss' ? `<div class="muted" style="font-size:.84rem;margin-top:6px">Dismissed: ${h(r.reason)}</div>` : ''}`}
        </div>`;
      }).join('') : `<div class="card"><div class="note warn"><span><b>No counter-evidence found.</b> That's unusual. Check that you interviewed people who might say no, and that your questions didn't lead them.</span></div></div>`}
    </div>
    <div class="stack">
      <div class="card">
        <div class="card-head"><h2>Blind spots</h2><span class="faint" style="font-size:.8rem">checked by plain code</span></div>
        ${spots.length ? spots.map((s) => `<div class="spot"><span><b>${h(s.text)}</b>${s.detail ? `<br/><span class="muted">${h(s.detail)}</span>` : ''}</span></div>`).join('') : '<p class="muted">No obvious gaps.</p>'}
      </div>
      <div class="card">
        <div class="row between"><b>${answered} of ${groups.length} answered</b>
        <button class="btn primary" data-action="to-decide" type="button" ${left ? 'disabled' : ''}>Next: decide</button></div>
        ${left > 1 ? `<div class="row" style="margin-top:10px">
          <button class="btn sm" data-action="respond-rest" type="button">Mark the other ${left} “Noted, I keep my hypothesis”</button>
        </div>
        <p class="faint" style="font-size:.8rem;margin:8px 0 0">Only do this once you've read them. Noted quotes still count against you in the verdict.</p>` : ''}
      </div>
    </div>
  </div>`;
}

/* ---------- Step 5: decide (checkpoint 2) ---------- */

function renderDecide() {
  const v = verdict(state);
  const n = state.interviews.length;
  const accepted = state.themes.filter((t) => t.status === 'accepted');
  const prices = state.findings.filter((f) => f.type === 'wtp').flatMap((f) => offeredPrices(f.quote).map((p) => ({ ...p, iv: f.interviewId })));
  const target = hypothesisPrice(state.hypothesis);
  const d = state.drafts;
  const t = state.timing || {};
  const reviewMs = t.reviewMs ?? (t.reviewStartedAt ? Date.now() - t.reviewStartedAt : 0);
  const manualMin = n * (Number(state.baselineMin) || 0);
  const agentMin = ((t.runMs || 0) + reviewMs) / 60000;
  const ruleOk = [v.counts.pain / n >= 0.6, v.counts.payYes / n >= 0.5, v.counts.against / n <= 0.25];
  return `
  <div class="grid-2">
    <div class="stack">
      <div class="verdict ${v.level}">
        <div class="label">Verdict, from accepted evidence only</div>
        <h2>${h(v.headline)}</h2>
        ${v.why ? `<p class="why">${h(v.why)}${v.change ? ` ${h(v.change)}` : ''}</p>` : ''}
        <ul class="rules">${v.rules.map((r, i) => `<li><span>${ruleOk[i] ? '✓' : '✕'}</span><span>${h(r)}</span></li>`).join('')}</ul>
        <p class="faint" style="font-size:.8rem;margin:10px 0 0">Counted by interview, not by quote, so one talkative person can't outweigh three quiet ones. Counted by plain code, not the model.</p>
      </div>
      <div class="card">
        <div class="card-head"><h2>Accepted evidence</h2><button class="btn sm" data-goto="review" type="button">Change</button></div>
        <div class="bars">
          ${accepted.length ? accepted.map((th) => `<div class="bar-row"><div><span class="chip ${th.type}">${h(TYPE_NAME[th.type])}</span> ${h(th.title)}</div>
            <div><div class="bar ${th.type}"><div style="width:${(th.interviewIds.length / n) * 100}%"></div></div><small>${th.interviewIds.length} of ${n}</small></div></div>`).join('') : '<p class="muted">You accepted no findings.</p>'}
        </div>
        ${prices.length ? `<div style="margin-top:14px"><b style="font-size:.9rem">Prices people named</b><div class="row" style="margin-top:6px">${prices.map((p) => `<span class="chip ${target && p.currency === target.currency && p.amount < target.amount ? 'contradicts' : 'neutral'}" title="${h(p.iv)}">${h(fmtPrice(p))} · ${h(p.iv)}</span>`).join('')}</div>${target ? `<small class="muted">Your price: ${h(fmtPrice(target))}. Lower prices are marked.</small>` : ''}</div>` : ''}
      </div>
      <div class="card">
        <div class="card-head"><h2>Time saved</h2><span class="faint" style="font-size:.8rem">measured in this session</span></div>
        <div class="timebox">
          <div class="stat"><b>${fmtMs(t.runMs || 0)}</b><span>analysis</span></div>
          <div class="stat"><b>${fmtMs(reviewMs)}</b><span>your review${t.reviewMs ? '' : ' so far'}</span></div>
          <div class="stat"><b>${fmtMin(manualMin)}</b><span>by hand (your estimate)</span></div>
        </div>
        <div class="row" style="margin-top:10px;font-size:.88rem">By hand I'd spend <input type="number" id="baseline" min="1" max="240" value="${h(state.baselineMin)}" /> minutes per interview re-reading notes, pulling quotes and tallying.
        ${manualMin > agentMin ? `<b>About ${fmtMin(manualMin - agentMin)} saved.</b>` : ''}</div>
      </div>
    </div>

    <div class="stack">
      <div class="checkpoint" style="margin:0">
        <div><strong>Your call: what to send</strong>
        <span class="muted">Follow-up questions and an email draft. Edit them, then copy and send them yourself. Nothing is sent from here.</span></div>
      </div>
      <div class="card">
        ${d ? `
          <div class="card-head"><h2>Follow-up questions</h2><span class="chip src">${d.source === 'ai' ? 'drafted by the model' : 'from templates'}</span></div>
          ${d.questions.map((q, i) => `<div class="q-item">
            <input type="checkbox" data-qkeep="${i}" ${q.keep === false ? '' : 'checked'} aria-label="Keep question ${i + 1}" />
            <div><textarea data-qtext="${i}" rows="3">${h(q.question)}</textarea>${q.why ? `<div class="why">Why: ${h(q.why)}</div>` : ''}</div>
          </div>`).join('')}
          <div class="row" style="margin:12px 0 18px"><button class="btn sm" data-action="copy-questions" type="button">Copy kept questions</button></div>
          <div class="card-head"><h2>Outreach email</h2></div>
          <label class="field">Subject<input type="text" id="email-subject" value="${h(d.email.subject)}" /></label>
          <label class="field">Body<textarea id="email-body" rows="9">${h(d.email.body)}</textarea></label>
          <div class="row">
            <button class="btn sm" data-action="copy-email" type="button">Copy email</button>
            <button class="btn sm" data-action="regen" type="button">Redraft</button>
            <span class="spacer"></span>
            <button class="btn sm" data-action="export-analysis" type="button" title="Save the whole analysis as a file you can import later">Save as .json</button>
            <button class="btn primary sm" data-action="download" type="button">Download report (.md)</button>
          </div>
          ${t.reviewMs ? `<div class="note good" style="margin-top:14px"><span>Review complete. Your decisions are in the evidence report.</span></div>` : `<div class="row end" style="margin-top:14px"><button class="btn good" data-action="finish" type="button">Finish review</button></div>`}
        ` : `
          <div class="card-head"><h2>Next interviews</h2></div>
          <p class="muted">Draft follow-up questions aimed at your gaps and the counter-evidence, plus a short email asking for a second call.</p>
          ${draftError ? `<div class="note bad" role="alert" style="margin-bottom:12px"><span><b>${h(draftError.message)}</b> Groq, Gemini and OpenRouter were all tried${draftError.reason ? ` (${h(draftError.reason)})` : ''}. Free models sometimes hit their limits for a few minutes.</span></div>` : ''}
          <button class="btn primary" data-action="draft" type="button">${draftError ? 'Try again' : 'Draft with the AI'}</button>`}
      </div>
    </div>
  </div>`;
}

/* ---------- Run log ---------- */

function renderLog() {
  const l = state.runLog;
  if (!l) return '<p class="muted">Run an analysis to see its log.</p>';
  const calls = [...l.calls, ...(state.drafts?.call ? [state.drafts.call] : [])];
  const tin = calls.reduce((a, c) => a + (c.in || 0), 0);
  const tout = calls.reduce((a, c) => a + (c.out || 0), 0);
  return `
    <p><b>Engine:</b> ${h(runInfo(l)?.label || l.engineLabel)}<br/><b>Run at:</b> ${h(new Date(l.at).toLocaleString())}<br/>
    <b>Agent time:</b> ${fmtMs(l.ms)} · <b>Grouping:</b> ${l.groupedBy === 'ai' ? 'model, checked by code' : l.groupedBy === 'rules' ? 'keyword rules (older run)' : 'one finding, nothing to group'}</p>
    ${calls.length ? `
    <h3>Model calls (${calls.length})</h3>
    <table><thead><tr><th>Step</th><th>Answered by</th><th class="num">Tokens in</th><th class="num">Out</th><th class="num">Time</th></tr></thead><tbody>
    ${calls.map((c) => `<tr><td>${h(c.step)}${c.interviewId ? ` ${h(c.interviewId)}` : ''}${c.ok ? '' : ' <span class="chip contradicts">failed</span>'}</td><td>${c.ok ? h(`${PROVIDER_LABEL[c.provider] || c.provider || ''} · ${shortModel(c.model)}`) : '-'}${c.skipped?.length ? `<br/><small class="faint">after ${h(c.skipped.map((x) => PROVIDER_LABEL[x.provider] || x.provider).join(', '))} failed</small>` : ''}</td><td class="num">${c.in || 0}</td><td class="num">${c.out || 0}</td><td class="num">${fmtMs(c.ms)}</td></tr>`).join('')}
    <tr><th>Total</th><th></th><th class="num">${tin.toLocaleString()}</th><th class="num">${tout.toLocaleString()}</th><th></th></tr>
    </tbody></table>` : '<p class="muted">No model calls: this older run used the keyword rules.</p>'}
    <h3 style="margin-top:16px">Quote check</h3>
    <p>${l.exact} exact, ${l.repaired} matched to the source sentence, ${state.dropped.length} dropped.</p>
    ${state.dropped.length ? `<table><thead><tr><th>Interview</th><th>Proposed quote</th><th>Why dropped</th></tr></thead><tbody>
      ${state.dropped.map((d) => `<tr><td>${h(d.interviewId)}</td><td>${h(d.quote)}</td><td>${h(d.reason)}</td></tr>`).join('')}</tbody></table>` : ''}
    ${l.notes.length ? `<h3 style="margin-top:16px">Notes</h3><ul>${l.notes.map((n) => `<li>${h(n)}</li>`).join('')}</ul>` : ''}
    <div class="row" style="margin-top:16px"><button class="btn sm" data-action="export-log" type="button">Export run log (JSON)</button></div>`;
}

/* ---------- Helpers ---------- */

function fmtMs(ms) {
  if (!ms) return '0 s';
  if (ms < 1000) return `${ms} ms`;
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}
function fmtMin(min) {
  const m = Math.round(min);
  return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} min`;
}

function openModal(title, html) {
  $('#modal-title').textContent = title;
  $('#modal-body').innerHTML = html;
  $('#modal').classList.add('open');
  $('#modal').setAttribute('aria-hidden', 'false');
}
function closeModal() {
  $('#modal').classList.remove('open');
  $('#modal').setAttribute('aria-hidden', 'true');
}

function showSource(interviewId, span) {
  const iv = state.interviews.find((i) => i.id === interviewId);
  if (!iv) return;
  const turns = parseTurns(iv.text);
  let out = '';
  let pos = 0;
  const piece = (a, b, cls) => {
    if (b <= a) return;
    let seg = iv.text.slice(a, b);
    if (span && span[1] > a && span[0] < b) {
      const s = Math.max(span[0], a) - a;
      const e = Math.min(span[1], b) - a;
      seg = `${h(seg.slice(0, s))}<mark id="hit">${h(seg.slice(s, e))}</mark>${h(seg.slice(e))}`;
    } else seg = h(seg);
    out += cls ? `<span class="${cls}">${seg}</span>` : seg;
  };
  for (const t of turns) {
    const lineStart = iv.text.lastIndexOf('\n', t.start - 1) + 1;
    piece(pos, lineStart, '');
    piece(lineStart, t.end, t.isInterviewer ? 'interviewer' : '');
    pos = t.end;
  }
  piece(pos, iv.text.length, '');
  openModal(`${iv.id} · ${iv.label}`, `<div class="transcript">${out}</div>`);
  setTimeout(() => $('#hit')?.scrollIntoView({ block: 'center' }), 40);
}

function download(name, text, type = 'text/markdown') {
  const blob = new Blob([text], { type });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = name;
  document.body.appendChild(a);
  a.click();
  setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 100);
}

async function copy(text, what) {
  try {
    await navigator.clipboard.writeText(text);
    toast(`${what} copied. Paste it wherever you send it from.`);
  } catch {
    openModal(`Copy ${what.toLowerCase()}`, `<textarea rows="12" readonly>${h(text)}</textarea>`);
  }
}

function setTheme(id, patch) {
  set({ themes: state.themes.map((t) => (t.id === id ? { ...t, ...patch } : t)) });
}

function goto(step) {
  const idx = STEPS.findIndex((s) => s.id === step);
  if (idx < 0 || idx > state.maxStep || running) return;
  const patch = { step };
  if (step === 'review' && !state.timing.reviewStartedAt) patch.timing = { ...state.timing, reviewStartedAt: Date.now() };
  set(patch);
  window.scrollTo({ top: 0 });
}

function advance(step) {
  const idx = STEPS.findIndex((s) => s.id === step);
  set({ maxStep: Math.max(state.maxStep, idx) }, { render: false });
  goto(step);
}

/* ---------- Render ---------- */

function render() {
  renderHeader();
  const views = { setup: renderSetup, run: renderRun, review: renderReview, challenge: renderChallenge, decide: renderDecide };
  main.innerHTML = (views[state.step] || renderSetup)();
  if (state.editing) setTimeout(() => $('#edit-title')?.focus(), 0);
  if (state.dismissing) setTimeout(() => $('#dismiss-reason')?.focus(), 0);
  if ($('#log-drawer').classList.contains('open')) $('#log-body').innerHTML = renderLog();
}

/* ---------- Events ---------- */

document.addEventListener('click', async (e) => {
  const gotoBtn = e.target.closest('[data-goto]');
  if (gotoBtn) {
    const step = gotoBtn.dataset.goto;
    if (step === 'review' && state.maxStep < 2) return advance('review');
    return goto(step);
  }
  const filter = e.target.closest('[data-filter]');
  if (filter) return set({ filter: filter.dataset.filter });
  if (e.target.closest('[data-close-modal]') || e.target.id === 'modal') return closeModal();
  if (e.target.closest('[data-close-drawer]')) {
    $('#log-drawer').classList.remove('open');
    return $('#log-drawer').setAttribute('aria-hidden', 'true');
  }
  const el = e.target.closest('[data-action]');
  if (!el || el.tagName === 'SELECT') return;
  const a = el.dataset.action;
  const id = el.dataset.id;

  switch (a) {
    case 'load-sample':
    {
      const hadWork = Boolean(state.hypothesis.trim() || state.interviews.length);
      const base = hadWork ? freshState() : { ...freshState(), id: state.id };
      switchTo({ ...base, name: 'Sample: invoice chasing', hypothesis: sample.hypothesis, segment: sample.segment, interviews: sample.interviews.map((i) => ({ ...i })) });
      toast(hadWork ? 'Loaded the sample as a new analysis. Your previous one is under Analyses.' : 'Loaded 8 sample interviews (fictional, written for this demo).', 4000);
    }
      break;
    case 'paste-iv': openPasteModal(); break;
    case 'paste-save': {
      const label = $('#paste-label').value;
      const parts = $('#paste-text').value.split(/^\s*---+\s*$/m).map((s) => s.trim()).filter(Boolean);
      closeModal();
      addInterviews(parts.map((text, i) => ({ label: parts.length > 1 ? (label ? `${label} (${i + 1})` : '') : label, text })));
      break;
    }
    case 'remove-iv': set({ interviews: state.interviews.filter((i) => i.id !== id) }); break;
    case 'clear-iv': if (confirm('Remove all interviews?')) set({ interviews: [] }); break;
    case 'view-iv': showSource(id, null); break;
    case 'run': await startRun(); break;
    case 'retry-run': await startRun({ retry: true }); break;
    case 'retry-ai': {
      const decided = state.themes.some((t) => t.status !== 'pending') || Object.keys(state.responses || {}).length;
      if (decided && !confirm('Run the AI again? Your decisions on these findings will be cleared.')) break;
      await startRun();
      break;
    }
    case 'accept-rest': set({ themes: state.themes.map((t) => (t.status === 'pending' ? { ...t, status: 'accepted' } : t)) }); toast('Accepted the rest. You can still reject any of them.'); break;
    case 'open-log': openLog(); break;
    case 'source': {
      const f = state.findings.find((x) => x.id === el.dataset.finding);
      if (f) showSource(f.interviewId, f.span);
      break;
    }
    case 'accept': setTheme(id, { status: state.themes.find((t) => t.id === id).status === 'accepted' ? 'pending' : 'accepted' }); break;
    case 'reject': setTheme(id, { status: state.themes.find((t) => t.id === id).status === 'rejected' ? 'pending' : 'rejected' }); break;
    case 'edit': set({ editing: id }); break;
    case 'cancel-edit': set({ editing: null }); break;
    case 'save-edit': {
      const title = $('#edit-title').value.trim();
      if (!title) return toast('A finding needs some words.');
      state.editing = null;
      setTheme(id, { title, note: $('#edit-note').value.trim(), status: 'accepted' });
      break;
    }
    case 'split': {
      const themeId = el.dataset.theme;
      const fid = el.dataset.finding;
      const f = state.findings.find((x) => x.id === fid);
      let themes = state.themes.map((t) => (t.id === themeId ? refreshTheme({ ...t, findingIds: t.findingIds.filter((x) => x !== fid) }, state.findings) : t));
      const newId = `T${Math.max(...state.themes.map((t) => Number(t.id.slice(1)) || 0)) + 1}`;
      themes = themes.concat([refreshTheme({ id: newId, type: f.type, title: f.summary, originalTitle: f.summary, findingIds: [fid], interviewIds: [], stance: f.stance, method: 'founder', status: 'pending' }, state.findings)]);
      set({ themes });
      toast('Moved that quote into its own finding at the end of the list.');
      break;
    }
    case 'to-challenge': advance('challenge'); break;
    case 'respond': {
      const resp = { ...state.responses };
      for (const x of (el.dataset.ids || id).split(',')) resp[x] = { kind: el.dataset.kind };
      set({ responses: resp, dismissing: null });
      break;
    }
    case 'respond-rest': {
      const resp = { ...state.responses };
      let n = 0;
      for (const g of contradictionGroups(state)) {
        if (resp[g.id]) continue;
        n += 1;
        for (const x of g.ids) resp[x] = { kind: 'noted' };
      }
      set({ responses: resp, dismissing: null });
      toast(`Marked the other ${n} as noted. You can still change any of them.`);
      break;
    }
    case 'dismiss': set({ dismissing: id }); break;
    case 'dismiss-cancel': set({ dismissing: null }); break;
    case 'dismiss-save': {
      const reason = $('#dismiss-reason').value.trim();
      if (reason.length < 4) return toast('Give a short reason so future-you knows why.');
      const resp = { ...state.responses };
      for (const x of (el.dataset.ids || id).split(',')) resp[x] = { kind: 'dismiss', reason };
      set({ responses: resp, dismissing: null });
      break;
    }
    case 'to-decide': advance('decide'); break;
    case 'draft':
    case 'regen': {
      el.disabled = true;
      el.textContent = 'Drafting…';
      try {
        const d = await generateDrafts(state, { ai });
        draftError = null;
        set({ drafts: { ...d, questions: d.questions.map((q) => ({ ...q, keep: true })) } });
      } catch (err) {
        draftError = { message: err.message || "The AI models couldn't write the follow-ups.", reason: err.failed?.[0]?.error || '' };
        if (a === 'regen' && state.drafts) {
          toast(`${draftError.message} Your current drafts are unchanged. Try again in a minute.`, 5000);
          draftError = null;
        }
        render();
      }
      break;
    }
    case 'copy-questions': copy(state.drafts.questions.filter((q) => q.keep !== false).map((q, i) => `${i + 1}. ${q.question}`).join('\n'), 'Questions'); break;
    case 'copy-email': copy(`Subject: ${state.drafts.email.subject}\n\n${state.drafts.email.body}`, 'Email'); break;
    case 'download': download('discovery-desk-evidence.md', reportMarkdown(state)); break;
    case 'finish': {
      const t = state.timing;
      set({ timing: { ...t, reviewMs: t.reviewStartedAt ? Date.now() - t.reviewStartedAt : 0, finishedAt: Date.now() } });
      toast('Done. Download the evidence report to keep a record.');
      break;
    }
    case 'lib-new':
      if (switchTo(freshState())) toast('New analysis started. Your others are under Analyses.');
      break;
    case 'lib-open': {
      const s = readAnalysis(id);
      if (!s) { toast('That analysis could not be read.'); break; }
      switchTo(s);
      break;
    }
    case 'lib-export': {
      const s = id === state.id ? state : readAnalysis(id);
      if (s) exportFile(s);
      break;
    }
    case 'lib-delete': {
      const it = readIndex().items.find((x) => x.id === id);
      if (!it || !confirm(`Delete "${it.name}"? This can't be undone unless you exported it.`)) break;
      if (id === state.id && running) { toast('Wait for the analysis to finish first.'); break; }
      localStorage.removeItem(A_KEY(id));
      const idx = readIndex();
      idx.items = idx.items.filter((x) => x.id !== id);
      localStorage.setItem(INDEX_KEY, JSON.stringify(idx));
      if (id === state.id) {
        const next = idx.items.sort((a, b) => b.updatedAt - a.updatedAt)[0];
        state = (next && readAnalysis(next.id)) || freshState();
        save();
        render();
      }
      toast('Deleted.');
      openLibrary();
      break;
    }
    case 'export-analysis': exportFile(state); break;
    case 'export-log': download('discovery-desk-run-log.json', JSON.stringify({ runLog: state.runLog, drafts: state.drafts?.call || null, dropped: state.dropped }, null, 2), 'application/json'); break;
    default: break;
  }
});

document.addEventListener('change', (e) => {
  const t = e.target;
  if (t.dataset.action === 'merge' && t.value) {
    const from = state.themes.find((x) => x.id === t.dataset.id);
    const into = state.themes.find((x) => x.id === t.value);
    const merged = refreshTheme({ ...into, findingIds: [...into.findingIds, ...from.findingIds] }, state.findings);
    set({ themes: state.themes.filter((x) => x.id !== from.id).map((x) => (x.id === into.id ? merged : x)) });
    toast('Merged. Check the combined finding still reads right.');
    return;
  }
  if (t.id === 'import-file') {
    const f = t.files?.[0];
    if (!f) return;
    if (f.size > 5 * 1024 * 1024) { toast('That file is too big to be a Discovery Desk analysis.'); return; }
    f.text().then((text) => {
      const clean = importAnalysis(text);
      const name = clean.name || `${displayName(clean)} (imported)`;
      if (switchTo({ ...freshState(), ...clean, name })) toast(`Imported "${name}".`, 3500);
    }).catch((err) => toast(err.message || 'That file could not be imported.', 5000));
    return;
  }
  if (t.id === 'files') {
    const files = [...t.files];
    Promise.all(files.map((f) => f.text().then((text) => ({ label: f.name.replace(/\.(txt|md)$/i, ''), text })))).then(addInterviews);
    return;
  }
  if (t.id === 'baseline') set({ baselineMin: Math.max(1, Math.min(240, Number(t.value) || 20)) });
  if (t.dataset.qkeep !== undefined) {
    const qs = state.drafts.questions.map((q, i) => (i === Number(t.dataset.qkeep) ? { ...q, keep: t.checked } : q));
    set({ drafts: { ...state.drafts, questions: qs } }, { render: false });
  }
});

document.addEventListener('input', (e) => {
  const t = e.target;
  if (t.id === 'analysis-name') { state.name = t.value; save(); return; }
  if (t.id === 'hypothesis' || t.id === 'segment') {
    state[t.id] = t.value;
    save();
    const btn = $('[data-action="run"]');
    if (btn) btn.disabled = !(state.hypothesis.trim().length >= 10 && state.interviews.length);
  }
  if (t.dataset.qtext !== undefined) {
    const qs = state.drafts.questions.map((q, i) => (i === Number(t.dataset.qtext) ? { ...q, question: t.value } : q));
    state.drafts = { ...state.drafts, questions: qs };
    save();
  }
  if (t.id === 'email-subject' || t.id === 'email-body') {
    state.drafts = { ...state.drafts, email: { ...state.drafts.email, [t.id === 'email-subject' ? 'subject' : 'body']: t.value } };
    save();
  }
});

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    closeModal();
    $('#log-drawer').classList.remove('open');
  }
  if (e.key === 'Enter' && e.target.id === 'edit-title') $('[data-action="save-edit"]')?.click();
  if (e.key === 'Enter' && e.target.id === 'dismiss-reason') $('[data-action="dismiss-save"]')?.click();
});

// Drag and drop files onto the interviews card.
document.addEventListener('dragover', (e) => {
  const z = e.target.closest?.('#dropzone');
  if (z) { e.preventDefault(); z.classList.add('drag'); }
});
document.addEventListener('dragleave', (e) => e.target.closest?.('#dropzone')?.classList.remove('drag'));
document.addEventListener('drop', (e) => {
  const z = e.target.closest?.('#dropzone');
  if (!z) return;
  e.preventDefault();
  z.classList.remove('drag');
  const files = [...e.dataTransfer.files].filter((f) => /\.(txt|md)$/i.test(f.name) || f.type.startsWith('text/'));
  Promise.all(files.map((f) => f.text().then((text) => ({ label: f.name.replace(/\.(txt|md)$/i, ''), text })))).then(addInterviews);
});

function openLog() {
  $('#log-body').innerHTML = renderLog();
  $('#log-drawer').classList.add('open');
  $('#log-drawer').setAttribute('aria-hidden', 'false');
}
$('#open-log').addEventListener('click', openLog);
$('#open-library').addEventListener('click', openLibrary);

render();
fetch('api/status').then((r) => r.json()).then((s) => { server = s; render(); }).catch(() => { server = { mode: 'none', ai: null, limits: LIMITS }; render(); });
// Keep the "your review so far" timer fresh on the decision screen.
setInterval(() => { if (state.step === 'decide' && !state.timing?.reviewMs && !document.activeElement?.matches('input,textarea')) render(); }, 15000);
