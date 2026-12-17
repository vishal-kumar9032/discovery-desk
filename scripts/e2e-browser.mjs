// End-to-end test in a real headless Chrome: the whole founder flow, twice.
//   1. Offline rules engine, no key.
//   2. "Free model" mode, with /api/ai answered by a stand-in model that also
//      invents one quote, to prove the quote check drops it.
// Plus saved analyses: reload, switch, export, import, delete.
//
// Needs puppeteer-core and a Chrome. Either set CHROME_PATH to your Chrome, or:
//   npm i --no-save puppeteer-core @sparticuz/chromium
// Run: node scripts/e2e-browser.mjs   (SCREENSHOTS=docs/screenshots to save images)
import { mkdtempSync, readdirSync, readFileSync, mkdirSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { createServer } from '../server.js';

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

async function newPage(fakeAi) {
  const page = await browser.newPage();
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/favicon/.test(m.text())) errors.push(`console: ${m.text()}`); });
  if (fakeAi) {
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/status') {
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ok: true, mode: 'ai', ai: { provider: 'groq', model: 'stand-in model', plan: 'test' } }) });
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
let shooting = true; // screenshots come from the offline pass, which shows the real engine label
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
  const engines = await page.$$eval('input[name="engine"]', (els) => els.map((e) => e.value));
  assert.deepEqual(engines.sort(), ['auto', 'offline'], 'only server models or offline rules, no own-key option');
  assert.doesNotMatch(await text(page), /own (free )?key/i);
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
  // ---------- 1. Offline ----------
  const p1 = await newPage(null);
  const r1 = await fullFlow(p1, 'Offline rules engine');
  assert.match(r1.logText, /No model calls/);
  assert.doesNotMatch(r1.runText, /\b1 (interviews|themes|findings)\b/);
  assert.match(r1.report, /Thanks again for talking with me/);
  assert.doesNotMatch(r1.report, /\?\./);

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

  // ---------- 2. Free-model mode with a stand-in model ----------
  const fake = (task, payload) => {
    const usage = { in: 700, out: 120 };
    if (task === 'extract') {
      const sentences = payload.interview.text.split('\n').filter((l) => !/^interviewer:/i.test(l)).map((l) => l.replace(/^[^:]{1,30}:\s*/, '')).filter((l) => l.split(' ').length > 6);
      const result = sentences.slice(0, 3).map((q, i) => ({ type: ['pain', 'workaround', 'wtp'][i], quote: q.split(/(?<=[.?!])\s/)[0], summary: q.slice(0, 80), stance: /\b(not|no|never|wouldn't|don't)\b/i.test(q) ? 'contradicts' : 'supports', strength: 2 }));
      if (payload.interview.id === 'I1') result.push({ type: 'pain', quote: 'I would pay anything to never chase a client again', summary: 'Invented by the model', stance: 'supports', strength: 3 });
      return { ok: true, result, usage, provider: 'groq', model: 'stand-in model' };
    }
    if (task === 'group') return { ok: true, result: payload.findings.map((f) => ({ title: f.summary.slice(0, 60), ids: [f.id] })), usage, provider: 'groq', model: 'stand-in model' };
    if (task === 'drafts') return { ok: true, result: { questions: [{ question: 'What did you do the last time a client paid late?', why: 'Story, not opinion' }, { question: 'What would make ₹499 a month worth it?', why: 'Tests price' }], email: { subject: 'Follow-up', body: 'Hi, could we talk for 15 minutes?' } }, usage, provider: 'groq', model: 'stand-in model' };
    return { ok: false, error: 'unknown' };
  };
  shooting = false;
  const p2 = await newPage(fake);
  const r2 = await fullFlow(p2, 'Free-model mode (stand-in model)');
  assert.match(r2.logText, /Invented by the model|I would pay anything/);
  assert.match(r2.logText, /Model calls \(10\)/);
  log('model run logged 10 calls and the invented quote was dropped');
  await p2.close();

  // ---------- 3. Every model call fails, then a retry works ----------
  let aiDown = true;
  const flaky = (task, payload) => (aiDown
    ? { __status: 502, ok: false, error: 'The model openai/old-model has been decommissioned' }
    : fake(task, payload));
  shooting = true;
  const p4 = await newPage(flaky);
  await p4.goto(base, { waitUntil: 'networkidle0' });
  await p4.evaluate(() => localStorage.clear());
  await p4.reload({ waitUntil: 'networkidle0' });
  await click(p4, '[data-action="load-sample"]');
  await p4.waitForFunction(() => document.querySelectorAll('[data-action="remove-iv"]').length === 8);
  await click(p4, '[data-action="run"]');
  await p4.waitForFunction(() => /Analysis finished/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  const failText = await text(p4);
  assert.match(failText, /AI failed, so these are keyword results/);
  assert.match(await p4.$eval('#engine-pill', (el) => el.innerText), /Keyword rules \(AI failed\)/);
  await shot(p4, '12-ai-failed');
  await p4.reload({ waitUntil: 'networkidle0' });
  assert.match(await p4.$eval('#engine-pill', (el) => el.innerText), /Keyword rules \(AI failed\)/);
  log('when every model call fails, the page says so plainly, also after a reload');
  aiDown = false;
  await click(p4, '[data-action="retry-ai"]');
  await p4.waitForFunction(() => /Analysis finished/.test(document.querySelector('#main').innerText) && !/AI failed/.test(document.querySelector('#main').innerText), { timeout: 30000 });
  assert.match(await p4.$eval('#engine-pill', (el) => el.innerText), /stand-in model/);
  log('"Try the AI again" re-ran the interviews with the model');
  await p4.close();
  // The browser logs each failed request; those 502s were the point of this test.
  for (let i = errors.length - 1; i >= 0; i -= 1) if (/status of 502/.test(errors[i])) errors.splice(i, 1);

  // ---------- 4. Phone width ----------
  shooting = true;
  const p3 = await newPage(null);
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
