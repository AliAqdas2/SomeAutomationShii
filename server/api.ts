import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { Hono, type Context } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { deleteCookie, getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { config, ghlReady, openaiReady, quietText } from './config.ts';
import { DAY, inSendWindow, nextSendWindow, now } from './clock.ts';
import { hasVector, one, q } from './db.ts';
import { STAGES, type Stage } from './conductor.ts';
import { AGENTS, canAutopilot, type AgentName } from './prompts.ts';
import { approve, approvedCounts, createContact, createTask, logToTimeline, moveStage, optOut, readContact, sendDue, type Contact } from './tools.ts';
import { enqueue, queueRunning } from './queue.ts';
import { backfillEmbeddings, saveArticle } from './kb.ts';
import { resetModels, think } from './llm.ts';
import { listSettings, saveSettings } from './settings.ts';
import { changePassword, firstSetup, loginOk, passwordOk, sessionStamp, setDemo, setLive, setupNeeded } from './setup.ts';
import { testApollo, testCompaniesHouse } from './integrations/prospects.ts';
import { runAgent } from './jobs.ts';
import { draftAnswer } from './agents/support.ts';
import { trackSignupClick } from './agents/convert.ts';
import { checklist, prepareImport, toCsv } from './agents/onboard.ts';
import { runEcho } from './agents/find.ts';
import { TRIGGERS } from './agents/grow.ts';
import { resetGhl, testConnection } from './integrations/ghl.ts';
import { loadSamples, receive, WALK, walkNext, walkReset, walkState } from './samples.ts';

export const app = new Hono();
class Problem extends Error { status: 400 | 401 | 403 | 404 | 409 | 422 | 429; constructor(status: Problem['status'], m: string) { super(m); this.status = status; } }
app.onError((e, c) => {
  if (e instanceof Problem) return c.json({ error: e.message }, e.status);
  if (e instanceof z.ZodError) return c.json({ error: e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') }, 422);
  if (e instanceof SyntaxError) return c.json({ error: 'That was not valid JSON' }, 400);
  if ((e as any).code === '22P02') return c.json({ error: 'Not found' }, 404); // malformed uuid
  console.error(e);
  return c.json({ error: 'Something went wrong on the server. Check the logs.' }, 500);
});
/** Turns a rule's own explanation into a 409 the screen can show. */
const rule = async <T>(p: Promise<T>) => p.catch((e) => { throw (e as any).code ? e : new Problem(409, (e as Error).message); });

app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff'); c.header('X-Frame-Options', 'DENY'); c.header('Referrer-Policy', 'same-origin');
  c.header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
});
app.use('*', bodyLimit({ maxSize: 3 * 1024 * 1024 }));
app.get('/healthz', async (c) => { try { await q('SELECT 1'); return c.json({ ok: queueRunning() }, queueRunning() ? 200 : 503); } catch { return c.json({ ok: false }, 503); } });

// Sign-in -------------------------------------------------------------------------------------------
const mac = (s: string) => createHmac('sha256', config.sessionSecret).update(s).digest('hex');
const same = (a: string, b: string) => { const h = (x: string) => createHash('sha256').update(x).digest(); return timingSafeEqual(h(a), h(b)); };
const sign = (exp: string) => mac(`session:${exp}:${sessionStamp()}`);
const signedIn = (c: Context) => { const [exp, sig] = (getCookie(c, 'session') ?? '').split('.'); return !setupNeeded() && Boolean(sig) && same(sig, sign(exp)) && Number(exp) > Date.now(); };
const startSession = (c: Context) => { const exp = String(Date.now() + 7 * DAY); setCookie(c, 'session', `${exp}.${sign(exp)}`, { httpOnly: true, sameSite: 'Strict', secure: c.req.header('x-forwarded-proto') === 'https', path: '/', maxAge: 7 * 86400 }); };
const fails = new Map<string, number[]>();
/** Ten wrong guesses in 15 minutes and that address has to wait. */
async function guarded<T>(c: Context, wrong: (e: unknown) => boolean, run: () => Promise<T>) {
  const ip = c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'local';
  const recent = (fails.get(ip) ?? []).filter((t) => t > Date.now() - 15 * 60_000);
  if (recent.length >= 10) throw new Problem(429, 'Too many attempts. Try again in 15 minutes.');
  try { const r = await run(); fails.delete(ip); return r; } catch (e) { if (wrong(e)) { if (fails.size > 5000) fails.clear(); fails.set(ip, [...recent, Date.now()]); } throw e; }
}
const needPassword = (c: Context, p: string) => guarded(c, () => true, async () => { if (!passwordOk(p)) throw new Problem(403, 'That password is not right.'); });

app.get('/api/setup', (c) => c.json({ needed: setupNeeded() }));
app.post('/api/setup', async (c) => {
  const d = z.object({ code: z.string().max(40), password: z.string().max(200), public_url: z.string().max(300), demo: z.boolean() }).parse(await c.req.json());
  await guarded(c, (e) => /setup code/.test((e as Error).message), () => rule(firstSetup({ code: d.code, password: d.password, publicUrl: d.public_url, demo: d.demo })));
  startSession(c);
  return c.json({ ok: true });
});
app.post('/api/login', async (c) => {
  const { email, password } = z.object({ email: z.string().max(200), password: z.string().max(200) }).parse(await c.req.json());
  await guarded(c, () => true, async () => { if (setupNeeded() || !loginOk(email, password)) throw new Problem(401, 'That email or password is not right.'); });
  startSession(c);
  return c.json({ ok: true });
});
app.post('/api/logout', (c) => { deleteCookie(c, 'session', { path: '/' }); return c.json({ ok: true }); });
app.use('/api/*', async (c, next) => { if (!signedIn(c)) throw new Problem(401, 'Please sign in.'); await next(); });

// Webhooks ------------------------------------------------------------------------------------------
const needSecret = (c: Context) => { if (!same(c.req.header('x-webhook-secret') ?? '', config.webhookSecret)) throw new Problem(401, 'Wrong or missing x-webhook-secret'); };

const EVENTS = ['account.created', 'company.updated', 'worker.added', 'job.created', 'job.offered', 'job.offer_replied', 'job.reoffered_manually', 'quote.sent', 'invoice.sent', 'user.login', 'plan.upgraded', 'plan.downgraded'] as const;
// Strict on purpose: a payload carrying a name or phone number is rejected, not stored.
const AppEvent = z.strictObject({
  id: z.string().min(1).max(100), type: z.enum(EVENTS), account_id: z.string().regex(/^[A-Za-z0-9_-]{1,64}$/), occurred_at: z.iso.datetime({ offset: true }),
  data: z.strictObject({ ref: z.uuid().optional(), worker_count: z.number().int().min(0).optional(), plan: z.enum(['free', 'growth', 'pro']).optional() }).default({}),
});
app.post('/webhooks/app', async (c) => {
  const raw = await c.req.text();
  const sig = `sha256=${createHmac('sha256', config.webhookSecret).update(raw).digest('hex')}`;
  if (!same(c.req.header('x-heyteam-signature') ?? '', sig)) throw new Problem(401, 'Wrong or missing x-heyteam-signature');
  const e = AppEvent.parse(JSON.parse(raw));
  const fresh = await q(`INSERT INTO events (id, type, account_id, payload, occurred_at) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (id) DO NOTHING RETURNING id`, [e.id, e.type, e.account_id, JSON.stringify(e.data), e.occurred_at]);
  if (fresh.length) await enqueue('event', { id: e.id });
  return c.json({ ok: true, duplicate: !fresh.length }, 202);
});

const text = (n: number) => z.string().trim().max(n);
const Lead = z.object({ first_name: text(80).min(1), last_name: text(80).default(''), email: z.email().max(200), phone: text(30).optional(), company: text(160).default(''), message: text(4000).optional() });
app.post('/webhooks/lead', async (c) => {
  needSecret(c);
  const { message, ...d } = Lead.parse(await c.req.json());
  let contact = await one<Contact>(`SELECT * FROM contacts WHERE lower(email)=lower($1)`, [d.email]);
  if (!contact) {
    contact = await createContact({ ...d, source: 'website' }, 'CONDUCTOR', 'Filled in the website form');
    if (!message) await enqueue('agent', { name: 'SCRIBE', contactId: contact.id });
  } else await logToTimeline(contact, 'CONDUCTOR', 'Filled in the website form again');
  if (message) await enqueue('inbound', { messageId: await receive(contact.id, message, 'inbound', 'chat') });
  return c.json({ ok: true, contact_id: contact.id }, 202);
});

const GhlHook = z.object({
  type: z.enum(['message', 'appointment', 'stage']).default('message'), contact_id: z.string().min(1).max(100), message_id: z.string().max(200).optional(),
  first_name: z.string().nullish(), last_name: z.string().nullish(), email: z.string().nullish(), company: z.string().nullish(),
  channel: z.string().max(30).default('email'), body: z.string().max(20000).default(''), stage: z.string().optional(),
});
app.post('/webhooks/ghl', async (c) => {
  needSecret(c);
  const json = (await c.req.json()) as any;
  const d = GhlHook.parse(json.customData ?? json);
  let contact = await one<Contact>(`SELECT * FROM contacts WHERE ghl_id=$1 OR ($2 <> '' AND lower(email)=lower($2)) ORDER BY (ghl_id=$1) DESC NULLS LAST LIMIT 1`, [d.contact_id, d.email ?? '']);
  if (!contact) contact = await createContact({ source: 'ghl', ghl_id: d.contact_id, first_name: d.first_name ?? '', last_name: d.last_name ?? '', email: d.email || null, company: d.company ?? '' }, 'CONDUCTOR', 'Arrived through GoHighLevel');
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
    if (await one(`SELECT 1 FROM messages WHERE external_id=$1`, [ext])) return c.json({ ok: true, duplicate: true }, 202);
    const id = await receive(contact.id, d.body, 'inbound', d.channel.toLowerCase());
    await q(`UPDATE messages SET external_id=$2 WHERE id=$1`, [id, ext]).catch(async (e) => { await q(`DELETE FROM messages WHERE id=$1`, [id]); if (e.code !== '23505') throw e; });
    await enqueue('inbound', { messageId: id });
  }
  return c.json({ ok: true }, 202);
});
app.post('/webhooks/support', async (c) => {
  needSecret(c);
  const d = z.object({ account_id: z.string().max(64), message: text(8000).min(1) }).parse(await c.req.json());
  const contact = await one(`SELECT id FROM contacts WHERE account_id=$1`, [d.account_id]);
  if (!contact) throw new Problem(404, 'No contact for that account');
  await enqueue('inbound', { messageId: await receive(contact.id, d.message, 'support', 'in_app') });
  return c.json({ ok: true }, 202);
});

// Public links in messages ---------------------------------------------------------------------------
const uuid = (s: string) => /^[0-9a-f-]{36}$/i.test(s);
app.get('/r/:id', async (c) => {
  const id = c.req.param('id');
  if (!uuid(id)) return c.redirect(config.signupUrl);
  await trackSignupClick(id);
  const u = new URL(config.signupUrl); u.searchParams.set('ref', id);
  return c.redirect(u.href);
});
const page = (body: string) => `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>HeyTeam emails</title><body style="font:16px/1.6 system-ui;max-width:26rem;margin:18vh auto;padding:0 1.5rem;color:#0f1b3d">${body}`;
// Opening the page changes nothing, because mail scanners open links. The button does the work.
app.get('/u/:id', (c) => c.html(page(`<h1 style="font-size:1.4rem">Stop messages from HeyTeam?</h1><p>We will not contact you again by email, text or LinkedIn.</p><form method="post"><button style="font:inherit;font-weight:600;padding:.7rem 1.2rem;border:0;border-radius:8px;background:#0f1b3d;color:#fff">Yes, stop messages</button></form>`)));
app.post('/u/:id', async (c) => {
  const id = c.req.param('id');
  const contact = uuid(id) ? await one<Contact>(`SELECT * FROM contacts WHERE id=$1`, [id]) : undefined;
  if (contact && !contact.opted_out) await optOut(contact, 'Used the unsubscribe page');
  return c.html(page('<h1 style="font-size:1.4rem">Done</h1><p>You will not hear from us again.</p>'));
});

// Dashboard ------------------------------------------------------------------------------------------
app.get('/api/me', (c) => c.json({ demo: config.demoMode, live: config.sendLive && ghlReady(), openai: openaiReady() }));

const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : null);
async function metrics() {
  const r = (await one(`
    WITH out1 AS (SELECT DISTINCT contact_id FROM messages WHERE agent='SCRIBE' AND sent_at IS NOT NULL),
    inb AS (SELECT * FROM messages WHERE direction='in'),
    resp AS (SELECT i.kind, extract(epoch FROM (SELECT min(o.sent_at) FROM messages o WHERE o.contact_id=i.contact_id AND o.direction='out' AND o.kind IN ('reply','support_reply') AND o.sent_at >= i.created_at) - i.created_at)/60 AS mins FROM inb i),
    acc AS (SELECT c.*, (SELECT min(occurred_at) FROM events e WHERE e.account_id=c.account_id AND type='account.created') AS born, (SELECT min(occurred_at) FROM events e WHERE e.account_id=c.account_id AND type='job.offered') AS offered FROM contacts c WHERE account_id IS NOT NULL)
    SELECT
      (SELECT count(*) FROM contacts WHERE source='apollo' AND created_at > $1) leads,
      (SELECT count(*) FROM out1) contacted,
      (SELECT count(*) FROM out1 WHERE contact_id IN (SELECT contact_id FROM inb WHERE kind <> 'support')) replied,
      (SELECT count(*) FROM inb WHERE classification='Interested' AND created_at > $1) positive,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY mins) FROM resp WHERE kind <> 'support' AND mins IS NOT NULL) respond,
      (SELECT count(DISTINCT contact_id) FROM inb WHERE classification='Interested') keen,
      (SELECT count(DISTINCT i.contact_id) FROM inb i JOIN contacts c ON c.id=i.contact_id WHERE classification='Interested' AND c.account_id IS NOT NULL) keen_joined,
      (SELECT count(*) FROM contacts WHERE link_clicked_at IS NOT NULL) clicked,
      (SELECT count(*) FROM contacts WHERE link_clicked_at IS NOT NULL AND account_id IS NOT NULL) clicked_joined,
      (SELECT count(*) FROM timeline WHERE action LIKE '%to Call booked' AND at > $1) calls,
      (SELECT count(*) FROM acc WHERE born < $1) accs,
      (SELECT count(*) FROM acc WHERE born < $1 AND activated_at < born + interval '7 days') quick,
      (SELECT percentile_cont(0.5) WITHIN GROUP (ORDER BY extract(epoch FROM offered - born)/3600) FROM acc WHERE offered IS NOT NULL) offer_hours,
      (SELECT count(*) FROM inb WHERE classification IN ('Support question','Bug','Needs a person')) support,
      (SELECT count(*) FROM inb WHERE classification='Support question') support_auto,
      (SELECT count(*) FROM acc) all_accs,
      (SELECT count(DISTINCT account_id) FROM events WHERE type='user.login' AND occurred_at > $1) active`, [new Date(Date.now() - 7 * DAY)]))!;
  const n = Object.fromEntries(Object.entries(r).map(([k, v]) => [k, v === null ? null : Number(v)])) as Record<string, number | null>;
  const m = (stage: string, label: string, value: number | null, unit: string, target: string, ok: boolean | null, basis = '') => ({ stage, label, value: value === null ? null : Math.round(value * 10) / 10, unit, target, ok: value === null ? null : ok, basis });
  const of = (a: number | null, b: number | null, what = 'people') => `${a} of ${b} ${what}`;
  const reply = pct(n.replied!, n.contacted!), join = pct(n.keen_joined!, n.keen!), click = pct(n.clicked_joined!, n.clicked!), quick = pct(n.quick!, n.accs!), auto = pct(n.support_auto!, n.support!), active = pct(n.active!, n.all_accs!);
  return [
    m('Find', 'Leads added this week', n.leads, '', '100 or more', n.leads! >= 100),
    m('Find', 'People who reply', reply, '%', '5 to 10%', reply! >= 5, of(n.replied, n.contacted)),
    m('Find', 'Positive replies this week', n.positive, '', '5 or more', n.positive! >= 5),
    m('Convert', 'Typical first response', n.respond, ' min', 'under 5 min', n.respond! < 5),
    m('Convert', 'Positive reply to sign-up', join, '%', '40% or more', join! >= 40, of(n.keen_joined, n.keen)),
    m('Convert', 'Link click to account', click, '%', '60% or more', click! >= 60, of(n.clicked_joined, n.clicked)),
    m('Convert', 'Calls booked this week', n.calls, '', '3 to 5', n.calls! >= 3),
    m('Onboard', 'Activated within 7 days', quick, '%', '50% or more', quick! >= 50, of(n.quick, n.accs, 'accounts')),
    m('Onboard', 'Typical time to first job offer', n.offer_hours, ' h', 'under 48 h', n.offer_hours! < 48),
    m('Support', 'Answered without a person', auto, '%', '60% or more', auto! >= 60, of(n.support_auto, n.support, 'messages')),
    m('Grow', 'Accounts active this week', active, '%', '70% or more', active! >= 70, of(n.active, n.all_accs, 'accounts')),
  ];
}
app.get('/api/overview', async (c) => {
  const [stages, feed, health, counts, tiles] = await Promise.all([
    q(`SELECT stage, count(*)::int n FROM contacts GROUP BY 1`),
    q(`SELECT t.id, t.actor, t.action, t.why, t.at, t.contact_id, c.company FROM timeline t JOIN contacts c ON c.id=t.contact_id WHERE t.at <= now() ORDER BY t.at DESC, t.id DESC LIMIT 9`),
    q(`SELECT id, first_name, company, health_score, health_band, health_parts FROM contacts WHERE health_band IS NOT NULL ORDER BY health_score`),
    one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks, (SELECT count(*)::int FROM tasks WHERE status='open' AND urgent) urgent`),
    metrics(),
  ]);
  return c.json({ stages: STAGES.map((s) => ({ ...s, n: stages.find((x) => x.stage === s.key)?.n ?? 0 })), feed, health, counts, metrics: tiles });
});
app.get('/api/counts', async (c) => c.json(await one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks`)));

app.get('/api/contacts', async (c) => {
  const s = `%${(c.req.query('q') ?? '').replace(/[%_\\]/g, '\\$&')}%`;
  return c.json({ stages: STAGES, contacts: await q(
    `SELECT id, first_name, last_name, company, company_size, location, stage, stage_changed_at, score, health_band, health_score, opted_out, plan, source, corporate_status, is_sample,
      EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=contacts.id AND m.status='pending_approval') waiting
     FROM contacts WHERE concat_ws(' ', first_name, last_name, company, location, email) ILIKE $1 ORDER BY stage_changed_at DESC LIMIT 1000`, [s]) });
});
app.post('/api/contacts', async (c) => {
  const d = z.object({ first_name: text(80).min(1), last_name: text(80).default(''), email: z.email(), company: text(160).min(1), job_title: text(120).default(''), company_size: z.number().int().positive().nullable().default(null), location: text(120).default(''), hook: text(400).default('') }).parse(await c.req.json());
  if (await one(`SELECT 1 FROM contacts WHERE lower(email)=lower($1)`, [d.email])) throw new Problem(409, 'Someone with that email is already in the pipeline.');
  const contact = await createContact({ ...d, source: 'manual' }, 'Human', 'Added by hand');
  await enqueue('agent', { name: 'SCRIBE', contactId: contact.id });
  return c.json({ id: contact.id });
});
app.get('/api/contacts/:id', async (c) => {
  const id = c.req.param('id');
  const contact = await one(`SELECT * FROM contacts WHERE id=$1`, [id]);
  if (!contact) throw new Problem(404, 'Contact not found');
  const [timeline, messages, tasks, list] = await Promise.all([
    q(`SELECT id, actor, action, why, at FROM timeline WHERE contact_id=$1 ORDER BY at DESC, id DESC LIMIT 200`, [id]),
    q(`SELECT * FROM messages WHERE contact_id=$1 ORDER BY coalesce(sent_at, scheduled_at, created_at) DESC, step DESC`, [id]),
    q(`SELECT * FROM tasks WHERE contact_id=$1 ORDER BY status DESC, created_at DESC`, [id]), checklist(contact.account_id)]);
  return c.json({ contact, timeline, messages, tasks, checklist: list.steps, stages: STAGES });
});
app.patch('/api/contacts/:id', async (c) => {
  const id = c.req.param('id');
  const d = z.object({ stage: z.enum(STAGES.map((s) => s.key) as [Stage, ...Stage[]]).optional(), corporate_status: z.enum(['verified', 'not_corporate']).optional(), first_name: text(80).optional(), last_name: text(80).optional(), email: z.email().optional(), company: text(160).optional() }).parse(await c.req.json());
  const contact = await readContact(id).catch(() => { throw new Problem(404, 'Contact not found'); });
  if (d.stage) await moveStage(id, d.stage, 'Human', 'Moved by hand', true);
  if (d.corporate_status) {
    await q(`UPDATE contacts SET corporate_status=$2 WHERE id=$1`, [id, d.corporate_status]);
    await logToTimeline(contact, 'Human', d.corporate_status === 'verified' ? 'Confirmed as a limited company or LLP' : 'Marked as not a limited company', 'Needed before cold outreach');
  }
  for (const k of ['first_name', 'last_name', 'email', 'company'] as const) if (d[k] !== undefined) await q(`UPDATE contacts SET ${k}=$2 WHERE id=$1`, [id, d[k]]).catch((e) => { throw e.code === '23505' ? new Problem(409, 'Another contact already uses that email.') : e; });
  await enqueue('ghl-sync', { contactId: id });
  return c.json({ ok: true });
});
app.post('/api/contacts/:id/optout', async (c) => { const k = await readContact(c.req.param('id')); if (!k.opted_out) await optOut(k, 'Done by hand'); return c.json({ ok: true }); });
app.post('/api/contacts/:id/inbound', async (c) => {
  const k = await readContact(c.req.param('id'));
  if (!k.is_sample) throw new Problem(403, 'Test replies only work on sample contacts.');
  const d = z.object({ body: text(4000).min(1) }).parse(await c.req.json());
  await enqueue('inbound', { messageId: await receive(k.id, d.body, k.account_id ? 'support' : 'inbound') });
  return c.json({ ok: true });
});

app.get('/api/approvals', async (c) => c.json(await q(
  `SELECT m.sequence_id id, m.agent, min(m.created_at) created_at, max(m.review_reason) review_reason, max(m.written_by) written_by,
     json_agg(json_build_object('id', m.id, 'channel', m.channel, 'kind', m.kind, 'subject', m.subject, 'body', m.body, 'offset_days', m.offset_days) ORDER BY m.step) messages,
     json_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'company', c.company, 'job_title', c.job_title, 'stage', c.stage, 'hook', c.hook, 'score', c.score, 'corporate_status', c.corporate_status, 'is_sample', c.is_sample) contact,
     (SELECT body FROM messages i WHERE i.contact_id=c.id AND i.direction='in' AND m.agent IN ('CONCIERGE','SENTRY') ORDER BY created_at DESC LIMIT 1) their_message,
     (SELECT why FROM timeline t WHERE t.contact_id=c.id AND t.actor=m.agent AND t.action LIKE 'Drafted%' ORDER BY at DESC, t.id DESC LIMIT 1) why
   FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.status='pending_approval' GROUP BY m.sequence_id, m.agent, c.id
   ORDER BY (m.agent IN ('CONCIERGE','SENTRY')) DESC, min(m.created_at) DESC LIMIT 200`)));
app.post('/api/approvals/approve', async (c) => {
  const { messages } = z.object({ messages: z.array(z.object({ id: z.uuid(), subject: z.string().max(300).nullable(), body: z.string().trim().min(1).max(10000) })).min(1).max(10) }).parse(await c.req.json());
  await rule(approve(messages.map((m) => m.id), 'Human', Object.fromEntries(messages.map((m) => [m.id, m]))));
  await sendDue();
  const first = await one(`SELECT status, scheduled_at, status_reason FROM messages WHERE id=$1`, [messages[0].id]);
  return c.json(first);
});
app.post('/api/approvals/reject', async (c) => {
  const { ids, reason } = z.object({ ids: z.array(z.uuid()).min(1), reason: text(300).default('') }).parse(await c.req.json());
  const r = await q(`UPDATE messages SET status='rejected', status_reason=$2 WHERE id = ANY($1) AND status='pending_approval' RETURNING contact_id, agent`, [ids, reason]);
  if (r.length) await logToTimeline(await readContact(r[0].contact_id), 'Human', `Rejected a draft from ${r[0].agent}`, reason);
  return c.json({ ok: true });
});

app.get('/api/agents', async (c) => {
  const [rows, approved, week] = await Promise.all([q(`SELECT * FROM agents`), approvedCounts(), q(`SELECT actor, count(*)::int n FROM timeline WHERE at > $1 GROUP BY 1`, [new Date(Date.now() - 7 * DAY)])]);
  return c.json(Object.entries(AGENTS).map(([name, { prompt: _, ...a }]) => {
    const r = rows.find((x) => x.name === name);
    return { name, ...a, enabled: r?.enabled ?? true, autopilot: r?.autopilot ?? false, last_run_at: r?.last_run_at, last_result: r?.last_result, approved: approved[name] ?? 0, actions: week.find((x) => x.actor === name)?.n ?? 0, can_autopilot: canAutopilot(name as AgentName), can_run: ['HUNTER', 'SCRIBE', 'BRIDGE', 'PILOT', 'PULSE', 'UPLIFT', 'ADVOCATE'].includes(name) };
  }));
});
const awake = async (n: AgentName) => { if (!(await one(`SELECT enabled FROM agents WHERE name=$1`, [n]))?.enabled) throw new Problem(409, `${n} is paused. Turn it on in Agents.`); };
const agentName = (c: Context) => { const n = c.req.param('name') as AgentName; if (!(n in AGENTS)) throw new Problem(404, 'No such agent'); return n; };
app.patch('/api/agents/:name', async (c) => {
  const name = agentName(c);
  const d = z.object({ autopilot: z.boolean().optional(), enabled: z.boolean().optional() }).parse(await c.req.json());
  if (d.enabled !== undefined && name === 'CONDUCTOR') throw new Problem(409, 'CONDUCTOR enforces the rules, so it cannot be paused.');
  if (d.autopilot) {
    if (!canAutopilot(name)) throw new Problem(409, `${name} always needs a person to check its work.`);
    const have = (await approvedCounts())[name] ?? 0;
    if (have < AGENTS[name].needed) throw new Problem(409, `${name} needs ${AGENTS[name].needed} approved messages first. It has ${have}.`);
  }
  await q(`UPDATE agents SET autopilot=coalesce($2,autopilot), enabled=coalesce($3,enabled) WHERE name=$1`, [name, d.autopilot ?? null, d.enabled ?? null]);
  return c.json({ ok: true });
});
app.post('/api/agents/:name/run', async (c) => c.json({ result: await rule(runAgent(agentName(c))) }));

app.get('/api/tasks', async (c) => c.json(await q(`SELECT t.*, c.company, c.first_name, c.last_name, c.phone, c.email, c.linkedin_url FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id WHERE t.status=$1 ORDER BY t.urgent DESC, t.created_at DESC LIMIT 200`, [c.req.query('status') === 'done' ? 'done' : 'open'])));
app.post('/api/tasks/:id/done', async (c) => {
  const t = await one(`UPDATE tasks SET status='done', done_at=now() WHERE id=$1 AND status='open' RETURNING *`, [c.req.param('id')]);
  if (t?.message_id) await q(`UPDATE messages SET status='sent', sent_at=now() WHERE id=$1 AND status='with_human'`, [t.message_id]);
  if (t?.contact_id) await logToTimeline(await readContact(t.contact_id), 'Human', `Finished: ${t.title}`);
  return c.json({ ok: true });
});

app.get('/api/kb', async (c) => c.json(await q(`SELECT id, title, body, status, source, updated_at FROM kb_articles ORDER BY status, title`)));
app.post('/api/kb', async (c) => {
  const d = z.object({ id: z.uuid().optional(), title: text(200).min(1), body: text(8000), status: z.enum(['draft', 'published']) }).parse(await c.req.json());
  if (d.status === 'published' && !d.body) throw new Problem(422, 'Write the answer before publishing.');
  return c.json({ id: await saveArticle(d) });
});
app.delete('/api/kb/:id', async (c) => { await q(`DELETE FROM kb_articles WHERE id=$1`, [c.req.param('id')]); return c.json({ ok: true }); });
app.post('/api/kb/ask', async (c) => {
  const { question } = z.object({ question: text(1000).min(1) }).parse(await c.req.json());
  const { data, writtenBy, articles } = await draftAnswer(question);
  return c.json({ answered: data.answered, type: data.type, reply: data.reply, written_by: writtenBy, articles: articles.map((a) => a.title) });
});

app.get('/api/content', async (c) => c.json(await q(`SELECT * FROM content ORDER BY created_at DESC, kind LIMIT 100`)));
app.post('/api/content', async (c) => { await awake('ECHO'); const { idea } = z.object({ idea: text(2000).min(5) }).parse(await c.req.json()); return c.json({ result: await runEcho(idea) }); });
app.patch('/api/content/:id', async (c) => {
  const d = z.object({ body: text(20000).min(1).optional(), status: z.enum(['draft', 'approved', 'posted', 'rejected']).optional() }).parse(await c.req.json());
  await q(`UPDATE content SET body=coalesce($2,body), status=coalesce($3,status) WHERE id=$1`, [c.req.param('id'), d.body ?? null, d.status ?? null]);
  return c.json({ ok: true });
});

app.get('/api/imports', async (c) => c.json({
  imports: await q(`SELECT i.id, i.kind, i.filename, i.status, i.created_at, i.mapping, i.issues, jsonb_array_length(i.rows) total, (SELECT jsonb_agg(r) FROM (SELECT r FROM jsonb_array_elements(i.rows) r LIMIT 8) x) preview, c.company, c.id contact_id FROM imports i LEFT JOIN contacts c ON c.id=i.contact_id ORDER BY i.created_at DESC`),
  accounts: await q(`SELECT id, company FROM contacts WHERE account_id IS NOT NULL ORDER BY company`),
}));
app.post('/api/imports', async (c) => {
  await awake('ATLAS');
  const d = z.object({ contact_id: z.uuid(), kind: z.enum(['crew', 'sites', 'customers']), filename: text(200), csv: z.string().max(2_500_000) }).parse(await c.req.json());
  const contact = await readContact(d.contact_id);
  const r = await rule((async () => prepareImport(d.kind, d.csv))());
  const row = await one(`INSERT INTO imports (contact_id, kind, filename, mapping, rows, issues, created_at) VALUES ($1,$2,$3,$4,$5,$6,now()) RETURNING id`, [contact.id, d.kind, d.filename, JSON.stringify(r.mapping), JSON.stringify(r.rows), JSON.stringify(r.issues)]);
  await logToTimeline(contact, 'ATLAS', `Prepared ${r.rows.length} ${d.kind} records as a draft`, `${r.issues.length} things for a person to check`);
  return c.json({ id: row.id });
});
app.post('/api/imports/:id/approve', async (c) => {
  const r = await one(`UPDATE imports SET status='approved' WHERE id=$1 AND status='draft' RETURNING contact_id, kind`, [c.req.param('id')]);
  if (r?.contact_id) await logToTimeline(await readContact(r.contact_id), 'Human', `Checked and approved the ${r.kind} list`);
  return c.json({ ok: true });
});
app.get('/api/imports/:id/export', async (c) => {
  const r = await one(`SELECT kind, rows FROM imports WHERE id=$1 AND status='approved'`, [c.req.param('id')]);
  if (!r) throw new Problem(409, 'Approve the list before downloading it.');
  c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Content-Disposition', `attachment; filename="${r.kind}-clean.csv"`);
  return c.body(toCsv(r.rows));
});
app.delete('/api/imports/:id', async (c) => { await q(`DELETE FROM imports WHERE id=$1`, [c.req.param('id')]); return c.json({ ok: true }); });

app.get('/api/system', (c) => c.json({
  sending: { live: config.sendLive && ghlReady(), open_now: inSendWindow(new Date()), next: nextSendWindow(new Date()), quiet: `No messages ${quietText()}`, cap: config.weeklyTouchCap },
  connections: [
    { name: 'Postgres', ok: true, note: hasVector ? 'Connected, with pgvector' : 'Connected. pgvector is missing, so knowledge search matches words' },
    { name: 'OpenAI', ok: openaiReady(), test: 'openai', note: openaiReady() ? `${config.openai.fast} for sorting, ${config.openai.writer} for writing` : 'Add the key in Settings. Until then drafts use templates' },
    { name: 'GoHighLevel', ok: ghlReady(), test: 'ghl', note: ghlReady() ? `Pipeline "${config.ghl.pipelineName}"` : 'Add the token and location ID in Settings' },
    { name: 'Apollo', ok: Boolean(config.apollo.apiKey), test: 'apollo', note: config.apollo.apiKey ? `Up to ${config.apollo.dailyLimit} people a day` : config.demoMode ? 'Not connected. HUNTER uses sample leads' : 'Add the key in Settings' },
    { name: 'Companies House', ok: Boolean(config.companiesHouseKey), test: 'companies', note: config.companiesHouseKey ? 'Checks each firm is a limited company or LLP' : 'Not connected. A person confirms each firm by hand' },
  ],
  webhooks: { base: config.publicUrl, events: EVENTS }, triggers: TRIGGERS.map((t) => ({ feature: t.feature, rule: `${t.event} at least ${t.atLeast} times in 30 days` })),
}));
app.post('/api/system/test/:what', async (c) => {
  if (c.req.param('what') === 'ghl') { if (!ghlReady()) throw new Problem(409, 'GoHighLevel is not set up yet.'); await rule(testConnection()); return c.json({ result: 'Connected, and all ten stages are there.' }); }
  if (c.req.param('what') === 'apollo') { if (!config.apollo.apiKey) throw new Problem(409, 'Apollo is not set up yet.'); await rule(testApollo()); return c.json({ result: 'Apollo accepted the key.' }); }
  if (c.req.param('what') === 'companies') { if (!config.companiesHouseKey) throw new Problem(409, 'Companies House is not set up yet.'); await rule(testCompaniesHouse()); return c.json({ result: 'Companies House accepted the key.' }); }
  if (!openaiReady()) throw new Problem(409, 'OpenAI is not set up yet.');
  for (const tier of ['fast', 'writer'] as const) {
    const r = await think({ agent: 'BRIDGE', tier, schema: z.object({ ok: z.boolean() }), prompt: 'Reply with ok set to true.', fallback: () => ({ ok: false }) });
    if (r.degraded) throw new Problem(409, `${config.openai[tier]} did not answer. Check the key and the model name; the server log has the reason.`);
  }
  return c.json({ result: 'Both models answered.' });
});

app.get('/api/settings', (c) => { c.header('Cache-Control', 'no-store'); return c.json(listSettings()); });
app.put('/api/settings', async (c) => {
  const { values } = z.object({ values: z.record(z.string(), z.string()) }).parse(await c.req.json());
  await rule(saveSettings(values));
  resetModels(); resetGhl();
  if (config.sendLive && !ghlReady()) await setLive(false); // never spring back to life when a key returns
  console.log('Settings changed:', Object.keys(values).join(', ')); // names only, never values
  if (values.OPENAI_API_KEY) void backfillEmbeddings().catch((e) => console.error('embeddings:', e.message));
  return c.json({ ok: true });
});
app.get('/api/settings/mode', async (c) => c.json({ demo: config.demoMode, live: config.sendLive, ghl: ghlReady(), openai: openaiReady(), quiet: quietText(), stages: STAGES.map((x) => x.label),
  waiting: (await one(`SELECT count(*)::int n FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.status='scheduled' AND NOT c.is_sample`))!.n }));
app.post('/api/settings/demo', async (c) => { const { on } = z.object({ on: z.boolean() }).parse(await c.req.json()); await rule(setDemo(on)); return c.json({ ok: true }); });
app.post('/api/settings/live', async (c) => {
  const { on, password } = z.object({ on: z.boolean(), password: z.string().max(200).default('') }).parse(await c.req.json());
  if (on) await needPassword(c, password);
  await rule(setLive(on));
  return c.json({ ok: true });
});
app.post('/api/settings/password', async (c) => {
  const d = z.object({ current: z.string().max(200), next: z.string().max(200) }).parse(await c.req.json());
  await needPassword(c, d.current);
  await rule(changePassword(d.next));
  startSession(c);
  return c.json({ ok: true });
});
// The one secret people must copy out, because other systems have to send it.
app.post('/api/settings/webhook-secret', (c) => { c.header('Cache-Control', 'no-store'); return c.json({ value: config.webhookSecret }); });

/** The flowchart: counts for each box, and what has happened since the last look. */
app.get('/api/flow', async (c) => {
  const after = Number(c.req.query('after')) || 0;
  const [entries, stages, agents, counts, week] = await Promise.all([
    q(`SELECT * FROM (SELECT t.id::int id, t.actor, t.action, t.why, t.contact_id, c.company, c.first_name FROM timeline t JOIN contacts c ON c.id=t.contact_id WHERE t.id > $1 ORDER BY t.id DESC LIMIT $2) x ORDER BY id`, [after, after ? 60 : 24]),
    q(`SELECT stage, count(*)::int n FROM contacts GROUP BY 1`), q(`SELECT name, enabled, autopilot FROM agents`),
    one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks, (SELECT count(*)::int FROM messages WHERE status='scheduled') scheduled,
      (SELECT count(*)::int FROM messages WHERE direction='out' AND sent_at > $1) sent, (SELECT count(*)::int FROM messages WHERE direction='in' AND created_at > $1) received, (SELECT count(*)::int FROM events WHERE occurred_at > $1) events,
      (SELECT count(*)::int FROM contacts WHERE source='website' AND created_at > $1) forms, (SELECT count(*)::int FROM contacts WHERE source='apollo' AND created_at > $1) leads`, [new Date(Date.now() - 7 * DAY)]),
    q(`SELECT actor, count(*)::int n FROM timeline WHERE at > $1 GROUP BY 1`, [new Date(Date.now() - 7 * DAY)])]);
  return c.json({ entries, counts, live: config.sendLive && ghlReady(), stages: STAGES.map((s) => ({ key: s.key, label: s.label, n: stages.find((x) => x.stage === s.key)?.n ?? 0 })), agents: Object.fromEntries(agents.map((x) => [x.name, { enabled: x.enabled, autopilot: x.autopilot, n: week.find((w) => w.actor === x.name)?.n ?? 0 }])) });
});

const demoOnly = () => { if (!config.demoMode) throw new Problem(403, 'Demo mode is off.'); };
app.get('/api/demo', async (c) => { demoOnly(); const s = await walkState(); return c.json({ step: s.step, contactId: s.contactId, steps: WALK.map(({ day, agent, title }) => ({ day, agent, title })) }); });
app.post('/api/demo/next', async (c) => { demoOnly(); return c.json(await rule(walkNext())); });
app.post('/api/demo/restart', async (c) => { demoOnly(); await walkReset(); return c.json({ ok: true }); });
app.post('/api/demo/reset', async (c) => { demoOnly(); await loadSamples(); return c.json({ ok: true }); });
app.all('/api/*', () => { throw new Problem(404, 'Not found'); });
app.all('/webhooks/*', () => { throw new Problem(404, 'Not found'); });
