# Demo video narration (2:31, English)

The video `discovery-desk-demo.mp4` was recorded with `scripts/record-demo.mjs` (headless Chrome, offline rules) and narrated with the Festival text-to-speech voice cmu_us_slt_arctic_hts. Each part starts at the time shown.

**0:00** After customer interviews, founders spend hours re-reading notes and pulling out quotes. And we tend to remember the quotes that agree with us. Discovery Desk is an AI agent that does the slow reading for you, and then makes you argue with the evidence before you decide.

**0:15** Here is the idea we are testing. Freelance designers in India lose three hours a week chasing late invoices, and would pay four hundred and ninety nine rupees a month for a tool that follows up for them. We load eight sample interviews. They are fictional, for this demo. On the live site, the agent reads them with free AI models. It tries Groq first, then Gemini, then Open Router, and switches by itself when one runs out of its free limit. For this recording, we use the built in offline rules, so everything you see runs right here in the browser.

**0:47** For each interview, the agent pulls out pains, workarounds, and what people would pay, each one tied to an exact quote. Then code checks every quote against the transcript, word for word. If a model invents a quote, it is dropped and logged. Here, all thirty quotes matched.

**1:04** This is the first human checkpoint. Each finding shows how many interviews back it, counted by code, not by the model. The continue button stays locked until I decide on every finding. I can open any quote and see it highlighted in its transcript. I rename this finding in my own words, reject one I do not agree with, and accept the rest with one click.

**1:27** Next is the step most tools skip: the evidence against you. Two people named a price below four hundred and ninety nine rupees, and one designer solved the problem with retainers. I have to answer every item. If I dismiss one, I must give a reason, and that reason goes into the report. This price feedback changes my plan.

**1:48** The verdict uses plain rules and accepted evidence only. Here it is partly supported. Pain is confirmed in six of eight interviews, but only three of eight would pay. One line says exactly what evidence would change the verdict. The agent then drafts follow up questions and an email to test the price. I edit the subject, drop a question, and finish. Nothing is ever sent for me.

**2:11** The run log records every step. With a model, it lists each call, the provider and model that answered, its tokens, and its time. Last, I download the evidence report, with every quote, decision, and reason. Discovery Desk. The evidence, the counter evidence, and your decision, with every quote you can check.

