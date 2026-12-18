// End-to-end test in a real headless Chrome: the whole founder flow, with
// /api/ai answered by a stand-in model that also invents one quote, to prove the
// quote check drops it. With AI_FIXTURE=path/to/live-responses.json the answers
// are replayed from real responses the live models gave instead (used for the
// screenshots). Also: saved analyses (reload, switch, export, import, delete),
// a server with no AI set up, failed calls with Try again, and phone width.
//
// Needs puppeteer-core and a Chrome. Either set CHROME_PATH to your Chrome, or:
//   npm i --no-save puppeteer-core @sparticuz/chromium
// Run: node scripts/e2e-browser.mjs   (SCREENSHOTS=docs/screenshots to save images)
import { mkdtempSync, readdirSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from '../server.js';
import { standInAi } from '../test/stand-in-ai.mjs';

const puppeteer = (await import('puppeteer-core')).default;
let executablePath = process.env.CHROME_PATH;
let args = [];
if (!executablePath) {
  const chromium = (await import('@sparticuz/chromium')).default;
  executablePath = await chromium.executablePath();
  args = chromium.args;
}
const shots = process.env.SCREENSHOTS;
if (shots) mkdirSync(shots, { recursive: true });

const srv = createServer().listen(0, '127.0.0.1');
await new Promise((r) => srv.once('listening', r));
const base = `http://127.0.0.1:${srv.address().port}/`;
const browser = await puppeteer.launch({ executablePath, args: [...args, '--window-size=1366,900'], headless: true, defaultViewport: { width: 1366, height: 900 } });
const errors = [];
const log = (...m) => console.log('  ✓', ...m);

const AI_STATUS = { ok: true, mode: 'ai', ai: { provider: 'groq', model: 'openai/gpt-oss-120b', label: 'Groq', plan: 'free', chain: [
  { provider: 'groq', label: 'Groq', model: 'openai/gpt-oss-120b' },
  { provider: 'gemini', label: 'Gemini', model: 'gemini-3.5-flash-lite' },
  { provider: 'openrouter', label: 'OpenRouter', model: 'openrouter/free' },
] } };

// Real answers the live models gave for the sample, if a fixture is given.
let fixture = null;
if (process.env.AI_FIXTURE) fixture = JSON.parse(readFileSync(process.env.AI_FIXTURE, 'utf8'));
function replay(task, payload) {
  if (!fixture) return null;
  const key = task === 'extract' ? `extract:${payload.interview.id}` : task;
  const hit = fixture.answers[key];
  if (!hit) return null;
  if (task === 'group') {
    const ids = new Set(payload.findings.map((f) => f.id));
    if (!hit.result.every((g) => g.ids.every((id) => ids.has(id)))) return null; // findings differ from the recording
  }
  return { ok: true, ...hit };
}
const answer = (task, payload, opts) => replay(task, payload) || standInAi(task, payload, opts);

async function newPage(fakeAi, statusBody = AI_STATUS) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(`console: ${m.text()}`); });
  if (fakeAi) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/status') {
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(statusBody) });
      }
      if (url.pathname === '/api/ai') {
        const { task, payload } = JSON.parse(req.postData());
        const { __status = 200, ...out } = fakeAi(task, payload);
        return req.respond({ status: __status, contentType: 'application/json', body: JSON.stringify(out) });
      }
      return req.continue();
    });
  }
  const client = await page.createCDPSession();
  const dl = mkdtempSync(join(tmpdir(), 'dd-dl-'));
  await client.send('Browser.setDownloadBehavior', { behavior: 'allow', downloadPath: dl });
  page.downloads = dl;
  return page;
}

const click = (page, sel) => page.$eval(sel, (el) => el.click());
const text = (page) => page.$eval('#main', (el) => el.innerText);
let shooting = true;
async function shot(page, name) { if (shots && shooting) await page.evaluate(() => document.querySelector('#toast')?.classList.remove('show')).then(() => new Promise((r) => setTimeout(r, 250))).then(() => page.screenshot({ path: join(shots, `${name}.png`), fullPage: false })); }
async function waitFile(dir, re, ms = 5000) {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    const f = readdirSync(dir).find((n) => re.test(n) && !n.endsWith('.crdownload'));
    if (f) return join(dir, f);
    await new Promise((r) => setTimeout(r, 100));
  }
  throw new Error(`No download matching ${re}`);
}

async function fullFlow(page, label) {
  console.log(`\n${label}`);
  await page.goto(base, { waitUntil: 'networkidle0' });
  await page.evaluate(() => localStorage.clear());
  await page.reload({ waitUntil: 'networkidle0' });
  assert.match(await text(page), /Check a startup idea against your customer interviews/);
  await shot(page, '1-setup-empty');

  await click(page, '[data-action="load-sample"]');
  await page.waitForFunction(() => document.querySelectorAll('[data-action="remove-iv"]').length === 8);
  log('sample loaded: 8 interviews');
  assert.equal(await page.$('input[name="engine"]'), null, 'no engine choice: every run uses the AI models');
  assert.doesNotMatch(await text(page), /own (free )?key|offline|keyword rules/i);
  assert.match(await text(page), /Groq.*then.*Gemini.*then.*OpenRouter/s);
  await shot(page, '2-setup-sample');

  await click(page, '[data-action="run"]');
  await page.waitForFunction(() => /Analysis finished/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  const runText = await text(page);
  log('agent run finished');
  await shot(page, '3-run-done');

  await click(page, '#main [data-goto="review"]');
  await page.waitForSelector('[data-action="accept"]');
  const continueDisabled = () => page.$eval('[data-action="to-challenge"]', (b) => b.disabled);
  assert.equal(await continueDisabled(), true, 'cannot continue before deciding');
  log('checkpoint 1 blocks Continue until every finding is decided');

  // Open a quote in its transcript.
  await click(page, '[data-action="source"]');
  await page.waitForSelector('#modal.open mark#hit');
  log('quote opens highlighted in its transcript');
  await shot(page, '4-quote-source');
  await page.keyboard.press('Escape');

  // Edit the first theme, reject the second, merge where possible, accept the rest.
  const firstId = await page.$eval('[data-action="edit"]', (b) => b.dataset.id);
  await click(page, `[data-action="edit"][data-id="${firstId}"]`);
  await page.waitForSelector('#edit-title');
  await page.$eval('#edit-title', (el) => { el.value = ''; });
  await page.type('#edit-title', 'Chasing clients for money feels awkward');
  await click(page, `[data-action="save-edit"][data-id="${firstId}"]`);
  const ids = await page.$$eval('[data-action="accept"]', (bs) => bs.map((b) => b.dataset.id));
  await click(page, `[data-action="reject"][data-id="${ids[1]}"]`);
  const mergeSel = await page.$('select[data-action="merge"]');
  if (mergeSel) {
    const opt = await page.$eval('select[data-action="merge"]', (s) => [...s.options].find((o) => o.value)?.value);
    const from = await page.$eval('select[data-action="merge"]', (s) => s.dataset.id);
    if (from !== ids[1] && from !== firstId) { await page.select('select[data-action="merge"]', opt); log(`merged ${from} into ${opt}`); }
  }
  if (await page.$('[data-action="accept-rest"]')) await click(page, '[data-action="accept-rest"]');
  for (;;) {
    const pending = await page.$$eval('article.theme.pending [data-action="accept"]', (bs) => bs.map((b) => b.dataset.id));
    if (!pending.length) break;
    await click(page, `[data-action="accept"][data-id="${pending[0]}"]`);
  }
  assert.equal(await continueDisabled(), false);
  assert.match(await text(page), /Chasing clients for money feels awkward/);
  log('edited, rejected, then accepted the rest with one button');
  await shot(page, '5-review');

  await click(page, '[data-action="to-challenge"]');
  await page.waitForFunction(() => /argues against/i.test(document.querySelector('#main').innerText));
  const contraIds = await page.$$eval('[data-action="respond"][data-kind="noted"]', (bs) => bs.map((b) => b.dataset.id));
  assert.ok(contraIds.length > 0, 'the sample has counter-evidence');
  assert.equal(await page.$eval('[data-action="to-decide"]', (b) => b.disabled), true);
  // Dismiss the first with a reason, mark the second as changing the plan, note the rest.
  await click(page, `[data-action="dismiss"][data-id="${contraIds[0]}"]`);
  await page.waitForSelector('#dismiss-reason');
  await page.type('#dismiss-reason', 'Retainer clients are outside our segment');
  await click(page, `[data-action="dismiss-save"][data-id="${contraIds[0]}"]`);
  if (contraIds[1]) await click(page, `[data-action="respond"][data-kind="changes"][data-id="${contraIds[1]}"]`);
  if (contraIds.length > 3) {
    await click(page, '[data-action="respond-rest"]');
    log(`marked the other ${contraIds.length - 2} as noted with one button`);
  } else {
    for (const id of contraIds.slice(2)) await click(page, `[data-action="respond"][data-kind="noted"][data-id="${id}"]`);
  }
  assert.equal(await page.$eval('[data-action="to-decide"]', (b) => b.disabled), false);
  log(`answered ${contraIds.length} counter-evidence items, one dismissed with a reason`);
  await shot(page, '6-challenge');

  await click(page, '[data-action="to-decide"]');
  await page.waitForSelector('.verdict');
  const verdictText = await page.$eval('.verdict', (el) => el.innerText);
  log(`verdict: ${verdictText.split('\n').filter(Boolean)[1]}`);
  const why = await page.$eval('.verdict .why', (el) => el.innerText);
  assert.match(why, /of 8|needs at least 3|accepted/);
  assert.match(why, /would be supported|would drop|Add|Accept/);
  log(`verdict explained: ${why}`);
  await click(page, '[data-action="draft"]');
  await page.waitForSelector('#email-body', { timeout: 20000 });
  await page.$eval('#email-subject', (el) => { el.value = ''; });
  await page.type('#email-subject', 'Quick follow-up on invoices');
  const firstKeep = await page.$('[data-qkeep="0"]');
  if (firstKeep) await firstKeep.click();
  await click(page, '[data-action="finish"]');
  await page.waitForFunction(() => /Review complete/.test(document.querySelector('#main').innerText));
  log('checkpoint 2: drafts edited, one question dropped, finished');
  await shot(page, '7-decide');

  await click(page, '[data-action="download"]');
  const report = readFileSync(await waitFile(page.downloads, /evidence\.md$/), 'utf8');
  assert.match(report, /Retainer clients are outside our segment/);
  assert.match(report, /Chasing clients for money feels awkward/);
  assert.match(report, /Quick follow-up on invoices/);
  log('evidence report downloaded with the dismissal reason, the edit and the email');

  await click(page, '#open-log');
  await page.waitForSelector('#log-drawer.open');
  const logText = await page.$eval('#log-body', (el) => el.innerText);
  await shot(page, '8-run-log');
  await page.keyboard.press('Escape');
  return { runText, logText, report };
}

try {
  // ---------- 1. The whole flow with the AI ----------
  const p1 = await newPage((t, p) => answer(t, p, { invent: !fixture }));
  const r1 = await fullFlow(p1, fixture ? 'Full flow, replaying real model answers' : 'Full flow, stand-in model');
  assert.match(r1.logText, /Model calls \(10\)/);
  assert.doesNotMatch(r1.logText, /keyword|rules/i);
  if (!fixture) assert.match(r1.logText, /Invented by the model|I would pay anything/);
  assert.doesNotMatch(r1.runText, /\b1 (interviews|themes|findings)\b/);
  assert.doesNotMatch(r1.report, /\?\./);
  log(`model run logged 10 calls${fixture ? '' : ' and the invented quote was dropped'}`);
  shooting = false;

  // The header fits at common laptop and tablet widths, with no sideways scroll.
  for (const width of [1051, 1280, 1366, 1440, 1024, 768, 390]) {
    await p1.setViewport({ width, height: 860 });
    await new Promise((r) => setTimeout(r, 150));
    const m = await p1.evaluate(() => {
      const steps = [...document.querySelectorAll('#stepper .step')].map((b) => b.getBoundingClientRect());
      const pill = document.querySelector('#engine-pill').getBoundingClientRect();
      return {
        overflow: document.documentElement.scrollWidth - window.innerWidth,
        stepsOut: steps.filter((r) => r.right > window.innerWidth + 1 || r.left < -1).length,
        pillOut: pill.width && pill.right > window.innerWidth + 1,
      };
    });
    assert.ok(m.overflow <= 1, `no sideways scroll at ${width}px (got ${m.overflow}px)`);
    if (width > 900) assert.equal(m.stepsOut, 0, `every step visible at ${width}px`);
    assert.ok(!m.pillOut, `engine label fits at ${width}px`);
    if (width === 1051) await shot(p1, '11-header-1051');
  }
  await p1.setViewport({ width: 1366, height: 900 });
  log('header fits at 1051, 1280, 1366, 1440, 1024, 768 and 390px');

  // Saved analyses survive a reload and can be switched, exported, imported, deleted.
  await p1.reload({ waitUntil: 'networkidle0' });
  assert.match(await text(p1), /Review complete/);
  log('reload keeps the finished analysis');
  await click(p1, '#open-library');
  await p1.waitForSelector('.lib-item.current');
  await shot(p1, '9-analyses');
  await click(p1, '[data-action="lib-new"]');
  await p1.waitForSelector('#hypothesis');
  await p1.type('#analysis-name', 'Second idea');
  await p1.type('#hypothesis', 'Small cafes would pay to predict daily milk orders');
  await click(p1, '#open-library');
  await p1.waitForFunction(() => document.querySelectorAll('.lib-item').length === 2);
  const sampleId = await p1.$eval('[data-action="lib-open"]', (b) => b.dataset.id);
  await click(p1, `[data-action="lib-export"][data-id="${sampleId}"]`);
  const exported = await waitFile(p1.downloads, /\.discovery-desk\.json$/);
  await click(p1, `[data-action="lib-open"][data-id="${sampleId}"]`);
  await p1.waitForFunction(() => /Review complete/.test(document.querySelector('#main').innerText));
  log('two analyses saved; switched back to the sample');
  await click(p1, '#open-library');
  await p1.waitForSelector('#import-file');
  const input = await p1.$('#import-file');
  await input.uploadFile(exported);
  await p1.waitForFunction(() => /Review complete/.test(document.querySelector('#main').innerText));
  await click(p1, '#open-library');
  await p1.waitForFunction(() => document.querySelectorAll('.lib-item').length === 3);
  log('exported analysis imported as a third copy');
  p1.on('dialog', (d) => d.accept());
  const toDelete = await p1.$eval('.lib-item:not(.current) [data-action="lib-delete"]', (b) => b.dataset.id);
  await click(p1, `[data-action="lib-delete"][data-id="${toDelete}"]`);
  await p1.waitForFunction(() => document.querySelectorAll('.lib-item').length === 2);
  log('deleted one analysis');
  // A broken import file gives a clear message, not a crash.
  const bad = join(p1.downloads, 'bad.json');
  (await import('node:fs')).writeFileSync(bad, '{"format":"something-else"}');
  await (await p1.$('#import-file')).uploadFile(bad);
  await p1.waitForFunction(() => /not a Discovery Desk analysis/.test(document.querySelector('#toast').textContent));
  log('a wrong file is refused with a clear message');
  await p1.close();

  // ---------- 2. No AI set up on the server ----------
  const p2 = await newPage(() => ({ __status: 503, ok: false, error: 'No AI model is set up on this server.' }), { ok: true, mode: 'none', ai: null });
  await p2.goto(base, { waitUntil: 'networkidle0' });
  await p2.evaluate(() => localStorage.clear());
  await p2.reload({ waitUntil: 'networkidle0' });
  await click(p2, '[data-action="load-sample"]');
  await p2.waitForFunction(() => document.querySelectorAll('[data-action="remove-iv"]').length === 8);
  assert.match(await text(p2), /AI models aren't set up on this server/);
  assert.equal(await p2.$eval('[data-action="run"]', (b) => b.disabled), true, 'Run is off when no model is set up');
  assert.match(await p2.$eval('#engine-pill', (el) => el.innerText), /not set up/);
  log('with no AI set up, the page says so and Run is off');
  await p2.close();

  // ---------- 3. Failed calls: a clear error, and Try again repeats only what failed ----------
  let mode = 'all-down';
  const calls = [];
  const flaky = (task, payload) => {
    calls.push(task === 'extract' ? payload.interview.id : task);
    if (mode === 'all-down') return { __status: 502, ok: false, error: 'All free models failed: groq rate limit, gemini quota, openrouter timeout' };
    if (mode === 'I3-down' && task === 'extract' && payload.interview.id === 'I3') return { __status: 502, ok: false, error: 'All free models failed: groq rate limit, gemini quota, openrouter timeout' };
    if (mode === 'drafts-down' && task === 'drafts') return { __status: 502, ok: false, error: 'All free models failed: groq rate limit, gemini quota, openrouter timeout' };
    return answer(task, payload);
  };
  shooting = !!fixture;
  const p4 = await newPage(flaky);
  await p4.goto(base, { waitUntil: 'networkidle0' });
  await p4.evaluate(() => localStorage.clear());
  await p4.reload({ waitUntil: 'networkidle0' });
  await click(p4, '[data-action="load-sample"]');
  await p4.waitForFunction(() => document.querySelectorAll('[data-action="remove-iv"]').length === 8);
  await click(p4, '[data-action="run"]');
  await p4.waitForFunction(() => /The run stopped/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  let failText = await text(p4);
  assert.match(failText, /couldn't read any interview/);
  assert.match(failText, /Groq, Gemini and OpenRouter were all tried/);
  assert.doesNotMatch(failText, /keyword|rules engine/i);
  assert.ok(!calls.includes('group'), 'nothing is grouped after a failed read');
  await shot(p4, '12-ai-failed');
  log('when every model fails, the run stops with a clear error and Try again');

  mode = 'I3-down';
  calls.length = 0;
  await click(p4, '[data-action="retry-run"]');
  await p4.waitForFunction(() => /The run stopped/.test(document.querySelector('#main').innerText) && /Failed: I3/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  failText = await text(p4);
  assert.match(failText, /couldn't read 1 interview/);
  assert.match(failText, /7 interviews that worked are kept/);
  mode = 'ok';
  calls.length = 0;
  await click(p4, '[data-action="retry-run"]');
  await p4.waitForFunction(() => /Analysis finished/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  assert.deepEqual(calls, ['I3', 'group'], 'Try again only repeats the interview that failed');
  log('Try again read only the failed interview, then finished');

  // Drafts: a failed call shows an error and a retry, never template text.
  await click(p4, '#main [data-goto="review"]');
  await p4.waitForSelector('[data-action="accept-rest"]');
  await click(p4, '[data-action="accept-rest"]');
  await click(p4, '[data-action="to-challenge"]');
  await p4.waitForSelector('[data-action="to-decide"]');
  if (await p4.$('[data-action="respond-rest"]')) await click(p4, '[data-action="respond-rest"]');
  for (;;) {
    const open = await p4.$$eval('[data-action="respond"][data-kind="noted"]:not(.on)', (bs) => bs.map((b) => b.dataset.id));
    if (!(await p4.$eval('[data-action="to-decide"]', (b) => b.disabled)) || !open.length) break;
    await click(p4, `[data-action="respond"][data-kind="noted"][data-id="${open[0]}"]`);
  }
  await click(p4, '[data-action="to-decide"]');
  await p4.waitForSelector('[data-action="draft"]');
  mode = 'drafts-down';
  await click(p4, '[data-action="draft"]');
  await p4.waitForFunction(() => /couldn't write the follow-ups/.test(document.querySelector('#main').innerText), { timeout: 20000 });
  assert.equal(await p4.$('#email-body'), null, 'no template email when the model fails');
  mode = 'ok';
  await click(p4, '[data-action="draft"]');
  await p4.waitForSelector('#email-body', { timeout: 20000 });
  log('a failed draft call shows an error; Try again drafted with the model');
  await p4.close();
  // The browser logs each failed request; those 502s were the point of this test.
  for (let i = errors.length - 1; i >= 0; i -= 1) if (/status of 50[23]/.test(errors[i])) errors.splice(i, 1);

  // ---------- 4. Phone width ----------
  shooting = true;
  const p3 = await newPage(answer);
  await p3.setViewport({ width: 390, height: 844, isMobile: true });
  await p3.goto(base, { waitUntil: 'networkidle0' });
  const overflow = await p3.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  assert.ok(overflow <= 1, `no sideways scroll on a phone (got ${overflow}px)`);
  await shot(p3, '10-phone');
  log('phone width: no sideways scrolling');
  await p3.close();

  assert.deepEqual(errors, [], 'no errors in the browser console');
  console.log('\nAll browser checks passed.');
} catch (err) {
  console.error('\nFAILED:', err.message);
  if (errors.length) console.error(errors.join('\n'));
  process.exitCode = 1;
} finally {
  await browser.close();
  srv.close();
}
