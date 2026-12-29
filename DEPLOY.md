# Deploying HeyTeam automation

One command starts the app and its own Postgres. Keys and other settings are entered in the browser.

## 1. Deploy

1. Point a DNS record, for example `automation.yourdomain.com`, at the EC2 address.
2. Copy the project up (run on your Mac, in this folder):

   ```sh
   rsync -av --exclude node_modules --exclude dist --exclude data --exclude .env --exclude '*.pdf' ./ ubuntu@YOUR_EC2:~/heyteam-automation/
   ```

3. On the server:

   ```sh
   cd ~/heyteam-automation && ./deploy.sh automation.yourdomain.com
   ```

4. The script prints a short block for your Caddyfile. Add it and reload Caddy.
5. Open the site and sign in with the default email and password. Change the password in **Settings → Dashboard password**, and check **Address of this site** there too: message links use it.

To start with a different sign-in, copy `.env.example` to `.env` and set `ADMIN_EMAIL` and `ADMIN_PASSWORD`. A password changed in Settings wins over the one in `.env`.

**Without the script:** `docker compose up -d --build` does the same, minus the Caddy help. The app listens on `127.0.0.1:3100` on the server.

**To update later:** repeat steps 2 and 3. Settings and data are kept.

## 2. Set it up in the app

The first time you sign in, the app offers a tour and a setup guide that says where to get each key. Each browser remembers its own progress. **Help and tour** in the menu starts either one again.

The same steps in short, all on the **Settings** page:

1. **OpenAI:** paste the key, save, press **Test connection**.
2. **GoHighLevel:** create the pipeline first; the stage names are listed on the card. Then paste the private integration token and location ID, save and test. Use the sandbox sub-account first.
3. **Companies House** (free) checks firms automatically before cold email. **Apollo** finds leads and uses credits every weekday at 6am.
4. **Webhooks:** copy the secret and give it to GoHighLevel, the website and the HeyTeam app (see below).
5. **Demo mode:** turn it off when you are ready for real customers. The sample data is deleted.
6. **Live sending:** turn it on last. First confirm that GHL allows your type of cold email and that the sending domain is warmed up.

## 3. Showing it in a meeting

Before you start: **System → Reset demo data**. Leave demo mode on. On the computer you will present from, skip or finish the welcome window first.

1. **Live flow:** press **Run a customer through** and watch the system work.
2. **Approvals:** open Harding & Sons. A pricing question was stopped for a person.
3. **Agents:** show autopilot being earned, and that CONDUCTOR cannot be switched off.
4. **Pipeline:** open a contact and send a test message as them.
5. **Walkthrough:** use the right arrow key to go through Sarah's messages one at a time.
6. **Overview:** finish on targets and customer health. All figures are made up, and the banner says so.

With OpenAI connected, steps can take several seconds because the agents are writing live.

## 4. Looking after it

| Need | Command, run on the server in this folder |
|---|---|
| See the logs | `docker compose logs -f app` |
| Back up the data | `docker compose exec -T heyteam-db pg_dump -U heyteam heyteam > backup.sql` |
| Back up the master key | `docker compose cp app:/data/master.key ./master.key` |
| Forgotten password | `docker compose exec app node server/reset-password.ts && docker compose restart app`, then sign in with the `.env` or default password |

Keep the two backups in different places. Saved keys are encrypted with the master key, so a restored database without it means entering the keys again. `docker compose down` is safe; `docker compose down -v` deletes everything.

**Using your existing Postgres instead:** before the first deploy, put `DATABASE_URL=postgres://user:password@host:5432/dbname` in a file called `.env` (see `.env.example`). Add `DATABASE_SSL=true` if it needs SSL. The included database then sits unused. Use `host.docker.internal` as the host for a Postgres installed on the server, or the container name for one that shares Caddy's network.

**Port 3100 already taken:** put `HOST_PORT=3101` in `.env`.

## 5. Connecting other systems

### What to send where

| From | To | Header | Body |
|---|---|---|---|
| Website form (from its server, not the browser) | `/webhooks/lead` | `x-webhook-secret` | `first_name`, `email`, optional `last_name`, `phone`, `company`, `message` |
| GHL: customer replied | `/webhooks/ghl` | `x-webhook-secret` | `type: message`, `contact_id`, `email`, `channel`, `body`, `message_id` |
| GHL: appointment booked | `/webhooks/ghl` | `x-webhook-secret` | `type: appointment`, `contact_id` |
| GHL: stage changed by a person | `/webhooks/ghl` | `x-webhook-secret` | `type: stage`, `contact_id`, `stage` |
| In-app support message | `/webhooks/support` | `x-webhook-secret` | `account_id`, `message` |
| HeyTeam app events | `/webhooks/app` | `x-heyteam-signature` | See below |

App events are signed. In Node:

```js
const body = JSON.stringify({
  id: crypto.randomUUID(),            // reuse the same id when retrying
  type: 'worker.added',
  account_id: 'acc_123',
  occurred_at: new Date().toISOString(),
  data: { worker_count: 4 },          // only ref, worker_count and plan are allowed
});
const signature = 'sha256=' + crypto.createHmac('sha256', WEBHOOK_SECRET).update(body).digest('hex');
await fetch(`${URL}/webhooks/app`, { method: 'POST', body, headers: { 'content-type': 'application/json', 'x-heyteam-signature': signature } });
```

- `account.created` should include `data.ref`. It arrives as `?ref=` on the sign-up page and links the account to the original lead.
- `plan.upgraded` and `plan.downgraded` need `data.plan`: `free`, `growth` or `pro`.
- The event names are listed on the System page.

## 6. Where things are

| Change | File |
|---|---|
| What each agent is told | `server/prompts.ts` |
| Rules on who can be messaged and when | `server/conductor.ts` |
| Upgrade triggers and health scoring | `server/agents/grow.ts` |
| Schedules | `server/jobs.ts` |

Run the tests with `npm test` (Node 22.18 or newer). Set `TEST_DATABASE_URL` to a throwaway database to include the full service tests.
