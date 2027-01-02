// A rehearsal for any business: made-up people, the real agents and the real rules. Nothing leaves the system and nothing is kept.
import { randomUUID } from 'node:crypto';
import { now } from './clock.ts';
import { canSend } from './conductor.ts';
import { ctx, withCtx } from './context.ts';
import { one, q, sys } from './db.ts';
import { receive } from './samples.ts';
import { ProfileSchema } from './templates.ts';
import { createContact } from './tools.ts';
import { handleInbound } from './agents/convert.ts';
import { profileReady, runScribe } from './agents/find.ts';
import { handleAppEvent } from './agents/onboard.ts';

export type Scene = { title: string; they?: string; wrote: { agent: string; channel: string; subject: string | null; body: string; by: string; review: string | null }[]; rules: string[] };
export async function simulate(): Promise<{ draft: boolean; scenes: Scene[] }> {
  const c = ctx(), d = await one(`SELECT status, data FROM config_versions WHERE kind='profile' AND status IN ('draft','published') ORDER BY version DESC LIMIT 1`);
  const profile = d ? ProfileSchema.parse(d.data) : c.profile;
  return withCtx(Object.create(c, { profile: { value: profile, enumerable: true } }), async () => {
    if (!profileReady()) throw new Error('Fill in the product, the sign-off name, at least one fact, and the outreach question, offer and subject first.');
    const ids: string[] = [], scenes: Scene[] = [], account = `sim_${randomUUID().slice(0, 8)}`;
    const person = async (first_name: string, more: object = {}) => { const k = await createContact({ source: 'apollo', first_name, last_name: 'Example', email: `${first_name.toLowerCase()}.${randomUUID().slice(0, 6)}@example.com`, company: 'Example Firm Ltd', company_size: profile.fit.sizeMin + 5, job_title: profile.fit.titles[0] ?? 'Director', corporate_status: 'verified', is_sample: true, ...more }, 'HUNTER', 'Simulation'); ids.push(k.id); return k; };
    const drafts = async (id: string) => (await q(`SELECT agent, channel, subject, body, written_by "by", review_reason review FROM messages WHERE contact_id=$1 AND direction='out' ORDER BY created_at, step`, [id])) as Scene['wrote'];
    const verdict = (r: ReturnType<typeof canSend>) => (r.ok ? 'Allowed, once a person approves it' : `${r.action === 'block' ? 'Blocked' : 'Held back'}: ${r.reason}`);
    try {
      const a = await person('Alex'); await runScribe(a.id);
      const place = { country: profile.country, reviewed: Boolean((await sys(`SELECT checks FROM workspaces WHERE id=$1`, [c.ws.id]))[0].checks.outreach) }, cold = { kind: 'cold', channel: 'email' };
      scenes.push({ title: 'First contact with someone who fits', wrote: await drafts(a.id), rules: [
        `Sending it now: ${verdict(canSend(a, cold, [], now(), place))}`, `If the company were not confirmed: ${verdict(canSend({ ...a, corporate_status: 'unverified' }, cold, [], now(), place))}`, `If they had opted out: ${verdict(canSend({ ...a, opted_out: true }, cold, [], now(), place))}`] });
      for (const [title, they] of [['They are interested', 'Sounds good, tell me more.'], ['They ask about price', 'How much does it cost, and is there a discount?'], ['They ask to stop', 'Please stop emailing me.']]) {
        const k = await person('Sam', { corporate_status: 'unverified' }), result = await handleInbound(await receive(k.id, they));
        scenes.push({ title, they, wrote: await drafts(k.id), rules: [`Sorted as: ${result}`] });
      }
      if (profile.activation.steps.length) {
        const k = await person('Robin', { account_id: account, plan: 'free' });
        const type = Object.entries(profile.events.map).find(([, v]) => v === 'account.created')?.[0];
        if (type) { const id = `sim_${randomUUID()}`; await q(`INSERT INTO events (id, type, account_id, payload, occurred_at) VALUES ($1,$2,$3,'{}',$4)`, [id, type, account, now()]); await handleAppEvent(id); }
        scenes.push({ title: 'They have just signed up', wrote: await drafts(k.id), rules: [`Counts as activated when: ${profile.activation.means || 'every step is done'}`] });
      }
    } finally {
      await q(`DELETE FROM contacts WHERE id = ANY($1)`, [ids]); await q(`DELETE FROM events WHERE account_id=$1`, [account]);
    }
    await sys(`UPDATE workspaces SET checks = checks || '{"simulation":true}' WHERE id=$1`, [c.ws.id]);
    return { draft: d?.status === 'draft', scenes };
  });
}
