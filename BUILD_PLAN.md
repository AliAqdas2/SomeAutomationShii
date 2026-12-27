# HeyTeam AI Sales & Marketing Automation: Build Plan

Source: `AI_Sales_Marketing_Automation_Playbook_HeyTeam.pdf` (v1.0, Dec 2026). This file says what to build, with what, and in what order. Items marked **(suggestion)** are additions to the playbook.

## 1. What we are building

Eleven AI agents plus one orchestrator that move every contact through five stages (Find, Convert, Onboard, Support, Grow). GoHighLevel (GHL) is the single source of truth. Agents read and write GHL; humans only get tasks and alerts.

| Stage | Agents | Job |
|---|---|---|
| All | CONDUCTOR | Owns pipeline stage, routes work, enforces rules |
| 1 Find | HUNTER, SCRIBE, ECHO | Find and score leads, write outreach, create content |
| 2 Convert | CONCIERGE, BRIDGE | Answer replies in under 5 min, chase unfinished sign-ups |
| 3 Onboard | PILOT, ATLAS | Push accounts to activation, prepare setup data |
| 4 Support | SENTRY | Answer from the knowledge base, file good bug tickets |
| 5 Grow | PULSE, UPLIFT, ADVOCATE | Health scores, upgrade offers, reviews and referrals |

Activation ("aha") = the account offered a real job to its crew and at least one worker replied in the app.

## 2. What we use

| Need | Tool |
|---|---|
| CRM hub, pipeline, email/SMS, calendar | GoHighLevel Starter, 3 sub-accounts: HeyTeam, Inspect360, sandbox |
| Agent framework | Mastra (TypeScript on Node). See "Why Mastra" below |
| LLM | OpenAI (existing account). A small, cheap model for sorting and scoring; a flagship model for writing. Model names live in one config file |
| Embeddings | OpenAI `text-embedding-3-small` |
| Knowledge base + event store | Postgres + pgvector |
| Job queue and schedules | **(suggestion)** pg-boss on the same Postgres, so no extra infrastructure |
| Lead data | Apollo.io |
| LinkedIn | Octopus CRM, agent queues, a human sends |
| Video | HeyGen |
| Websites and forms | Replit, forms post to the GHL API |
| Product signals | HeyTeam app webhooks |

### Why Mastra, and not n8n, Make or LangGraph

| Option | Verdict | Reason |
|---|---|---|
| **Mastra** | Use | TypeScript-native, and gives agents, tools, workflows, memory and knowledge-base search in one library. Works with OpenAI out of the box. Code lives in git, so it can be tested and reviewed |
| n8n / Make | Not for the core | Fine for simple glue, but 12 agents with shared rules, approval queues and retries become hard to test and version in a visual builder. GHL workflows already cover the simple "if this, then that" triggers, so a third place for logic adds confusion |
| LangGraph | Not needed | Capable, but strongest in Python. The team and the websites are TypeScript, and Mastra covers the same ground with less setup |

Split of work: **GHL workflows** do triggers and sending (a reply arrived, a stage changed, send this email). **Mastra agents** do the thinking (classify, research, write, decide). **CONDUCTOR** (plain code) sits between them and enforces the rules.

### Architecture suggestions

1. **One Node service.** It exposes webhook endpoints (GHL and HeyTeam app), runs the scheduled jobs, and hosts all agents. Do not split into services yet.
2. **CONDUCTOR is plain code, not an LLM.** Stage changes, quiet hours, message caps and opt-outs must be deterministic. Build it as a state machine with a single `canSend(contact, channel)` gate that every outbound message passes through.
3. **Every agent action goes through one shared tool layer** (`readContact`, `addTag`, `moveStage`, `sendDraft`, `createTask`, `logToTimeline`). Logging to the GHL timeline happens inside that layer, so no agent can skip it.
4. **App events land in Postgres first, then sync to GHL** as custom fields and tags. PULSE needs the raw history; GHL only needs the current state.
5. **Make every webhook handler idempotent** (store the event ID, ignore repeats). GHL and the app will both retry.
6. **An approval queue is a core feature, not an extra.** Drafts sit as GHL tasks until a human approves. Each agent has an `autopilot` flag that is switched on only after its first batch is signed off.

## 3. Build order

Build bottom of the funnel first. Leads are wasted if onboarding leaks.

| Phase | Weeks | Build | Done when |
|---|---|---|---|
| 1. Foundations | 1–2 | GHL sub-accounts, pipeline (10 stages), custom fields. Replit forms to GHL. App webhooks. CONDUCTOR rules. Shared tool layer and timeline logging. | A test form fill and a test sign-up both show in GHL at the right stage within 1 minute |
| 2. Stop the leaks | 3–4 | PILOT, CONCIERGE, BRIDGE. Knowledge base v1 (features, pricing, top 30 questions). | A test account gets the right next-step message at each checklist step |
| 3. Fill the top | 5–6 | HUNTER, SCRIBE. Approval queue for the first 50 messages. | 100 scored leads in GHL, first 50 messages approved and sent |
| 4. Keep and grow | 7–8 | SENTRY, PULSE, UPLIFT, ADVOCATE, ATLAS, ECHO | Daily health score on every account, support bot live in-app |

Inspect360 comes after HeyTeam works. It reuses the same agents re-tuned, plus AUDITOR (savings report PDF) and STEWARD (6 to 12 month nurture).

### Start in week 1 even though it is used later

- **Register and warm up a separate sending domain.** Warm-up takes 2 to 3 weeks and SCRIBE needs it in week 5. Never send cold email from the main heyteam.ai domain.
- **Confirm GHL Starter gives full API access** during the free trial (the playbook flags this as unverified).
- **Agree the webhook list with whoever owns the HeyTeam app code.** PILOT, PULSE and UPLIFT cannot work without it.

## 4. GHL pipeline

| # | Stage | Owner |
|---|---|---|
| 1 | New lead | HUNTER |
| 2 | In sequence | SCRIBE |
| 3 | Replied | CONCIERGE |
| 4 | Call booked | Human |
| 5 | Free account | PILOT |
| 6 | Activated | PULSE |
| 7 | Paid | PULSE + UPLIFT |
| 8 | At risk | PULSE, then human |
| 9 | Advocate | ADVOCATE |
| x | Nurture / Lost (re-check in 90 days) | CONDUCTOR |

## 5. App webhooks the HeyTeam product must send

IDs and counts only. No names or phone numbers in payloads or URLs.

| Event | Used by |
|---|---|
| `account.created` | BRIDGE, PILOT |
| `company.updated` | PILOT |
| `worker.added` (with running count) | PILOT |
| `job.created` | PILOT, PULSE |
| `job.offered` | PILOT, PULSE |
| `job.offer_replied` | PILOT (activation), PULSE |
| `job.reoffered_manually` | UPLIFT |
| `quote.sent` / `invoice.sent` | PULSE, UPLIFT |
| `user.login` (daily roll-up is fine) | PULSE |
| `plan.upgraded` / `plan.downgraded` | PULSE, CONDUCTOR |

## 6. Guardrails (enforced in CONDUCTOR)

- AI drafts, humans approve anything new before autopilot.
- Opt-out removes the contact from every sequence in every channel, instantly.
- No messages 7pm to 8am local time or at weekends. Maximum 3 touches per contact per week across all channels.
- Agents never promise discounts, results, contract terms or features. Pricing questions go to a human.
- Angry customers, cancellations, billing, refunds, data deletion and legal always go to a human.
- Customer spreadsheets are never sent by email. No personal data in logs, payloads or URLs.
- Every agent action is written to the GHL timeline with what it did and why.
- UK GDPR and PECR: B2B work addresses only, opt-out link in every message.

## 7. Risks to check before building

| Risk | What to do |
|---|---|
| PECR treats sole traders and ordinary partnerships as individuals, so cold email to them needs consent | HUNTER filters to limited companies and LLPs only |
| GHL's built-in email service may not allow cold outreach to sourced lists | Check GHL's email policy. If it is not allowed, send cold email through a dedicated tool (e.g. Instantly or Smartlead) and sync replies into GHL |
| LinkedIn automation can get the account restricted | Keep the playbook's approach: small daily batches, human presses send |
| WhatsApp replies need the WhatsApp Business API with approved templates | Leave WhatsApp out of v1; use email, SMS and in-app |
| An LLM answer that is wrong about pricing or features | CONCIERGE and SENTRY answer only from the knowledge base, and hand off when nothing relevant is found |

## 8. Targets (starting points, replace with real numbers after 60 days)

| Stage | Targets |
|---|---|
| Find | 100+ qualified leads/week, 5–10% reply rate, 5+ positive replies/week, bounce under 3% |
| Convert | First response under 5 min, 40%+ positive reply to sign-up, 60%+ link click to account, 3–5 calls/week |
| Onboard | 50%+ activated in 7 days, first job offered under 48h, all stuck accounts called |
| Support | 60%+ resolved without a human, first response under 1 min, 4.5/5 satisfaction |
| Grow | 70%+ weekly active accounts, monthly churn under 3% |

## 9. Decisions needed from Nadeem

1. Sign off the founding offer ("48-Hour Crew Switch") and HUNTER's filters and scoring rules.
2. Who builds the webhooks in the HeyTeam app, and by when?
3. Which issue tracker SENTRY files bug tickets into.
4. Budget approval for Apollo, Octopus CRM, HeyGen, and GHL Starter (OpenAI is already in place).

## 10. First five tasks

1. Open the GHL trial, create the 3 sub-accounts, test the API (create contact, move stage, add note).
2. Buy and start warming the outreach domain.
3. Create the repo: Node + TypeScript + Mastra with the OpenAI provider, Postgres with pgvector and pg-boss.
4. Build the pipeline, custom fields and the Replit form to GHL connection.
5. Build CONDUCTOR's `canSend` gate and the shared tool layer with timeline logging, then the `account.created` webhook end to end.
