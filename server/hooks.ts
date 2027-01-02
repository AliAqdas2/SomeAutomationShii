// The ways in from outside: product events, website forms, GoHighLevel, support messages, Stripe, and links inside our own emails.
// The business always comes from the connection that was used, never from what the message says.
import { createHash, createHmac } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { z } from 'zod';
import { onStripeEvent, validSignature } from './billing.ts';
import { now } from './clock.ts';
import { STAGES } from './conductor.ts';
import { config } from './config.ts';
import { ctx, profile } from './context.ts';
import { one, q, sys, sysOne } from './db.ts';
import { isUuid, limit, Problem, same, text, type Env } from './http.ts';
import { enqueue } from './queue.ts';
import { receive } from './samples.ts';
import { createContact, createTask, logToTimeline, moveStage, optOut, type Contact } from './tools.ts';
import { trackSignupClick } from './agents/convert.ts';
import { connectionSecret, inWorkspace, legacyWorkspace } from './workspaces.ts';

export const hooks = new Hono<Env>();

// What each kind of message may contain. Strict on purpose: an event carrying a name or phone number is rejected, not stored.
const Data = z.strictObject({ ref: z.uuid().optional(), count: z.number().int().min(0).max(1e9).optional(), worker_count: z.number().int().min(0).max(1e9).optional(), plan: z.string().regex(/^[a-z0-9_-]{1,40}$/).optional() }).default({});
const subject = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), when = z.iso.datetime({ offset: true });
const OldEvent = z.strictObject({ id: z.string().min(1).max(100), type: z.string().max(80), account_id: subject, occurred_at: when, data: Data });
const Event = z.strictObject({ event_id: z.string().min(1).max(100), event_type: z.string().max(80), occurred_at: when, schema_version: z.literal(1).default(1), subject_id: subject, source: z.string().regex(/^[a-z0-9_-]{1,40}$/).default('app'), connection_id: z.uuid().optional(), data: Data });
const Lead = z.object({ first_name: text(80).min(1), last_name: text(80).default(''), email: z.email().max(200), phone: text(30).optional(), company: text(160).default(''), message: text(4000).optional() });
const GhlHook = z.object({
  type: z.enum(['message', 'appointment', 'stage']).default('message'), contact_id: z.string().min(1).max(100), message_id: z.string().max(200).optional(), location_id: z.string().max(100).nullish(),
  first_name: z.string().max(200).nullish(), last_name: z.string().max(200).nullish(), email: z.string().max(200).nullish(), company: z.string().max(200).nullish(),
  channel: z.string().max(30).default('email'), body: z.string().max(20000).default(''), stage: z.string().optional(),
  value: z.coerce.number().min(0).max(1e11).optional(), currency: z.string().regex(/^[A-Z]{3}$/).optional(), status: z.enum(['open', 'won', 'lost', 'abandoned']).optional(),
});
const Support = z.object({ account_id: z.string().max(64), message: text(8000).min(1) });

async function appEvent(e: { id: string; type: string; account_id: string; occurred_at: string; data: object }, source: string) {
  if (!profile().events.types.includes(e.type)) throw new Problem(422, `This business does not use the event "${e.type}". Add it in Business setup first.`);
  const fresh = await q(`INSERT INTO events (id, source, type, account_id, payload, occurred_at) VALUES ($1,$2,$3,$4,$5,$6) ON CONFLICT (workspace_id, source, id) DO NOTHING RETURNING id`, [e.id, source, e.type, e.account_id, JSON.stringify(e.data), e.occurred_at]);
  if (fresh.length) await enqueue('event', { id: e.id, source });
  return { ok: true, duplicate: !fresh.length };
}
async function lead(body: unknown) {
  const { message, ...d } = Lead.parse(body);
  let contact = await one<Contact>(`SELECT * FROM contacts WHERE lower(email)=lower($1)`, [d.email]);
  if (!contact) {
    contact = await createContact({ ...d, source: 'website' }, 'CONDUCTOR', 'Filled in the website form');
    if (!message) await enqueue('agent', { name: 'SCRIBE', contactId: contact.id });
  } else await logToTimeline(contact, 'CONDUCTOR', 'Filled in the website form again');
  if (message) await enqueue('inbound', { messageId: await receive(contact.id, message, 'inbound', 'chat') });
  return { ok: true, contact_id: contact.id };
}
async function fromGhl(json: any) {
  const d = GhlHook.parse(json.customData ?? json), location = d.location_id ?? json.location?.id;
  if (location && config.ghl.locationId && location !== config.ghl.locationId) throw new Problem(409, 'This came from a different GoHighLevel location.');
  let contact = await one<Contact>(`SELECT * FROM contacts WHERE ghl_id=$1 OR ($2 <> '' AND lower(email)=lower($2)) ORDER BY (ghl_id=$1) DESC NULLS LAST LIMIT 1`, [d.contact_id, d.email ?? '']);
  if (!contact) contact = await createContact({ source: 'ghl', ghl_id: d.contact_id, first_name: d.first_name ?? '', last_name: d.last_name ?? '', email: d.email || null, company: d.company ?? '' }, 'CONDUCTOR', 'Arrived through GoHighLevel');
  if (d.value !== undefined && d.currency) await q(`UPDATE contacts SET deal_value=$2, deal_currency=$3, deal_source='crm', deal_won_at=CASE WHEN $4='won' THEN coalesce(deal_won_at,$5) END WHERE id=$1`, [contact.id, d.value, d.currency, d.status ?? 'open', now()]);
  if (d.type === 'appointment') {
    await moveStage(contact.id, 'call_booked', 'CONDUCTOR', 'Booked a slot on the calendar');
    const last = await one(`SELECT body FROM messages WHERE contact_id=$1 AND direction='in' ORDER BY created_at DESC LIMIT 1`, [contact.id]);
    await createTask({ contact, agent: 'CONCIERGE', type: 'call', title: `Call brief: ${contact.first_name} at ${contact.company}`, body: `${contact.company}, ${contact.company_size ?? 'unknown'} staff. ${contact.hook ?? 'No research hook.'}${last ? `\nThey last wrote: ${last.body.slice(0, 300)}` : ''}`, dedupe: `brief-${contact.id}-${now().toISOString().slice(0, 10)}` });
  } else if (d.type === 'stage') {
    const s = STAGES.find((x) => x.label.toLowerCase() === d.stage?.toLowerCase());
    if (!s) throw new Problem(422, 'Unknown stage');
    await moveStage(contact.id, s.key, 'Human (GHL)', 'Moved in GoHighLevel', true);
  } else {
    if (!d.body.trim()) throw new Problem(422, 'body is empty');
    const ext = `in:${d.message_id ?? createHash('sha256').update(`${d.contact_id}|${d.body}|${new Date().toISOString().slice(0, 13)}`).digest('hex')}`;
    if (await one(`SELECT 1 FROM messages WHERE external_id=$1`, [ext])) return { ok: true, duplicate: true };
    const id = await receive(contact.id, d.body, 'inbound', d.channel.toLowerCase());
    try { await q(`UPDATE messages SET external_id=$2 WHERE id=$1`, [id, ext]); } catch (e) { await q(`DELETE FROM messages WHERE id=$1`, [id]); if ((e as any).code === '23505') return { ok: true, duplicate: true }; throw e; }
    await enqueue('inbound', { messageId: id });
  }
  return { ok: true };
}
async function support(body: unknown) {
  const d = Support.parse(body), contact = await one(`SELECT id FROM contacts WHERE account_id=$1`, [d.account_id]);
  if (!contact) throw new Problem(404, 'No contact for that account');
  await enqueue('inbound', { messageId: await receive(contact.id, d.message, 'support', 'in_app') });
  return { ok: true };
}

// The current address. One per business and kind -------------------------------------------------------
hooks.post('/webhooks/v1/:connection/events', async (c) => {
  const id = c.req.param('connection'), raw = await c.req.text();
  const k = isUuid(id) ? await sysOne(`SELECT c.*, w.status FROM connections c JOIN workspaces w ON w.id=c.workspace_id JOIN organisations o ON o.id=w.org_id WHERE c.id=$1 AND NOT o.suspended`, [id]) : undefined;
  if (!k || !k.enabled || k.status === 'archived') throw new Problem(404, 'Not found');
  limit(`hook:${id}`, 1200, 60_000);
  const failed = async (m: string) => { await sys(`UPDATE connections SET last_error=$2, last_error_at=now() WHERE id=$1`, [id, m.slice(0, 300)]); };
  const secret = connectionSecret(k);
  if (k.kind === 'app') {
    const t = c.req.header('x-vortiq-timestamp') ?? '', sent = c.req.header('x-vortiq-signature') ?? '';
    if (!/^\d{10}$/.test(t) || !same(sent, `sha256=${createHmac('sha256', secret).update(`${t}.${raw}`).digest('hex')}`)) { await failed('Wrong or missing signature'); throw new Problem(401, 'Wrong or missing x-vortiq-signature'); }
    if (Math.abs(Date.now() / 1000 - Number(t)) > 300) { await failed('The timestamp was more than five minutes out'); throw new Problem(401, 'x-vortiq-timestamp is too old or too far ahead'); }
  } else if (!same(c.req.header('x-vortiq-secret') ?? '', secret)) { await failed('Wrong or missing secret'); throw new Problem(401, 'Wrong or missing x-vortiq-secret'); }
  try {
    const body = JSON.parse(raw);
    const r = await inWorkspace(k.workspace_id, async () => {
      if (k.kind === 'website') return lead(body); if (k.kind === 'ghl') return fromGhl(body); if (k.kind === 'support') return support(body);
      const e = Event.parse(body);
      if (e.connection_id && e.connection_id !== id) throw new Problem(409, 'connection_id does not match this address');
      return appEvent({ id: e.event_id, type: e.event_type, account_id: e.subject_id, occurred_at: e.occurred_at, data: e.data }, e.source);
    });
    await sys(`UPDATE connections SET last_ok_at=now() WHERE id=$1`, [id]);
    return c.json(r, 202);
  } catch (e) { await failed(e instanceof z.ZodError ? e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') : e instanceof Problem || e instanceof SyntaxError ? e.message : 'Server error'); throw e; }
});

// The addresses HeyTeam used before. They only ever reach HeyTeam ---------------------------------------
const legacy = (path: string, run: (raw: string, c: Context) => Promise<object>) => hooks.post(`/webhooks/${path}`, async (c) => {
  const ws = await legacyWorkspace(); if (!ws) throw new Problem(404, 'Not found');
  const raw = await c.req.text();
  return c.json(await inWorkspace(ws, async () => {
    const r = await run(raw, c);
    await q(`INSERT INTO settings (key, value) VALUES ($1, to_jsonb(now())) ON CONFLICT (workspace_id, key) DO UPDATE SET value=excluded.value`, [`old-address:${path}`]);
    return r;
  }), 202);
});
const needSecret = (c: Context) => { if (!same(c.req.header('x-webhook-secret') ?? '', config.webhookSecret)) throw new Problem(401, 'Wrong or missing x-webhook-secret'); };
legacy('app', async (raw, c) => {
  if (!same(c.req.header('x-heyteam-signature') ?? '', `sha256=${createHmac('sha256', config.webhookSecret).update(raw).digest('hex')}`)) throw new Problem(401, 'Wrong or missing x-heyteam-signature');
  return appEvent(OldEvent.parse(JSON.parse(raw)), 'app');
});
legacy('lead', async (raw, c) => { needSecret(c); return lead(JSON.parse(raw)); });
legacy('ghl', async (raw, c) => { needSecret(c); return fromGhl(JSON.parse(raw)); });
legacy('support', async (raw, c) => { needSecret(c); return support(JSON.parse(raw)); });

hooks.post('/webhooks/stripe', async (c) => {
  const raw = await c.req.text();
  if (!validSignature(raw, c.req.header('stripe-signature') ?? '')) throw new Problem(401, 'Wrong or missing stripe-signature');
  return c.json({ ok: true, result: await onStripeEvent(JSON.parse(raw)) });
});
hooks.all('/webhooks/*', () => { throw new Problem(404, 'Not found'); });

// Links in messages. Older emails carry only the contact; those were all HeyTeam's -------------------------
const visit = async (c: Context, fn: (id: string) => Promise<Response>) => {
  const id = c.req.param('id') ?? '', ws = c.req.param('ws') ?? (await legacyWorkspace());
  if (!ws || !isUuid(id) || !isUuid(ws) || !(await sysOne(`SELECT 1 FROM workspaces WHERE id=$1`, [ws]))) throw new Problem(404, 'Not found');
  return inWorkspace(ws, () => fn(id));
};
const signup = (c: Context) => visit(c, async (id) => {
  if (!config.signupUrl) throw new Problem(404, 'Not found');
  const known = await one(`SELECT 1 FROM contacts WHERE id=$1`, [id]); if (known) await trackSignupClick(id);
  const u = new URL(config.signupUrl); if (known) u.searchParams.set('ref', id);
  return c.redirect(u.href);
});
const esc = (s: string) => s.replace(/[&<>"']/g, (x) => `&#${x.charCodeAt(0)};`);
const page = (body: string) => `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>${esc(ctx().profile.businessName)} emails</title><body style="font:16px/1.6 system-ui;max-width:26rem;margin:18vh auto;padding:0 1.5rem;color:#0f1b3d">${body}`;
// Opening the page changes nothing, because mail scanners open links. The button does the work.
const ask = (c: Context) => visit(c, async () => c.html(page(`<h1 style="font-size:1.4rem">Stop messages from ${esc(profile().businessName)}?</h1><p>We will not contact you again by email, text or LinkedIn.</p><form method="post"><button style="font:inherit;font-weight:600;padding:.7rem 1.2rem;border:0;border-radius:8px;background:#0f1b3d;color:#fff">Yes, stop messages</button></form>`)));
const stop = (c: Context) => visit(c, async (id) => {
  const contact = await one<Contact>(`SELECT * FROM contacts WHERE id=$1`, [id]);
  if (contact && !contact.opted_out) await optOut(contact, 'Used the unsubscribe page');
  return c.html(page('<h1 style="font-size:1.4rem">Done</h1><p>You will not hear from us again.</p>'));
});
for (const p of ['/r/:id', '/r/:ws/:id'] as const) hooks.get(p, signup);
for (const p of ['/u/:id', '/u/:ws/:id'] as const) { hooks.get(p, ask); hooks.post(p, stop); }
