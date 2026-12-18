# Demo video script (2 min 45 s target, 3 min maximum)

Record the screen at 1080p with the browser zoomed to 110%. Use the live demo, where the server's free AI models read the interviews. Read the lines at a calm pace; each block shows its time.

---

**0:00 to 0:15. The problem**
On screen: a folder of eight transcript files, then the Discovery Desk setup screen.
> "After customer interviews, founders spend hours re-reading notes and pulling quotes. And we tend to remember the quotes that agree with us. Discovery Desk does the slow part, and then makes you argue with the evidence."

**0:15 to 0:35. Setup**
Press **Load sample: 8 interviews**. Point at the hypothesis.
> "Here's a hypothesis: freelance designers lose three hours a week chasing invoices and would pay 499 rupees a month for a tool. Eight interviews, all fictional for this demo. The engine is OpenAI's open-weight gpt-oss-120b on Groq's free tier, and if Groq hits its free limit the app switches to the next free provider by itself."

**0:35 to 0:55. The run**
Press **Analyze interviews**. Let the timeline fill.
> "For each interview, the agent pulls out pains, workarounds and what people would pay, each with an exact quote. Then code checks every quote against the transcript. If the model made one up, it's dropped. You can see it here."
Point at the dropped-quote count.

**0:55 to 1:35. Checkpoint 1**
Open one quote to show it highlighted in the transcript. Accept two themes. Edit one title. Reject one. Merge two similar themes.
> "This is the first checkpoint. Nothing moves on until I've accepted, edited or rejected every theme. Counts are interviews, not quotes, and they're computed in code, not by the model. I'll reject this one; it's a general complaint about clients, not about chasing invoices."
Point at the disabled Continue button, then finish and press Continue.

**1:35 to 2:05. What argues against you**
> "Now the part most tools skip. Two people named a price under 499. One person already solved the problem with retainers. I have to answer each one."
Mark one as **This changes my plan**. Press **Dismiss** on another, show that it needs a reason, type one.
> "If I dismiss evidence, I have to say why, and that reason goes into the report."

**2:05 to 2:35. Decision and Checkpoint 2**
Show the verdict card and its rules.
> "The verdict is rule-based, from accepted evidence only: mixed. Pain is real, but the price is in doubt. The agent drafts follow-up questions to test the price, and an email. I edit, drop one question, and copy. The agent never sends anything."
Point at the time-saved card.
> "On this run: [X] minutes, against about [Y] by hand."

**2:35 to 2:50. Trust and cost**
Open **Run log**.
> "Every model call, its tokens and time are logged. Ten calls for eight interviews, all on a free tier. If every free model fails, the run stops and says so, and Try again repeats only what failed."

**2:50 to 3:00. Close**
Show the downloaded report.
> "Discovery Desk: the evidence, the counter-evidence, and your decision, with every quote you can check."

---

Before recording:
- Fill in the time-saved numbers from your own timed test.
- Check the video is under 3:00 and uploaded to YouTube or Vimeo as public or unlisted.
