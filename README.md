# Discovery Desk

**Live demo:** https://discovery-desk-ruby.vercel.app (no sign-up, no key needed)

**Turn a stack of customer interviews into a decision you can defend, in minutes, without letting an AI decide for you.**

Built for the AI Agents for Founders Challenge (HETIC 26).

Founders run customer discovery interviews, then spend hours re-reading notes, pulling quotes and tallying who said what. Most of us also read our notes looking for proof that we are right. Discovery Desk does the slow part and then makes you argue with the evidence:

1. Paste a hypothesis and 2 to 15 interview transcripts (or load the fictional sample).
2. The agent pulls out **pains, workarounds and willingness to pay**, each tied to an **exact quote**. Code checks every quote against the transcript and drops anything the model made up.
3. It groups findings into themes and counts **how many interviews** said each one, not how many quotes.
4. **Checkpoint 1:** you accept, edit, reject, merge or split every theme. Nothing moves on until every finding has a decision. Once you've read them, one button accepts the rest.
5. **What argues against you:** every piece of counter-evidence and every blind spot (no price mentioned, a lower price named, someone who already solved it, a small sample). You answer each one. Two quotes from the same person on the same point show as one card. Dismissing one needs a written reason, and it is kept in the report.
6. A **rule-based verdict** (supported, mixed, weak, not enough evidence) computed only from what you accepted, with the rules shown on screen and one plain line on why it landed there and what evidence would change it.
7. **Checkpoint 2:** follow-up questions and an outreach email are drafted. You edit, keep or drop each one and copy it out. **Nothing is ever sent.**
8. You download a report with every quote, your decisions, your reasons and the email draft, plus a run log of every model call.
9. If the model fails, the page says so in red, the label reads "Keyword rules (AI failed)", and **Try the AI again** re-runs it. The keyword rules also catch common Hinglish phrasing.
10. **Every analysis saves itself** in your browser. Keep several, switch between them, and export one as a file to share with a teammate, who can import it and carry on.

![How one run works](docs/architecture.png)

## Try it in one minute

No key and no install needed. Node 18 or newer is the only requirement.

```bash
git clone <this repo>
cd discovery-desk
npm start
```

Open http://localhost:3000, press **Load sample: 8 interviews**, then **Analyze interviews**. With no key it runs the **offline rules engine**, so every step works without any model.

To see it in the terminal only:

```bash
npm run demo:offline   # the whole pipeline on the sample, printed
npm test               # 23 unit and server tests
```

### End-to-end test in a real browser

`scripts/e2e-browser.mjs` drives headless Chrome through the whole founder flow twice: once offline, and once with a stand-in model that also invents a quote, to prove the quote check drops it. It also checks reload, saved analyses, export and import, a wrong import file, and a phone-width layout, and fails on any browser console error.

```bash
npm i --no-save puppeteer-core @sparticuz/chromium   # or set CHROME_PATH to your Chrome
npm run test:e2e
```

Screenshots from that run are in [`docs/screenshots`](docs/screenshots).

## Use a free model (optional)

The app is better with a model: it reads nuance the keyword rules miss and writes better drafts. All supported models are free.

| Option | How |
| --- | --- |
| Groq free tier (tried first) | Create a free key at console.groq.com, then `GROQ_API_KEY=... npm start`. Models: `GROQ_MODEL=openai/gpt-oss-120b` (default) and `GROQ_FALLBACK_MODEL=openai/gpt-oss-20b`. |
| Google AI Studio free tier | Create a free key at aistudio.google.com, then `GEMINI_API_KEY=...`. Models: `GEMINI_MODEL=gemini-3.5-flash-lite` (default) and `GEMINI_FALLBACK_MODEL=gemini-3.6-flash`. |
| OpenRouter free models | Create a free key at openrouter.ai, then `OPENROUTER_API_KEY=...`. Models: `OPENROUTER_MODEL=openrouter/free` (default, picks a free model) and `OPENROUTER_FALLBACK_MODEL`. |
| Ollama on your machine | `ollama pull llama3.1:8b`, then `OLLAMA_URL=http://localhost:11434 OLLAMA_MODEL=llama3.1:8b npm start` |

**Automatic switching.** Set more than one key and the server tries them in order: Groq, then Gemini, then OpenRouter. When one hits its free limit (a 429 or a quota error), times out or rejects the model, the next one answers the same request. A provider that ran out of its daily allowance is skipped until midnight UTC (at most 6 hours), and one that hit a per-minute limit is skipped for about a minute. Change the order with `AI_PROVIDER_ORDER=gemini,groq,openrouter`. The run log shows which provider and model answered each step. If every provider fails, that step falls back to the rules and the app says so.

**Checking keys.** Visit `/api/status?check=1` to run one small test call through the chain, or `/api/status?check=all` to test each provider separately and see whether its quotes match the text.

Model keys live only on the server, as environment variables. The app has no field for a visitor's own key.

You can also copy `.env.example` to `.env`. The server loads it on start. Never commit `.env`.

## Deploy your own copy (Vercel, free)

1. Import this repository in Vercel. No build step is needed: `vercel.json` serves `public/` and runs `api/*.js` as functions.
2. Add `GROQ_API_KEY`, `GEMINI_API_KEY` and/or `OPENROUTER_API_KEY` under Project Settings, Environment Variables. More keys mean more free requests a day.
3. Deploy. Without a key the deployed app still works in offline mode.

## How it is built

- **No framework, no build, no dependencies.** Plain ES modules in the browser, a tiny Node server, and two Vercel functions.
- **The pipeline runs in the browser** (`public/engine/`). Only the three language steps call the server: extract, group and draft.
- **Code checks the model.** `ground.js` matches every quote against the transcript (exact, or repaired to the real sentence when the model paraphrased slightly) and rejects quotes that are not there or that are the interviewer's own words. `cluster.js` checks the model's grouping: unknown or duplicate ids are dropped, mixed types are split, and anything left out is grouped by rules.
- **Code makes the decision, not the model.** Counting, the verdict, blind spots and price parsing are deterministic and tested.
- **Every model step has a fallback.** A failed or rate-limited call falls back to the rules engine for that step, and the run log says so.
- **The server keeps nothing.** It checks the task and input size, applies a rate limit (40 requests a minute per address), calls the model and returns JSON. No database, no logs of interview text.

| Path | What it does |
| --- | --- |
| `public/app.js` | The five screens and both checkpoints |
| `public/engine/pipeline.js` | Runs extract, ground, group; drafts |
| `public/engine/ground.js` | Quote checking |
| `public/engine/heuristic.js` | Offline extractor |
| `public/engine/cluster.js` | Theme grouping and model-output checks |
| `public/engine/analysis.js` | Prices, counter-evidence, blind spots, verdict, report |
| `public/library.js` | Saved analyses: export, import and checking imported files |
| `public/engine/prompts.js` | Prompts, limits and output validation |
| `lib/llm.js` | Groq, Gemini, OpenRouter and Ollama clients, with retry, model fallback and automatic switching between providers |
| `lib/handlers.js` | Request checks and rate limit |
| `api/` | Vercel functions |
| `server.js` | Local server |
| `test/` | 23 tests (`npm test`) |
| `scripts/e2e-browser.mjs` | Full flow in headless Chrome (`npm run test:e2e`) |

## Cost and frugality

One run makes **one model call per interview plus two** (group and draft). For the 8 sample interviews that is 10 calls and roughly 9,000 input and 4,000 output tokens. The exact numbers for every run are in the run log. It fits in the free tiers above, and the offline mode costs nothing at all.

## Responsible use

- Interviews are personal data. Get consent before you paste them, and remove names you do not need.
- With a hosted model, the text is sent to that provider to process. Use Ollama or offline mode if that is not acceptable.
- The verdict is a summary of what you accepted, not a forecast. Eight interviews is a lead, not a result, and the app says so.
- See `docs/devpost-submission.md` for the full Responsible AI, Human Judgment and AI Disclosure sections.

The sample interviews are fictional and written for this demo.

## License

MIT
