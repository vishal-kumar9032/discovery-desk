// Runs the whole pipeline on the fictional sample with the offline rules engine
// and prints what a founder would review. No key, no network.
import { runPipeline } from '../public/engine/pipeline.js';
import { verdict, contradictions, blindSpots, offlineDrafts } from '../public/engine/analysis.js';
import { sample } from '../public/samples/invoices.js';

const t0 = Date.now();
const r = await runPipeline({ ...sample, mode: 'offline' });
const accepted = { ...sample, ...r, themes: r.themes.map((t) => ({ ...t, status: 'accepted' })), responses: {} };
const v = verdict(accepted);
console.log(`Hypothesis: ${sample.hypothesis}\n`);
console.log(`${sample.interviews.length} interviews -> ${r.findings.length} quoted findings in ${r.themes.length} themes (${Date.now() - t0} ms)`);
console.log(`Quotes: ${r.log.exact} exact, ${r.log.repaired} repaired, ${r.dropped.length} dropped\n`);
for (const t of r.themes.filter((t) => t.interviewIds.length > 1)) {
  console.log(`[${t.type}] ${t.title}  (${t.interviewIds.length}/${sample.interviews.length} interviews, ${t.stance})`);
}
console.log(`\nWhat argues against you: ${contradictions(accepted).length} findings`);
for (const b of blindSpots(accepted)) console.log(`Blind spot: ${b.text}`);
console.log(`\nVerdict if every theme were accepted: ${v.level.toUpperCase()} - ${v.headline}`);
console.log(`\nFollow-up questions (template):`);
for (const q of offlineDrafts(accepted).questions) console.log(` - ${q.question}`);
