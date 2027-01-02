import { PgBoss } from 'pg-boss';
import { config } from './config.ts';
import { ctx, withTrace } from './context.ts';
import { inWorkspace } from './workspaces.ts';

type Handler = (data: any) => Promise<unknown>;
const handlers = new Map<string, Handler>();
let boss: PgBoss | null = null;

export const onJob = (name: string, h: Handler) => void handlers.set(name, h);

let onDead: (name: string, e: Error, data: any) => Promise<unknown> = async () => {};
/** What to do, inside the business, when a job has failed for the last time. */
export const onDeadJob = (h: typeof onDead) => { onDead = h; };

const RETRIES = 5;
/** Queue work for the current business, with retries. Before the queue starts (tests, seeding) it runs inline. */
export async function enqueue(name: string, data: object) {
  if (boss) await boss.send(name, { ...data, ws: ctx().ws.id }, { retryLimit: RETRIES, retryDelay: 20, retryBackoff: true });
  else await handlers.get(name)?.(data);
}

export async function startQueue(crons: { name: string; cron: string; run: Handler }[]) {
  const b = new PgBoss({ connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined, schema: 'heyteam_jobs', max: 4 });
  b.on('error', (e: Error) => console.error('queue error:', e.message));
  await b.start();
  for (const [name, h] of handlers) {
    await b.createQueue(name);
    await b.work(name, { pollingIntervalSeconds: 1, includeMetadata: true }, async (jobs: { id: string; data: any; retryCount: number }[]) => {
      for (const j of jobs) {
        // A job that does not say whose it is never falls through to some default business.
        if (!j.data?.ws) { console.error(`Dropped a ${name} job with no business on it`); continue; }
        await inWorkspace(j.data.ws, () => withTrace(j.id, async () => {
          try { await h(j.data); } catch (e) { console.error(`${name} failed (trace ${j.id}):`, (e as Error).message); if (j.retryCount >= RETRIES) await onDead(name, e as Error, j.data).catch((x) => console.error('dead job:', x.message)); throw e; }
        }));
      }
    });
  }
  for (const c of crons) {
    await b.createQueue(c.name);
    await b.work(c.name, { pollingIntervalSeconds: 5 }, async () => { await c.run({}); });
    await b.schedule(c.name, c.cron, {}, { tz: config.timezone });
  }
  boss = b;
}
export const queueRunning = () => boss !== null;
export const stopQueue = async () => { await boss?.stop({ graceful: true, timeout: 10_000 }); boss = null; };
