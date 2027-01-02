// Numbered database changes. Each runs once, in a transaction, in order. Add new ones to the end and never edit an old one.
import type pg from 'pg';
import { randomUUID } from 'node:crypto';
import { TEMPLATES } from './templates.ts';

const BASELINE = `
CREATE TABLE IF NOT EXISTS contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name text NOT NULL DEFAULT '', last_name text NOT NULL DEFAULT '',
  email text, phone text, job_title text, linkedin_url text,
  company text NOT NULL DEFAULT '', company_size int, website text, location text, industry text,
  source text NOT NULL,
  corporate_status text NOT NULL DEFAULT 'unverified',
  stage text NOT NULL DEFAULT 'new_lead', stage_changed_at timestamptz NOT NULL,
  score int, score_parts jsonb, hook text, research text,
  opted_out boolean NOT NULL DEFAULT false, opted_out_at timestamptz,
  tags text[] NOT NULL DEFAULT '{}',
  account_id text UNIQUE, plan text, link_clicked_at timestamptz, activated_at timestamptz, nurture_until timestamptz,
  health_score int, health_band text, health_parts jsonb, health_at timestamptz,
  ghl_id text UNIQUE, is_sample boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS contacts_email ON contacts (lower(email)) WHERE email IS NOT NULL;
CREATE INDEX IF NOT EXISTS contacts_stage ON contacts (stage);

CREATE TABLE IF NOT EXISTS messages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  contact_id uuid NOT NULL REFERENCES contacts ON DELETE CASCADE,
  agent text, direction text NOT NULL, channel text NOT NULL, kind text NOT NULL,
  subject text, body text NOT NULL, status text NOT NULL, status_reason text,
  sequence_id uuid, step int NOT NULL DEFAULT 1, offset_days int NOT NULL DEFAULT 0,
  scheduled_at timestamptz, claimed_at timestamptz, sent_at timestamptz, review_reason text, written_by text,
  approved_by text, external_id text UNIQUE, classification text, created_at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS messages_contact ON messages (contact_id, created_at);
CREATE INDEX IF NOT EXISTS messages_status ON messages (status, scheduled_at);

CREATE TABLE IF NOT EXISTS timeline (
  id bigserial PRIMARY KEY, contact_id uuid REFERENCES contacts ON DELETE CASCADE,
  actor text NOT NULL, action text NOT NULL, why text, at timestamptz NOT NULL
);
CREATE INDEX IF NOT EXISTS timeline_contact ON timeline (contact_id, at);
CREATE INDEX IF NOT EXISTS timeline_at ON timeline (at DESC);

CREATE TABLE IF NOT EXISTS events (
  id text PRIMARY KEY, type text NOT NULL, account_id text NOT NULL, payload jsonb NOT NULL DEFAULT '{}',
  occurred_at timestamptz NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), processed_at timestamptz
);
CREATE INDEX IF NOT EXISTS events_account ON events (account_id, type, occurred_at);

CREATE TABLE IF NOT EXISTS tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid REFERENCES contacts ON DELETE CASCADE,
  message_id uuid REFERENCES messages ON DELETE CASCADE,
  agent text NOT NULL, type text NOT NULL, title text NOT NULL, body text NOT NULL DEFAULT '',
  urgent boolean NOT NULL DEFAULT false, status text NOT NULL DEFAULT 'open',
  dedupe_key text UNIQUE, created_at timestamptz NOT NULL, done_at timestamptz
);

CREATE TABLE IF NOT EXISTS agents (
  name text PRIMARY KEY, enabled boolean NOT NULL DEFAULT true, autopilot boolean NOT NULL DEFAULT false,
  last_run_at timestamptz, last_result text
);

CREATE TABLE IF NOT EXISTS kb_articles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), slug text UNIQUE, title text NOT NULL, body text NOT NULL,
  status text NOT NULL DEFAULT 'published', source text NOT NULL DEFAULT 'team', updated_at timestamptz NOT NULL DEFAULT now(),
  tsv tsvector GENERATED ALWAYS AS (setweight(to_tsvector('english', title), 'A') || setweight(to_tsvector('english', body), 'B')) STORED
);
CREATE INDEX IF NOT EXISTS kb_tsv ON kb_articles USING gin (tsv);

CREATE TABLE IF NOT EXISTS imports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), contact_id uuid REFERENCES contacts ON DELETE CASCADE,
  kind text NOT NULL, filename text NOT NULL, mapping jsonb NOT NULL, rows jsonb NOT NULL, issues jsonb NOT NULL,
  status text NOT NULL DEFAULT 'draft', created_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS content (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), kind text NOT NULL, idea text NOT NULL, title text NOT NULL, body text NOT NULL,
  status text NOT NULL DEFAULT 'draft', written_by text, is_sample boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL
);

CREATE TABLE IF NOT EXISTS settings (key text PRIMARY KEY, value jsonb NOT NULL);

CREATE TABLE IF NOT EXISTS app_keys (key text PRIMARY KEY, sealed text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now());
`;

/** People, organisations, access and money. Only platform code reads these; the business role has no access to them. */
const CONTROL = `
CREATE TABLE organisations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, internal boolean NOT NULL DEFAULT false, stopped boolean NOT NULL DEFAULT false,
  billing_state text NOT NULL DEFAULT 'none' CHECK (billing_state IN ('none','active','grace','paused')), grace_until timestamptz,
  currency text NOT NULL DEFAULT 'GBP', plan_id text, plan_version int, extra_workspaces int NOT NULL DEFAULT 0,
  stripe_customer text UNIQUE, stripe_subscription text UNIQUE, period_start timestamptz, period_end timestamptz, cancel_at_end boolean NOT NULL DEFAULT false,
  next_plan text, next_extra int, keep_workspaces uuid[] NOT NULL DEFAULT '{}', keep_users uuid[] NOT NULL DEFAULT '{}', synced_at timestamptz,
  daily_credit_limit int, shared_optout boolean NOT NULL DEFAULT false, suspended boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE workspaces (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organisations, slug text NOT NULL, name text NOT NULL, logo text,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft','active','frozen','archived')), stopped boolean NOT NULL DEFAULT false, legacy boolean NOT NULL DEFAULT false,
  template text NOT NULL, policy_version int NOT NULL DEFAULT 1, monthly_credit_cap int, checks jsonb NOT NULL DEFAULT '{}', created_at timestamptz NOT NULL DEFAULT now(), archived_at timestamptz,
  UNIQUE (org_id, slug), UNIQUE (org_id, id)
);
CREATE UNIQUE INDEX workspaces_one_legacy ON workspaces (legacy) WHERE legacy;
CREATE TABLE users (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), email text NOT NULL, name text NOT NULL, salt text NOT NULL, hash text NOT NULL,
  mfa_sealed text, mfa_on boolean NOT NULL DEFAULT false, mfa_last bigint, platform_admin boolean NOT NULL DEFAULT false, last_place text, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX users_email ON users (lower(email));
CREATE TABLE sessions (token_hash text PRIMARY KEY, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, created_at timestamptz NOT NULL DEFAULT now(), expires_at timestamptz NOT NULL);
CREATE TABLE org_members (org_id uuid NOT NULL REFERENCES organisations ON DELETE CASCADE, user_id uuid NOT NULL REFERENCES users ON DELETE CASCADE, role text NOT NULL CHECK (role IN ('owner','admin','member')), frozen boolean NOT NULL DEFAULT false, created_at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (org_id, user_id));
CREATE TABLE ws_members (
  org_id uuid NOT NULL, workspace_id uuid NOT NULL, user_id uuid NOT NULL, role text NOT NULL CHECK (role IN ('business_admin','manager','approver','viewer')), PRIMARY KEY (workspace_id, user_id),
  FOREIGN KEY (org_id, workspace_id) REFERENCES workspaces (org_id, id) ON DELETE CASCADE, FOREIGN KEY (org_id, user_id) REFERENCES org_members ON DELETE CASCADE
);
CREATE TABLE invitations (
  token_hash text PRIMARY KEY, org_id uuid NOT NULL REFERENCES organisations ON DELETE CASCADE, email text NOT NULL, org_role text NOT NULL CHECK (org_role IN ('owner','admin','member')),
  workspace_id uuid REFERENCES workspaces ON DELETE CASCADE, ws_role text, invited_by uuid REFERENCES users ON DELETE SET NULL, expires_at timestamptz NOT NULL, used_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE, kind text NOT NULL CHECK (kind IN ('app','website','ghl','support')),
  sealed text NOT NULL, enabled boolean NOT NULL DEFAULT true, last_ok_at timestamptz, last_error text, last_error_at timestamptz, UNIQUE (workspace_id, kind)
);
CREATE TABLE audit (id bigserial PRIMARY KEY, org_id uuid, workspace_id uuid, user_id uuid, who text NOT NULL, action text NOT NULL, detail jsonb NOT NULL DEFAULT '{}', at timestamptz NOT NULL DEFAULT now());
CREATE INDEX audit_org ON audit (org_id, at DESC);
/* Opt-outs are kept as fingerprints, so they survive a contact being deleted or imported again. */
CREATE TABLE suppressions (org_id uuid NOT NULL REFERENCES organisations ON DELETE CASCADE, workspace_id uuid NOT NULL REFERENCES workspaces ON DELETE CASCADE, fingerprint text NOT NULL, reason text, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace_id, fingerprint));
CREATE INDEX suppressions_org ON suppressions (org_id, fingerprint);

CREATE TABLE plans (
  id text NOT NULL, version int NOT NULL, name text NOT NULL, price_pence int, workspaces int NOT NULL, members int NOT NULL, credits int NOT NULL,
  autopilot boolean NOT NULL, group_reporting boolean NOT NULL, stripe_price text, sellable boolean NOT NULL DEFAULT true, PRIMARY KEY (id, version)
);
INSERT INTO plans (id, version, name, price_pence, workspaces, members, credits, autopilot, group_reporting, sellable) VALUES
  ('launch',1,'Launch',19900,1,3,1500,false,false,true), ('growth',1,'Growth',39900,3,10,5000,true,true,true), ('scale',1,'Scale',79900,8,25,12000,true,true,true),
  ('internal',1,'Internal testing',null,20,50,12000,true,true,false);
CREATE TABLE addons (id text PRIMARY KEY, name text NOT NULL, price_pence int NOT NULL, credits int NOT NULL DEFAULT 0, recurring boolean NOT NULL, stripe_price text);
INSERT INTO addons (id, name, price_pence, credits, recurring) VALUES ('workspace','Extra business',7900,0,true), ('credits-2000','2,000 extra credits',4900,2000,false), ('credits-5000','5,000 extra credits',11900,5000,false);
CREATE TABLE tariffs (version int PRIMARY KEY, weights jsonb NOT NULL, active_from timestamptz NOT NULL DEFAULT now());
INSERT INTO tariffs (version, weights) VALUES (1, '{"research":4,"sequence":3,"reply":1,"nudge":1,"onboarding":1,"support":2,"health":1,"offer":1,"advocacy":1,"campaign":8,"test":0}');
CREATE TABLE credit_grants (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organisations, kind text NOT NULL CHECK (kind IN ('included','topup','adjustment')),
  amount int NOT NULL CHECK (amount >= 0), remaining int NOT NULL CHECK (remaining >= 0), source_key text NOT NULL UNIQUE, expires_at timestamptz, created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX credit_grants_org ON credit_grants (org_id, expires_at);
CREATE TABLE reservations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organisations, workspace_id uuid NOT NULL REFERENCES workspaces, activity_key text NOT NULL UNIQUE,
  agent text NOT NULL, activity text NOT NULL, credits int NOT NULL, status text NOT NULL DEFAULT 'open' CHECK (status IN ('open','settled','released')), created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reservations_open ON reservations (org_id, created_at) WHERE status='open';
/* Append only. A correction is a new row. */
CREATE TABLE usage_ledger (
  id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES organisations, workspace_id uuid REFERENCES workspaces, kind text NOT NULL CHECK (kind IN ('grant','debit','release','expiry','reversal','adjustment')),
  credits int NOT NULL, agent text, activity text, activity_key text, tariff_version int, model text, tokens_in int, tokens_out int, cost numeric(12,6), currency text, fx_to_gbp numeric(12,6), trace text, note text, at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX usage_org ON usage_ledger (org_id, at DESC);
CREATE UNIQUE INDEX usage_one_debit ON usage_ledger (activity_key) WHERE kind='debit';
CREATE FUNCTION no_change() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'The ledger cannot be changed'; END $$;
CREATE TRIGGER usage_append_only BEFORE UPDATE OR DELETE ON usage_ledger FOR EACH ROW EXECUTE FUNCTION no_change();
CREATE TABLE alerts (id bigserial PRIMARY KEY, org_id uuid NOT NULL REFERENCES organisations ON DELETE CASCADE, workspace_id uuid, kind text NOT NULL, dedupe text NOT NULL UNIQUE, message text NOT NULL, at timestamptz NOT NULL DEFAULT now());
CREATE TABLE stripe_events (id text PRIMARY KEY, type text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(), done_at timestamptz);
CREATE TABLE support_access (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), org_id uuid NOT NULL REFERENCES organisations ON DELETE CASCADE, granted_by uuid REFERENCES users ON DELETE SET NULL, expires_at timestamptz NOT NULL, created_at timestamptz NOT NULL DEFAULT now());
`;

/** Tables that belong to a business. */
export const TENANT_TABLES = ['contacts', 'messages', 'timeline', 'events', 'tasks', 'agents', 'kb_articles', 'imports', 'content', 'settings', 'app_keys', 'config_versions'];
const LEGACY_TABLES = TENANT_TABLES.slice(0, -1);
const HERE = `nullif(current_setting('app.workspace_id', true), '')::uuid`;

async function tenancy(c: pg.PoolClient) {
  await c.query(CONTROL);
  const org = randomUUID(), heyteam = randomUUID(), inspect = randomUUID();
  await c.query(`INSERT INTO organisations (id, name, internal, billing_state, plan_id, plan_version, shared_optout) VALUES ($1,'Creative Cloud',true,'active','internal',1,false)`, [org]);
  await c.query(`INSERT INTO workspaces (id, org_id, slug, name, status, legacy, template) VALUES ($1,$3,'heyteam','HeyTeam','active',true,'heyteam'), ($2,$3,'inspect360','Inspect360','draft',false,'inspect360')`, [heyteam, inspect, org]);

  // Everything already here belongs to HeyTeam.
  const before: Record<string, number> = {};
  for (const t of LEGACY_TABLES) {
    before[t] = (await c.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n;
    await c.query(`ALTER TABLE ${t} ADD COLUMN workspace_id uuid`);
    await c.query(`UPDATE ${t} SET workspace_id=$1`, [heyteam]);
    await c.query(`ALTER TABLE ${t} ALTER COLUMN workspace_id SET NOT NULL, ALTER COLUMN workspace_id SET DEFAULT ${HERE}, ADD FOREIGN KEY (workspace_id) REFERENCES workspaces ON DELETE CASCADE`);
  }
  await c.query(`
    ALTER TABLE contacts ADD UNIQUE (workspace_id, id), DROP CONSTRAINT contacts_account_id_key, DROP CONSTRAINT contacts_ghl_id_key, ADD UNIQUE (workspace_id, account_id), ADD UNIQUE (workspace_id, ghl_id),
      ADD COLUMN deal_value numeric(14,2), ADD COLUMN deal_currency text, ADD COLUMN deal_won_at timestamptz, ADD COLUMN deal_source text, ADD COLUMN purpose text;
    DROP INDEX contacts_email; CREATE UNIQUE INDEX contacts_email ON contacts (workspace_id, lower(email)) WHERE email IS NOT NULL;
    DROP INDEX contacts_stage; CREATE INDEX contacts_stage ON contacts (workspace_id, stage);
    ALTER TABLE messages ADD UNIQUE (workspace_id, id), DROP CONSTRAINT messages_external_id_key, ADD UNIQUE (workspace_id, external_id), DROP CONSTRAINT messages_contact_id_fkey,
      ADD FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE, ADD COLUMN approved_at timestamptz, ADD COLUMN policy_version int;
    DROP INDEX messages_status; CREATE INDEX messages_status ON messages (workspace_id, status, scheduled_at);
    ALTER TABLE timeline DROP CONSTRAINT timeline_contact_id_fkey, ADD FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE, ADD COLUMN trace text;
    DROP INDEX timeline_at; CREATE INDEX timeline_at ON timeline (workspace_id, at DESC);
    ALTER TABLE events ADD COLUMN source text NOT NULL DEFAULT 'app', DROP CONSTRAINT events_pkey, ADD PRIMARY KEY (workspace_id, source, id);
    DROP INDEX events_account; CREATE INDEX events_account ON events (workspace_id, account_id, type, occurred_at);
    ALTER TABLE tasks DROP CONSTRAINT tasks_contact_id_fkey, DROP CONSTRAINT tasks_message_id_fkey, DROP CONSTRAINT tasks_dedupe_key_key, ADD UNIQUE (workspace_id, dedupe_key), ADD COLUMN assignee text,
      ADD FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE, ADD FOREIGN KEY (workspace_id, message_id) REFERENCES messages (workspace_id, id) ON DELETE CASCADE;
    ALTER TABLE agents DROP CONSTRAINT agents_pkey, ADD PRIMARY KEY (workspace_id, name), ADD COLUMN simulate boolean NOT NULL DEFAULT false, ADD COLUMN objective text NOT NULL DEFAULT '', ADD COLUMN instructions text NOT NULL DEFAULT '', ADD COLUMN daily_limit int, ADD COLUMN tier text, ADD COLUMN version int NOT NULL DEFAULT 1;
    ALTER TABLE kb_articles DROP CONSTRAINT kb_articles_slug_key, ADD UNIQUE (workspace_id, slug);
    ALTER TABLE imports DROP CONSTRAINT imports_contact_id_fkey, ADD FOREIGN KEY (workspace_id, contact_id) REFERENCES contacts (workspace_id, id) ON DELETE CASCADE;
    ALTER TABLE settings DROP CONSTRAINT settings_pkey, ADD PRIMARY KEY (workspace_id, key);
    ALTER TABLE app_keys DROP CONSTRAINT app_keys_pkey, ADD PRIMARY KEY (workspace_id, key), ADD COLUMN bound boolean NOT NULL DEFAULT false;
    ALTER TABLE app_keys ALTER COLUMN bound SET DEFAULT true;
    CREATE TABLE config_versions (
      workspace_id uuid NOT NULL DEFAULT ${HERE} REFERENCES workspaces ON DELETE CASCADE, kind text NOT NULL CHECK (kind IN ('profile','agent','article')), ref text NOT NULL, version int NOT NULL,
      status text NOT NULL CHECK (status IN ('draft','published','replaced')), data jsonb NOT NULL, who text NOT NULL, at timestamptz NOT NULL DEFAULT now(), PRIMARY KEY (workspace_id, kind, ref, version)
    );`);
  // The Inspect360 profile starts as a draft: a person has to read it before any agent uses it.
  await c.query(`INSERT INTO config_versions (workspace_id, kind, ref, version, status, data, who) VALUES ($1,'profile','main',1,'published',$3,'Setup'), ($2,'profile','main',1,'draft',$4,'Setup')`, [heyteam, inspect, JSON.stringify(TEMPLATES.heyteam), JSON.stringify(TEMPLATES.inspect360)]);
  // Live sending is switched off by the move. An owner turns it back on after checking.
  const wasLive = (await c.query(`DELETE FROM app_keys WHERE key='SEND_MODE' RETURNING key`)).rowCount;
  if (wasLive) await c.query(`INSERT INTO alerts (org_id, workspace_id, kind, dedupe, message) VALUES ($1,$2,'migration','live-off-after-move','Live sending was turned off while your data was moved. Check everything, then turn it back on in Settings.')`, [org, heyteam]);
  // People who already opted out stay opted out, whatever happens to their record.
  await c.query(`INSERT INTO suppressions (org_id, workspace_id, fingerprint, reason) SELECT DISTINCT $1::uuid, $2::uuid, encode(sha256(convert_to('email:' || lower(email), 'UTF8')), 'hex'), 'Opted out before the move' FROM contacts WHERE opted_out AND email IS NOT NULL`, [org, heyteam]);
  if ((await c.query(`SELECT to_regclass('heyteam_jobs.job') t`)).rows[0].t)
    await c.query(`UPDATE heyteam_jobs.job SET data = coalesce(data,'{}'::jsonb) || jsonb_build_object('ws', $1::text) WHERE name IN ('event','inbound','agent','ghl','ghl-sync') AND state IN ('created','retry')`, [heyteam]);

  for (const t of LEGACY_TABLES) {
    const n = (await c.query(`SELECT count(*)::int n FROM ${t} WHERE workspace_id=$1`, [heyteam])).rows[0].n, want = before[t] - (t === 'app_keys' ? wasLive ?? 0 : 0);
    if (n !== want) throw new Error(`Moving ${t} went wrong: ${want} rows before, ${n} after. Nothing was changed.`);
  }
  for (const t of TENANT_TABLES) await c.query(`ALTER TABLE ${t} ENABLE ROW LEVEL SECURITY; ALTER TABLE ${t} FORCE ROW LEVEL SECURITY; CREATE POLICY one_business ON ${t} USING (workspace_id = ${HERE}) WITH CHECK (workspace_id = ${HERE})`);
}

export const MIGRATIONS: [string, (c: pg.PoolClient) => Promise<unknown>][] = [
  ['001 baseline', (c) => c.query(BASELINE)],
  ['002 organisations and businesses', tenancy],
];
