// Records the demo video: drives the app in headless Chrome, paced to the
// narration clips, and writes a silent screen recording plus the start time
// of each narration segment.
// The model answers are replayed from docs/live-responses.json: real answers the
// live site's models (Groq, through /api/ai) gave for the sample interviews, so
// the screens show real model output without spending free quota on every take.
//   DRY=1 node scripts/record-demo.mjs          -> fast run, prints what the screens say
//   CLIPS=dir OUT=dir node scripts/record-demo.mjs -> records OUT/frames.ffconcat and OUT/timeline.json
// If the fixture has no "drafts" answer yet, the run writes OUT/drafts-payload.json
// (send it to the live /api/ai with scripts/capture-live.mjs) and stops at the drafts.
import { readFileSync, writeFileSync, mkdirSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from '../server.js';

const DRY = !!process.env.DRY;
const CLIPS = process.env.CLIPS;
const OUT = process.env.OUT || '/tmp/dd-video';
mkdirSync(OUT, { recursive: true });

const puppeteer = (await import('puppeteer-core')).default;
const chromium = (await import('@sparticuz/chromium')).default;
const executablePath = await chromium.executablePath();

// Local server for the page; /api/status and /api/ai are answered from the recording.
for (const k of ['GROQ_API_KEY', 'GEMINI_API_KEY', 'OPENROUTER_API_KEY', 'OLLAMA_URL']) delete process.env[k];
const fixture = JSON.parse(readFileSync(process.env.AI_FIXTURE || new URL('../docs/live-responses.json', import.meta.url), 'utf8'));
const STATUS = { ok: true, mode: 'ai', ai: { provider: 'groq', model: 'openai/gpt-oss-120b', label: 'Groq', plan: 'free', chain: [
  { provider: 'groq', label: 'Groq', model: 'openai/gpt-oss-120b' },
  { provider: 'gemini', label: 'Gemini', model: 'gemini-3.5-flash-lite' },
  { provider: 'openrouter', label: 'OpenRouter', model: 'openrouter/free' },
] } };
const srv = createServer().listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}/`;

const W = 1600, H = 900;
const browser = await puppeteer.launch({ executablePath, args: [...chromium.args, `--window-size=${W},${H}`], headless: true, defaultViewport: { width: W, height: H, deviceScaleFactor: 1.2 } });
const page = await browser.newPage();
await page.setRequestInterception(true);
page.on('request', async (req) => {
  const url = new URL(req.url());
  if (url.pathname === '/api/status') return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(STATUS) });
  if (url.pathname !== '/api/ai') return req.continue();
  const { task, payload } = JSON.parse(req.postData());
  const key = task === 'extract' ? `extract:${payload.interview.id}` : task;
  const hit = fixture.answers[key];
  if (!hit) {
    if (task === 'drafts') writeFileSync(join(OUT, 'drafts-payload.json'), JSON.stringify(payload, null, 1));
    console.log(`no recorded answer for ${key}; payload saved`);
    return req.respond({ status: 502, contentType: 'application/json', body: JSON.stringify({ ok: false, error: `No recorded answer for ${key}` }) });
  }
  // Roughly the time the live models took.
  await new Promise((r) => setTimeout(r, DRY ? 0 : task === 'extract' ? 1400 : 2200));
  return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, ...hit }) });
});
await page.evaluateOnNewDocument(() => {
  const add = () => {
    if (document.getElementById('demo-cursor')) return;
    const c = document.createElement('div');
    c.id = 'demo-cursor';
    c.style.cssText = 'position:fixed;left:0;top:0;width:22px;height:22px;margin:-11px 0 0 -11px;border-radius:50%;background:rgba(37,99,235,.35);border:2px solid rgba(37,99,235,.9);z-index:2147483647;pointer-events:none;transform:translate(800px,450px);transition:width .12s,height .12s,margin .12s';
    document.documentElement.appendChild(c);
    addEventListener('mousemove', (e) => { c.style.transform = `translate(${e.clientX}px,${e.clientY}px)`; }, true);
    addEventListener('mousedown', () => { c.style.width = c.style.height = '14px'; c.style.margin = '-7px 0 0 -7px'; }, true);
    addEventListener('mouseup', () => { c.style.width = c.style.height = '22px'; c.style.margin = '-11px 0 0 -11px'; }, true);
  };
  if (document.readyState === 'loading') addEventListener('DOMContentLoaded', add); else add();
});

const sleep = (ms) => new Promise((r) => setTimeout(r, DRY ? Math.min(ms, 50) : ms));
let mx = W / 2, my = H / 2;
async function moveTo(sel) {
  await page.waitForSelector(sel, { visible: true });
  await page.$eval(sel, (e, smooth) => e.scrollIntoView({ block: 'center', behavior: smooth ? 'smooth' : 'auto' }), !DRY);
  await sleep(700);
  let b = null;
  for (let i = 0; i < 20 && !b; i++) { b = await (await page.$(sel))?.boundingBox(); if (!b) await new Promise((r) => setTimeout(r, 100)); }
  if (!b) throw new Error(`no box for ${sel}`);
  const x = b.x + Math.min(b.width / 2, 60), y = b.y + b.height / 2;
  await page.mouse.move(x, y, { steps: DRY ? 1 : 25 });
  mx = x; my = y;
}
async function press(sel, pause = 600) {
  await moveTo(sel);
  await sleep(250);
  await page.mouse.click(mx, my);
  await sleep(pause);
}
async function typeInto(sel, text) {
  await moveTo(sel);
  await page.$eval(sel, (el) => { el.value = ''; el.focus(); });
  await page.type(sel, text, { delay: DRY ? 0 : 45 });
}
async function scrollBy(px, ms = 1200) {
  await page.evaluate((px, smooth) => window.scrollBy({ top: px, behavior: smooth ? 'smooth' : 'auto' }), px, !DRY);
  await sleep(ms);
}
const mainText = () => page.$eval('#main', (el) => el.innerText);

// Narration clip lengths, in ms.
const clipMs = {};
if (CLIPS) for (const f of readdirSync(CLIPS).filter((f) => f.endsWith('.wav'))) {
  const s = execFileSync('ffprobe', ['-v', 'error', '-show_entries', 'format=duration', '-of', 'csv=p=0', join(CLIPS, f)]).toString();
  clipMs[f.replace('.wav', '')] = Math.round(parseFloat(s) * 1000);
}
let t0 = 0;
const timeline = [];
async function segment(name, fn) {
  const start = Date.now();
  timeline.push({ name, at: (start - t0) / 1000 });
  console.log('segment', name, ((start - t0) / 1000).toFixed(1));
  await fn();
  const need = (clipMs[name] || 0) + 500 - (Date.now() - start);
  if (!DRY && need > 0) await sleep(need);
  if (!DRY && need < 0) console.log(`  segment ${name} ran ${-need} ms past its narration`);
}

await page.goto(base, { waitUntil: 'networkidle0' });
await page.evaluate(() => localStorage.clear());
await page.reload({ waitUntil: 'networkidle0' });
await page.mouse.move(mx, my);

// Capture frames ourselves (JPEG + timestamp); ffmpeg turns them into H.264 afterwards.
const frames = [];
let cdp = null;
if (!DRY) {
  mkdirSync(join(OUT, 'frames'), { recursive: true });
  cdp = await page.createCDPSession();
  cdp.on('Page.screencastFrame', ({ data, metadata, sessionId }) => {
    const f = join(OUT, 'frames', `${String(frames.length).padStart(6, '0')}.jpg`);
    writeFileSync(f, Buffer.from(data, 'base64'));
    frames.push({ f, t: metadata.timestamp });
    cdp.send('Page.screencastFrameAck', { sessionId }).catch(() => {});
  });
  await cdp.send('Page.startScreencast', { format: 'jpeg', quality: 88, maxWidth: 1920, maxHeight: 1080, everyNthFrame: 1 });
}
const recStart = Date.now() / 1000;
t0 = Date.now();
const info = {};

await segment('01-problem', async () => {
  await sleep(1500);
  await scrollBy(250, 2500);
  await scrollBy(-250, 1500);
});

await segment('02-setup', async () => {
  await press('[data-action="load-sample"]', 1500);
  await page.waitForFunction(() => document.querySelectorAll('[data-action="remove-iv"]').length === 8);
  await moveTo('textarea');
  await sleep(4000);
  await scrollBy(450, 3000);
  await moveTo('.engine-box');
  await sleep(2000);
});

await segment('03-run', async () => {
  await press('[data-action="run"]', 300);
  await page.waitForFunction(() => /Analysis finished/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  await page.evaluate(() => window.scrollTo({ top: 0 }));
  await sleep(3000);
  info.run = await mainText();
  await scrollBy(400, 3000);
});

await segment('04-review', async () => {
  await press('#main [data-goto="review"]', 1500);
  await moveTo('[data-action="to-challenge"]');
  await sleep(1000);
  await press('[data-action="source"]', 2800);
  await page.keyboard.press('Escape');
  await sleep(600);
  const firstId = await page.$eval('[data-action="edit"]', (b) => b.dataset.id);
  info.review = await mainText();
  if (DRY) console.log('--- review\n' + info.review.slice(0, 3000));
  await press(`[data-action="edit"][data-id="${firstId}"]`, 500);
  await typeInto('#edit-title', 'Loses 2 to 4 hours a week chasing payments');
  await press(`[data-action="save-edit"][data-id="${firstId}"]`, 900);
  const ids = await page.$$eval('[data-action="accept"]', (bs) => bs.map((b) => b.dataset.id));
  info.rejected = await page.$eval(`article.theme [data-action="reject"][data-id="${ids[1]}"]`, (b) => b.closest('article').innerText.split('\n').slice(0, 3).join(' | '));
  await press(`[data-action="reject"][data-id="${ids[1]}"]`, 900);
  await press('[data-action="accept-rest"]', 800);
  await moveTo('[data-action="to-challenge"]');
  await sleep(800);
});

await segment('05-challenge', async () => {
  await press('[data-action="to-challenge"]', 1500);
  await page.waitForFunction(() => /argues against/i.test(document.querySelector('#main').innerText));
  info.challenge = await mainText();
  const items = await page.$$eval('[data-action="respond"][data-kind="noted"]', (bs) => bs.map((b) => ({ id: b.dataset.id, text: b.closest('article, .contra, li, div.card') ? b.closest('article, .contra, li, div.card').innerText : '' })));
  if (DRY) console.log('--- challenge items\n' + items.map((i) => i.id + ': ' + i.text.replace(/\n/g, ' | ').slice(0, 300)).join('\n'));
  const dismissId = (items.find((i) => /retainer/i.test(i.text)) || items[0]).id;
  const changeId = (items.find((i) => i.id !== dismissId && /\$15|hundred rupees/i.test(i.text)) || items.find((i) => i.id !== dismissId)).id;
  await moveTo(`[data-action="dismiss"][data-id="${dismissId}"]`);
  await sleep(2500);
  await press(`[data-action="dismiss"][data-id="${dismissId}"]`, 500);
  await typeInto('#dismiss-reason', 'Retainer clients are outside our segment');
  await press(`[data-action="dismiss-save"][data-id="${dismissId}"]`, 900);
  await press(`[data-action="respond"][data-kind="changes"][data-id="${changeId}"]`, 900);
  if (await page.$('[data-action="respond-rest"]')) await press('[data-action="respond-rest"]', 1000);
  if (await page.$eval('[data-action="to-decide"]', (b) => b.disabled)) throw new Error('challenge not finished');
  await moveTo('[data-action="to-decide"]');
  await sleep(600);
});

await segment('06-decide', async () => {
  await press('[data-action="to-decide"]', 1200);
  await page.waitForSelector('.verdict');
  info.verdict = await page.$eval('.verdict', (el) => el.innerText);
  if (DRY) console.log('--- rejected: ' + info.rejected + '\n--- verdict\n' + info.verdict);
  await moveTo('.verdict .why');
  await sleep(4500);
  await press('[data-action="draft"]', 600);
  await page.waitForSelector('#email-body', { timeout: 20000 });
  await sleep(1200);
  await typeInto('#email-subject', 'Quick follow-up on invoices');
  const keep = await page.$('[data-qkeep="0"]');
  if (keep) await press('[data-qkeep="0"]', 800);
  await press('[data-action="finish"]', 1200);
  await page.waitForFunction(() => /Review complete/.test(document.querySelector('#main').innerText));
});

await segment('07-close', async () => {
  await press('#open-log', 1200);
  await page.waitForSelector('#log-drawer.open');
  info.log = await page.$eval('#log-body', (el) => el.innerText);
  await sleep(4000);
  await page.keyboard.press('Escape');
  await sleep(500);
  await page.evaluate(() => window.scrollTo({ top: 0, behavior: 'smooth' }));
  await sleep(1500);
  await moveTo('[data-action="download"]');
  await sleep(1500);
  await page.mouse.click(mx, my);
  await sleep(2000);
});

if (cdp) {
  await cdp.send('Page.stopScreencast');
  const end = Date.now() / 1000;
  // ffconcat list: each frame lasts until the next one; times are relative to t0.
  const offset = t0 / 1000;
  const lines = ['ffconcat version 1.0'];
  const kept = frames.filter((fr) => fr.t >= offset - 0.5);
  for (let i = 0; i < kept.length; i++) {
    const startT = Math.max(kept[i].t, offset);
    const next = i + 1 < kept.length ? kept[i + 1].t : end;
    lines.push(`file '${kept[i].f}'`, `duration ${Math.max(next - startT, 0.001).toFixed(4)}`);
  }
  lines.push(`file '${kept[kept.length - 1].f}'`);
  writeFileSync(join(OUT, 'frames.ffconcat'), lines.join('\n') + '\n');
  console.log('frames', kept.length, 'first frame at', (kept[0].t - offset).toFixed(2));
}
const total = (Date.now() - t0) / 1000;
writeFileSync(join(OUT, 'timeline.json'), JSON.stringify({ total, timeline }, null, 2));
writeFileSync(join(OUT, 'info.json'), JSON.stringify(info, null, 2));
console.log(JSON.stringify({ total, timeline }, null, 2));
if (DRY) {
  console.log('--- run\n' + info.run.slice(0, 1500));
  console.log('--- rejected: ' + info.rejected);
  console.log('--- challenge\n' + info.challenge.slice(0, 2500));
  console.log('--- verdict\n' + info.verdict);
  console.log('--- log\n' + info.log.slice(0, 800));
}
await browser.close();
srv.close();
