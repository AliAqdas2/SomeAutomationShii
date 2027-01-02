# Release checklist

Each test in section 12 of the specification, with its evidence. A "No" blocks the release.

Automated tests are in `test/`. "Browser" means the running app was driven in Chromium on a scratch database. All of it ran on a developer's Mac with made-up data, **not on a staging server**.

| Test | Result | Evidence |
|---|---|---|
| Tenant isolation | Passed, one part untested | `tenant isolation: one business cannot reach another by any route`. Vector search is untested because pgvector was not available |
| Selector and group view | Passed | Browser: switching, back, refresh, guessed address, unsaved changes. `the group view adds up, and never averages percentages` |
| Permissions | Passed | `roles: each does its own job, and removal is immediate`. Browser: a viewer, and the owner of another organisation |
| Migration | Passed on sample data | Move rehearsed with matching counts and no orphans, and the backup restored. Still to do on a copy of the live database |
| Onboarding | Passed | Browser: a new roofing business went through all nine steps. `real sending needs two-step sign-in, the password, every check done, GHL and demo mode off` |
| Agent independence | Passed | `no agent of one business is told about another`, `agents are set up separately, and a new version has to be published` |
| Event routing | Passed | `events reach the business that owns the connection, once, and nobody else` |
| Guardrails | Passed | `cold outreach is blocked until the company is confirmed, then waits for quiet hours to end`, `an approval does not survive a change to the rules, and an opt-out survives deletion`, and the rules in `test/rules.test.ts` |
| Emergency stop | Passed | `emergency stop halts sending at once; replies and opt-outs carry on` |
| Billing | **No** | Passes against a stand-in for Stripe. Has to be repeated with Stripe test keys |
| Metering | Passed, one part open | `credits: parallel work cannot overspend, retries are free, failures cost nothing`. Costs have not been compared with an OpenAI bill |
| Exhausted credits | Passed | `out of credits: a labelled template for a person, opt-outs still work` |
| Privacy and resilience | **No** | Encrypted keys, export, erase and restore pass. No monitoring or scheduled backup exists yet |
| Internal proof | **No** | Phase 5. Needs HeyTeam and Inspect360 running live, with owner sign-off |

## Running the tests

`TEST_DATABASE_URL=postgres://... npm test`, pointed at an empty, throwaway database. Latest run: 46 passed, none failed.

They were also run with an ordinary database account. Rows stay separate between businesses either way. With an ordinary account, the sign-in and billing tables are protected by the app alone. With a superuser account, such as the one in the included database, work done for a business steps down to a limited role that cannot read those tables.

## Before merging

- [ ] Nadeem has agreed `IMPLEMENTATION_PLAN.md`
- [ ] Docker image builds. Docker was not available where this was written
- [ ] Move rehearsed on a copy of the live database
- [ ] Code and database changes reviewed by a second person

## Before real sending

- [ ] The go-live checklist is complete for that business
- [ ] Outreach rules and privacy notice reviewed by someone qualified
- [ ] A small first batch was sent and read

## Before real billing

- [ ] Sign-up, renewal, failed payment, upgrade, downgrade, cancellation and top-up repeated with Stripe test keys
- [ ] VAT decided and set up in Stripe
- [ ] Model prices supplied, and credit prices checked against real costs
