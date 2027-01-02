# Running Vortiq

For owners and administrators, and for developers connecting other systems.

## Adding a business

1. Open the business selector at the top left and choose **Add a business**.
2. Work through the nine steps. Each saves to a draft, so you can stop and come back.
3. Press **Publish**. The agents only use published details.
4. Add at least one article under **Knowledge**.
5. Connect GoHighLevel under **Settings**. Each business needs its own location.
6. Run the simulation in step 9 and read what the agents wrote.
7. Press **Make it active**. It is still in dry run.
8. Turn on live sending, in step 9 or in Settings. It asks for your password and a code from your authenticator app.

The server refuses live sending until every item on the checklist is done.

## Stopping things

| To stop | Do this | Who |
|---|---|---|
| One agent | The switch on its card under Agents | Business administrator and above |
| One agent's sending, while it keeps drafting | **Simulation only** on the agent's page | Business administrator and above |
| One business | **Emergency stop** in the bar at the top | Manager and above |
| Every business | **Controls and record**, Stop everything | Owner or administrator |

A stop holds messages that are waiting. Replies, opt-outs and tasks still come in. Anything already handed to GoHighLevel has gone.

## Who can do what

| Role | Covers |
|---|---|
| Owner | Everything, including billing, budgets and erasing a business |
| Administrator | Every business, the team and going live. Not billing |
| Business administrator | Agents, knowledge, connections and rules in their businesses |
| Manager | Contacts, content, lists and approvals |
| Approver | Approvals and tasks |
| Viewer | Reading only |

Removing someone, or changing their role, applies to their next click.

## Credits

AI work uses credits, and only when it succeeds. The prices are on **Usage and billing**. When credits run out, AI work pauses. Opt-outs, tasks, approvals and anything done by hand carry on.

Warnings appear on that page as credits run low.

### Checking the figures

1. **Credits:** download the record from Usage and billing. The credits column, added up from the start, equals the credits left plus any being held.
2. **Payments:** compare the receipts with Stripe's list of invoices.
3. **AI cost:** compare the platform console with the OpenAI bill. A cost is blank when that model's price has not been supplied.

## What the figures mean

| Figure | How it is worked out |
|---|---|
| Qualified leads | Contacts scoring at or above the lowest score in that business's Settings |
| People who reply | People who replied, out of people SCRIBE has emailed |
| Positive replies | Replies sorted as Interested, last 7 days |
| Customers who got started | Accounts that reached first value, out of all accounts |
| Customers at risk | Accounts with a red health score |
| Won in the CRM | Deals GoHighLevel reported as won |
| Won, by hand | Values typed in on a contact |

On All businesses, percentages are worked out from the combined totals, never by averaging. Currencies are not added together. Sample contacts are left out.

## For developers: sending events

Each business has an address for each source on its **System** page, in this form:

`https://YOUR-SITE/webhooks/v1/CONNECTION-ID/events`

### Your product

Signed with the secret for that connection. In Node:

```js
const body = JSON.stringify({
  event_id: crypto.randomUUID(),       // reuse the same id when retrying
  event_type: 'report.generated',      // must be listed in Business setup, step 7
  occurred_at: new Date().toISOString(),
  schema_version: 1,
  subject_id: 'acc_123',               // your account id
  data: { count: 1 },                  // only ref, count, worker_count and plan are allowed
});
const t = Math.floor(Date.now() / 1000).toString();
const signature = 'sha256=' + crypto.createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
await fetch(ADDRESS, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-vortiq-timestamp': t, 'x-vortiq-signature': signature } });
```

- A request more than five minutes old is refused.
- The sign-up link adds `?ref=` to your page. Send it back as `data.ref` on `account.created`, so the account is matched to the lead.
- Names, emails and phone numbers are refused.

### Everything else

Send the secret in the `x-vortiq-secret` header.

| Source | Body |
|---|---|
| Website form, from your server | `first_name`, `email`, and optionally `last_name`, `phone`, `company`, `message` |
| GoHighLevel reply | `type: message`, `contact_id`, `email`, `channel`, `body`, `message_id` |
| GoHighLevel booking | `type: appointment`, `contact_id` |
| GoHighLevel stage change | `type: stage`, `contact_id`, `stage` |
| Support message | `account_id`, `message` |

Any GoHighLevel message can also carry `value`, `currency` and `status` (`open`, `won`, `lost` or `abandoned`) to record a deal.

Answers: 202 accepted, 401 wrong secret or signature, 404 unknown or switched off, 422 something wrong in the body. The System page shows the last error.

### HeyTeam's old addresses

`/webhooks/app`, `/webhooks/lead`, `/webhooks/ghl` and `/webhooks/support` still work with the old secret, and only reach HeyTeam. The System page shows when each was last used.

## Backups and recovery

Commands are in DEPLOY.md. Keep two things, in different places: the database and the master key. Without the key, saved connector keys have to be entered again.

These targets are proposals and need agreeing:

| | Proposed |
|---|---|
| Most data lost | 24 hours, with a nightly backup |
| Time to be running again | 4 hours |
| Restore practised | Every three months |

Nothing schedules the nightly backup yet. Encrypt the files wherever they are kept.

## Exporting and deleting

- **One business:** System, **Download everything**.
- **Delete a business:** archive it under Manage businesses, then **Erase**. Its records and keys are deleted for good. The opt-out list and the credit record stay. Old backups still hold the data until they are deleted.
- **Customer lists** uploaded for tidying are deleted after 30 days.
- **One person who asks to be deleted:** opt them out first. There is no delete button for a single contact yet, so a developer has to remove the record.

## If something goes wrong

1. **Stop it.** Use the emergency stop for the business, or for all of them.
2. **Find out what happened.** Live flow, History shows each action, its reason and a trace code. If something failed, the server log has the same code.
3. **Change the keys** if one may have leaked. Replace it at the provider, then in Settings. Connection secrets have **New secret** on the System page.
4. **Check who did what** under Controls and record.
5. **If personal data was exposed,** get legal advice at once. UK rules can require telling the ICO within 72 hours.
6. **Start again** only when the cause is fixed.
