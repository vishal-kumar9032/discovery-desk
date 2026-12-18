# Devpost submission: Discovery Desk

Copy each section into the matching Devpost field. Lines in [square brackets] are for the team to fill in before submitting. Do not submit them as they are.

---

## Tagline (under 200 characters)

Paste your customer interviews and get pains, workarounds and willingness to pay, each with an exact quote, then argue with the evidence before you decide.

## Inspiration

Every founder course says "talk to customers". Nobody warns you about what comes after: a folder of transcripts, hours of re-reading, and a strong temptation to remember only the quotes that agree with you. We wanted an agent that does the slow synthesis work, shows exactly where every claim came from, and then makes the founder face the evidence against their idea before they commit time or money to it.

## What it does

Discovery Desk takes a hypothesis and 2 to 15 interview transcripts and:

1. Extracts **pains, workarounds and willingness to pay**, each tied to an exact quote from the transcript.
2. **Checks every quote in code.** A quote that is not in the transcript, or that is the interviewer's own words, is dropped and listed in the run log.
3. Groups findings into themes and counts **how many interviews** support each one.
4. **Checkpoint 1:** the founder accepts, edits, rejects, merges or splits every theme. The agent cannot continue until each one has a decision.
5. **What argues against you:** every contradicting quote and every blind spot (nobody mentioned price, someone named a lower price, someone already solved it, the sample is small). The founder answers each one; dismissing one needs a written reason.
6. Gives a **rule-based verdict** (supported, mixed, weak, not enough evidence) from accepted evidence only, and shows the rules.
7. **Checkpoint 2:** drafts follow-up questions and an outreach email. The founder edits, keeps or drops each draft and copies it out. Nothing is sent by the agent.
8. Exports a report with every quote, every decision, every dismissal reason and the email draft, plus a JSON run log of every model call and its token count.
9. Saves every analysis in the browser as you work. A founder can keep several, switch between them, and export one as a file for a teammate to import.

It also shows the time saved: the measured agent run plus the founder's review time, compared with the founder's own estimate of minutes per interview by hand.

## How we built it

- Plain JavaScript, no framework and no build step. The pipeline runs in the browser; a small Node server (or two Vercel functions) talks to the model.
- The model only does language work: reading a transcript, naming a theme, writing a question. **Code does every check and every count:** quote grounding, grouping validation, the verdict, blind spots and price parsing.
- Every reading step is done by a model. A failed or rate-limited call moves to the next free provider. If all of them fail, the run stops with a plain error that names the interviews that failed, and **Try again** repeats only those calls. We removed our old keyword fallback, because it quietly gave founders worse results.
- Free models only: Groq's free tier (gpt-oss-120b, falling back to gpt-oss-20b), Google AI Studio's free tier (Gemini 3.5 Flash-Lite), OpenRouter's free models, or Ollama locally.
- Automatic switching: with more than one key set, each request goes to Groq first, then Gemini, then OpenRouter. When one hits its free limit, times out or rejects the model, the next one answers, and a provider that ran out for the day is skipped until its allowance resets. The run log names the provider and model that answered each step.
- 32 automated tests cover quote grounding, grouping checks, failed calls and retries, the verdict, the model clients (retry and automatic switching), saved-analysis import checks and the server.
- An end-to-end test drives headless Chrome through the whole flow with a stand-in model that invents a quote, and checks that the quote is dropped, that both checkpoints block progress until the founder decides, that the report holds every decision, that saved analyses survive a reload, and that a failed call shows an error and a working **Try again**. It can also replay real answers the live models gave, which is how the screenshots were made.

## Challenges we ran into

- **Models paraphrase quotes.** A "quote" that is 90% right is still not what the customer said. We match each quote to the transcript and either repair it to the real sentence or drop it, and we show which happened.
- **Models are confident about counts.** We never let the model count. Themes count distinct interviews in code.
- **Confirmation bias is the real problem.** Showing the evidence was not enough, so the counter-evidence step requires an answer to every item and keeps the reasons.

## Accomplishments that we're proud of

- No made-up quote can reach the founder: every quote on screen links to its place in the transcript.
- The app is fully usable with no key and no cost.
- The verdict is explainable in one screen: which evidence, which rules, which dismissals.

## What we learned

[Team: two or three sentences in your own words.]

## What's next

- Import from meeting tools and recording transcripts.
- Track a hypothesis across several rounds of interviews.
- Compare segments (for example, freelancers with retainers versus without).

---

## Architecture

Upload `docs/architecture.png`. Short description:

The browser runs the pipeline: setup, extract, ground, group, checkpoint 1, counter-evidence, verdict, drafts, checkpoint 2. Only extract, group and draft call the server (`/api/ai`). The server checks the request, applies a rate limit, calls one free model and returns JSON. It stores nothing. Grounding, counting and the verdict are deterministic code.

## AI Disclosure

**Models used when the app runs (all free):**

| Model | Provider and plan | Role | Calls per run |
| --- | --- | --- | --- |
| gpt-oss-120b (open-weight) | Groq, free tier | Extract findings, name themes, draft questions and email | 1 per interview + 2 |
| gpt-oss-20b (open-weight) | Groq, free tier | Fallback if the larger model is rate limited or unavailable | Only when needed |
| Gemini 3.5 Flash-Lite (3.6 Flash as fallback) | Google AI Studio, free tier | Answers when Groq hits its free limit or fails | Only when needed |
| openrouter/free (picks a free model) | OpenRouter, free models | Answers when Groq and Gemini both fail | Only when needed |
| Any Ollama model | Runs locally, free | Alternative for fully local use | 1 per interview + 2 |

**Tokens per run:** for the 8 sample interviews (about 165 words each), one run makes 10 calls and uses roughly 9,000 input and 4,000 output tokens. Input grows with transcript length: a 30-minute interview is about 5,000 to 6,000 input tokens. The exact count for every run is shown in the run log and exported with it.

**AI tools used to build the project:** [Team: list every AI tool you used to write code, text or media for this project, with its plan (free or paid) and what you used it for.]

## Time-Saved Report

**Task:** synthesise 8 customer interviews into pains, workarounds and willingness to pay, with supporting quotes and counts, and decide what to ask next.

**Method:** [Team member name] did the task by hand on the 8 sample interviews with a timer, then ran Discovery Desk on the same interviews and timed the review at both checkpoints.

| | By hand | With Discovery Desk |
| --- | --- | --- |
| Reading and pulling quotes | [minutes] | Analysis: [seconds] |
| Grouping and counting | [minutes] | Included in the run |
| Reviewing and deciding | [minutes] | Checkpoint 1 + 2: [minutes] |
| Writing follow-up questions and email | [minutes] | Editing drafts: [minutes] |
| **Total** | **[minutes]** | **[minutes]** |

**Time saved:** [X] minutes for 8 interviews, about [Y] minutes per interview. For a founder doing 10 interviews a week, that is about [Z] hours a week.

**What we noticed:** [Team: did the manual pass miss any counter-evidence that the app surfaced, or the other way round?]

The app shows its own estimate on the final screen, using the founder's minutes-per-interview figure and the measured run and review time.

## Human Judgment

The agent proposes; the founder decides. There are two hard checkpoints and one required step in between.

- **Checkpoint 1, evidence review.** Every theme starts as pending. The founder accepts, edits (title and a note), rejects, merges or splits it, and can open each quote in its transcript. The Continue button stays disabled until every finding has a decision. Only accepted evidence reaches the verdict.
- **What argues against you.** Every contradicting quote needs one of three answers: noted, this changes my plan, or dismiss. Blind spots are listed beside them. A dismissal needs a written reason, and the reason appears in the report. This is our answer to the Critical Thinking by Design brief: the easiest path through the app goes through the counter-evidence, not around it.
- **Checkpoint 2, actions.** Questions and the email are drafts. The founder edits, keeps or drops each one and copies it out. The agent has no way to send anything.

**Why a human decides here:** the agent can find and count what was said, but it cannot know which customer is in the target segment, which complaint matters strategically, or whether a lower price is a dealbreaker. Those calls carry the risk of building the wrong product, so they stay with the founder.

**What stays with the agent:** the repetitive parts that a person does badly when tired: reading every line, matching quotes exactly, counting interviews and noticing when nobody mentioned price.

## Responsible AI

**Data.** Interviews contain personal data. The app asks for none it does not need; we recommend removing names and getting interviewees' consent before pasting. Analyses are saved in the browser's local storage until the founder deletes them under Analyses. An exported analysis file holds the interview text, so it should be shared with the same care. The server keeps no interview text and has no database. With a hosted model, the text is sent to whichever provider answers (Groq, Google or OpenRouter, which passes it to the free model it picks) for processing under their terms; founders who cannot accept that can run it with Ollama on their own machine.

**Privacy.** Model keys are server environment variables and never reach the browser. The app has no field for a visitor's own key, so nobody has to paste a secret into it.

**Limitations.**
- English transcripts work best. Others may work with a model but are not tested.
- The free models can put a quote in the wrong theme or misjudge whether it supports the idea, which is why every theme goes through your review and every finding shows the original quote.
- If every free provider is at its limit at once, nothing runs until one recovers. The page says so and offers **Try again**.
- Price parsing understands ₹, Rs, $, € and common number words. It can miss prices written in other ways.
- The verdict summarises accepted evidence; it is not a market forecast. With fewer than 3 interviews it says there is not enough evidence.

**Bias.** Interview evidence reflects who was interviewed. The app flags a small sample and interviews that say nothing about price, but it cannot see who was left out. The founder's own confirmation bias is the risk we design against, with the counter-evidence step and required reasons. Model summaries can soften or sharpen what a person said, so every finding shows the original quote next to the summary.

**Failure cases and what happens.**
| Failure | What the app does |
| --- | --- |
| The model invents or paraphrases a quote | Code repairs it to the real sentence or drops it, and lists it in the run log |
| The model returns broken JSON or a bad grouping | Output is validated; bad parts are dropped, and a finding the model left out of every theme is kept as a theme of its own |
| Rate limit or provider outage | Retry, then a smaller model, then the next provider (Groq, Gemini, OpenRouter). If all fail, the run stops with an error naming what failed, and Try again repeats only those calls |
| Very long or too many interviews | Limited before any call (15 interviews, 20,000 characters each), with a message saying what was cut |
| A wrong or edited analysis file is imported | Refused with a clear message, or rebuilt from allowed values only |
| Browser storage is full | The founder is told that changes are not being saved and can export or delete analyses |
| Interviewer's words mistaken for the customer's | Quotes from interviewer turns are rejected |

## Test access for judges

**Live demo:** https://discovery-desk-ruby.vercel.app. No sign-up and no key needed.
**Code:** [public GitHub repository URL]

**Five-minute test:**
1. Open the demo and press **Load sample: 8 interviews**. These are fictional interviews about freelance designers chasing late invoices.
2. Press **Analyze interviews**. The free AI models read them: Groq first, then Gemini, then OpenRouter. Watch each interview get read and each quote checked.
3. At **Checkpoint 1**, open a quote to see it highlighted in its transcript. Accept a few themes, reject one, edit one, and merge two that say the same thing. Note that Continue stays disabled until everything has a decision.
4. In **What argues against you**, answer each item. Try **Dismiss** and see that it needs a reason.
5. On the decision screen, read the verdict and its rules, change the minutes-per-interview figure to see the time saved, edit or drop a draft question, and copy the email.
6. Open **Run log** (top right) to see every model call, its tokens, and any dropped quote. Download the evidence report.
7. Open **Analyses** (top right). The finished analysis is saved there. Start a new one, then reopen the first, or export it and import it back.

**To run it locally instead:** `git clone`, then `GROQ_API_KEY=... npm start` with a free key, and open http://localhost:3000. No install needed. The README lists the other free providers.
