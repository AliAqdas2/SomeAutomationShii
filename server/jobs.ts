import { one, q } from './db.ts';
import { AGENTS, type AgentName } from './prompts.ts';
import { createTask, ghlJob, readContact, sendDue } from './tools.ts';
import { enqueue, onDeadJob, onJob } from './queue.ts';
import { ghlReady } from './config.ts';
import { creditUpkeep } from './credits.ts';
import { eachWorkspace, haltReason } from './workspaces.ts';
import { billingUpkeep } from './billing.ts';
import { runHunter, runScribe } from './agents/find.ts';
import { handleInbound, runBridge, runNurture } from './agents/convert.ts';
import { handleAppEvent, runPilotStuck } from './agents/onboard.ts';
import { runAdvocate, runPulse, runUplift, weeklySummary } from './agents/grow.ts';
import { backfillEmbeddings } from './kb.ts';

const RUN: Partial<Record<AgentName, (contactId?: string) => Promise<string>>> = {
  HUNTER: () => runHunter(), SCRIBE: runScribe, BRIDGE: runBridge, PILOT: () => runPilotStuck(), PULSE: runPulse, UPLIFT: runUplift, ADVOCATE: runAdvocate,
};
export const canRun = (n: AgentName) => n in RUN;
export async function runAgent(name: AgentName, contactId?: string) {
  const run = RUN[name];
  if (!run) throw new Error(`${name} works on demand, not on a schedule.`);
  if (!(await one(`SELECT enabled FROM agents WHERE name=$1`, [name]))?.enabled) throw new Error(`${name} is paused.`);
  const halt = await haltReason(); if (halt) throw new Error(`${halt}.`);
  const result = await run(contactId);
  await q(`UPDATE agents SET last_run_at=now(), last_result=$2 WHERE name=$1`, [name, result]);
  return result;
}
/** For schedules and queued work: a paused agent or a stopped business is not an error. */
const quietly = async (name: AgentName, contactId?: string) => {
  if (!(await haltReason()) && (await one(`SELECT enabled FROM agents WHERE name=$1`, [name]))?.enabled) await runAgent(name, contactId);
};

onJob('event', (d) => handleAppEvent(d.id, d.source));
onJob('inbound', (d) => handleInbound(d.messageId));
onJob('agent', (d) => quietly(d.name, d.contactId));
onJob('ghl', ghlJob);
onJob('ghl-sync', async (d) => { if (ghlReady()) await ghlJob({ contactId: d.contactId, op: 'contact' }); });
const WHAT: Record<string, string> = { event: 'A product event could not be processed', inbound: 'An incoming message could not be handled', agent: 'An agent could not finish its work', ghl: 'GoHighLevel could not be updated', 'ghl-sync': 'GoHighLevel could not be updated' };
onDeadJob(async (name, e, d) => {
  const contactId = d.contactId ?? (d.messageId && (await one(`SELECT contact_id FROM messages WHERE id=$1`, [d.messageId]))?.contact_id);
  const contact = contactId && (await readContact(contactId).catch(() => undefined));
  await createTask({ agent: 'CONDUCTOR', type: 'general', urgent: true, title: `${WHAT[name] ?? name}${contact ? `: ${contact.company || contact.first_name}` : ''}`, body: `It was tried several times and has stopped. Reason: ${e.message.slice(0, 300)}`, dedupe: `dead-${name}-${contactId ?? d.id ?? d.name}-${new Date().toISOString().slice(0, 10)}` });
});

/** Anything stored but not finished, for example after a restart, goes back on the queue. */
async function sweep() {
  for (const e of await q(`SELECT id, source FROM events WHERE processed_at IS NULL AND received_at BETWEEN now() - interval '1 day' AND now() - interval '15 minutes' LIMIT 200`)) await enqueue('event', { id: e.id, source: e.source });
  for (const m of await q(`SELECT id FROM messages WHERE direction='in' AND classification IS NULL AND created_at BETWEEN now() - interval '1 day' AND now() - interval '15 minutes' LIMIT 200`)) await enqueue('inbound', { messageId: m.id });
  await q(`DELETE FROM imports WHERE created_at < now() - interval '30 days' AND contact_id NOT IN (SELECT id FROM contacts WHERE is_sample)`); // customer lists are not kept
}

const each = (name: string, fn: () => Promise<unknown>) => () => eachWorkspace(name, fn);
export const CRONS = [
  { name: 'cron-send', cron: '* * * * *', run: each('sending', () => sendDue()) },
  { name: 'cron-sweep', cron: '*/15 * * * *', run: each('sweep', sweep) },
  { name: 'cron-bridge', cron: '5 * * * *', run: each('BRIDGE', () => quietly('BRIDGE')) },
  { name: 'cron-pilot', cron: '10 * * * *', run: each('PILOT', () => quietly('PILOT')) },
  { name: 'cron-hunter', cron: '0 6 * * 1-5', run: each('HUNTER', () => quietly('HUNTER')) },
  { name: 'cron-grow', cron: '0 7 * * *', run: each('growth agents', async () => { await quietly('PULSE'); await quietly('UPLIFT'); await quietly('ADVOCATE'); if (!(await haltReason())) await runNurture(); }) },
  { name: 'cron-weekly', cron: '0 8 * * 1', run: each('weekly summary', weeklySummary) },
  { name: 'cron-embeddings', cron: '30 * * * *', run: each('embeddings', backfillEmbeddings) },
  { name: 'cron-credits', cron: '20 * * * *', run: async () => { await billingUpkeep(); await creditUpkeep(); } },
];
