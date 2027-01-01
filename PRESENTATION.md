# HeyTeam automation: presentation script

A full talk track for showing the system to people who have never seen it.

- **Part 1:** what happens after you log in, in brief
- **Part 2:** what to do before the meeting
- **Part 3:** the script, about 25 to 30 minutes
- **Part 4:** a 7 minute version
- **Part 5:** questions people will ask, with answers
- **Part 6:** full reference: every agent, rule, score and schedule
- **Part 7:** what it does not do yet
- **Part 8:** if something goes wrong on the day

In the script, **DO** is what you click and **SAY** is what you say. Put it in your own words.

---

## Part 1. What happens after you log in

You land on **Overview**. From then on, the system works in one repeating loop:

1. **Something happens.** A new lead is found, someone replies, a customer signs up, or a customer goes quiet.
2. **CONDUCTOR picks it up.** It is the rule-keeper. It passes the work to the right agent and moves the person to the right stage.
3. **An agent does its one job.** Usually that means writing a message.
4. **The draft waits for a person** on the Approvals page. You edit, approve or reject it.
5. **The rules check it again** just before it goes out: opt-outs, sending hours and weekly limits.
6. **It is sent** through GoHighLevel. Until live sending is turned on, it is only recorded.
7. **When the person replies,** outreach that has not gone out yet is cancelled and the loop starts again.

If something needs a human, such as a phone call, a bug or a pricing question, it also appears on the **Tasks** page.

### The menu

| Page | What it is for |
|---|---|
| **Overview** | Today's to-do numbers, the five stages, targets, customer health, latest activity |
| **Live flow** | A moving diagram of the system at work |
| **Approvals** | Messages the agents wrote, waiting for a yes |
| **Tasks** | Jobs only a person can do |
| **Pipeline** | Every contact, in ten stages |
| **Agents** | What each agent does, on/off switches, autopilot |
| **Knowledge** | The facts agents answer customers from |
| **Content** | Turns a rough idea into a post, a video script and a web page |
| **Customer lists** | Cleans up a customer's crew, site or customer spreadsheet |
| **Walkthrough** | One example customer, step by step (demo mode only) |
| **System** | Connections, rules, and addresses for other systems |
| **Settings** | Keys, sending rules, demo mode, live sending, password |

**Daily use is two pages: Approvals and Tasks.**

---

## Part 2. Before the meeting

### The day before

- [ ] Sign in and change the default password: **Settings → Dashboard password**.
- [ ] Turn on **Settings → Demo mode**. A new install starts with it **off**, and the Walkthrough and sample customers do not exist without it.
- [ ] Check **Live sending** is off. The menu should say "Dry run: nothing is sent".
- [ ] If an **Apollo** key is saved, pause HUNTER on the Agents page. With a key, HUNTER looks up real people and spends credits, **even in demo mode**.
- [ ] Decide whether to connect **OpenAI** (see below).
- [ ] Rehearse once from start to finish, on the computer you will present from.

### With or without OpenAI?

| | Without OpenAI | With OpenAI |
|---|---|---|
| Wording | Fixed templates, the same every time | Written fresh each time |
| Speed | Almost instant | Can take several seconds a step |
| Best for | A predictable demo | Showing real AI writing |

The quoted replies in this script are the template versions. With OpenAI, expect different wording. Either way, say which one you are using: each draft shows "Written by" at the bottom. The drafts that load with the sample data are always templates.

### 15 minutes before

- [ ] **System → Reset demo data.** This puts every sample customer back to the start.
- [ ] Close the welcome window if it appears.
- [ ] Open the site in one tab, zoomed so the back row can read it.
- [ ] Turn off notifications on your computer.

### Good to know

- Present on a **weekday between 8am and 7pm UK time** if you can. Outside those hours, approving most messages shows "Goes out Monday..." or similar. That is the rules working, so you can use it as a talking point.
- Numbers in this script come from a freshly loaded demo. **Yours may differ slightly** because the sample data is built around today's date. Read what is on your screen.
- **Every person, company and figure in demo mode is made up.** Never present them as real results.

---

## Part 3. The script

### 1. Opening (2 minutes)

**DO:** Stay on the Overview page. Don't click anything yet.

**SAY:**

> "Picture a cleaning company. It's five in the morning and a cleaner calls in sick. The supervisor opens WhatsApp and starts ringing round. That's the problem HeyTeam solves for our customers.
>
> But we have a similar problem ourselves. Finding those companies, writing to them, answering replies, helping them get started, noticing when they go quiet: each step is simple, but there are a lot of them, and things get missed.
>
> This system does that work. It has eleven AI agents, each with one job, and one set of rules over all of them. The agents do the chasing. People make the decisions.
>
> Everything you'll see today uses made-up customers, and nothing is being sent to anyone."

**DO:** Point to the yellow demo banner and "Dry run: nothing is sent" in the menu.

---

### 2. Overview: the whole business on one page (3 minutes)

**DO:** Point to the two dark boxes at the top.

**SAY:**

> "This is what you see when you log in. These two numbers are the to-do list. On the left, messages waiting for approval. On the right, tasks that need a person. If both are zero, nothing needs me."

*(Fresh demo: 19 waiting for approval, 10 tasks, 5 of them urgent.)*

**DO:** Move across the five coloured stages.

**SAY:**

> "Every contact moves from left to right.
>
> **Find:** we identify the right companies and write to them.
> **Convert:** they reply, and we get them to a free account or a call.
> **Onboard:** we help them reach the moment where the product proves itself.
> **Support:** we answer questions and pass on bugs.
> **Grow:** we keep them, suggest upgrades when they'd help, and ask happy customers for a review.
>
> Under each stage are the numbers that matter, each with a target. It tells you when you're below target as well as when you're above it."

**DO:** Point to one metric marked "On target" and one marked "Below target".

**DO:** Scroll to **Customer health**. Hover over **Moorland Cleaning Ltd**.

**SAY:**

> "This is customer health. Each customer gets a score out of 100, every day, from what they actually do: logging in, creating jobs, their crew replying, sending quotes and invoices.
>
> Moorland is red. They've almost stopped using it. Normally you'd find that out when they cancel. Here, we know while there's still time to call."

*(Fresh demo: Moorland is 24 and red, Quayside is 55 and amber, the other six are green.)*

---

### 3. Live flow: how it fits together (3 minutes)

**DO:** Click **Live flow**. Let the replay run for a few seconds.

**SAY:**

> "This is the system as a picture. Every box is a working part.
>
> On the left is what comes in: leads, our own ideas, website forms, replies, and activity from the HeyTeam app.
>
> In the middle is **CONDUCTOR**. It decides who handles what. It's important that CONDUCTOR is **not** AI. It's ordinary code with fixed rules, so it can't be talked round and it doesn't have an off day.
>
> Next are the eleven agents. Their drafts go to **Approvals**, which is us. Then there's a second rules check, and only then does it reach the customer. When they reply, it goes round again."

**DO:** Click **Run a customer through**. Talk over it. Click **Stop** when you have made the point.

**SAY:**

> "That's one example customer going through the entire journey. Each dot is a real action by the system. Let me slow it down so you can see what is said."

---

### 4. Walkthrough: Sarah's story (7 minutes)

This is the heart of the presentation. Take your time.

**DO:** Click **Walkthrough**. If it says Finished, click **Start again**. Then click **Start**. After that, use the **right arrow key**.

**SAY:**

> "This is Sarah. She's an operations manager at Brightside Cleaning, about 60 people, in Salford. She's made up, but every step runs the real agents and the real rules. We've just wound the calendar back seven weeks. In this walkthrough the approvals are clicked for us, so we can keep moving."

| Step | Day | Agent | What to SAY |
|---|---|---|---|
| 1 | 0 | **HUNTER** | "HUNTER finds Sarah's firm and spots that they're hiring for three new sites. It scores her **84 out of 100**. You can see why: 40 for fit, 24 for signs they need us, 20 for being easy to reach. Below 70, we wouldn't contact her at all." |
| 2 | 1 | **SCRIBE** | "SCRIBE writes to her. The first line is about *her* company, not ours. It writes a set: a first email, a LinkedIn note and two follow-ups. A person sends the LinkedIn note, not a robot." |
| 3 | 4 | **SCRIBE** | "She hasn't replied, so the first follow-up goes out. It adds something new. It isn't 'just checking in'." |
| 4 | 6 | **CONCIERGE** | "Sarah replies: *Does it work for subcontractors too?* First, the remaining follow-up is cancelled, so she never gets a chaser after she's replied. Then CONCIERGE answers her from our knowledge base." |
| 5 | 8 | **BRIDGE** | "She opened the sign-up page but didn't finish. BRIDGE sends **one** friendly nudge. One. If that doesn't work, it asks a person to call, and then it stops." |
| 6 | 11 | **PILOT** | "She signs up. The system matches the account to the same Sarah, so we keep her history. PILOT gives her one next step, not a list of ten." |
| 7 | 12 | **ATLAS** | "She uploads her crew list, 58 people. ATLAS tidies it and finds two problems: a phone number that's too short and a duplicate. This happens on our own server. Her staff list is never sent to an AI company." |
| 8 | 13 | **PILOT** | "This is the big moment. She offers a real job and two of her cleaners reply. We call that **activated**, because now she's seen it work." |
| 9 | 18 | **SENTRY** | "It's late in the evening and she has a question about adding a site. SENTRY answers from the knowledge base and asks if that solved it. Support answers are the one thing allowed outside normal hours." |
| 10 | 33 | **UPLIFT** | "UPLIFT notices her team has re-offered shifts by hand three times this month after people dropped out. We have a feature for exactly that, so it suggests it, once. She upgrades. That's an offer based on what she did, not a sales campaign." |
| 11 | 48 | **ADVOCATE** | "She's had a good month, so ADVOCATE asks for one short Google review. She leaves one." |

**SAY, at the end:**

> "Seven weeks, from stranger to someone recommending us. Nobody forgot to follow up, she was never sent a message that ignored her reply, and every step is on record."

**DO:** Click **See her full timeline** and scroll slowly.

**SAY:**

> "Here's that record. Who did it, what they did, and **why**. If anyone asks 'why did we send this?', the answer is here."

---

### 5. Approvals: people stay in charge (4 minutes)

**DO:** Click **Approvals**.

**SAY:**

> "This is where I'd spend most of my time. Agents draft, I decide. People waiting for an answer are at the top."

**DO:** Open **Trent Cleaning Group Ltd** (Marcus).

**SAY:**

> "Marcus asked whether it works for subcontractors. Here's his question, and here's the drafted answer. I can edit any word. I'm happy with this one."

**DO:** Click **Edit**, change a word, click **Done**, then **Approve**.

**SAY:**

> "It confirms this is a dry run, so nothing left the system."

**DO:** Open **Harding & Sons Cleaning Ltd** (Steve).

**SAY:**

> "Now a harder one. Steve asked what it costs for 26 staff, and whether there's a discount.
>
> See the yellow note: *Pricing question, always goes to a person*. The AI hasn't guessed a price or offered a discount. It wrote a holding reply and raised an urgent task for us. The same happens with refunds, cancellations, complaints, legal questions and requests to delete data."

**DO:** Open **Moorland Cleaning Ltd** (Kerry).

**SAY:**

> "And this is the red customer from the first page. The message is ready, but the note says **call first, then decide whether to send**. Sometimes the right answer isn't an email."

---

### 6. Live test: be the customer (3 minutes)

This part gets the best reaction, because it happens live. Ask someone in the room to suggest a question.

**DO:** Click **Pipeline**, search for **Tyne** and open **Tyne Office Care Ltd** (Rachel). In the box that says "Write as Rachel", type:

> Do my workers need to download the app?

**DO:** Click **Send as Rachel**. Wait a few seconds and watch the timeline.

**SAY:**

> "I'm now Rachel, replying to our email. Watch the timeline. Her unsent follow-ups are cancelled, the reply is sorted as a question, she moves to Replied, and an answer is drafted for approval."

**DO:** Go back to **Pipeline**, open **Midland Sparkle Ltd** (Imran) and send:

> How much is it for 33 staff, any discount?

**SAY:**

> "A pricing question. It goes straight to a person, with a task."

**DO:** Go back to **Pipeline**, open **Avon Commercial Cleaning Ltd** (Beth) and send:

> stop

**SAY:**

> "And this is the one I care about most. Beth is opted out of **every** channel, immediately, and anything still waiting for her is cancelled. A clear 'stop' is caught by a fixed rule before any AI reads it, so there's no judgement involved."

---

### 7. Tasks: what only people can do (1 minute)

**DO:** Click **Tasks**.

**SAY:**

> "When something needs a human, it lands here with the background you need. Call Kerry within 24 hours. Three new customers who've been stuck for two days. A bug report, already written up. LinkedIn notes to send by hand.
>
> The agents take the routine work so that people have time for these."

---

### 8. Pipeline: everyone, by stage (1 minute)

**DO:** Click **Pipeline**. Clear the search box and scroll sideways.

**SAY:**

> "Everyone we're talking to, in ten stages. Agents can only move leads forward, and I can drag anyone anywhere. When GoHighLevel is connected, real contacts, notes and tasks are copied there too, so the team can keep using it as the main CRM."

**DO (optional):** Click **Add a lead** and show the form. You don't need to submit it.

---

### 9. Agents: trust is earned (2 minutes)

**DO:** Click **Agents**.

**SAY:**

> "Here's the whole team. Each has one job and can be paused with one switch.
>
> The important part is **autopilot**. An agent can't just be let loose. It's locked until a person has approved enough of its work. SCRIBE needs 50 approved messages. CONCIERGE needs 20."

**DO:** Point to CONCIERGE's progress bar, then to SENTRY's locked switch.

**SAY:**

> "CONCIERGE is still a few short, so its switch is locked. And even on autopilot, anything that mentions a price, a discount, a refund or a guarantee comes back to a person.
>
> CONDUCTOR, the rule-keeper, has no off switch at all."

*(Fresh demo: SCRIBE 92 of 50, PILOT 35 of 20, CONCIERGE 15 of 20, SENTRY 0 of 20. CONCIERGE goes up by one for each reply you approve.)*

---

### 10. Knowledge: it doesn't make things up (2 minutes)

**DO:** Click **Knowledge**. In **Ask SENTRY**, type:

> Can HeyTeam guarantee a shift is covered?

**SAY:**

> "The agents are told to answer customers only from these articles. So let's ask something awkward. The answer is an honest **no**: a worker still has to accept. It doesn't oversell."

**DO:** Now ask something that isn't covered:

> Do you integrate with Xero?

**SAY:**

> "We haven't written an article on that. So it doesn't guess. It says a colleague will come back to them. When a real customer asks something new, it also creates a blank article for us to fill in, so next time it knows. The system gets better as we answer questions."

**Avoid** asking about price in this box. It is a quick test screen and does not apply the "pricing goes to a person" rule that real messages go through.

---

### 11. Content and Customer lists (1 minute, optional)

**DO:** Click **Content**.

**SAY:**

> "I type a rough idea in my own words. ECHO turns it into a LinkedIn post, a short video script and a web page. Nothing is published automatically."

**DO:** Click **Customer lists**.

**SAY:**

> "And here's Sarah's crew list from earlier: 58 records, two to check. Approve it, then download a clean file."

---

### 12. Safety and control (2 minutes)

**DO:** Click **System**. Point to **Rules every message must pass**.

**SAY:**

> "These rules apply to every message, whichever agent wrote it:
>
> - Nothing goes out between 7pm and 8am, or at weekends. Support answers are the only exception.
> - No more than three messages per person per week. Direct answers to their questions don't count.
> - Opting out stops every channel at once.
> - Cold email only goes to work addresses at confirmed limited companies and LLPs, in line with UK rules.
> - Pricing, refunds, complaints and legal questions go to a person."

**DO:** Click **Settings**. Point to **Demo mode** and **Live sending**.

**SAY:**

> "Finally, the master switch. **Live sending** is off by default. To turn it on you need the password, GoHighLevel connected and demo mode off. One click turns it off again."

---

### 13. Close (1 minute)

**DO:** Go back to **Overview**.

**SAY:**

> "So, to sum up:
>
> **One:** the routine work gets done, every time, for every contact.
> **Two:** people stay in charge. Agents have to earn the right to send.
> **Three:** the rules are fixed in code, and everything is recorded with a reason.
>
> The agents do the chasing. We make the calls.
>
> What would you like to see again?"

**If you need a decision from the room,** ask for it now. The usual ones are:

1. Who will check Approvals and Tasks each day?
2. Which GoHighLevel account do we connect first? (A test one is safest.)
3. Who will connect the HeyTeam app and website, and by when?
4. What budget do we set for OpenAI and Apollo?

---

## Part 4. The 7 minute version

| Time | Page | Point to make |
|---|---|---|
| 0:00 | Overview | "Eleven agents do the chasing. People make the decisions. All of this is sample data." |
| 1:00 | Walkthrough | Go quickly through Sarah's 11 steps. Pause on steps 1, 4, 8 and 10. |
| 4:00 | Approvals | Harding & Sons: a pricing question, stopped for a person. |
| 5:00 | Pipeline | Open Avon Commercial Cleaning (Beth), send "stop", and show the instant opt-out. |
| 6:00 | Agents | Autopilot is locked until it is earned. |
| 6:30 | Overview | "Routine work done, people in charge, everything on record." |

---

## Part 5. Questions people will ask

**Is this real or a mock-up?**
The software is real and running. The customers in demo mode are made up. The same agents and rules run on real contacts once the accounts are connected.

**Can it send something embarrassing to a customer?**
By default every message needs a person's approval. On autopilot, wording about prices, discounts, refunds or guarantees is still held back. No filter is perfect, which is why autopilot is earned agent by agent and can be switched off at any time.

**What if the AI makes something up?**
Agents answering customers are told to use only our knowledge articles, and to hand over to a person when the answer isn't there. AI can still make mistakes, so approvals matter, especially early on.

**What if OpenAI goes down?**
The agent uses a fixed template instead, labels it, and the draft always goes to a person, even on autopilot.

**What if GoHighLevel goes down?**
Copying contacts and notes is retried automatically. If a message fails to send, it is marked as failed and a person gets an urgent task. It isn't resent automatically, so nobody gets the same message twice.

**Which AI does it use?**
OpenAI. A smaller model handles research and short messages, and a stronger one handles most writing and replies. Model names can be changed in Settings.

**What information goes to OpenAI?**
What an agent needs to write a message: first name, job title, company, location, company size, our research and the person's message. Crew, site and customer lists uploaded to ATLAS are never sent.

**Is it GDPR compliant?**
It is built with UK rules in mind: company checks before cold email, work addresses only, an opt-out in every outreach email, and instant opt-out. Software alone doesn't make a company compliant. We still need our own privacy notice, a lawful basis and supplier agreements, and should take advice on those.

**Where is the data kept?**
In our own Postgres database, on our own server. Saved keys are encrypted. If GoHighLevel is connected, contacts are copied there too.

**Does it replace people?**
It takes over the routine writing and chasing. People still approve messages, make calls, handle complaints, answer pricing questions and book customers in.

**How much does it cost to run?**
The costs are the server, OpenAI usage, GoHighLevel, and Apollo credits if we use it. Companies House is free. We should run it for a few weeks and measure before quoting a figure.

**Does it text or WhatsApp people?**
Today the agents write emails and LinkedIn notes. The sending code can handle texts, but no agent writes them yet. WhatsApp isn't included.

**Does it send LinkedIn messages automatically?**
No. It writes the note and creates a task. A person sends it, because automated LinkedIn activity can get accounts restricted.

**Can several people use it?**
Several people can be signed in, but they share one email and password. Approvals are recorded as "Human", not by name.

**Can we use it for another product or industry?**
The design would carry over, but the wording, knowledge articles, scoring and lead search are set up for HeyTeam and UK cleaning firms. It would need re-tuning.

**Those demo numbers look very good. Are they real?**
No. For example, the reply rate in the demo is far higher than you would see in real life. Our starting target is 5 to 10%.

**How long until it is live?**
OpenAI and GoHighLevel are the minimum. Then we need the website and HeyTeam app connected, the sending domain warmed up, and time for people to approve the first batches.

---

## Part 6. Full reference

### The agents

| Agent | Stage | What it does | When it runs | Approvals needed for autopilot |
|---|---|---|---|---|
| **CONDUCTOR** | All | Rules, routing and stages. Plain code, not AI | On every message and event | Not applicable |
| **HUNTER** | Find | Finds firms, researches one fact, scores them | Weekdays at 6am | None: it only adds leads |
| **SCRIBE** | Find | Writes first messages and follow-ups | When a lead is added | 50 |
| **ECHO** | Find | Turns an idea into a post, video script and web page | When you give it an idea | Always checked by a person |
| **CONCIERGE** | Convert | Sorts replies, answers questions, shares sign-up and booking links | On any reply from a prospect | 20 |
| **BRIDGE** | Convert | One nudge for unfinished sign-ups, then a call task | Hourly | 10 |
| **PILOT** | Onboard | One next step at a time until activated | On account activity, and hourly | 20 |
| **ATLAS** | Onboard | Cleans crew, site and customer lists. No AI used | When a file is uploaded | Always checked by a person |
| **SENTRY** | Support | Answers questions, writes up bugs | On any customer message | 20 |
| **PULSE** | Grow | Scores health, flags customers going quiet | Daily at 7am | 10 |
| **UPLIFT** | Grow | Suggests a paid feature when usage shows it would help | Daily at 7am | 10 |
| **ADVOCATE** | Grow | Asks happy customers for a review | Daily at 7am | 10 |

Autopilot counts **messages**, not people. One SCRIBE sequence is usually four messages, so 50 is roughly 13 leads. All times are UK time.

### The ten stages

| Stage | Meaning | Who looks after it |
|---|---|---|
| New lead | Researched and scored, not contacted | HUNTER |
| In sequence | Receiving outreach | SCRIBE |
| Replied | Has answered us | CONCIERGE |
| Call booked | On the calendar | A person |
| Free account | Signed up | PILOT |
| Activated | Offered a real job and a worker replied | PULSE |
| Paid | On a paid plan | PULSE and UPLIFT |
| At risk | Health score is red | PULSE, then a person |
| Advocate | Gave a review, case study or referral | ADVOCATE |
| Nurture / Lost | Not now, or not a fit | CONDUCTOR |

### Lead score, out of 100

| Part | Points | How it is worked out |
|---|---|---|
| Fit | 40 | 25 for 15 to 150 staff (12 for 10 to 250), plus 15 for a cleaning business |
| Signs they need it | 40 | AI reads their website for hiring, new contracts or cover problems |
| Easy to reach | 20 | 10 for an email, 7 for a decision-maker's job title, 3 for LinkedIn |

Leads HUNTER finds below **70** are not kept. You can change this in Settings.

By default HUNTER looks for owners, managing directors, operations managers and area managers at UK cleaning firms with 11 to 200 staff.

### Outreach timing

First email and LinkedIn note once approved, then a follow-up at **3 days** and a last one at **8 days**. A reply cancels whatever is left.

Someone who fills in the **website form** gets a thank-you version, with no LinkedIn note.

### How replies are sorted

| Reply | What happens |
|---|---|
| Interested | Sign-up link and an offer of a 15 minute call |
| Question | Answered from the knowledge base, or passed to a person |
| Not now | Moved to Nurture, with a check-in drafted after 90 days |
| Wrong person | Asks who the right person is |
| Not interested / Unsubscribe | Opted out of every channel |

**Always sent to a person:** pricing, billing and refunds, cancellations, legal and contracts, data deletion and privacy, complaints.

### Onboarding steps

1. Company details added
2. Three or more workers added
3. First job created
4. First job offered to crew
5. First worker reply received

Steps 4 and 5 together mean **activated**. A new account with no progress for **48 hours** creates an urgent call task.

### Customer health score, out of 100

| Part | Points | How it is worked out |
|---|---|---|
| Logins | 25 | 5 for each login in the last 7 days |
| Jobs | 35 | 3.5 for each job in the last 14 days |
| Crew replies | 25 | Share of offers that got a reply, last 28 days |
| Paperwork | 15 | 3 for each quote or invoice, last 28 days |

**Green** is 65 or more, **amber** is 35 to 64, **red** is below 35. If jobs fall by half or more in two weeks, the score is capped at 55, so a sudden drop can't show as green. Scoring starts a week after activation.

- **Amber:** a check-in message is drafted.
- **Red:** a message is drafted, the customer moves to At risk, and there is an urgent task to call within 24 hours.

### When an upgrade is suggested

- **Auto Cover:** a shift was re-offered by hand 3 or more times in 30 days.
- **More AI quote drafts:** 10 or more quotes were sent in 30 days.

At most one suggestion every 90 days, and never to a customer in the red.

### When a review is requested

Green health and more than 30 days since activation. Asked only once, and not within 14 days of an upgrade suggestion.

### Targets on the Overview page

| Stage | Measure | Target |
|---|---|---|
| Find | Leads added this week | 100 or more |
| Find | People who reply | 5 to 10% |
| Find | Positive replies this week | 5 or more |
| Convert | Typical first response | Under 5 minutes |
| Convert | Positive reply to sign-up | 40% or more |
| Convert | Link click to account | 60% or more |
| Convert | Calls booked this week | 3 to 5 |
| Onboard | Activated within 7 days | 50% or more |
| Onboard | Typical time to first job offer | Under 48 hours |
| Support | Answered without a person | 60% or more |
| Grow | Accounts active this week | 70% or more |

### What runs automatically

| When | What |
|---|---|
| Every minute | Sends approved messages that are due |
| Every 15 minutes | Picks up anything left unfinished, for example after a restart |
| Hourly | BRIDGE and PILOT checks |
| Weekdays, 6am | HUNTER |
| Daily, 7am | PULSE, UPLIFT, ADVOCATE and 90 day check-ins |
| Mondays, 8am | A task with the weekly customer health summary |

### Connections

| Service | Needed? | Used for |
|---|---|---|
| OpenAI | Yes, for real AI writing | Drafts, sorting replies, searching the knowledge base |
| GoHighLevel | Yes, to send | Contacts, pipeline, notes, tasks, sending |
| Companies House | Optional, free | Confirms a firm is a limited company or LLP |
| Apollo | Optional, paid credits | Finding leads |
| Website and HeyTeam app | Needed for forms, sign-ups and usage | Send events to the addresses on the System page |

### Security

- One shared sign-in. Sessions last 7 days, and changing the password signs everyone else out.
- Ten wrong passwords in 15 minutes locks that address out until the 15 minutes pass.
- Keys saved in Settings are encrypted. The key that unlocks them is kept outside the database.
- Other systems must prove who they are with a shared secret.
- HeyTeam app events carry IDs and counts only. Anything with a name or phone number is refused.
- Uploaded customer lists are deleted after 30 days.

---

## Part 7. What it does not do yet

Know these before you present. Being upfront builds more trust than being caught out.

- **It needs other systems connected.** Without the HeyTeam app sending events, onboarding, health scores and upgrade suggestions have nothing to work from. Without GoHighLevel, replies don't arrive and nothing can be sent.
- **"Under 5 minutes" depends on people.** Until CONCIERGE earns autopilot, a reply waits for someone to approve it. Replies to prospects also wait for sending hours.
- **100 leads a week needs a higher limit.** HUNTER looks up 20 people each weekday by default, which is 100 a week *before* weak ones are dropped. Raising the limit uses more Apollo credits.
- **One shared login.** There are no separate users or roles.
- **No texts or WhatsApp** are written by the agents.
- **Content is not published** for you. Copy it out when you are happy.
- **Bugs become tasks here,** not tickets in a separate bug tracker.
- **Clean customer lists are downloaded,** then loaded into HeyTeam by a person.
- **Churn and support satisfaction** are not measured yet.
- **Cold email needs groundwork:** check that GoHighLevel allows it, and warm up a separate sending domain first.

---

## Part 8. If something goes wrong on the day

| Problem | What to do |
|---|---|
| No Walkthrough in the menu | Demo mode is off. Turn it on in **Settings**. |
| The data looks messy or used | **System → Reset demo data.** |
| Walkthrough says Finished | Click **Start again**. |
| Steps are slow | OpenAI is writing live. Say so, and keep talking. |
| A draft says OpenAI was unavailable | Use it: "This is the safety net. It fell back to a template and asked for a person." |
| Approve says "Goes out Monday" or a later time | You are outside sending hours. That is the rule working. |
| No reply after sending a test message | Wait a few seconds. Then check that CONCIERGE or SENTRY isn't paused on the Agents page. |
| No box to write as the customer | It only appears on sample contacts who haven't opted out. |
| "Too many attempts" at sign-in | Wait 15 minutes, or use a different internet connection. |
| The site won't load | Have screenshots or a screen recording ready as a backup. |

### After the presentation

- **To keep practising,** leave demo mode on.
- **To go live,** follow **Help and tour → Set up**. Turning demo mode off deletes the sample customers. Keys, settings and real contacts stay.
