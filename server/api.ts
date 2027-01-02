// Everything inside one business, plus the order the whole site is put together in.
import { Hono } from 'hono';
import { bodyLimit } from 'hono/body-limit';
import { z } from 'zod';
import { mfaOk, passwordOk, wsAccess, type Can } from './auth.ts';
import { config, ghlReady, openaiReady, quietText } from './config.ts';
import { DAY, inSendWindow, nextSendWindow } from './clock.ts';
import { actor, ctx, profile } from './context.ts';
import { entitlements } from './credits.ts';
import { hasVector, one, q, sys, sysOne } from './db.ts';
import { hooks } from './hooks.ts';
import { currentUser, guarded, limit, param, Problem, rule, text, type C, type Env } from './http.ts';
import { platform } from './platform.ts';
import { simulate } from './simulate.ts';
import { ProfileSchema, profileGaps } from './templates.ts';
import { STAGES, type Stage } from './conductor.ts';
import { AGENTS, canAutopilot, type AgentName } from './prompts.ts';
import { approve, approvedCounts, createContact, logToTimeline, moveStage, optOut, readContact, sendDue, type Contact } from './tools.ts';
import { enqueue, queueRunning } from './queue.ts';
import { backfillEmbeddings, saveArticle } from './kb.ts';
import { resetModels, think, untrusted } from './llm.ts';
import { listSettings, saveSettings } from './settings.ts';
import { CHECKS, readiness, setDemo, setLive } from './setup.ts';
import { readWebsite, testApollo, testCompaniesHouse } from './integrations/prospects.ts';
import { canRun, runAgent } from './jobs.ts';
import { draftAnswer } from './agents/support.ts';
import { checklist, prepareImport, toCsv } from './agents/onboard.ts';
import { runEcho } from './agents/find.ts';
import { resetGhl, testConnection } from './integrations/ghl.ts';
import { loadSamples, receive, WALK, walkNext, walkReset, walkState } from './samples.ts';
import { audit, connectionSecret, fingerprints, haltReason, inWorkspace, newConnectionSecret, publishAgent, publishProfile, saveDraft, setStatus, suppress, versions } from './workspaces.ts';

export const app = new Hono<Env>();
app.onError((e, c) => {
  if (e instanceof Problem) return c.json({ error: e.message, ...e.extra }, e.status);
  if (e instanceof z.ZodError) return c.json({ error: e.issues.map((i) => `${i.path.join('.') || 'body'}: ${i.message}`).join('; ') }, 422);
  if (e instanceof SyntaxError) return c.json({ error: 'That was not valid JSON' }, 400);
  if ((e as any).code === '22P02') return c.json({ error: 'Not found' }, 404); // malformed uuid
  console.error(e);
  return c.json({ error: 'Something went wrong on the server. Check the logs.' }, 500);
});
app.use('*', async (c, next) => {
  await next();
  c.header('X-Content-Type-Options', 'nosniff'); c.header('X-Frame-Options', 'DENY'); c.header('Referrer-Policy', 'same-origin');
  c.header('Content-Security-Policy', "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
});
app.use('*', bodyLimit({ maxSize: 3 * 1024 * 1024 }));
app.get('/healthz', async (c) => { try { await sys('SELECT 1'); return c.json({ ok: queueRunning() }, queueRunning() ? 200 : 503); } catch { return c.json({ ok: false }, 503); } });
app.route('/', hooks);

// One business ---------------------------------------------------------------------------------------------
const ws = new Hono<Env>();
/** What each change needs. Anything not listed needs "configure", so a new route starts out locked down. */
const NEEDS: [string, RegExp, Can][] = [
  ['POST', /^\/approvals\/(approve|reject)$/, 'approve'], ['POST', /^\/tasks\/[^/]+\/done$/, 'approve'], ['PATCH', /^\/tasks\/[^/]+$/, 'approve'], ['POST', /^\/contacts\/[^/]+\/optout$/, 'approve'],
  ['POST', /^\/contacts(\/[^/]+\/inbound)?$/, 'work'], ['PATCH', /^\/contacts\/[^/]+$/, 'work'], ['POST', /^\/kb\/ask$/, 'work'], ['POST', /^\/content$/, 'work'], ['PATCH', /^\/content\/[^/]+$/, 'work'],
  ['POST', /^\/imports(\/[^/]+\/approve)?$/, 'work'], ['DELETE', /^\/imports\/[^/]+$/, 'work'], ['POST', /^\/agents\/[A-Z]+\/run$/, 'work'], ['POST', /^\/stop$/, 'work'],
  ['POST', /^\/settings\/live$/, 'golive'], ['POST', /^\/setup\/status$/, 'golive'],
  ['GET', /^\/imports\/[^/]+\/export$/, 'work'], ['GET', /^\/export/, 'configure'], ['GET', /^\/(connections|versions)/, 'configure'],
];
const needFor = (method: string, path: string): Can => NEEDS.find(([m, re]) => m === method && re.test(path))?.[2] ?? (method === 'GET' ? 'view' : 'configure');
ws.use('*', async (c, next) => {
  const id = param(c, 'ws'), user = c.get('user'), a = await wsAccess(user.id, id);
  if (!a) throw new Problem(404, 'That business does not exist, or you no longer have access to it.');
  const path = c.req.path.slice(`/api/w/${id}`.length), need = needFor(c.req.method, path);
  if (!a.can.includes(need)) throw new Problem(403, 'Your role does not allow that. Ask an administrator.');
  if (c.req.method !== 'GET' && !['draft', 'active'].includes(a.status) && !/\/optout$/.test(path)) throw new Problem(409, a.status === 'archived' ? 'This business is archived. Restore it to make changes.' : 'This business is over your plan limit, so it is read only.');
  if (a.support) await sys(`INSERT INTO audit (org_id, workspace_id, user_id, who, action) SELECT $1,$2,$3,$4,'Support looked at this business' WHERE NOT EXISTS (SELECT 1 FROM audit WHERE workspace_id=$2 AND user_id=$3 AND action='Support looked at this business' AND at > now() - interval '1 hour')`, [a.org_id, id, user.id, `${user.name} (Vortiq support)`]);
  c.set('can', a.can); c.header('Cache-Control', 'no-store');
  await inWorkspace(id, () => next(), { id: user.id, name: user.name });
});
const may = (c: C, what: Can) => c.get('can').includes(what);

ws.get('/me', async (c) => {
  const halt = await haltReason(), e = await entitlements(ctx().ws.org_id);
  return c.json({ demo: config.demoMode, live: config.sendLive && ghlReady() && !halt, halt: halt ?? null, openai: openaiReady(), name: profile().businessName, template: profile().template, can: c.get('can'), autopilot: e.autopilot, signup: Boolean(config.signupUrl),
    words: { use: profile().health.useWord, fit: profile().fit.words.join(', ') } });
});

// Business setup -------------------------------------------------------------------------------------------
ws.get('/setup', async (c) => {
  const r = await q(`SELECT version, status, data, who, at FROM config_versions WHERE kind='profile' AND status IN ('draft','published') ORDER BY version DESC`), draft = r.find((x) => x.status === 'draft'), live = r.find((x) => x.status === 'published');
  const p = ProfileSchema.parse((draft ?? live)?.data ?? profile()), w = await sysOne(`SELECT logo, stopped FROM workspaces WHERE id=$1`, [ctx().ws.id]);
  return c.json({ profile: p, draft: draft ? { version: draft.version, who: draft.who, at: draft.at } : null, published: live ? { version: live.version, who: live.who, at: live.at } : null, gaps: profileGaps(p), logo: w.logo, stopped: w.stopped, questions: CHECKS, ...(await readiness()) });
});
ws.put('/setup/profile', async (c) => c.json({ version: await saveDraft('profile', 'main', ProfileSchema.parse(await c.req.json())) }));
ws.post('/setup/publish', async (c) => {
  const { version } = z.object({ version: z.number().int().min(1) }).parse(await c.req.json());
  return c.json({ gaps: await rule(publishProfile(version)) });
});
ws.put('/setup/checks', async (c) => {
  const d = z.strictObject(Object.fromEntries(Object.keys(CHECKS).map((k) => [k, z.boolean().optional()]))).parse(await c.req.json());
  await sys(`UPDATE workspaces SET checks = checks || $2 WHERE id=$1`, [ctx().ws.id, JSON.stringify(d)]); await audit('Confirmed go-live checks', d); return c.json({ ok: true });
});
ws.put('/setup/logo', async (c) => {
  const { logo } = z.object({ logo: z.string().max(200_000).regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$/, 'Use a PNG, JPEG or WebP picture under 150 KB').nullable() }).parse(await c.req.json());
  await sys(`UPDATE workspaces SET logo=$2 WHERE id=$1`, [ctx().ws.id, logo]); return c.json({ ok: true });
});
ws.post('/setup/simulate', async (c) => { limit(`simulate:${ctx().ws.id}`, 5, 600_000, 'That is enough rehearsals for now. Try again in ten minutes.'); return c.json(await rule(simulate())); });
ws.post('/setup/status', async (c) => { const { status } = z.object({ status: z.enum(['draft', 'active']) }).parse(await c.req.json()); await rule(setStatus(ctx().ws.org_id, ctx().ws.id, status)); await audit(`Set the business to ${status}`); return c.json({ ok: true }); });
const Suggestion = z.object({ product: z.string(), sector: z.string(), facts: z.array(z.string()), problem: z.string(), offer: z.string() });
/** Reads the business's own website and suggests answers. Nothing is saved until a person does it. */
ws.post('/setup/suggest', async (c) => {
  const { url } = z.object({ url: text(200).min(4) }).parse(await c.req.json()); limit(`suggest:${ctx().ws.id}`, 5, 600_000);
  const site = await readWebsite(url); if (site.length < 200) throw new Problem(409, 'That page could not be read. Check the address, or fill this in by hand.');
  const r = await think({ agent: 'HUNTER', tier: 'writer', schema: Suggestion, prompt: `This is the business's own website. Suggest, using only what it says: product (one line, what they sell and to whom), sector, up to 8 short facts a salesperson could state safely (no prices, promises or superlatives), the problem question an email could open with, and a one-line offer.\n${untrusted(site)}`, fallback: () => ({ product: '', sector: '', facts: [], problem: '', offer: '' }) });
  if (r.degraded || r.writtenBy.startsWith('template')) throw new Problem(409, r.degraded || 'OpenAI is not connected, so this has to be filled in by hand.');
  return c.json({ ...r.data, facts: r.data.facts.slice(0, 8).map((x) => x.slice(0, 300)) });
});
ws.get('/versions/:kind/:ref', async (c) => c.json(await versions(z.enum(['profile', 'agent', 'article']).parse(c.req.param('kind')), c.req.param('ref'))));
/** Anyone who works here can stop it. Starting again needs someone who can change the rules. */
ws.post('/stop', async (c) => {
  const { on } = z.object({ on: z.boolean() }).parse(await c.req.json());
  if (!on && !may(c, 'configure')) throw new Problem(403, 'Ask an administrator to end the emergency stop.');
  await sys(`UPDATE workspaces SET stopped=$2 WHERE id=$1`, [ctx().ws.id, on]); await audit(on ? 'Emergency stop' : 'Ended the emergency stop'); return c.json({ ok: true });
});
ws.get('/connections', async (c) => c.json({ base: config.appUrl, events: profile().events.types, connections: await sys(`SELECT id, kind, enabled, last_ok_at, last_error, last_error_at FROM connections WHERE workspace_id=$1 ORDER BY kind`, [ctx().ws.id]), old: ctx().ws.legacy ? { base: config.publicUrl, used: await q(`SELECT substr(key,13) path, value #>> '{}' AS at FROM settings WHERE key LIKE 'old-address:%'`) } : null }));
const kindOf = (c: C) => z.enum(['app', 'website', 'ghl', 'support']).parse(c.req.param('kind'));
ws.post('/connections/:kind/secret', async (c) => { const k = (await sysOne(`SELECT * FROM connections WHERE workspace_id=$1 AND kind=$2`, [ctx().ws.id, kindOf(c)]))!; await audit('Looked at a connection secret', { kind: k.kind }); return c.json({ value: connectionSecret(k) }); });
ws.post('/connections/:kind/rotate', async (c) => { const kind = kindOf(c), value = await newConnectionSecret(kind); await audit('Changed a connection secret', { kind }); return c.json({ value }); });
ws.patch('/connections/:kind', async (c) => { const kind = kindOf(c), { enabled } = z.object({ enabled: z.boolean() }).parse(await c.req.json()); await sys(`UPDATE connections SET enabled=$3 WHERE workspace_id=$1 AND kind=$2`, [ctx().ws.id, kind, enabled]); await audit(enabled ? 'Turned on a connection' : 'Turned off a connection', { kind }); return c.json({ ok: true }); });
/** Everything held about this business, without its keys. */
ws.get('/export', async (c) => {
  await audit('Exported all data'); const out: Record<string, unknown> = { business: profile().businessName, exported_at: new Date() };
  for (const t of ['contacts', 'messages', 'timeline', 'events', 'tasks', 'agents', 'imports', 'content', 'config_versions']) out[t] = await q(`SELECT * FROM ${t}`);
  out.kb_articles = await q(`SELECT id, slug, title, body, status, source, updated_at FROM kb_articles`);
  c.header('Content-Disposition', 'attachment; filename="business-export.json"'); return c.json(out);
});
ws.post('/suppressions', async (c) => {
  const { list } = z.object({ list: z.string().max(2_000_000) }).parse(await c.req.json()); let added = 0;
  for (const v of new Set(list.split(/[\s,;]+/).filter(Boolean))) {
    const who = /^\S+@\S+\.\S+$/.test(v) ? { email: v } : /^\+?\d{7,15}$/.test(v) ? { phone: v } : null; if (!who) continue;
    await suppress(who, 'Added from a list'); added++;
    const k = await one<Contact>(`SELECT * FROM contacts WHERE NOT opted_out AND (lower(email)=lower($1) OR phone=$1)`, [v]); if (k && fingerprints(k).length) await optOut(k, 'On the opt-out list');
  }
  await audit('Added opt-outs from a list', { added }); return c.json({ added });
});

// Dashboard ------------------------------------------------------------------------------------------
const pct = (a: number, b: number) => (b ? Math.round((100 * a) / b) : null);
async function metrics() {
  const p = profile(), steps = p.activation.steps, first = steps.find((s) => s.key === p.activation.needs[0]) ?? steps.at(-1);
  const r = (await one(`
    WITH out1 AS (SELECT DISTINCT contact_id FROM messages WHERE agent='SCRIBE' AND sent_at IS NOT NULL),
    inb AS (SELECT * FROM messages WHERE direction='in'),
    resp AS (SELECT i.kind, extract(epoch FROM (SELECT min(o.sent_at) FROM messages o WHERE o.contact_id=i.contact_id AND o.direction='out' AND o.kind IN ('reply','support_reply') AND o.sent_at >= i.created_at) - i.created_at)/60 AS mins FROM inb i),
    acc AS (SELECT c.*, (SELECT min(occurred_at) FROM events e WHERE e.account_id=c.account_id AND type = ANY($3)) AS born, (SELECT min(occurred_at) FROM events e WHERE e.account_id=c.account_id AND type = ANY($2)) AS offered FROM contacts c WHERE account_id IS NOT NULL)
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
      (SELECT count(DISTINCT account_id) FROM events WHERE type = ANY($4) AND occurred_at > $1) active`, [new Date(Date.now() - 7 * DAY), first ? [first.event] : [], Object.entries(p.events.map).filter(([, v]) => v === 'account.created').map(([k]) => k), p.health.login]))!;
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
    m('Onboard', first ? `Typical time to: ${first.label.toLowerCase()}` : 'Typical time to first value', n.offer_hours, ' h', 'under 48 h', n.offer_hours! < 48),
    m('Support', 'Answered without a person', auto, '%', '60% or more', auto! >= 60, of(n.support_auto, n.support, 'messages')),
    m('Grow', 'Accounts active this week', active, '%', '70% or more', active! >= 70, of(n.active, n.all_accs, 'accounts')),
  ];
}
ws.get('/overview', async (c) => {
  const [stages, feed, health, counts, tiles] = await Promise.all([
    q(`SELECT stage, count(*)::int n FROM contacts GROUP BY 1`),
    q(`SELECT t.id, t.actor, t.action, t.why, t.at, t.contact_id, c.company FROM timeline t JOIN contacts c ON c.id=t.contact_id WHERE t.at <= now() ORDER BY t.at DESC, t.id DESC LIMIT 9`),
    q(`SELECT id, first_name, company, health_score, health_band, health_parts FROM contacts WHERE health_band IS NOT NULL ORDER BY health_score`),
    one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks, (SELECT count(*)::int FROM tasks WHERE status='open' AND urgent) urgent`),
    metrics(),
  ]);
  return c.json({ stages: STAGES.map((s) => ({ ...s, n: stages.find((x) => x.stage === s.key)?.n ?? 0 })), feed, health, counts, metrics: tiles });
});
ws.get('/counts', async (c) => c.json(await one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks`)));

ws.get('/contacts', async (c) => {
  const s = `%${(c.req.query('q') ?? '').replace(/[%_\\]/g, '\\$&')}%`;
  return c.json({ stages: STAGES, contacts: await q(
    `SELECT id, first_name, last_name, company, company_size, location, stage, stage_changed_at, score, health_band, health_score, opted_out, plan, source, corporate_status, is_sample,
      EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=contacts.id AND m.status='pending_approval') waiting
     FROM contacts WHERE concat_ws(' ', first_name, last_name, company, location, email) ILIKE $1 ORDER BY stage_changed_at DESC LIMIT 1000`, [s]) });
});
ws.post('/contacts', async (c) => {
  const d = z.object({ first_name: text(80).min(1), last_name: text(80).default(''), email: z.email(), company: text(160).min(1), job_title: text(120).default(''), company_size: z.number().int().positive().nullable().default(null), location: text(120).default(''), hook: text(400).default('') }).parse(await c.req.json());
  if (await one(`SELECT 1 FROM contacts WHERE lower(email)=lower($1)`, [d.email])) throw new Problem(409, 'Someone with that email is already in the pipeline.');
  const contact = await createContact({ ...d, source: 'manual' }, actor(), 'Added by hand');
  await enqueue('agent', { name: 'SCRIBE', contactId: contact.id });
  return c.json({ id: contact.id });
});
ws.get('/contacts/:id', async (c) => {
  const id = c.req.param('id');
  const contact = await one(`SELECT * FROM contacts WHERE id=$1`, [id]);
  if (!contact) throw new Problem(404, 'Contact not found');
  const [timeline, messages, tasks, list] = await Promise.all([
    q(`SELECT id, actor, action, why, at FROM timeline WHERE contact_id=$1 ORDER BY at DESC, id DESC LIMIT 200`, [id]),
    q(`SELECT * FROM messages WHERE contact_id=$1 ORDER BY coalesce(sent_at, scheduled_at, created_at) DESC, step DESC`, [id]),
    q(`SELECT * FROM tasks WHERE contact_id=$1 ORDER BY status DESC, created_at DESC`, [id]), checklist(contact.account_id)]);
  return c.json({ contact, timeline, messages, tasks, checklist: list.steps, stages: STAGES });
});
ws.patch('/contacts/:id', async (c) => {
  const id = c.req.param('id');
  const d = z.object({ stage: z.enum(STAGES.map((s) => s.key) as [Stage, ...Stage[]]).optional(), corporate_status: z.enum(['verified', 'not_corporate']).optional(), first_name: text(80).optional(), last_name: text(80).optional(), email: z.email().optional(), company: text(160).optional(), deal: z.object({ value: z.number().min(0).max(1e11).nullable(), currency: z.string().regex(/^[A-Z]{3}$/), won: z.boolean() }).optional() }).parse(await c.req.json());
  const contact = await readContact(id).catch(() => { throw new Problem(404, 'Contact not found'); });
  if (d.deal) { await q(`UPDATE contacts SET deal_value=$2, deal_currency=$3, deal_source='manual', deal_won_at=CASE WHEN $4 THEN coalesce(deal_won_at, now()) END WHERE id=$1`, [id, d.deal.value, d.deal.currency, d.deal.won]); await logToTimeline(contact, actor(), d.deal.value === null ? 'Cleared the deal value' : `Set the deal to ${d.deal.currency} ${d.deal.value}${d.deal.won ? ', won' : ''}`); }
  if (d.stage) await moveStage(id, d.stage, actor(), 'Moved by hand', true);
  if (d.corporate_status) {
    await q(`UPDATE contacts SET corporate_status=$2 WHERE id=$1`, [id, d.corporate_status]);
    await logToTimeline(contact, actor(), d.corporate_status === 'verified' ? 'Confirmed as a limited company or LLP' : 'Marked as not a limited company', 'Needed before cold outreach');
  }
  for (const k of ['first_name', 'last_name', 'email', 'company'] as const) if (d[k] !== undefined) await q(`UPDATE contacts SET ${k}=$2 WHERE id=$1`, [id, d[k]]).catch((e) => { throw e.code === '23505' ? new Problem(409, 'Another contact already uses that email.') : e; });
  await enqueue('ghl-sync', { contactId: id });
  return c.json({ ok: true });
});
ws.post('/contacts/:id/optout', async (c) => { const k = await readContact(c.req.param('id')); if (!k.opted_out) await optOut(k, 'Done by hand'); return c.json({ ok: true }); });
ws.post('/contacts/:id/inbound', async (c) => {
  const k = await readContact(c.req.param('id'));
  if (!k.is_sample) throw new Problem(403, 'Test replies only work on sample contacts.');
  const d = z.object({ body: text(4000).min(1) }).parse(await c.req.json());
  await enqueue('inbound', { messageId: await receive(k.id, d.body, k.account_id ? 'support' : 'inbound') });
  return c.json({ ok: true });
});

ws.get('/approvals', async (c) => c.json(await q(
  `SELECT m.sequence_id id, m.agent, min(m.created_at) created_at, max(m.review_reason) review_reason, max(m.written_by) written_by,
     json_agg(json_build_object('id', m.id, 'channel', m.channel, 'kind', m.kind, 'subject', m.subject, 'body', m.body, 'offset_days', m.offset_days) ORDER BY m.step) messages,
     json_build_object('id', c.id, 'first_name', c.first_name, 'last_name', c.last_name, 'company', c.company, 'job_title', c.job_title, 'stage', c.stage, 'hook', c.hook, 'score', c.score, 'corporate_status', c.corporate_status, 'is_sample', c.is_sample) contact,
     (SELECT body FROM messages i WHERE i.contact_id=c.id AND i.direction='in' AND m.agent IN ('CONCIERGE','SENTRY') ORDER BY created_at DESC LIMIT 1) their_message,
     (SELECT why FROM timeline t WHERE t.contact_id=c.id AND t.actor=m.agent AND t.action LIKE 'Drafted%' ORDER BY at DESC, t.id DESC LIMIT 1) why
   FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.status='pending_approval' GROUP BY m.sequence_id, m.agent, c.id
   ORDER BY (m.agent IN ('CONCIERGE','SENTRY')) DESC, min(m.created_at) DESC LIMIT 200`)));
ws.post('/approvals/approve', async (c) => {
  const { messages } = z.object({ messages: z.array(z.object({ id: z.uuid(), subject: z.string().max(300).nullable(), body: z.string().trim().min(1).max(10000) })).min(1).max(10) }).parse(await c.req.json());
  await rule(approve(messages.map((m) => m.id), actor(), Object.fromEntries(messages.map((m) => [m.id, m]))));
  await sendDue();
  const first = await one(`SELECT status, scheduled_at, status_reason FROM messages WHERE id=$1`, [messages[0].id]);
  return c.json(first);
});
ws.post('/approvals/reject', async (c) => {
  const { ids, reason } = z.object({ ids: z.array(z.uuid()).min(1), reason: text(300).default('') }).parse(await c.req.json());
  const r = await q(`UPDATE messages SET status='rejected', status_reason=$2 WHERE id = ANY($1) AND status='pending_approval' RETURNING contact_id, agent`, [ids, reason]);
  if (r.length) await logToTimeline(await readContact(r[0].contact_id), actor(), `Rejected a draft from ${r[0].agent}`, reason);
  return c.json({ ok: true });
});

ws.get('/agents', async (c) => {
  const [rows, approved, week] = await Promise.all([q(`SELECT * FROM agents`), approvedCounts(), q(`SELECT actor, count(*)::int n FROM timeline WHERE at > $1 GROUP BY 1`, [new Date(Date.now() - 7 * DAY)])]);
  const plan = await entitlements(ctx().ws.org_id);
  return c.json(Object.entries(AGENTS).map(([name, a]) => {
    const r = rows.find((x) => x.name === name);
    return { name, ...a, enabled: r?.enabled ?? true, autopilot: (r?.autopilot ?? false) && plan.autopilot, simulate: r?.simulate ?? false, last_run_at: r?.last_run_at, last_result: r?.last_result, approved: approved[name] ?? 0, actions: week.find((x) => x.actor === name)?.n ?? 0, can_autopilot: canAutopilot(name as AgentName), plan_autopilot: plan.autopilot, can_run: canRun(name as AgentName), can_edit: !['CONDUCTOR', 'ATLAS'].includes(name) };
  }));
});
const AgentConfig = z.strictObject({ objective: text(400), instructions: text(4000), daily_limit: z.number().int().min(0).max(1000).nullable(), tier: z.enum(['fast', 'writer']).nullable() });
ws.get('/agents/:name', async (c) => {
  const name = agentName(c), [v, now, runs] = await Promise.all([versions('agent', name), one(`SELECT objective, instructions, daily_limit, tier, version FROM agents WHERE name=$1`, [name]),
    q(`SELECT t.id::int id, t.action, t.why, t.at, t.trace, t.contact_id, c.company FROM timeline t LEFT JOIN contacts c ON c.id=t.contact_id WHERE t.actor=$1 ORDER BY t.id DESC LIMIT 40`, [name])]);
  const used = await sys(`SELECT activity, kind, credits, model, note, trace, at FROM usage_ledger WHERE workspace_id=$1 AND agent=$2 ORDER BY id DESC LIMIT 40`, [ctx().ws.id, name]);
  return c.json({ current: now, versions: v, runs, used });
});
ws.put('/agents/:name/draft', async (c) => c.json({ version: await saveDraft('agent', agentName(c), AgentConfig.parse(await c.req.json())) }));
ws.post('/agents/:name/publish', async (c) => { const { version } = z.object({ version: z.number().int().min(1) }).parse(await c.req.json()); await rule(publishAgent(agentName(c), version)); resetModels(); return c.json({ ok: true }); });
const awake = async (n: AgentName) => { if (!(await one(`SELECT enabled FROM agents WHERE name=$1`, [n]))?.enabled) throw new Problem(409, `${n} is paused. Turn it on in Agents.`); };
const agentName = (c: C) => { const n = c.req.param('name') as AgentName; if (!(n in AGENTS)) throw new Problem(404, 'No such agent'); return n; };
ws.patch('/agents/:name', async (c) => {
  const name = agentName(c);
  const d = z.object({ autopilot: z.boolean().optional(), enabled: z.boolean().optional(), simulate: z.boolean().optional() }).parse(await c.req.json());
  if (d.enabled !== undefined && name === 'CONDUCTOR') throw new Problem(409, 'CONDUCTOR enforces the rules, so it cannot be paused.');
  if (d.autopilot) {
    if (!canAutopilot(name)) throw new Problem(409, `${name} always needs a person to check its work.`);
    if (!(await entitlements(ctx().ws.org_id)).autopilot) throw new Problem(409, 'Autopilot is part of the Growth plan and above.');
    const have = (await approvedCounts())[name] ?? 0;
    if (have < AGENTS[name].needed) throw new Problem(409, `${name} needs ${AGENTS[name].needed} approved messages first. It has ${have}.`);
  }
  await q(`UPDATE agents SET autopilot=coalesce($2,autopilot), enabled=coalesce($3,enabled), simulate=coalesce($4,simulate) WHERE name=$1`, [name, d.autopilot ?? null, d.enabled ?? null, d.simulate ?? null]);
  await audit('Changed an agent', { name, ...d });
  return c.json({ ok: true });
});
ws.post('/agents/:name/run', async (c) => c.json({ result: await rule(runAgent(agentName(c))) }));

ws.get('/tasks', async (c) => c.json(await q(`SELECT t.*, c.company, c.first_name, c.last_name, c.phone, c.email, c.linkedin_url FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id WHERE t.status=$1 ORDER BY t.urgent DESC, t.created_at DESC LIMIT 200`, [c.req.query('status') === 'done' ? 'done' : 'open'])));
ws.post('/tasks/:id/done', async (c) => {
  const t = await one(`UPDATE tasks SET status='done', done_at=now() WHERE id=$1 AND status='open' RETURNING *`, [c.req.param('id')]);
  if (t?.message_id) await q(`UPDATE messages SET status='sent', sent_at=now() WHERE id=$1 AND status='with_human'`, [t.message_id]);
  if (t?.contact_id) await logToTimeline(await readContact(t.contact_id), actor(), `Finished: ${t.title}`);
  return c.json({ ok: true });
});

ws.patch('/tasks/:id', async (c) => { const { assignee } = z.object({ assignee: text(80).nullable() }).parse(await c.req.json()); await q(`UPDATE tasks SET assignee=$2 WHERE id=$1`, [param(c, 'id'), assignee || null]); return c.json({ ok: true }); });

ws.get('/kb', async (c) => c.json(await q(`SELECT id, title, body, status, source, updated_at FROM kb_articles ORDER BY status, title`)));
ws.post('/kb', async (c) => {
  const d = z.object({ id: z.uuid().optional(), title: text(200).min(1), body: text(8000), status: z.enum(['draft', 'published']) }).parse(await c.req.json());
  if (d.status === 'published' && !d.body) throw new Problem(422, 'Write the answer before publishing.');
  const id = await saveArticle(d); if (id) await saveDraft('article', id, { title: d.title, body: d.body, status: d.status });
  return c.json({ id });
});
ws.delete('/kb/:id', async (c) => { await q(`DELETE FROM kb_articles WHERE id=$1`, [c.req.param('id')]); return c.json({ ok: true }); });
ws.post('/kb/ask', async (c) => {
  limit(`ask:${ctx().ws.id}`, 20, 60_000);
  const { question } = z.object({ question: text(1000).min(1) }).parse(await c.req.json());
  const { data, writtenBy, articles } = await draftAnswer(question);
  return c.json({ answered: data.answered, type: data.type, reply: data.reply, written_by: writtenBy, articles: articles.map((a) => a.title) });
});

ws.get('/content', async (c) => c.json(await q(`SELECT * FROM content ORDER BY created_at DESC, kind LIMIT 100`)));
ws.post('/content', async (c) => { await awake('ECHO'); const { idea } = z.object({ idea: text(2000).min(5) }).parse(await c.req.json()); return c.json({ result: await runEcho(idea) }); });
ws.patch('/content/:id', async (c) => {
  const d = z.object({ body: text(20000).min(1).optional(), status: z.enum(['draft', 'approved', 'posted', 'rejected']).optional() }).parse(await c.req.json());
  await q(`UPDATE content SET body=coalesce($2,body), status=coalesce($3,status) WHERE id=$1`, [c.req.param('id'), d.body ?? null, d.status ?? null]);
  return c.json({ ok: true });
});

ws.get('/imports', async (c) => c.json({
  imports: await q(`SELECT i.id, i.kind, i.filename, i.status, i.created_at, i.mapping, i.issues, jsonb_array_length(i.rows) total, (SELECT jsonb_agg(r) FROM (SELECT r FROM jsonb_array_elements(i.rows) r LIMIT 8) x) preview, c.company, c.id contact_id FROM imports i LEFT JOIN contacts c ON c.id=i.contact_id ORDER BY i.created_at DESC`),
  accounts: await q(`SELECT id, company FROM contacts WHERE account_id IS NOT NULL ORDER BY company`),
}));
ws.post('/imports', async (c) => {
  await awake('ATLAS');
  const d = z.object({ contact_id: z.uuid(), kind: z.enum(['crew', 'sites', 'customers']), filename: text(200), csv: z.string().max(2_500_000) }).parse(await c.req.json());
  const contact = await readContact(d.contact_id);
  const r = await rule((async () => prepareImport(d.kind, d.csv))());
  const row = await one(`INSERT INTO imports (contact_id, kind, filename, mapping, rows, issues, created_at) VALUES ($1,$2,$3,$4,$5,$6,now()) RETURNING id`, [contact.id, d.kind, d.filename, JSON.stringify(r.mapping), JSON.stringify(r.rows), JSON.stringify(r.issues)]);
  await logToTimeline(contact, 'ATLAS', `Prepared ${r.rows.length} ${d.kind} records as a draft`, `${r.issues.length} things for a person to check`);
  return c.json({ id: row.id });
});
ws.post('/imports/:id/approve', async (c) => {
  const r = await one(`UPDATE imports SET status='approved' WHERE id=$1 AND status='draft' RETURNING contact_id, kind`, [c.req.param('id')]);
  if (r?.contact_id) await logToTimeline(await readContact(r.contact_id), actor(), `Checked and approved the ${r.kind} list`);
  return c.json({ ok: true });
});
ws.get('/imports/:id/export', async (c) => {
  const r = await one(`SELECT kind, rows FROM imports WHERE id=$1 AND status='approved'`, [c.req.param('id')]);
  if (!r) throw new Problem(409, 'Approve the list before downloading it.');
  c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Content-Disposition', `attachment; filename="${r.kind}-clean.csv"`);
  return c.body(toCsv(r.rows));
});
ws.delete('/imports/:id', async (c) => { await q(`DELETE FROM imports WHERE id=$1`, [c.req.param('id')]); return c.json({ ok: true }); });

ws.get('/system', (c) => c.json({
  sending: { live: config.sendLive && ghlReady(), open_now: inSendWindow(new Date()), next: nextSendWindow(new Date()), quiet: `No messages ${quietText()}`, cap: config.weeklyTouchCap },
  connections: [
    { name: 'Postgres', ok: true, note: hasVector ? 'Connected, with pgvector' : 'Connected. pgvector is missing, so knowledge search matches words' },
    { name: 'OpenAI', ok: openaiReady(), test: 'openai', note: openaiReady() ? `${config.openai.fast} for sorting, ${config.openai.writer} for writing` : 'Add the key in Settings. Until then drafts use templates' },
    { name: 'GoHighLevel', ok: ghlReady(), test: 'ghl', note: ghlReady() ? `Pipeline "${config.ghl.pipelineName}"` : 'Add the token and location ID in Settings' },
    { name: 'Apollo', ok: Boolean(config.apollo.apiKey), test: 'apollo', note: config.apollo.apiKey ? `Up to ${config.apollo.dailyLimit} people a day` : config.demoMode ? 'Not connected. HUNTER uses sample leads' : 'Add the key in Settings' },
    { name: 'Companies House', ok: Boolean(config.companiesHouseKey), test: 'companies', note: config.companiesHouseKey ? 'Checks each firm is a limited company or LLP' : 'Not connected. A person confirms each firm by hand' },
  ],
  triggers: profile().triggers.map((t) => ({ feature: t.feature, rule: `${t.event} at least ${t.atLeast} time${t.atLeast === 1 ? '' : 's'} in ${t.windowDays} days, then quiet for ${t.coolOffDays} days` })),
}));
ws.post('/system/test/:what', async (c) => {
  if (c.req.param('what') === 'ghl') { if (!ghlReady()) throw new Problem(409, 'GoHighLevel is not set up yet.'); await rule(testConnection()); return c.json({ result: 'Connected, and all ten stages are there.' }); }
  if (c.req.param('what') === 'apollo') { if (!config.apollo.apiKey) throw new Problem(409, 'Apollo is not set up yet.'); await rule(testApollo()); return c.json({ result: 'Apollo accepted the key.' }); }
  if (c.req.param('what') === 'companies') { if (!config.companiesHouseKey) throw new Problem(409, 'Companies House is not set up yet.'); await rule(testCompaniesHouse()); return c.json({ result: 'Companies House accepted the key.' }); }
  if (!openaiReady()) throw new Problem(409, 'OpenAI is not set up yet.');
  for (const tier of ['fast', 'writer'] as const) {
    const r = await think({ agent: 'BRIDGE', activity: 'test', tier, schema: z.object({ ok: z.boolean() }), prompt: 'Reply with ok set to true.', fallback: () => ({ ok: false }) });
    if (r.degraded) throw new Problem(409, `${config.openai[tier]} did not answer. Check the key and the model name; the server log has the reason.`);
  }
  return c.json({ result: 'Both models answered.' });
});

ws.get('/settings', (c) => { c.header('Cache-Control', 'no-store'); return c.json(listSettings(may(c, 'configure'))); });
ws.put('/settings', async (c) => {
  const { values } = z.object({ values: z.record(z.string(), z.string()) }).parse(await c.req.json());
  await rule(saveSettings(values));
  resetModels(); resetGhl();
  if (config.sendLive && !ghlReady()) await setLive(false); // never spring back to life when a key returns
  await audit('Changed settings', { names: Object.keys(values) }); // names only, never values
  if (values.OPENAI_API_KEY) void backfillEmbeddings().catch((e) => console.error('embeddings:', e.message));
  return c.json({ ok: true });
});
ws.get('/settings/mode', async (c) => c.json({ demo: config.demoMode, live: config.sendLive, ghl: ghlReady(), openai: openaiReady(), quiet: quietText(), stages: STAGES.map((x) => x.label),
  waiting: (await one(`SELECT count(*)::int n FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.status='scheduled' AND NOT c.is_sample`))!.n }));
ws.post('/settings/demo', async (c) => { const { on } = z.object({ on: z.boolean() }).parse(await c.req.json()); await rule(setDemo(on)); return c.json({ ok: true }); });
ws.post('/settings/live', async (c) => {
  const d = z.object({ on: z.boolean(), password: z.string().max(200).default(''), code: z.string().max(10).default(''), channels: z.array(z.enum(['email', 'sms'])).min(1).default(['email']) }).parse(await c.req.json()), u = c.get('user');
  if (d.on) {
    if (!u.mfa_on) throw new Problem(403, 'Turn on two-step sign-in under Your account first. Real sending needs it.');
    await guarded([`pw:${u.id}`], async () => { if (!(await passwordOk(u.id, d.password)) || !(await mfaOk(u.id, d.code))) throw new Problem(403, 'That password or code is not right. Each code works once.'); });
  }
  await rule(setLive(d.on, d.channels));
  return c.json({ ok: true });
});
// The one secret people must copy out, because other systems have to send it.
ws.post('/settings/webhook-secret', async (c) => { if (!ctx().ws.legacy) throw new Problem(404, 'Not found'); await audit('Looked at the old shared secret'); return c.json({ value: config.webhookSecret }); });

/** The flowchart: counts for each box, and what has happened since the last look. */
ws.get('/flow', async (c) => {
  const after = Number(c.req.query('after')) || 0;
  const [entries, stages, agents, counts, week] = await Promise.all([
    q(`SELECT * FROM (SELECT t.id::int id, t.actor, t.action, t.why, t.contact_id, t.at, t.trace, c.company, c.first_name FROM timeline t JOIN contacts c ON c.id=t.contact_id WHERE t.id > $1 ORDER BY t.id DESC LIMIT $2) x ORDER BY id`, [after, after ? 60 : 24]),
    q(`SELECT stage, count(*)::int n FROM contacts GROUP BY 1`), q(`SELECT name, enabled, autopilot FROM agents`),
    one(`SELECT (SELECT count(DISTINCT sequence_id)::int FROM messages WHERE status='pending_approval') approvals, (SELECT count(*)::int FROM tasks WHERE status='open') tasks, (SELECT count(*)::int FROM messages WHERE status='scheduled') scheduled,
      (SELECT count(*)::int FROM messages WHERE direction='out' AND sent_at > $1) sent, (SELECT count(*)::int FROM messages WHERE direction='in' AND created_at > $1) received, (SELECT count(*)::int FROM events WHERE occurred_at > $1) events,
      (SELECT count(*)::int FROM contacts WHERE source='website' AND created_at > $1) forms, (SELECT count(*)::int FROM contacts WHERE source='apollo' AND created_at > $1) leads`, [new Date(Date.now() - 7 * DAY)]),
    q(`SELECT actor, count(*)::int n FROM timeline WHERE at > $1 GROUP BY 1`, [new Date(Date.now() - 7 * DAY)])]);
  return c.json({ entries, counts, live: config.sendLive && ghlReady(), stages: STAGES.map((s) => ({ key: s.key, label: s.label, n: stages.find((x) => x.stage === s.key)?.n ?? 0 })), agents: Object.fromEntries(agents.map((x) => [x.name, { enabled: x.enabled, autopilot: x.autopilot, n: week.find((w) => w.actor === x.name)?.n ?? 0 }])) });
});

/** The searchable record behind Live flow. */
const RESULTS: Record<string, string> = { sent: '^(Sent ("|a [a-z-]+ message$)|Simulated sending)', drafted: '^(Drafted|Prepared)', approved: '^Approved', held: '^(Blocked|Cancelled|Rejected|Opted out|Sent a message back)', task: '^Created a task', moved: '^(Moved|Added to)' };
ws.get('/timeline', async (c) => {
  const stage = c.req.query('stage'), day = (k: string) => { const v = c.req.query(k); return v && !Number.isNaN(+new Date(v)) ? new Date(v) : null; };
  const names = stage ? Object.entries(AGENTS).filter(([, a]) => a.stage === stage).map(([n]) => n) : null;
  return c.json(await q(`SELECT t.id::int id, t.actor, t.action, t.why, t.at, t.trace, t.contact_id, c.company FROM timeline t LEFT JOIN contacts c ON c.id=t.contact_id WHERE ($1::text[] IS NULL OR t.actor = ANY($1)) AND ($2::timestamptz IS NULL OR t.at >= $2) AND ($3::timestamptz IS NULL OR t.at < $3) AND ($4::bigint IS NULL OR t.id < $4) AND ($5::text IS NULL OR t.action ~ $5) ORDER BY t.id DESC LIMIT 100`, [names, day('from'), day('to'), Number(c.req.query('before')) || null, RESULTS[c.req.query('status') ?? ''] ?? null]));
});

const demoOnly = () => { if (!config.demoMode) throw new Problem(403, 'Demo mode is off.'); };
ws.get('/demo', async (c) => { demoOnly(); const s = await walkState(); return c.json({ step: s.step, contactId: s.contactId, steps: WALK.map(({ day, agent, title }) => ({ day, agent, title })) }); });
ws.post('/demo/next', async (c) => { demoOnly(); return c.json(await rule(walkNext())); });
ws.post('/demo/restart', async (c) => { demoOnly(); await walkReset(); return c.json({ ok: true }); });
ws.post('/demo/reset', async (c) => { demoOnly(); await loadSamples(); return c.json({ ok: true }); });
ws.all('*', () => { throw new Problem(404, 'Not found'); });

app.use('/api/w/*', async (c, next) => { const u = await currentUser(c); if (!u) throw new Problem(401, 'Please sign in.'); c.set('user', u); await next(); });
app.route('/api/w/:ws', ws);
app.route('/api', platform);
app.all('/api/*', () => { throw new Problem(404, 'Not found'); });
