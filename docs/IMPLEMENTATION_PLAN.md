# Vortiq: audit, plan and move

This covers the first item in section 13 of the specification. Nadeem needs to agree it before anything is merged or deployed. Live sending and real billing are off in this build.

## Where things stand

| Phase | State |
|---|---|
| 0. Audit | Done. Findings below |
| 1. Several businesses in one system | Built and tested |
| 2. Vortiq screens and branding | Built and tested in a browser |
| 3. Agents and connections per business | Built and tested. Inspect360 starts as a draft with suggested wording that its team must check |
| 4. Plans, credits and billing | Built. Tested against a stand-in for Stripe, not Stripe itself |
| 5. Live pilots | Not started. Needs real accounts and owner sign-off |
| 6. Founding customers | Not started. Follows phase 5 |

The work is on the `vortiq` branch. The live site runs from `main` and has not been touched.

## Decisions needed from Nadeem

1. **When to move the live site.** Sending stops at the move and stays off until the go-live checks are done for HeyTeam.
2. **VAT.** Prices are shown without it. Stripe needs to be told how to charge it before real billing.
3. **Model prices.** AI cost and margin stay blank until the price of each model is supplied.
4. **Inspect360 details.** The event names and what counts as "first value" are the specification's examples. Its team needs to confirm them.
5. **Which company is responsible.** Opt-outs are shared between HeyTeam and Inspect360 by default, because both sit under one organisation.
6. **The gaps below.** Say which ones must be closed before the pilots.

## What the audit found

| Area | Before | Now |
|---|---|---|
| Data | One set of tables with no owner | Every customer table carries its business, and Postgres refuses rows from another one |
| Sign-in | One shared password | A person per account, with roles, invitations and two-step sign-in |
| Prompts and rules | HeyTeam written into the code | Each business has a profile, edited as a draft and published |
| Upgrade rule, events and first value | HeyTeam's, in the code | Part of each business's profile |
| Keys | One set | One set for each business, encrypted so a copied row cannot be opened as another's |
| Webhooks | Four addresses, one secret | An address and secret for each business and source. The old four still reach HeyTeam only |
| Scheduled work | Ran once for everyone | Runs for each business separately |
| Knowledge search | Words, or pgvector where installed | The same, limited to one business |

## How the move works

It happens when the new version first starts. Two numbered steps run inside transactions, and a version already applied is skipped.

1. Creates the "Creative Cloud" organisation, with HeyTeam and a draft Inspect360.
2. Gives every existing record to HeyTeam.
3. Turns the old dashboard password into the first person's account. The same email and password still work.
4. Locks the tables so each business sees only its own rows.

**What changes for people using it:** HeyTeam's saved keys and settings carry over. Live sending is off. Turning it back on needs two-step sign-in, the company's legal name and every item in Business setup.

**Rehearsal:** the old version was filled with sample data, moved, and started twice. Every count matched: 27 contacts, 206 messages, 485 timeline entries, 1,579 events, 29 tasks and 30 articles. No record was left without an owner. This used sample data, not a copy of the live database, so rehearse once more on a copy before the real move.

## Doing the move

On the server, in the project folder. The live database is on the shared `postgres` container, so replace `USER` and `DBNAME` with the values in `.env`.

1. Turn off live sending in Settings.
2. Stop the app, so nothing changes during the backup: `docker compose stop app`
3. Back up the database: `docker exec postgres pg_dump -U USER -Fc DBNAME > before-vortiq.dump`
4. Back up the master key: `docker compose cp app:/data/master.key ./master.key`
5. Check the backup is readable: `docker exec -i postgres pg_restore -l < before-vortiq.dump | head`
6. Note the current version: `git rev-parse HEAD`
7. Get the new version and start it: `git pull && ./deploy.sh subagent.heyteam.ai`
8. Sign in. Compare the contact, message and task counts with what you had.
9. Turn on two-step sign-in under Your account.
10. Move each connected system to its new address on the System page.

### Going back

The old version cannot read the new tables, so going back means restoring the backup. Anything recorded after the move is lost.

1. `docker compose stop app`
2. Make an empty database: `docker exec postgres createdb -U USER DBNAME_old`
3. `docker exec -i postgres pg_restore -U USER -d DBNAME_old --no-owner < before-vortiq.dump`
4. Point `DATABASE_URL` in `.env` at `DBNAME_old`.
5. `git checkout` the version noted in step 6 above, then `docker compose up -d --build`

This was rehearsed: a backup of the old version was restored and today's `main` started on it.

## What is still missing

Size is relative: small, medium or large.

| Gap against the specification | Size | Depends on |
|---|---|---|
| Automatic stop when bounces or complaints rise | Medium | Those events from GoHighLevel |
| A record of the lawful basis for contacting each person. Only the source and purpose are kept | Medium | Legal advice |
| Pipeline stages are the same ten for everyone | Large | Whether pilots need it |
| No stop for a single campaign. Pausing SCRIBE stops outreach for that business | Medium | A campaign feature |
| Agents write email, LinkedIn and in-app messages, not text or WhatsApp | Medium | Consent rules |
| Apollo credit use is not counted in Vortiq | Small | Nothing |
| Knowledge is typed in. Documents cannot be uploaded | Medium | Nothing |
| Invitations are a link to copy. Alerts show in the app only | Small | An email sender for Vortiq |
| Numeric targets on Overview are the same for every business | Small | Nothing |
| Daily agents run at UK times. Sending hours do follow each business | Small | A customer abroad |
| No outside monitoring. The server has logs and a health check | Medium | The monitoring service to use |

## Permissions to check before going live

| Service | What to confirm |
|---|---|
| GoHighLevel | A separate location for each business. The token covers contacts, conversations, messages and opportunities. The plan allows this kind of cold email |
| Apollo | The plan includes API access and allows this use of the data. Each customer brings their own |
| OpenAI | Data terms are accepted, and a spending limit is set |
| Companies House | A live key. It confirms a company exists, not that it may be contacted |
| Stripe | Test keys first. Then the steps in section 6 of DEPLOY.md |
| Domain and trademark | "Vortiq" has not been checked |
