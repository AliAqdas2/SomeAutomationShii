import { z } from 'zod';
import { ago, DAY, now } from '../clock.ts';
import { one, q } from '../db.ts';
import { think } from '../llm.ts';
import { FACTS } from '../prompts.ts';
import { createTask, logToTimeline, moveStage, sendDraft, type Contact } from '../tools.ts';

export type Usage = { logins7: number; jobs14: number; jobsPrev14: number; offers28: number; replies28: number; docs28: number };
/** Health is arithmetic, so anyone can see why an account is red. */
export function healthScore(u: Usage) {
  const parts = {
    logins: Math.min(25, u.logins7 * 5),
    jobs: Math.min(35, Math.round(u.jobs14 * 3.5)),
    crew: u.offers28 ? Math.round(25 * Math.min(1, u.replies28 / u.offers28)) : 0,
    paperwork: Math.min(15, u.docs28 * 3),
  };
  let score = parts.logins + parts.jobs + parts.crew + parts.paperwork;
  const dropped = u.jobsPrev14 >= 4 && u.jobs14 <= u.jobsPrev14 / 2;
  if (dropped) score = Math.min(score, 55);
  return { score, parts, dropped, band: score >= 65 ? 'green' : score >= 35 ? 'amber' : 'red' };
}

async function usage(accountId: string): Promise<Usage> {
  const r = await one(
    `SELECT count(*) FILTER (WHERE type='user.login' AND occurred_at > $2) logins7,
      count(*) FILTER (WHERE type='job.created' AND occurred_at > $3) jobs14,
      count(*) FILTER (WHERE type='job.created' AND occurred_at <= $3 AND occurred_at > $4) "jobsPrev14",
      count(*) FILTER (WHERE type='job.offered' AND occurred_at > $4) offers28,
      count(*) FILTER (WHERE type='job.offer_replied' AND occurred_at > $4) replies28,
      count(*) FILTER (WHERE type IN ('quote.sent','invoice.sent') AND occurred_at > $4) docs28
     FROM events WHERE account_id=$1 AND occurred_at <= $5`, [accountId, ago(7 * DAY), ago(14 * DAY), ago(28 * DAY), now()]);
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) as Usage;
}

const Msg = z.object({ subject: z.string(), body: z.string() });
const customers = (contactId?: string) => q<Contact>(
  `SELECT * FROM contacts WHERE account_id IS NOT NULL AND activated_at IS NOT NULL AND (id=$1 OR ($1::uuid IS NULL AND NOT 'walkthrough' = ANY(tags)))`, [contactId ?? null]);

export async function runPulse(contactId?: string) {
  const tally: Record<string, number> = { green: 0, amber: 0, red: 0 };
  for (const c of await customers(contactId)) {
    if (c.activated_at! > ago(7 * DAY)) continue; // too new to judge
    const h = healthScore(await usage(c.account_id!));
    tally[h.band]++;
    await q(`UPDATE contacts SET health_score=$2, health_band=$3, health_parts=$4, health_at=$5 WHERE id=$1`, [c.id, h.score, h.band, JSON.stringify({ ...h.parts, dropped: h.dropped }), now()]);
    if (h.band === c.health_band) continue; // act on changes only
    const why = h.dropped ? 'Jobs fell by half or more in two weeks' : `Health score is ${h.score} out of 100`;
    await logToTimeline(c, 'PULSE', `Health is now ${h.band}`, why);
    if (h.band === 'green') { if (c.stage === 'at_risk') await moveStage(c.id, c.plan && c.plan !== 'free' ? 'paid' : 'activated', 'PULSE', 'Usage has recovered'); continue; }
    const { data, writtenBy, degraded } = await think({
      agent: 'PULSE', tier: 'writer', schema: Msg, prompt: `${FACTS}\n\nCustomer: ${c.first_name || 'there'}, ${c.company}. ${h.band === 'red' ? 'They have almost stopped using it.' : 'They are using it less than before.'}`,
      fallback: () => ({ subject: 'How is it going?', body: `Hi ${c.first_name || 'there'},\n\nI wanted to ask how things are going with HeyTeam at ${c.company}. Is anything getting in the way, or slower than it should be?\n\nReply here, or grab a time to talk: {{calendar_link}}\n\nNadeem` }),
    });
    await sendDraft(c, 'PULSE', [{ channel: 'email', kind: 'health', subject: data.subject, body: data.body }], { writtenBy, degraded, why, review: h.band === 'red' ? 'Red account: call first, then decide whether to send' : undefined });
    if (h.band === 'red') {
      await moveStage(c.id, 'at_risk', 'PULSE', why);
      await createTask({ contact: c, agent: 'PULSE', type: 'call', urgent: true, title: `Call ${c.first_name} at ${c.company} within 24 hours`, body: `${why}. A drafted message is waiting in Approvals.`, dedupe: `pulse-red-${c.id}-${now().toISOString().slice(0, 7)}` });
    }
  }
  return `${tally.green} green, ${tally.amber} amber, ${tally.red} red.`;
}

export async function weeklySummary() {
  const r = await q(`SELECT health_band b, count(*)::int n FROM contacts WHERE health_band IS NOT NULL GROUP BY 1`);
  const n = (b: string) => r.find((x) => x.b === b)?.n ?? 0;
  const red = await q(`SELECT company FROM contacts WHERE health_band='red' ORDER BY health_score LIMIT 10`);
  await createTask({ agent: 'PULSE', type: 'review', title: 'Weekly health of the base', body: `${n('green')} green, ${n('amber')} amber, ${n('red')} red.${red.length ? `\nRed: ${red.map((x) => x.company).join(', ')}` : ''}`, dedupe: `weekly-${now().toISOString().slice(0, 10)}` });
}

/** Upgrade triggers. Nadeem approves these before UPLIFT goes on autopilot. */
export const TRIGGERS = [
  { feature: 'Auto Cover', event: 'job.reoffered_manually', atLeast: 3, did: (n: number) => `re-offered a shift by hand ${n} times this month after someone dropped out`, benefit: 'Auto Cover offers the shift to the next people on your list for you when someone cancels. It is part of the Pro plan.' },
  { feature: 'More AI quote drafts', event: 'quote.sent', atLeast: 10, did: (n: number) => `sent ${n} quotes this month`, benefit: 'You can speak the job details and get a draft quote to check, instead of typing each one. Paid plans include more of these every month.' },
];
export async function runUplift(contactId?: string) {
  let n = 0;
  for (const c of await customers(contactId)) {
    if (c.plan === 'pro' || c.opted_out || c.stage === 'at_risk' || c.health_band === 'red') continue;
    if (await one(`SELECT 1 FROM messages WHERE contact_id=$1 AND agent='UPLIFT' AND created_at > $2`, [c.id, ago(90 * DAY)])) continue;
    for (const t of TRIGGERS) {
      const { n: count } = (await one(`SELECT count(*)::int n FROM events WHERE account_id=$1 AND type=$2 AND occurred_at > $3 AND occurred_at <= $4`, [c.account_id, t.event, ago(30 * DAY), now()]))!;
      if (count < t.atLeast) continue;
      const { data, writtenBy, degraded } = await think({
        agent: 'UPLIFT', tier: 'writer', schema: Msg, prompt: `Customer: ${c.first_name || 'there'}, ${c.company}. They ${t.did(count)}.\nFACT you may use: ${t.benefit}`,
        fallback: () => ({ subject: t.feature === 'Auto Cover' ? 'Less ringing round when someone drops out' : 'Less typing on quotes', body: `Hi ${c.first_name || 'there'},\n\nI noticed your team ${t.did(count)}. That is time you probably did not have spare.\n\n${t.benefit}\n\nIf it would help, reply and I will show you how it works. If not, no problem.\n\nNadeem` }),
      });
      await sendDraft(c, 'UPLIFT', [{ channel: 'email', kind: 'offer', subject: data.subject, body: data.body }], { writtenBy, degraded, why: `They ${t.did(count)}` });
      n++; break; // one offer at a time
    }
  }
  return `${n} upgrade suggestion${n === 1 ? '' : 's'} drafted.`;
}

export async function runAdvocate(contactId?: string) {
  let n = 0;
  for (const c of await customers(contactId)) {
    if (c.health_band !== 'green' || c.opted_out || c.activated_at! > ago(30 * DAY) || c.stage === 'advocate') continue;
    if (await one(`SELECT 1 FROM messages WHERE contact_id=$1 AND (agent='ADVOCATE' OR (agent='UPLIFT' AND created_at > $2))`, [c.id, ago(14 * DAY)])) continue;
    const { data, writtenBy, degraded } = await think({
      agent: 'ADVOCATE', tier: 'writer', schema: Msg, prompt: `Customer: ${c.first_name || 'there'}, ${c.company}. Active for over 30 days with healthy usage.`,
      fallback: () => ({ subject: 'A small favour', body: `Hi ${c.first_name || 'there'},\n\nYour team has been using HeyTeam well for over a month now, so thank you.\n\nWould you be willing to leave a short Google review? A line or two about what has changed for your supervisors would help other cleaning firms decide.\n\nIf you would rather not, that is completely fine.\n\nNadeem` }),
    });
    await sendDraft(c, 'ADVOCATE', [{ channel: 'email', kind: 'advocacy', subject: data.subject, body: data.body }], { writtenBy, degraded, why: 'Active for 30 days with green health' });
    n++;
  }
  return `${n} review request${n === 1 ? '' : 's'} drafted.`;
}
