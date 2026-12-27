import { PgBoss } from 'pg-boss';
import { config } from './config.ts';

type Handler = (data: any) => Promise<unknown>;
const handlers = new Map<string, Handler>();
let boss: PgBoss | null = null;

export const onJob = (name: string, h: Handler) => void handlers.set(name, h);

/** Queue work with retries. Before the queue starts (tests, seeding) it runs inline. */
export async function enqueue(name: string, data: object) {
  if (boss) await boss.send(name, data, { retryLimit: 5, retryDelay: 20, retryBackoff: true });
  else await handlers.get(name)?.(data);
}

export async function startQueue(crons: { name: string; cron: string; run: Handler }[]) {
  const b = new PgBoss({ connectionString: config.databaseUrl, ssl: config.databaseSsl ? { rejectUnauthorized: false } : undefined, schema: 'heyteam_jobs', max: 4 });
  b.on('error', (e: Error) => console.error('queue error:', e.message));
  await b.start();
  for (const [name, h] of handlers) {
    await b.createQueue(name);
    await b.work(name, { pollingIntervalSeconds: 1 }, async (jobs: { data: unknown }[]) => { for (const j of jobs) await h(j.data); });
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
