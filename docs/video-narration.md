# Demo video narration (2:46, English)

The video `discovery-desk-demo.mp4` shows the app reading the eight sample interviews with real AI model answers, under the 3-minute limit.

How it was made:

- **Model answers:** every answer on screen is one the live site's models gave. `scripts/capture-live.mjs` sent the sample through the deployed `/api/ai` (Groq answered every call: `gpt-oss-120b`, and `gpt-oss-20b` for one interview), and the answers are saved in `docs/live-responses.json`.
- **Screen:** `scripts/record-demo.mjs` drives the same app in headless Chrome and replays those saved answers, so a re-take doesn't spend free model quota. Counting, quote checks and the verdict run live in the page, as they do on the site.
- **Voice:** Kokoro text-to-speech (open-weight neural voice `af_heart`, American English), run locally with `kokoro-onnx`.
- **Assembly:** ffmpeg, H.264 1080p with AAC audio. Each narration part starts at the time shown.

**0:00** After customer interviews, founders spend hours re-reading notes and pulling out quotes. And we tend to remember the quotes that agree with us. Discovery Desk is an AI agent that does the slow reading for you, and then makes you argue with the evidence before you decide.

**0:16** Here is the idea we're testing: freelance designers in India lose three hours a week chasing late invoices, and would pay four hundred and ninety-nine rupees a month for a tool that follows up for them. We load eight sample interviews. They're fictional, made for this demo. The agent reads them with free AI models. It tries Groq first, then Gemini, then OpenRouter, and switches by itself when one runs out of its free limit. Every run uses a real model. If they all fail, you get a clear error and a Try again button.

**0:50** For each interview, the model pulls out pains, workarounds, and what people would pay, each one tied to an exact quote. Then plain code checks every quote against the transcript, word for word. If the model invents a quote, it's dropped and logged. In this run, Groq answered every call, and all forty-two quotes matched. The model then grouped them into nineteen findings.

**1:12** This is the first human checkpoint. Each finding shows how many interviews back it, counted by code, not by the model. The continue button stays locked until I decide on every finding. I can open any quote and see it highlighted in its transcript. I put this finding in my own words, reject one that isn't what we're testing, and accept the rest with one click.

**1:35** Next is the step most tools skip: the evidence against you. Four people said no to the price. One designer solved the problem with advance retainers, and another says cash flow is the issue, not the chasing. I have to answer every item. If I dismiss one, I must give a reason, and that reason goes into the report. The fifteen dollar apps being too expensive changes my plan.

**2:00** The verdict uses plain rules and accepted evidence only. Here it's partly supported. Pain is confirmed in seven of eight interviews, and five of eight would pay, but five of eight also have counter-evidence. One line says exactly what would change the verdict. Then the model drafts follow-up questions and an email to test the price. I edit the subject, drop a question, and finish. Nothing is ever sent for me.

**2:24** The run log records every model call: who answered, the model, its tokens and its time. Here, one interview went to Groq's smaller model, and the agent switched on its own. Last, I download the evidence report, with every quote, decision and reason. Discovery Desk. The evidence, the counter-evidence, and your decision, with every quote you can check.
