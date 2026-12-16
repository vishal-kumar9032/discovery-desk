// Sample data for the Discovery Desk demo.
// These eight interviews are FICTIONAL. They were written for the demo so that
// judges can run the agent without bringing their own data. Names are invented.

export const sample = {
  id: 'invoice-chasing',
  title: 'Freelance designers and late invoices',
  hypothesis:
    'Freelance designers in India lose 3 or more hours a week chasing late invoice payments, and would pay ₹499 a month for a tool that sends polite follow-ups for them.',
  segment: 'Independent designers (brand, UI, illustration) billing Indian and overseas clients',
  interviews: [
    {
      id: 'I1',
      label: 'Priya, brand designer, Bengaluru',
      text: `Interviewer: How do you get paid by clients today?
Priya: I send a PDF invoice from Canva on email, and then I wait. Honestly the waiting is the worst part of freelancing.
Interviewer: How long do you usually wait?
Priya: Net 30 on paper, but most of my clients pay after 45 or 60 days. One startup took four months last year.
Interviewer: What do you do while you wait?
Priya: I chase. Every Monday morning I open my spreadsheet, check who hasn't paid, and write reminder emails one by one. It eats about three hours every week, sometimes more at quarter end.
Interviewer: Why one by one?
Priya: Because every client is different. Some need a WhatsApp nudge, some need an email with the finance person in CC. I keep a column in Google Sheets for "last reminded on" so I don't look desperate.
Interviewer: How does it feel?
Priya: Awkward. I hate sounding like a debt collector with people I want repeat work from. I'd rather spend that time designing.
Interviewer: Have you tried any tool for this?
Priya: I tried Zoho Invoice's reminders but the tone was so robotic that a client actually asked me if I was angry. I switched it off after a week.
Interviewer: If something did this well, what would it be worth?
Priya: If it saved me those Monday mornings and sounded like me, I'd happily pay five hundred rupees a month. Maybe even a thousand if it worked with WhatsApp.`,
    },
    {
      id: 'I2',
      label: 'Arjun, UI/UX freelancer, Pune',
      text: `Interviewer: Tell me about the last invoice that was paid late.
Arjun: Last month a US client paid 52 days late. Wise transfer, so the money itself was easy, the delay was the issue.
Interviewer: How did you follow up?
Arjun: I set a reminder in Google Calendar, then wrote an email, then another one a week later. I copy-paste from an old email and change the amounts.
Interviewer: How much time goes into this per week?
Arjun: Maybe an hour, an hour and a half. It's not the time, it's the mental load. It sits in my head the whole week and I lose focus on actual work.
Interviewer: What would make it better?
Arjun: Something that just knows which invoice is overdue and reminds them at the right time without me thinking about it.
Interviewer: Would you pay for that?
Arjun: For ₹499 a month? Probably yes, if it also tracked which invoices are paid. Right now I find that out by checking my bank app.
Interviewer: Anything you'd worry about?
Arjun: I would want to see every message before it goes. Some clients I can push, some I really can't.`,
    },
    {
      id: 'I3',
      label: 'Meera, illustrator, Kochi',
      text: `Interviewer: How do clients pay you?
Meera: Mostly publishers and ad agencies. They have proper finance teams, so I raise the invoice and it goes into their system.
Interviewer: Do payments come on time?
Meera: Agencies are slow, yes, 60 days is normal. But chasing doesn't change anything. Their payment run happens on fixed dates, so a reminder from me just sits in someone's inbox.
Interviewer: So how much time do you spend chasing?
Meera: Hardly any. Maybe fifteen minutes a month, one email to the accounts person when it crosses 60 days.
Interviewer: Is late payment a problem for you?
Meera: Cash flow is a problem, the chasing is not. I'd love to get paid faster, but a reminder tool wouldn't do that for me.
Interviewer: Would you pay ₹499 a month for automated follow-ups?
Meera: No, honestly that's not worth it for me. I'd pay for something that gets me an advance against the invoice, but that's a different product.`,
    },
    {
      id: 'I4',
      label: 'Rohan, motion designer, Delhi',
      text: `Interviewer: Walk me through your billing.
Rohan: I bill around 12 clients, all small businesses and creators. I make invoices in Excel and send them on WhatsApp because nobody reads email.
Interviewer: And then?
Rohan: Then I chase on WhatsApp. "Hi sir, just a gentle reminder." I must send that line twenty times a week. It's a lot of time, I'd say four hours a week easily, because people reply with excuses and I have to keep track of who promised what.
Interviewer: How do you keep track?
Rohan: Screenshots and a notes app. It's a mess. Last month I forgot to follow up on one invoice for ₹18,000 and only noticed after two months.
Interviewer: What would you want?
Rohan: A list that tells me who owes what and drafts the WhatsApp message. I don't want it to send by itself because some of these are friends of friends.
Interviewer: Price?
Rohan: ₹499 is fine. I lose more than that when I forget one invoice. But it has to do WhatsApp, email alone is useless for my clients.`,
    },
    {
      id: 'I5',
      label: 'Sana, product designer on retainers, Hyderabad',
      text: `Interviewer: How do your clients pay?
Sana: I moved everyone to monthly retainers last year, paid in advance through Razorpay payment links. No work starts until the link is paid.
Interviewer: Do you ever chase payments?
Sana: Almost never now. Before retainers I chased all the time, it was horrible. Now the payment link does the job, Razorpay even sends its own reminder.
Interviewer: So late payment isn't a problem?
Sana: Not anymore. I'd tell other freelancers the fix is the contract, not a tool. Ask for advance payment and the problem mostly goes away.
Interviewer: Would you pay for an automated follow-up tool?
Sana: I wouldn't, I don't need it. Maybe newer freelancers would, people who can't ask for advance yet.`,
    },
    {
      id: 'I6',
      label: 'Kabir, freelance web designer, Jaipur',
      text: `Interviewer: How much of your week goes into getting paid?
Kabir: Probably two hours. I have a Notion board with columns: sent, reminded once, reminded twice, escalated. Every few days I go through it.
Interviewer: What's frustrating about it?
Kabir: Writing the third reminder. The first one is easy. By the third one I'm angry, and I spend twenty minutes making the email sound calm.
Interviewer: Have you looked at tools?
Kabir: I looked at a few invoicing apps. They're built for agencies, with too many features, and they cost like $15 a month which is too much for me.
Interviewer: What would you pay?
Kabir: Two to three hundred rupees a month feels right. ₹499 is a stretch unless it also makes the invoice and does GST properly.
Interviewer: What else?
Kabir: It should escalate in tone slowly, and let me edit before it sends. I don't trust software to talk to my clients without me checking.`,
    },
    {
      id: 'I7',
      label: 'Neha, designer at a small studio, Mumbai',
      text: `Interviewer: Do you invoice clients yourself?
Neha: No, I'm on the studio payroll now. The studio's account manager handles invoices and follow-ups, I just do the design work.
Interviewer: Was it different when you were freelancing?
Neha: Yes, two years ago I chased payments every week. It was miserable, I remember spending Sunday evenings writing reminders. That's part of why I joined a studio.
Interviewer: Would a follow-up tool have helped then?
Neha: Maybe, but the bigger issue was clients disappearing after delivery. A reminder doesn't help if they've ghosted you.
Interviewer: Would you pay for it today?
Neha: Not today, I don't invoice anyone. The studio uses Zoho Books and they seem happy with it.`,
    },
    {
      id: 'I8',
      label: 'Vikram, packaging designer, Ahmedabad',
      text: `Interviewer: How do you handle late payments?
Vikram: Most of my clients are manufacturers. They pay late, 90 days sometimes. I call them, I don't email, because they respect a phone call.
Interviewer: How much time goes into the calls?
Vikram: Maybe three or four calls a week, ten minutes each. It's not a lot of time, but I hate doing it.
Interviewer: Would automated messages work with your clients?
Vikram: Honestly I doubt it. An automated email would be ignored, maybe even seen as rude. In my industry relationship is everything.
Interviewer: What would help then?
Vikram: Maybe a reminder for me, telling me whom to call and what they promised last time. I keep forgetting what each client told me.
Interviewer: Would you pay for that?
Vikram: Maybe a hundred, two hundred rupees. Not five hundred for something that just reminds me.`,
    },
  ],
};
