import pg from 'pg';
import { config } from './config.ts';

export const pool = new pg.Pool({
  connectionString: config.databaseUrl,
  ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined,
  options: '-c search_path=heyteam,public',
  max: 10,
});
pool.on('error', (e) => console.error('database connection error:', e.message));

export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  return (await pool.query(sql, params)).rows as T[];
}
export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> {
  return (await q<T>(sql, params))[0];
}

/** True when the pgvector extension is available; otherwise search uses Postgres full text. */
export let hasVector = false;

export async function migrate() {
  for (let i = 1; ; i++) {
    try { await pool.query('SELECT 1'); break; } catch (e) {
      if (i === 20) throw new Error(`Could not reach Postgres. Check DATABASE_URL. (${(e as any).code ?? (e as Error).message})`);
      if (i === 1) console.log('Waiting for Postgres...');
      await new Promise((r) => setTimeout(r, 2000));
    }
  }
  await pool.query('CREATE SCHEMA IF NOT EXISTS heyteam');
  await pool.query(SCHEMA);
  try {
    await pool.query('CREATE EXTENSION IF NOT EXISTS vector');
    await pool.query('ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS embedding vector(1536)');
    hasVector = true;
  } catch (e) {
    console.warn('pgvector is not available, knowledge search will use full text:', (e as Error).message);
  }
}

const SCHEMA = `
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
`;
