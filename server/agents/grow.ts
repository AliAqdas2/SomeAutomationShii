import { z } from 'zod';
import { ago, DAY, now } from '../clock.ts';
import { config } from '../config.ts';
import { profile } from '../context.ts';
import { one, q } from '../db.ts';
import { think } from '../llm.ts';
import { facts } from '../prompts.ts';
import { createTask, linkList, logToTimeline, moveStage, sendDraft, type Contact } from '../tools.ts';

export type Usage = { logins7: number; jobs14: number; jobsPrev14: number; offers28: number; replies28: number; docs28: number };
type Signals = { login: unknown[]; use: unknown[]; offer: unknown[]; reply: unknown[]; paperwork: unknown[] };
/** Health is arithmetic, so anyone can see why an account is red. A business that does not send some kinds of event is scored out of the rest. */
export function healthScore(u: Usage, has?: Signals) {
  const on = (k: keyof Signals) => !has || has[k].length > 0, crew = on('offer') && on('reply');
  const parts = {
    ...(on('login') && { logins: Math.min(25, u.logins7 * 5) }),
    ...(on('use') && { jobs: Math.min(35, Math.round(u.jobs14 * 3.5)) }),
    ...(crew && { crew: u.offers28 ? Math.round(25 * Math.min(1, u.replies28 / u.offers28)) : 0 }),
    ...(on('paperwork') && { paperwork: Math.min(15, u.docs28 * 3) }),
  };
  const most = (on('login') ? 25 : 0) + (on('use') ? 35 : 0) + (crew ? 25 : 0) + (on('paperwork') ? 15 : 0);
  let score = most ? Math.round((Object.values(parts).reduce((a, b) => a + b, 0) * 100) / most) : 0;
  const dropped = u.jobsPrev14 >= 4 && u.jobs14 <= u.jobsPrev14 / 2;
  if (dropped) score = Math.min(score, 55);
  return { score, parts, dropped, band: score >= 65 ? 'green' : score >= 35 ? 'amber' : 'red' };
}

async function usage(accountId: string): Promise<Usage> {
  const h = profile().health;
  const r = await one(
    `SELECT count(*) FILTER (WHERE type = ANY($6) AND occurred_at > $2) logins7,
      count(*) FILTER (WHERE type = ANY($7) AND occurred_at > $3) jobs14,
      count(*) FILTER (WHERE type = ANY($7) AND occurred_at <= $3 AND occurred_at > $4) "jobsPrev14",
      count(*) FILTER (WHERE type = ANY($8) AND occurred_at > $4) offers28,
      count(*) FILTER (WHERE type = ANY($9) AND occurred_at > $4) replies28,
      count(*) FILTER (WHERE type = ANY($10) AND occurred_at > $4) docs28
     FROM events WHERE account_id=$1 AND occurred_at <= $5`, [accountId, ago(7 * DAY), ago(14 * DAY), ago(28 * DAY), now(), h.login, h.use, h.offer, h.reply, h.paperwork]);
  return Object.fromEntries(Object.entries(r).map(([k, v]) => [k, Number(v)])) as Usage;
}

const Msg = z.object({ subject: z.string(), body: z.string() });
const customers = (contactId?: string) => q<Contact>(
  `SELECT * FROM contacts WHERE account_id IS NOT NULL AND activated_at IS NOT NULL AND (id=$1 OR ($1::uuid IS NULL AND NOT 'walkthrough' = ANY(tags)))`, [contactId ?? null]);

export async function runPulse(contactId?: string) {
  const p = profile(), tally: Record<string, number> = { green: 0, amber: 0, red: 0 };
  if (![p.health.login, p.health.use, p.health.paperwork].some((x) => x.length)) return 'No usage events are set up yet, so health cannot be scored.';
  for (const c of await customers(contactId)) {
    if (c.activated_at! > ago(7 * DAY)) continue; // too new to judge
    const h = healthScore(await usage(c.account_id!), p.health);
    tally[h.band]++;
    await q(`UPDATE contacts SET health_score=$2, health_band=$3, health_parts=$4, health_at=$5 WHERE id=$1`, [c.id, h.score, h.band, JSON.stringify({ ...h.parts, dropped: h.dropped }), now()]);
    if (h.band === c.health_band) continue; // act on changes only
    const why = h.dropped ? `${p.health.useWord} fell by half or more in two weeks` : `Health score is ${h.score} out of 100`;
    await logToTimeline(c, 'PULSE', `Health is now ${h.band}`, why);
    if (h.band === 'green') { if (c.stage === 'at_risk') await moveStage(c.id, c.plan && c.plan !== 'free' ? 'paid' : 'activated', 'PULSE', 'Usage has recovered'); continue; }
    const { data, writtenBy, degraded } = await think({
      agent: 'PULSE', tier: 'writer', schema: Msg, prompt: `${facts(p)}\n\n${linkList()}\n\nCustomer: ${c.first_name || 'there'}, ${c.company}. ${h.band === 'red' ? 'They have almost stopped using it.' : 'They are using it less than before.'}`,
      fallback: () => ({ subject: 'How is it going?', body: `Hi ${c.first_name || 'there'},\n\nI wanted to ask how things are going with ${p.businessName} at ${c.company}. Is anything getting in the way, or slower than it should be?\n\nReply here${config.calendarUrl ? ', or grab a time to talk: {{calendar_link}}' : ' and tell me.'}\n\n${p.signer}` }),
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

/** Upgrade suggestions come from the triggers in the published business profile. */
export async function runUplift(contactId?: string) {
  let n = 0; const p = profile();
  if (!p.triggers.length) return 'No upgrade triggers are set up yet.';
  for (const c of await customers(contactId)) {
    if (c.plan === 'pro' || c.opted_out || c.stage === 'at_risk' || c.health_band === 'red') continue;
    for (const t of p.triggers) {
      if (await one(`SELECT 1 FROM messages WHERE contact_id=$1 AND agent='UPLIFT' AND created_at > $2`, [c.id, ago(t.coolOffDays * DAY)])) continue;
      const { n: count } = (await one(`SELECT count(*)::int n FROM events WHERE account_id=$1 AND type=$2 AND occurred_at > $3 AND occurred_at <= $4`, [c.account_id, t.event, ago(t.windowDays * DAY), now()]))!;
      if (count < t.atLeast) continue;
      const did = t.did.replaceAll('{n}', String(count));
      const { data, writtenBy, degraded } = await think({
        agent: 'UPLIFT', tier: 'writer', schema: Msg, prompt: `Customer: ${c.first_name || 'there'}, ${c.company}. They ${did}.\nFACT you may use: ${t.benefit}`,
        fallback: () => ({ subject: t.subject, body: `Hi ${c.first_name || 'there'},\n\nI noticed your team ${did}. That is time you probably did not have spare.\n\n${t.benefit}\n\nIf it would help, reply and I will show you how it works. If not, no problem.\n\n${p.signer}` }),
      });
      await sendDraft(c, 'UPLIFT', [{ channel: 'email', kind: 'offer', subject: data.subject, body: data.body }], { writtenBy, degraded, why: `They ${did}` });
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
      fallback: () => ({ subject: 'A small favour', body: `Hi ${c.first_name || 'there'},\n\nYour team has been using ${profile().businessName} well for over a month now, so thank you.\n\nWould you be willing to leave a short Google review? A line or two about what has changed for you would help other firms decide.\n\nIf you would rather not, that is completely fine.\n\n${profile().signer}` }),
    });
    await sendDraft(c, 'ADVOCATE', [{ channel: 'email', kind: 'advocacy', subject: data.subject, body: data.body }], { writtenBy, degraded, why: 'Active for 30 days with green health' });
    n++;
  }
  return `${n} review request${n === 1 ? '' : 's'} drafted.`;
}
