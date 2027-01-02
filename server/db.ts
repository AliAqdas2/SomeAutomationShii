// Two ways in. q() and one() see only the current business, enforced by Postgres itself. sys() is for accounts, access and billing.
import pg from 'pg';
import { config } from './config.ts';
import { ctx } from './context.ts';
import { MIGRATIONS, TENANT_TABLES } from './migrations.ts';

const options = { connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined, options: '-c search_path=heyteam,public' };
/** Platform connections. Never used for business data. */
export const pool = new pg.Pool({ ...options, max: 10 });
const business = new pg.Pool({ ...options, max: 10 });
for (const p of [pool, business]) p.on('error', (e) => console.error('database connection error:', e.message));
export const closeDb = async () => { await Promise.all([pool.end(), business.end()]); };

const ROLE = 'vortiq_business';
let role = '';
const bound = new WeakMap<pg.PoolClient, string>();

/** Run a query as the current business. Without one it throws; with one, rows of any other business do not exist. */
export async function q<T = any>(sql: string, params: unknown[] = []): Promise<T[]> {
  const ws = ctx().ws.id, c = await business.connect();
  let broken: Error | undefined;
  try {
    if (bound.get(c) !== ws) {
      bound.delete(c);
      if (role) await c.query(`SET ROLE ${role}`);
      await c.query(`SELECT set_config('app.workspace_id', $1, false)`, [ws]);
      bound.set(c, ws);
    }
    return (await c.query(sql, params)).rows as T[];
  } catch (e) { if (!(e as any).severity) broken = e as Error; throw e; } finally { c.release(broken); }
}
export async function one<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> { return (await q<T>(sql, params))[0]; }

export async function sys<T = any>(sql: string, params: unknown[] = []): Promise<T[]> { return (await pool.query(sql, params)).rows as T[]; }
export async function sysOne<T = any>(sql: string, params: unknown[] = []): Promise<T | undefined> { return (await sys<T>(sql, params))[0]; }
export type Run = <T = any>(sql: string, params?: unknown[]) => Promise<T[]>;
/** Several platform changes that must all happen or not at all. */
export async function tx<T>(fn: (run: Run) => Promise<T>): Promise<T> {
  const c = await pool.connect();
  let broken: Error | undefined;
  try {
    await c.query('BEGIN');
    const r = await fn(async (sql, params = []) => (await c.query(sql, params)).rows as any);
    await c.query('COMMIT'); return r;
  } catch (e) { await c.query('ROLLBACK').catch((x) => { broken = x; }); throw e; } finally { c.release(broken); }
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
  const c = await pool.connect();
  try {
    await c.query(`SELECT pg_advisory_lock(7203151)`); // two copies starting together must not both migrate
    await c.query('CREATE SCHEMA IF NOT EXISTS heyteam');
    await c.query('CREATE TABLE IF NOT EXISTS heyteam.schema_migrations (name text PRIMARY KEY, at timestamptz NOT NULL DEFAULT now())');
    const done = new Set((await c.query('SELECT name FROM schema_migrations')).rows.map((r) => r.name));
    for (const [name, run] of MIGRATIONS) {
      if (done.has(name)) continue;
      await c.query('BEGIN');
      try { await run(c); await c.query('INSERT INTO schema_migrations (name) VALUES ($1)', [name]); await c.query('COMMIT'); console.log(`Database: ${name}`); } catch (e) { await c.query('ROLLBACK'); throw e; }
    }
    try {
      await c.query('CREATE EXTENSION IF NOT EXISTS vector');
      await c.query('ALTER TABLE kb_articles ADD COLUMN IF NOT EXISTS embedding vector(1536)');
      hasVector = true;
    } catch (e) { console.warn('pgvector is not available, knowledge search will use full text:', (e as Error).message); }
    // A superuser ignores row security, so business queries step down to a role that cannot.
    const me = (await c.query(`SELECT rolsuper OR rolbypassrls AS free FROM pg_roles WHERE rolname=current_user`)).rows[0];
    if (me.free) {
      await c.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname='${ROLE}') THEN CREATE ROLE ${ROLE} NOLOGIN NOSUPERUSER NOBYPASSRLS; END IF; END $$`);
      await c.query(`GRANT ${ROLE} TO CURRENT_USER; GRANT USAGE ON SCHEMA heyteam, public TO ${ROLE}; GRANT SELECT, INSERT, UPDATE, DELETE ON ${TENANT_TABLES.join(', ')} TO ${ROLE}; GRANT USAGE ON SEQUENCE timeline_id_seq TO ${ROLE}`);
      role = ROLE;
    }
  } finally { await c.query(`SELECT pg_advisory_unlock(7203151)`).catch(() => {}); c.release(); }
}
