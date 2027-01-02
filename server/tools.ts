// The shared tool layer. Agents can only act through these functions, and each one writes the timeline itself.
import { randomUUID } from 'node:crypto';
import { config, ghlReady } from './config.ts';
import { ago, ahead, DAY, now, nextSendWindow } from './clock.ts';
import { ctx, trace } from './context.ts';
import { one, q, sysOne } from './db.ts';
import { entitlements } from './credits.ts';
import { haltReason, isSuppressed, suppress } from './workspaces.ts';
import { agentMayMove, canSend, isAnswer, riskyWording, stageLabel, type Kind, type Stage } from './conductor.ts';
import { canAutopilot, type AgentName } from './prompts.ts';
import { enqueue } from './queue.ts';
import * as ghl from './integrations/ghl.ts';

export type Contact = {
  id: string; first_name: string; last_name: string; email: string | null; phone: string | null; job_title: string | null; company: string;
  company_size: number | null; website: string | null; location: string | null; source: string; corporate_status: string; stage: Stage; stage_changed_at: Date;
  score: number | null; hook: string | null; research: string | null; opted_out: boolean; tags: string[]; account_id: string | null; plan: string | null;
  link_clicked_at: Date | null; activated_at: Date | null; nurture_until: Date | null; health_score: number | null; health_band: string | null;
  linkedin_url: string | null; ghl_id: string | null; is_sample: boolean; created_at: Date;
};

const toGhl = async (c: { id: string; is_sample: boolean }, op: object) => {
  if (ghlReady() && !c.is_sample) await enqueue('ghl', { contactId: c.id, ...op });
};

export async function readContact(id: string): Promise<Contact> {
  const c = await one<Contact>(`SELECT * FROM contacts WHERE id=$1`, [id]);
  if (!c) throw new Error('Contact not found');
  return c;
}

/** Record what was done and why, here and on the GHL timeline. */
export async function logToTimeline(c: { id: string; is_sample: boolean }, actor: string, action: string, why = '') {
  await q(`INSERT INTO timeline (contact_id, actor, action, why, at, trace) VALUES ($1,$2,$3,$4,$5,$6)`, [c.id, actor, action, why, now(), trace() ?? null]);
  await toGhl(c, { op: 'note', body: `${actor}: ${action}${why ? `\nWhy: ${why}` : ''}` });
}

const FIELDS = ['first_name', 'last_name', 'email', 'phone', 'job_title', 'linkedin_url', 'company', 'company_size', 'website', 'location', 'industry', 'source', 'corporate_status', 'score', 'score_parts', 'hook', 'research', 'account_id', 'plan', 'ghl_id', 'is_sample', 'tags'];
export async function createContact(d: Partial<Contact> & { source: string; score_parts?: object; industry?: string }, actor: string, why: string): Promise<Contact> {
  const keys = FIELDS.filter((k) => (d as any)[k] !== undefined);
  const c = (await one<Contact>(
    `INSERT INTO contacts (${keys.join(',')}, stage_changed_at, created_at) VALUES (${keys.map((_, i) => `$${i + 1}`).join(',')}, $${keys.length + 1}, $${keys.length + 1}) RETURNING *`,
    [...keys.map((k) => (d as any)[k]), now()],
  ))!;
  await logToTimeline(c, actor, 'Added to the pipeline as New lead', why);
  if (!c.is_sample && (await isSuppressed(c))) { await optOut(c, 'They opted out before'); return readContact(c.id); }
  await toGhl(c, { op: 'contact' });
  return c;
}

export async function addTag(c: Contact, tag: string, actor: string, why: string) {
  if ((await q(`UPDATE contacts SET tags = array_append(tags,$2) WHERE id=$1 AND NOT ($2 = ANY(tags)) RETURNING id`, [c.id, tag])).length) {
    await logToTimeline(c, actor, `Tagged "${tag}"`, why);
    await toGhl(c, { op: 'contact' });
  }
}

export async function moveStage(contactId: string, to: Stage, actor: string, why: string, human = false) {
  const c = await readContact(contactId);
  if (c.stage === to || (!human && !agentMayMove(c.stage, to))) return false;
  const moved = await q(`UPDATE contacts SET stage=$2, stage_changed_at=$3 WHERE id=$1 AND stage=$4 RETURNING id`, [c.id, to, now(), c.stage]);
  if (!moved.length) return false;
  await logToTimeline(c, actor, `Moved from ${stageLabel(c.stage)} to ${stageLabel(to)}`, why);
  await toGhl(c, { op: 'contact' });
  return true;
}

export async function createTask(t: { contact?: Contact; agent: string; type: 'call' | 'reply' | 'linkedin' | 'bug' | 'review' | 'general'; title: string; body?: string; urgent?: boolean; dedupe?: string; messageId?: string }) {
  const row = await one(
    `INSERT INTO tasks (contact_id, agent, type, title, body, urgent, dedupe_key, message_id, created_at, assignee) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) ON CONFLICT (workspace_id, dedupe_key) DO NOTHING RETURNING id`,
    [t.contact?.id ?? null, t.agent, t.type, t.title, t.body ?? '', t.urgent ?? false, t.dedupe ?? null, t.messageId ?? null, now(), ctx().profile.escalation || null],
  );
  if (row && t.contact) {
    await logToTimeline(t.contact, t.agent, `Created a task for a person: ${t.title}`);
    await toGhl(t.contact, { op: 'task', title: t.title, body: t.body ?? '' });
  }
  return row?.id as string | undefined;
}

export type Draft = { channel: 'email' | 'sms' | 'linkedin' | 'in_app'; kind: Kind; subject?: string; body: string; offsetDays?: number };
/** Save drafts. They wait for a person unless the agent has earned autopilot and nothing looks risky. */
export async function sendDraft(c: Contact, agent: AgentName, drafts: Draft[], o: { writtenBy: string; degraded?: string | false; review?: string; why: string }) {
  if (c.opted_out && !drafts.every((d) => d.kind === 'support_reply')) return [];
  const a = await one(`SELECT autopilot, enabled FROM agents WHERE name=$1`, [agent]);
  if (a && !a.enabled) { // paused: never write, but never lose someone who is waiting for an answer
    if (drafts.some((d) => isAnswer(d.kind))) await createTask({ contact: c, agent, type: 'reply', title: `Reply to ${c.first_name || c.company}: ${agent} is paused`, urgent: true });
    return [];
  }
  const risk = o.review ?? drafts.map((d) => riskyWording(`${d.subject ?? ''} ${d.body}`)).find(Boolean) ?? (o.degraded || undefined);
  const auto = a?.autopilot && canAutopilot(agent) && !risk && (await entitlements(ctx().ws.org_id)).autopilot;
  const seq = randomUUID();
  const ids: string[] = [];
  for (const [i, d] of drafts.entries()) {
    const row = await one(
      `INSERT INTO messages (contact_id, agent, direction, channel, kind, subject, body, status, sequence_id, step, offset_days, review_reason, written_by, created_at)
       VALUES ($1,$2,'out',$3,$4,$5,$6,'pending_approval',$7,$8,$9,$10,$11,$12) RETURNING id`,
      [c.id, agent, d.channel, d.kind, d.subject ?? null, d.body, seq, i + 1, d.offsetDays ?? 0, risk ?? null, o.writtenBy, now()],
    );
    ids.push(row.id);
  }
  await logToTimeline(c, agent, drafts.length > 1 ? `Drafted a sequence of ${drafts.length} messages` : `Drafted ${drafts[0].channel === 'in_app' ? 'an in-app message' : drafts[0].channel === 'sms' ? 'a text' : 'an email'}`, o.why);
  if (auto) await approve(ids, 'Autopilot');
  return ids;
}

const touches = async (contactId: string) =>
  (await q(`SELECT sent_at FROM messages WHERE contact_id=$1 AND direction='out' AND sent_at > $2 AND kind NOT IN ('reply','support_reply')`, [contactId, ago(8 * DAY)])).map((r) => r.sent_at as Date);

/** What canSend needs to know about the business, and which channels an owner has approved for real sending. */
const place = async () => { const { checks } = (await sysOne(`SELECT checks FROM workspaces WHERE id=$1`, [ctx().ws.id]))!; return { country: ctx().profile.country, reviewed: Boolean(checks.outreach), channels: (checks.channels ?? []) as string[] }; };
/** A link the business has not set up must never reach a customer as a dead end. */
const missingLink = (body: string) => (body.includes('{{signup_link}}') && !config.signupUrl ? 'Add a sign-up page in Settings first, or take the sign-up link out.' : body.includes('{{calendar_link}}') && !config.calendarUrl ? 'Add a booking page in Settings first, or take the booking link out.' : undefined);

/** For the model: which links it may use. */
export const linkList = () => `LINKS you may use: ${[config.signupUrl && '{{signup_link}}', config.calendarUrl && '{{calendar_link}}'].filter(Boolean).join(' and ') || 'none, do not include any link'}`;
/** For templates: how someone can take the next step, using only links that exist. */
export const nextSteps = () => [config.signupUrl && 'You can start here: {{signup_link}}', config.calendarUrl && 'If you would rather be shown round, pick a 15 minute slot: {{calendar_link}}'].filter(Boolean).join('\n\n') || 'Reply to this message and we will help you with the next step.';

/** Approve drafts. Throws with a readable reason when the rules forbid it. */
export async function approve(ids: string[], by: string, edits: Record<string, { subject?: string | null; body: string }> = {}) {
  const msgs = await q(`SELECT * FROM messages WHERE id = ANY($1) AND status='pending_approval' ORDER BY step`, [ids]);
  if (!msgs.length) throw new Error('Those messages have already been dealt with.');
  const c = await readContact(msgs[0].contact_id);
  if (msgs.some((m) => m.contact_id !== c.id)) throw new Error('Approve one contact at a time.');
  const where = await place(), { policy_version } = (await sysOne(`SELECT policy_version FROM workspaces WHERE id=$1`, [ctx().ws.id]))!;
  for (const m of msgs) {
    const check = canSend(c, m, [], now(), where), gap = missingLink(edits[m.id]?.body ?? m.body);
    if (!check.ok && check.action === 'block') throw new Error(check.reason);
    if (gap) throw new Error(gap);
  }
  for (const m of msgs) {
    const e = edits[m.id];
    const text = { subject: e?.subject ?? m.subject, body: e?.body ?? m.body };
    const at = isAnswer(m.kind) && !m.offset_days ? now() : nextSendWindow(ahead(m.offset_days * DAY));
    const linkedin = m.channel === 'linkedin';
    const ok = await q(
      `UPDATE messages SET status=$2, subject=$3, body=$4, scheduled_at=$5, approved_by=$6, approved_at=$7, policy_version=$8, review_reason=NULL WHERE id=$1 AND status='pending_approval' RETURNING id`,
      [m.id, linkedin ? 'with_human' : 'scheduled', text.subject, text.body, at, by, now(), policy_version],
    );
    if (ok.length && linkedin) await createTask({ contact: c, agent: m.agent, type: 'linkedin', title: `Send LinkedIn request to ${c.first_name} ${c.last_name}`, body: text.body, messageId: m.id });
  }
  if (by !== 'Autopilot') {
    await logToTimeline(c, by, `Approved ${msgs.length > 1 ? `${msgs.length} messages` : 'a message'} from ${msgs[0].agent}`);
  }
  if (isAnswer(msgs[0].kind)) await q(`UPDATE tasks SET status='done', done_at=$3 WHERE contact_id=$1 AND agent=$2 AND type='reply' AND status='open'`, [c.id, msgs[0].agent, now()]);
  if (msgs[0].agent === 'SCRIBE') await moveStage(c.id, 'in_sequence', 'CONDUCTOR', 'Outreach approved');
}

/** How many of an agent's messages people have approved. Sample approvals only count in demo mode. */
export async function approvedCounts(): Promise<Record<string, number>> {
  const r = await q(`SELECT m.agent, count(*)::int n FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.approved_by IS NOT NULL AND m.approved_by <> 'Autopilot' AND (NOT c.is_sample OR $1) GROUP BY 1`, [config.demoMode]);
  return Object.fromEntries(r.map((x) => [x.agent, x.n]));
}

export async function cancelPending(c: Contact, why: string, agent?: AgentName) {
  const r = await q(
    `UPDATE messages SET status='cancelled', status_reason=$2 WHERE contact_id=$1 AND direction='out' AND status IN ('pending_approval','scheduled','with_human') AND ($3::text IS NULL OR agent=$3) RETURNING id`,
    [c.id, why, agent ?? null],
  );
  if (r.length) {
    await q(`UPDATE tasks SET status='done', done_at=$2 WHERE message_id = ANY($1) AND status='open'`, [r.map((x) => x.id), now()]);
    await logToTimeline(c, 'CONDUCTOR', `Cancelled ${r.length} unsent message${r.length > 1 ? 's' : ''}`, why);
  }
}

export async function optOut(c: Contact, why: string) {
  await q(`UPDATE contacts SET opted_out=true, opted_out_at=$2, nurture_until=NULL WHERE id=$1`, [c.id, now()]);
  if (!c.is_sample) await suppress(c, why);
  await cancelPending(c, 'Opted out');
  await logToTimeline(c, 'CONDUCTOR', 'Opted out of every channel', why);
  await moveStage(c.id, 'nurture', 'CONDUCTOR', 'Opted out');
  await toGhl(c, { op: 'contact' });
}

export function renderForSending(c: Contact, m: { body: string; channel: string; kind: string }) {
  const text = m.body.replaceAll('{{signup_link}}', `${config.publicUrl}/r/${ctx().ws.id}/${c.id}`).replaceAll('{{calendar_link}}', config.calendarUrl);
  if (m.kind === 'support_reply' || m.channel === 'in_app') return text;
  const from = m.kind === 'cold' && ctx().profile.legalName ? `\n\nSent by ${ctx().profile.legalName}.` : '\n'; // people are entitled to know which company is writing
  return m.channel === 'sms' ? `${text}\nReply STOP to opt out.` : `${text}${from}\nDon't want these emails? Reply "stop" or use ${config.publicUrl}/u/${ctx().ws.id}/${c.id}`;
}

/** How long an approval lasts. The last follow-up goes eight days after the first. */
const STALE = 15 * DAY;
/** Send everything that is due. Claims each row first, so a crash can never send the same message twice. */
export async function sendDue(contactId?: string) {
  await q(`UPDATE messages SET status='failed', status_reason='Interrupted while sending. Check GHL before resending.' WHERE status='sending' AND claimed_at < now() - interval '15 minutes'`);
  let sent = 0;
  for (let i = 0; i < 50; i++) { // a busy business takes turns with the others
    if (await haltReason()) return sent; // checked before every message, so an emergency stop takes hold at once
    const m = await one(
      `UPDATE messages SET status='sending', claimed_at=now() WHERE id = (SELECT id FROM messages WHERE status='scheduled' AND scheduled_at <= $1 AND agent NOT IN (SELECT name FROM agents WHERE NOT enabled) AND (contact_id=$2 OR ($2::uuid IS NULL AND contact_id NOT IN (SELECT id FROM contacts WHERE 'walkthrough' = ANY(tags)))) ORDER BY scheduled_at LIMIT 1 FOR UPDATE SKIP LOCKED) RETURNING *`,
      [now(), contactId ?? null],
    );
    if (!m) return sent;
    const c = await readContact(m.contact_id);
    const { policy_version } = (await sysOne(`SELECT policy_version FROM workspaces WHERE id=$1`, [ctx().ws.id]))!;
    const old = m.approved_at && +now() - +m.approved_at > STALE ? 'It was approved over two weeks ago' : m.policy_version && m.policy_version !== policy_version ? 'The rules or the business profile changed after it was approved' : undefined;
    if (old && !isAnswer(m.kind)) {
      await q(`UPDATE messages SET status='pending_approval', review_reason=$2, approved_by=NULL, approved_at=NULL, offset_days=0 WHERE id=$1`, [m.id, `${old}. Please check it again.`]);
      await logToTimeline(c, 'CONDUCTOR', 'Sent a message back for approval', old);
      continue;
    }
    const gone = !c.opted_out && !c.is_sample && (await isSuppressed(c)), gap = missingLink(m.body);
    const where = await place();
    const check = gone ? { ok: false as const, action: 'block' as const, reason: 'Opted out. We never message them again.' } : gap ? { ok: false as const, action: 'block' as const, reason: gap } : canSend(c, m, await touches(c.id), now(), where);
    if (!check.ok) {
      if (check.action === 'defer') await q(`UPDATE messages SET status='scheduled', scheduled_at=$2, status_reason=$3 WHERE id=$1`, [m.id, check.until, check.reason]);
      else {
        await q(`UPDATE messages SET status='blocked', status_reason=$2 WHERE id=$1`, [m.id, check.reason]);
        await logToTimeline(c, 'CONDUCTOR', 'Blocked a message', check.reason);
      }
      continue;
    }
    const practice = (await one(`SELECT simulate FROM agents WHERE name=$1`, [m.agent]))?.simulate;
    const live = config.sendLive && ghlReady() && !c.is_sample && !practice && where.channels.includes(m.channel);
    try {
      const ext = live ? await ghl.sendMessage(c.id, { channel: m.channel, subject: m.subject, body: renderForSending(c, m) }) : null;
      const inApp = m.channel === 'in_app' && !c.is_sample;
      await q(`UPDATE messages SET status=$2, sent_at=$3, external_id=$4, status_reason=NULL WHERE id=$1`, [m.id, live || inApp ? 'sent' : 'simulated', now(), ext]);
      await logToTimeline(c, m.agent, `${live || inApp ? 'Sent' : 'Simulated sending'} ${m.subject ? `"${m.subject}"` : `a ${m.channel.replace('_', '-')} message`}`, live || inApp ? '' : c.is_sample ? 'Sample contact, nothing left the system' : practice ? `${m.agent} is in simulation, nothing left the system` : 'Dry run is on, nothing left the system');
      sent++;
    } catch (e) {
      await q(`UPDATE messages SET status='failed', status_reason=$2 WHERE id=$1`, [m.id, (e as Error).message.slice(0, 300)]);
      await createTask({ contact: c, agent: 'CONDUCTOR', type: 'general', title: `Message to ${c.company} failed to send`, body: (e as Error).message.slice(0, 300), urgent: true });
    }
  }
  return sent;
}

export async function ghlJob(d: { contactId: string; op: string; body?: string; title?: string }) {
  if (d.op === 'contact') await ghl.syncContact(d.contactId);
  if (d.op === 'note') await ghl.addNote(d.contactId, d.body!);
  if (d.op === 'task') await ghl.addTask(d.contactId, d.title!, d.body ?? '');
}
