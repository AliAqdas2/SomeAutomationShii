import { one, q } from './db.ts';
import { AGENTS, type AgentName } from './prompts.ts';
import { ghlJob, sendDue } from './tools.ts';
import { enqueue, onJob } from './queue.ts';
import { ghlReady } from './config.ts';
import { runHunter, runScribe } from './agents/find.ts';
import { handleInbound, runBridge, runNurture } from './agents/convert.ts';
import { handleAppEvent, runPilotStuck } from './agents/onboard.ts';
import { runAdvocate, runPulse, runUplift, weeklySummary } from './agents/grow.ts';
import { backfillEmbeddings } from './kb.ts';

const RUN: Partial<Record<AgentName, (contactId?: string) => Promise<string>>> = {
  HUNTER: () => runHunter(), SCRIBE: runScribe, BRIDGE: runBridge, PILOT: () => runPilotStuck(), PULSE: runPulse, UPLIFT: runUplift, ADVOCATE: runAdvocate,
};
export async function runAgent(name: AgentName, contactId?: string) {
  const run = RUN[name];
  if (!run) throw new Error(`${name} works on demand, not on a schedule.`);
  if (!(await one(`SELECT enabled FROM agents WHERE name=$1`, [name]))?.enabled) throw new Error(`${name} is paused.`);
  const result = await run(contactId);
  await q(`UPDATE agents SET last_run_at=now(), last_result=$2 WHERE name=$1`, [name, result]);
  return result;
}
const quietly = (name: AgentName) => async () => {
  if ((await one(`SELECT enabled FROM agents WHERE name=$1`, [name]))?.enabled) await runAgent(name);
};

onJob('event', (d) => handleAppEvent(d.id));
onJob('inbound', (d) => handleInbound(d.messageId));
onJob('agent', async (d) => { if ((await one(`SELECT enabled FROM agents WHERE name=$1`, [d.name]))?.enabled) await runAgent(d.name, d.contactId); });
onJob('ghl', ghlJob);
onJob('ghl-sync', async (d) => { if (ghlReady()) await ghlJob({ contactId: d.contactId, op: 'contact' }); });

/** Anything stored but not finished, for example after a restart, goes back on the queue. */
async function sweep() {
  for (const e of await q(`SELECT id FROM events WHERE processed_at IS NULL AND received_at < now() - interval '15 minutes' LIMIT 200`)) await enqueue('event', { id: e.id });
  for (const m of await q(`SELECT id FROM messages WHERE direction='in' AND classification IS NULL AND created_at < now() - interval '15 minutes' LIMIT 200`)) await enqueue('inbound', { messageId: m.id });
  await q(`DELETE FROM imports WHERE created_at < now() - interval '30 days' AND contact_id NOT IN (SELECT id FROM contacts WHERE is_sample)`); // customer lists are not kept
}

export const CRONS = [
  { name: 'cron-send', cron: '* * * * *', run: () => sendDue() },
  { name: 'cron-sweep', cron: '*/15 * * * *', run: sweep },
  { name: 'cron-bridge', cron: '5 * * * *', run: quietly('BRIDGE') },
  { name: 'cron-pilot', cron: '10 * * * *', run: quietly('PILOT') },
  { name: 'cron-hunter', cron: '0 6 * * 1-5', run: quietly('HUNTER') },
  { name: 'cron-grow', cron: '0 7 * * *', run: async () => { await quietly('PULSE')(); await quietly('UPLIFT')(); await quietly('ADVOCATE')(); await runNurture(); } },
  { name: 'cron-weekly', cron: '0 8 * * 1', run: weeklySummary },
  { name: 'cron-embeddings', cron: '30 * * * *', run: backfillEmbeddings },
];
export async function seedAgents() {
  for (const name of Object.keys(AGENTS)) await q(`INSERT INTO agents (name) VALUES ($1) ON CONFLICT DO NOTHING`, [name]);
}
