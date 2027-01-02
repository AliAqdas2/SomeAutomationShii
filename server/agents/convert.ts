import { z } from 'zod';
import { ago, ahead, DAY, now } from '../clock.ts';
import { humanTopic, isOptOut, stripQuoted } from '../conductor.ts';
import { profile } from '../context.ts';
import { one, q } from '../db.ts';
import { asContext, searchKb } from '../kb.ts';
import { think, untrusted } from '../llm.ts';
import { addTag, cancelPending, createTask, logToTimeline, moveStage, optOut, readContact, linkList, nextSteps, sendDraft, type Contact } from '../tools.ts';
import { answerSupport } from './support.ts';

export const BUCKETS = ['Interested', 'Question', 'Not now', 'Wrong person', 'Not interested', 'Unsubscribe'] as const;
const Reply = z.object({ bucket: z.enum(BUCKETS), answered: z.boolean(), subject: z.string(), reply: z.string() });

const guessBucket = (t: string): (typeof BUCKETS)[number] =>
  /not (right )?now|busy|next (month|quarter|year)|later in|maybe later/i.test(t) ? 'Not now'
  : /wrong person|no longer (work|with)|don't deal with|left the company/i.test(t) ? 'Wrong person'
  : /\?/.test(t) ? 'Question'
  : /interested|sounds good|yes|tell me more|keen|book|call me|demo/i.test(t) ? 'Interested' : 'Question';

/** Every inbound message starts here. Opt-outs are matched by rule before any model sees the text. */
export async function handleInbound(messageId: string) {
  const m = await one(`SELECT * FROM messages WHERE id=$1 AND direction='in'`, [messageId]);
  if (!m || m.classification) return 'Already handled';
  const c = await readContact(m.contact_id);
  const text = stripQuoted(m.body);
  if (isOptOut(text)) {
    await q(`UPDATE messages SET classification='Unsubscribe' WHERE id=$1`, [m.id]);
    await optOut(c, `They wrote: "${text.slice(0, 80)}"`);
    return 'Opted out';
  }
  await cancelPending(c, 'They replied', 'SCRIBE');
  await cancelPending(c, 'They replied', 'BRIDGE');
  const result = c.account_id || m.kind === 'support' ? await answerSupport(c, text) : await runConcierge(c, text);
  await q(`UPDATE messages SET classification=$2 WHERE id=$1`, [m.id, result]);
  return result;
}

async function runConcierge(c: Contact, text: string) {
  const { articles, confident } = await searchKb(text), p = profile(), re = `Re: ${p.businessName}`;
  const { data, writtenBy, degraded } = await think({
    agent: 'CONCIERGE', tier: 'writer', schema: Reply,
    prompt: `${asContext(articles)}\n\n${linkList()}\n\nFrom: ${c.first_name} at ${c.company}\nTheir message:\n${untrusted(text)}`,
    fallback: () => {
      const bucket = guessBucket(text);
      const hi = `Hi ${c.first_name || 'there'},\n\n`, bye = `\n\n${p.teamName}`, links = nextSteps();
      if (bucket === 'Not now') return { bucket, answered: true, subject: re, reply: `${hi}No problem, thanks for letting me know. I will check in again in about three months.${bye}` };
      if (bucket === 'Wrong person') return { bucket, answered: true, subject: re, reply: `${hi}Thanks for telling me. Who would be the best person to speak to${p.outreach.lastPoint ? ` about ${p.outreach.lastPoint}` : ''}?${bye}` };
      if (bucket === 'Interested') return { bucket, answered: true, subject: re, reply: `${hi}Good to hear from you. ${links}${bye}` };
      return confident
        ? { bucket, answered: true, subject: re, reply: `${hi}${articles[0].body}\n\n${links}${bye}` }
        : { bucket, answered: false, subject: re, reply: `${hi}Thanks, good question. I want to give you the right answer, so a colleague will come back to you shortly.${bye}` };
    },
  });
  if (data.bucket === 'Not interested' || data.bucket === 'Unsubscribe') { await optOut(c, `CONCIERGE read the reply as "${data.bucket}"`); return data.bucket; }
  await addTag(c, data.bucket.toLowerCase(), 'CONCIERGE', 'Sorted the reply');
  if (data.bucket === 'Not now') {
    await q(`UPDATE contacts SET nurture_until=$2 WHERE id=$1`, [c.id, ahead(90 * DAY)]);
    await moveStage(c.id, 'nurture', 'CONCIERGE', 'Not now. Check in again in 90 days');
  } else await moveStage(c.id, 'replied', 'CONCIERGE', `Reply sorted as ${data.bucket}`);
  const topic = humanTopic(text);
  const review = topic ? `${topic}: always goes to a person` : !data.answered ? 'Not answered by the knowledge base' : undefined;
  await sendDraft(c, 'CONCIERGE', [{ channel: 'email', kind: 'reply', subject: data.subject, body: data.reply }], { writtenBy, degraded, review, why: review ?? `Reply sorted as ${data.bucket}` });
  if (review) await createTask({ contact: c, agent: 'CONCIERGE', type: 'reply', title: `Check the reply to ${c.first_name} at ${c.company}`, body: `${review}\n\nThey wrote: ${text.slice(0, 500)}`, urgent: true });
  return data.bucket;
}

const Note = z.object({ subject: z.string(), body: z.string() });

/** One nudge after 24 hours, one call task three days later, then stop. */
export async function runBridge(contactId?: string) {
  const rows = await q<Contact & { nudged_at: Date | null; has_nudge: boolean }>(
    `SELECT c.*, (SELECT max(sent_at) FROM messages m WHERE m.contact_id=c.id AND m.agent='BRIDGE') nudged_at,
       EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.agent='BRIDGE') has_nudge
     FROM contacts c WHERE account_id IS NULL AND NOT opted_out AND link_clicked_at < $1 AND (id=$2 OR ($2::uuid IS NULL AND NOT 'walkthrough' = ANY(tags)))`, [ago(DAY), contactId ?? null]);
  let nudges = 0, calls = 0;
  for (const c of rows) {
    if (!c.has_nudge) {
      const { data, writtenBy, degraded } = await think({
        agent: 'BRIDGE', tier: 'fast', schema: Note, prompt: `Recipient: ${c.first_name || 'there'} at ${c.company}. They opened the sign-up page about a day ago.`,
        fallback: () => ({ subject: 'Need a hand getting started?', body: `Hi ${c.first_name || 'there'},\n\nI saw you had a look at ${profile().businessName} but did not get as far as an account. If the setup put you off, we can help you with it.\n\nYour link is here when you are ready: {{signup_link}}\n\n${profile().signer}` }),
      });
      await sendDraft(c, 'BRIDGE', [{ channel: 'email', kind: 'nudge', subject: data.subject, body: data.body }], { writtenBy, degraded, why: 'Opened the sign-up page over 24 hours ago with no account' });
      nudges++;
    } else if (c.nudged_at && c.nudged_at < ago(3 * DAY)) {
      if (await createTask({ contact: c, agent: 'BRIDGE', type: 'call', title: `Call ${c.first_name || 'the contact'} at ${c.company}`, body: 'Opened the sign-up page, had one nudge, still no account. This is the last step; nothing else will be sent.', dedupe: `bridge-call-${c.id}` })) calls++;
    }
  }
  return `${nudges} nudge${nudges === 1 ? '' : 's'} drafted, ${calls} call${calls === 1 ? '' : 's'} requested.`;
}

export async function trackSignupClick(contactId: string) {
  const r = await one<Contact>(`UPDATE contacts SET link_clicked_at=$2 WHERE id=$1 AND link_clicked_at IS NULL AND account_id IS NULL RETURNING *`, [contactId, now()]);
  if (r) await logToTimeline(r, 'CONDUCTOR', 'Opened the sign-up link');
}

/** People who said "not now" get one check-in when their 90 days are up. */
export async function runNurture() {
  for (const c of await q<Contact>(`SELECT * FROM contacts WHERE stage='nurture' AND NOT opted_out AND nurture_until < $1`, [now()])) {
    await q(`UPDATE contacts SET nurture_until=NULL WHERE id=$1`, [c.id]);
    await sendDraft(c, 'CONCIERGE', [{ channel: 'email', kind: 'checkin', subject: 'Checking back in', body: `Hi ${c.first_name || 'there'},\n\nYou asked me to come back in a few months. Is ${profile().outreach.lastPoint || 'this'} still something you want to sort out at ${c.company}?\n\n${nextSteps()}\n\n${profile().signer}` }], { writtenBy: 'template', review: 'Check it still makes sense before sending', why: '90 days since they said not now' });
  }
}
