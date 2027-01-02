# Deploying Vortiq

**Moving the live site from the single-business version?** Read [docs/IMPLEMENTATION_PLAN.md](docs/IMPLEMENTATION_PLAN.md) first. The move changes the database, so it needs a backup.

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
5. Open the site and sign in with the default email and password. Change the password and turn on two-step sign-in under **Your account**. If the address is not `https://subagent.heyteam.ai`, set `PUBLIC_URL` in `.env`: webhook addresses, invitations and message links use it.

To start with a different sign-in, copy `.env.example` to `.env` and set `ADMIN_EMAIL` and `ADMIN_PASSWORD` before the first start. They only create the first account; changing them later does nothing.

**Without the script:** `docker compose up -d --build` does the same, minus the Caddy help. The app listens on `127.0.0.1:3100` on the server.

**To update later:** repeat steps 2 and 3. Settings and data are kept.

## 2. Set it up in the app

The first time you sign in, the app offers a tour and a setup guide that says where to get each key. Each browser remembers its own progress. **Help and tour** in the menu starts either one again.

The same steps in short, all on the **Settings** page:

1. **OpenAI:** paste the key, save, press **Test connection**.
2. **GoHighLevel:** create the pipeline first; the stage names are listed on the card. Then paste the private integration token and location ID, save and test. Use the sandbox sub-account first.
3. **Companies House** (free) checks firms automatically before cold email. **Apollo** finds leads and uses credits every weekday at 6am.
4. **System page:** give each address and its secret to whoever looks after GoHighLevel, the website and your product.
5. **Demo mode** (HeyTeam only): turn it off when you are ready for real customers. The sample data is deleted.
6. **Business setup:** finish every item on the checklist, including the legal name.
7. **Live sending:** turn it on last. It needs two-step sign-in. First confirm that GHL allows your type of cold email and that the sending domain is warmed up.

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
| Back up the data, included database | `docker compose exec -T heyteam-db pg_dump -U heyteam -Fc heyteam > backup.dump` |
| Back up the data, your own Postgres | `docker exec postgres pg_dump -U USER -Fc DBNAME > backup.dump` |
| Restore into an empty database | `docker exec -i postgres pg_restore -U USER -d DBNAME --no-owner < backup.dump` |
| Back up the master key | `docker compose cp app:/data/master.key ./master.key` |
| Forgotten password | `docker compose exec app node server/reset-password.ts someone@example.com`. It prints a new password and turns off their two-step sign-in |

Keep the two backups in different places. Saved keys are encrypted with the master key, so a restored database without it means entering the keys again. `docker compose down` is safe; `docker compose down -v` deletes everything.

**Using your existing Postgres instead:** before the first deploy, put `DATABASE_URL=postgres://user:password@host:5432/dbname` in a file called `.env` (see `.env.example`). Add `DATABASE_SSL=true` if it needs SSL. The included database then sits unused. Use `host.docker.internal` as the host for a Postgres installed on the server, or the container name for one that shares Caddy's network.

**Port 3100 already taken:** put `HOST_PORT=3101` in `.env`.

## 5. Connecting other systems

The addresses and secrets are on each business's **System** page. What to send is in [docs/OPERATOR-GUIDE.md](docs/OPERATOR-GUIDE.md).

## 6. Billing

Billing is off until Stripe is connected, and a live key is refused unless `BILLING_LIVE=true` is also set. Keep it on test keys until [docs/RELEASE_CHECKLIST.md](docs/RELEASE_CHECKLIST.md) is complete.

1. In Stripe test mode, copy the secret key into `.env` as `STRIPE_SECRET_KEY`.
2. Turn on the customer portal in Stripe, under Settings, Billing. Turn off plan changes there, because Vortiq handles them.
3. Add a webhook to `https://YOUR-SITE/webhooks/stripe` for `checkout.session.*`, `customer.subscription.*`, `invoice.*` and `charge.refunded`.
4. Copy its signing secret into `.env` as `STRIPE_WEBHOOK_SECRET`.
5. Run `docker compose up -d`. Products and prices are created in Stripe the first time each is needed.

The internal organisation, which holds HeyTeam and Inspect360, is never billed.

## 7. Where things are

| Change | File |
|---|---|
| What each agent is told | `server/prompts.ts` |
| Rules on who can be messaged and when | `server/conductor.ts` |
| What each business starts with, including upgrade rules and events | `server/templates.ts` |
| Health scoring | `server/agents/grow.ts` |
| Who may do what | `server/auth.ts` |
| Plans, credit prices and database changes | `server/migrations.ts` |
| Schedules | `server/jobs.ts` |

Run the tests with `npm test` (Node 22.18 or newer). Set `TEST_DATABASE_URL` to a throwaway database to include the full service tests.
