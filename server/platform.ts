// Routes above any one business: signing in, your account, the organisation, its people and billing, and the platform console.
import { Hono } from 'hono';
import { deleteCookie, getCookie } from 'hono/cookie';
import { z } from 'zod';
import { acceptInvite, changePassword, endSession, findLogin, invite, mfaOk, newMfa, orgRole, passwordOk, places, readInvite, type OrgRole, type User } from './auth.ts';
import { addons, billingProblem, buyCredits, changePlan, fitToPlan, plansForSale, portal, receipts, startCheckout } from './billing.ts';
import { DAY } from './clock.ts';
import { config, ghlReady } from './config.ts';
import { creditSummary, entitlements, grant } from './credits.ts';
import { one, q, sys, sysOne, tx } from './db.ts';
import { csv, currentUser, guarded, ip, limit, param, Problem, rule, signIn, text, type C, type Env } from './http.ts';
import { firstSetup, setupNeeded } from './setup.ts';
import { audit, createWorkspace, forget, inWorkspace, setStatus } from './workspaces.ts';

export const platform = new Hono<Env>();
const pw = z.string().max(200);
const needPassword = (c: C, p: string) => guarded([`pw:${c.get('user').id}`], async () => { if (!(await passwordOk(c.get('user').id, p))) throw new Problem(403, 'That password is not right.'); });

// Open to anyone ------------------------------------------------------------------------------------------
platform.get('/setup', async (c) => c.json({ needed: await setupNeeded() }));
platform.post('/setup', async (c) => {
  const d = z.object({ code: z.string().max(40), password: pw }).parse(await c.req.json());
  const id = await guarded([ip(c)], () => rule(firstSetup(d)));
  await signIn(c, id); return c.json({ ok: true });
});
platform.post('/login', async (c) => {
  const d = z.object({ email: z.string().max(200), password: pw, code: z.string().max(10).default('') }).parse(await c.req.json());
  const keys = [ip(c), `login:${d.email.trim().toLowerCase()}`];
  const u = await guarded(keys, async () => {
    const found = await findLogin(d.email, d.password); if (!found) throw new Problem(401, 'That email or password is not right.');
    if (found.mfa_on && d.code && !(await mfaOk(found.id, d.code))) throw new Problem(401, 'That code is not right, or has been used.', { code: true });
    return found;
  });
  if (u.mfa_on && !d.code) throw new Problem(401, 'Enter the code from your authenticator app.', { code: true });
  await signIn(c, u.id); return c.json({ ok: true });
});
platform.post('/logout', async (c) => { const t = getCookie(c, 'session'); if (t) await endSession(t); deleteCookie(c, 'session', { path: '/' }); return c.json({ ok: true }); });
platform.get('/invite/:token', async (c) => { const i = await readInvite(c.req.param('token')); if (!i) throw new Problem(404, 'This invitation has been used or has run out. Ask for a new one.'); return c.json(i); });
platform.post('/invite/:token', async (c) => {
  const d = z.object({ name: text(80).default(''), password: pw }).parse(await c.req.json());
  const r = await guarded([ip(c)], () => rule(acceptInvite(c.req.param('token'), d.name, d.password)));
  await audit('Joined the organisation', {}, { org: r.orgId, user: { id: r.userId, name: (await sysOne(`SELECT name FROM users WHERE id=$1`, [r.userId])).name } });
  // Someone with two-step sign-in still has to pass it.
  const mfa = (await sysOne(`SELECT mfa_on FROM users WHERE id=$1`, [r.userId])).mfa_on; if (!mfa) await signIn(c, r.userId);
  return c.json({ ok: true, sign_in: mfa });
});
platform.use('*', async (c, next) => { const u = await currentUser(c); if (!u) throw new Problem(401, 'Please sign in.'); c.set('user', u); await next(); });

// Your account ----------------------------------------------------------------------------------------------
platform.get('/session', async (c) => {
  const u = c.get('user'); c.header('Cache-Control', 'no-store');
  return c.json({ user: { id: u.id, name: u.name, email: u.email, mfa: u.mfa_on, platform_admin: u.platform_admin }, last: u.last_place, orgs: await places(u.id) });
});
platform.put('/session/place', async (c) => {
  const { place } = z.object({ place: z.string().regex(/^[0-9a-f-]{36}\/([0-9a-f-]{36}|all)$/) }).parse(await c.req.json());
  await sys(`UPDATE users SET last_place=$2 WHERE id=$1`, [c.get('user').id, place]); return c.json({ ok: true });
});
platform.post('/account/password', async (c) => {
  const d = z.object({ current: pw, next: pw }).parse(await c.req.json()), u = c.get('user');
  await needPassword(c, d.current); await rule(changePassword(u.id, d.next)); await signIn(c, u.id); return c.json({ ok: true });
});
platform.post('/account/mfa/start', async (c) => { const d = z.object({ password: pw }).parse(await c.req.json()); await needPassword(c, d.password); if (c.get('user').mfa_on) throw new Problem(409, 'Two-step sign-in is already on.'); c.header('Cache-Control', 'no-store'); return c.json(await newMfa(c.get('user'))); });
platform.post('/account/mfa/confirm', async (c) => {
  const { code } = z.object({ code: text(10) }).parse(await c.req.json()), u = c.get('user');
  await guarded([`mfa:${u.id}`], async () => { if (!(await mfaOk(u.id, code))) throw new Problem(403, 'That code is not right. Check the time on your phone and try the next one.'); });
  await sys(`UPDATE users SET mfa_on=true WHERE id=$1`, [u.id]); return c.json({ ok: true });
});
platform.post('/account/mfa/off', async (c) => { const d = z.object({ password: pw }).parse(await c.req.json()); await needPassword(c, d.password); await sys(`UPDATE users SET mfa_on=false, mfa_sealed=NULL WHERE id=$1`, [c.get('user').id]); return c.json({ ok: true }); });

// The organisation ---------------------------------------------------------------------------------------------
const org = new Hono<Env & { Variables: { role: OrgRole; org: string } }>();
org.use('*', async (c, next) => {
  const id = param(c, 'org'), role = await orgRole(c.get('user').id, id);
  if (!role) throw new Problem(404, 'Not found');
  c.set('role', role); c.set('org', id); await next();
});
const needs = (c: any, ...roles: OrgRole[]) => { if (!roles.includes(c.get('role'))) throw new Problem(403, roles.length === 1 ? 'Only the owner can do that.' : 'Only an owner or administrator can do that.'); };
const by = (c: any) => ({ org: c.get('org') as string, user: c.get('user') as User });
const ours = async (c: any, ws: string) => { if (!(await sysOne(`SELECT 1 FROM workspaces WHERE id=$1 AND org_id=$2`, [ws, c.get('org')]))) throw new Problem(404, 'That business does not exist'); return ws; };

org.get('/', async (c) => {
  const o = await sysOne(`SELECT id, name, internal, stopped, billing_state, grace_until, shared_optout, daily_credit_limit FROM organisations WHERE id=$1`, [c.get('org')]), e = await entitlements(o.id), admin = c.get('role') !== 'member';
  return c.json({ ...o, role: c.get('role'), entitlements: e, alerts: admin ? await sys(`SELECT id, message, kind, at, workspace_id FROM alerts WHERE org_id=$1 AND at > now() - interval '35 days' ORDER BY at DESC LIMIT 20`, [o.id]) : [] });
});
org.patch('/', async (c) => {
  needs(c, 'owner', 'admin');
  const d = z.strictObject({ name: text(120).min(1).optional(), stopped: z.boolean().optional(), shared_optout: z.boolean().optional(), daily_credit_limit: z.number().int().min(1).max(1e6).nullable().optional() }).parse(await c.req.json());
  if (d.daily_credit_limit !== undefined) needs(c, 'owner');
  for (const [k, v] of Object.entries(d)) await sys(`UPDATE organisations SET ${k}=$2 WHERE id=$1`, [c.get('org'), v]);
  await audit(d.stopped === true ? 'Emergency stop for every business' : d.stopped === false ? 'Ended the emergency stop' : 'Changed organisation settings', d, by(c));
  return c.json({ ok: true });
});

/** One business's share of the group figures. Counts only, so they can be added up; percentages are worked out at the end. */
const figures = async () => {
  const week = new Date(Date.now() - 7 * DAY);
  const [r, deals] = await Promise.all([one(`SELECT
      (SELECT count(*)::int FROM contacts WHERE created_at > $1 AND NOT is_sample) leads,
      (SELECT count(*)::int FROM contacts WHERE score >= $2 AND NOT is_sample) qualified,
      (SELECT count(*)::int FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.direction='in' AND m.classification='Interested' AND m.created_at > $1 AND NOT c.is_sample) positive,
      (SELECT count(*)::int FROM timeline t JOIN contacts c ON c.id=t.contact_id WHERE t.action LIKE '%to Call booked' AND t.at > $1 AND NOT c.is_sample) booked,
      (SELECT count(DISTINCT m.contact_id)::int FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.agent='SCRIBE' AND m.status='sent' AND NOT c.is_sample) contacted,
      (SELECT count(DISTINCT o.contact_id)::int FROM messages o JOIN contacts c ON c.id=o.contact_id WHERE o.agent='SCRIBE' AND o.status='sent' AND NOT c.is_sample AND EXISTS (SELECT 1 FROM messages i WHERE i.contact_id=o.contact_id AND i.direction='in' AND i.kind <> 'support')) replied,
      (SELECT count(*)::int FROM contacts WHERE account_id IS NOT NULL AND NOT is_sample) accounts,
      (SELECT count(*)::int FROM contacts WHERE account_id IS NOT NULL AND activated_at IS NOT NULL AND NOT is_sample) activated,
      (SELECT count(*)::int FROM contacts WHERE health_band='green' AND NOT is_sample) green, (SELECT count(*)::int FROM contacts WHERE health_band='amber' AND NOT is_sample) amber, (SELECT count(*)::int FROM contacts WHERE health_band='red' AND NOT is_sample) red,
      (SELECT count(DISTINCT m.sequence_id)::int FROM messages m JOIN contacts c ON c.id=m.contact_id WHERE m.status='pending_approval' AND NOT c.is_sample) approvals,
      (SELECT count(*)::int FROM tasks t LEFT JOIN contacts c ON c.id=t.contact_id WHERE t.status='open' AND NOT coalesce(c.is_sample,false)) tasks`, [week, config.hunterMinScore]),
    q(`SELECT deal_currency currency, coalesce(sum(deal_value) FILTER (WHERE deal_won_at IS NULL AND stage <> 'nurture'),0)::float pipeline, coalesce(sum(deal_value) FILTER (WHERE deal_won_at IS NOT NULL AND deal_source='crm'),0)::float won_crm, coalesce(sum(deal_value) FILTER (WHERE deal_won_at IS NOT NULL AND deal_source='manual'),0)::float won_manual FROM contacts WHERE deal_value IS NOT NULL AND NOT is_sample GROUP BY 1`)]);
  return { ...r, deals, live: config.sendLive && ghlReady(), demo: config.demoMode } as Record<string, any>;
};
org.get('/summary', async (c) => {
  needs(c, 'owner', 'admin');
  const ent = await entitlements(c.get('org')); if (!ent.group_reporting && ent.workspaces > 1) throw new Problem(403, 'Group reporting is not part of your plan.');
  const list = await sys(`SELECT id, name, logo, status, stopped FROM workspaces WHERE org_id=$1 AND status <> 'archived' ORDER BY created_at, name`, [c.get('org')]);
  const rows = await Promise.all(list.map(async (w) => ({ ...w, ...(await inWorkspace(w.id, figures)) }) as Record<string, any>));
  const sum = (k: string) => rows.reduce((a, r) => a + r[k], 0), money = new Map<string, any>();
  for (const r of rows) for (const d of r.deals) { const m = money.get(d.currency) ?? { currency: d.currency, pipeline: 0, won_crm: 0, won_manual: 0 }; for (const k of ['pipeline', 'won_crm', 'won_manual']) m[k] += d[k]; money.set(d.currency, m); }
  const keys = ['leads', 'qualified', 'positive', 'booked', 'contacted', 'replied', 'accounts', 'activated', 'green', 'amber', 'red', 'approvals', 'tasks'];
  const credits = await creditSummary(c.get('org'));
  return c.json({ businesses: rows, total: { ...Object.fromEntries(keys.map((k) => [k, sum(k)])), active: rows.filter((r) => r.status === 'active').length, money: [...money.values()], credits: credits.remaining } });
});

org.post('/businesses', async (c) => {
  needs(c, 'owner', 'admin'); limit(`create:${c.get('org')}`, 10, 3600_000, 'That is a lot of new businesses in an hour. Try again later.');
  const d = z.object({ name: text(120).min(1), template: z.enum(['generic', 'inspect360']).default('generic') }).parse(await c.req.json());
  const o = await sysOne(`SELECT internal FROM organisations WHERE id=$1`, [c.get('org')]);
  const id = await rule(createWorkspace(c.get('org'), d.name, o.internal ? d.template : 'generic'));
  await audit('Added a business', { name: d.name }, { ...by(c), ws: id }); return c.json({ id });
});
org.get('/businesses', async (c) => {
  needs(c, 'owner', 'admin');
  const s = await creditSummary(c.get('org'));
  return c.json({ limit: (await entitlements(c.get('org'))).workspaces, businesses: await sys(`SELECT w.id, w.name, w.logo, w.status, w.stopped, w.monthly_credit_cap cap, w.created_at, w.archived_at, (SELECT count(*)::int FROM ws_members m WHERE m.workspace_id=w.id) people, (SELECT coalesce(-sum(credits),0)::int FROM usage_ledger u WHERE u.workspace_id=w.id AND kind='debit' AND at >= $2) used FROM workspaces w WHERE org_id=$1 ORDER BY (status='archived'), created_at`, [c.get('org'), s.from]) });
});
org.patch('/businesses/:id', async (c) => {
  needs(c, 'owner', 'admin'); const id = await ours(c, param(c, 'id'));
  const d = z.strictObject({ status: z.enum(['draft', 'active', 'archived']).optional(), cap: z.number().int().min(0).max(1e7).nullable().optional() }).parse(await c.req.json());
  if (d.cap !== undefined) { needs(c, 'owner'); await sys(`UPDATE workspaces SET monthly_credit_cap=$2 WHERE id=$1`, [id, d.cap]); await audit('Changed the credit budget', { cap: d.cap }, { ...by(c), ws: id }); }
  if (d.status) { await rule(setStatus(c.get('org'), id, d.status)); await audit(`Set the business to ${d.status}`, {}, { ...by(c), ws: id }); }
  return c.json({ ok: true });
});
/** Erases the business's records for good. Opt-outs and the billing ledger stay, because they have to. */
org.post('/businesses/:id/erase', async (c) => {
  needs(c, 'owner'); const id = await ours(c, param(c, 'id')), d = z.object({ password: pw, name: z.string() }).parse(await c.req.json());
  const w = await sysOne(`SELECT name, status, legacy FROM workspaces WHERE id=$1`, [id]);
  if (w.status !== 'archived') throw new Problem(409, 'Archive the business first.'); if (d.name !== w.name) throw new Problem(409, 'The name does not match.');
  await needPassword(c as any, d.password);
  await inWorkspace(id, async () => { for (const t of ['tasks', 'imports', 'messages', 'timeline', 'events', 'content', 'kb_articles', 'contacts', 'agents', 'settings', 'app_keys', 'config_versions']) await q(`DELETE FROM ${t}`); });
  await sys(`DELETE FROM connections WHERE workspace_id=$1`, [id]); forget(id);
  await audit('Erased all records', { name: w.name }, { ...by(c), ws: id }); return c.json({ ok: true });
});

// People
org.get('/people', async (c) => {
  needs(c, 'owner', 'admin');
  const [people, access, invites, e] = await Promise.all([
    sys(`SELECT u.id, u.name, u.email, u.mfa_on mfa, m.role, m.frozen FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=$1 ORDER BY (m.role='owner') DESC, u.name`, [c.get('org')]),
    sys(`SELECT user_id, workspace_id, role FROM ws_members WHERE org_id=$1`, [c.get('org')]),
    sys(`SELECT left(i.token_hash,16) id, i.email, i.org_role, i.ws_role, w.name business, i.expires_at FROM invitations i LEFT JOIN workspaces w ON w.id=i.workspace_id WHERE i.org_id=$1 AND used_at IS NULL AND expires_at > now() ORDER BY i.created_at DESC`, [c.get('org')]), entitlements(c.get('org'))]);
  return c.json({ limit: e.members, people: people.map((p) => ({ ...p, access: access.filter((a) => a.user_id === p.id).map((a) => ({ id: a.workspace_id, role: a.role })) })), invites });
});
const WsRoleZ = z.enum(['business_admin', 'manager', 'approver', 'viewer']);
org.post('/invites', async (c) => {
  needs(c, 'owner', 'admin'); limit(`invite:${c.get('org')}`, 30, 3600_000);
  const d = z.object({ email: z.email().max(200), org_role: z.enum(['admin', 'member']), workspace_id: z.uuid().optional(), ws_role: WsRoleZ.optional() }).parse(await c.req.json());
  if (d.org_role === 'admin') needs(c, 'owner');
  const token = await rule(invite(c.get('org'), c.get('user'), d));
  await audit('Invited someone', { email: d.email, org_role: d.org_role, ws_role: d.ws_role }, { ...by(c), ws: d.workspace_id });
  return c.json({ link: `${config.appUrl}/join/${token}` });
});
org.delete('/invites/:id', async (c) => { needs(c, 'owner', 'admin'); await sys(`UPDATE invitations SET expires_at=now() WHERE org_id=$1 AND left(token_hash,16)=$2`, [c.get('org'), c.req.param('id')]); await audit('Cancelled an invitation', {}, by(c)); return c.json({ ok: true }); });
const target = async (c: any, id: string) => { const m = await sysOne(`SELECT role FROM org_members WHERE org_id=$1 AND user_id=$2`, [c.get('org'), id]); if (!m) throw new Problem(404, 'Not found'); if (m.role === 'owner') throw new Problem(409, 'The owner cannot be changed here. Transfer ownership instead.'); if (m.role === 'admin') needs(c, 'owner'); return m; };
org.patch('/people/:id', async (c) => {
  needs(c, 'owner', 'admin'); const id = param(c, 'id'); await target(c, id);
  const d = z.strictObject({ role: z.enum(['admin', 'member']).optional(), frozen: z.literal(false).optional(), access: z.array(z.object({ id: z.uuid(), role: WsRoleZ })).max(100).optional() }).parse(await c.req.json());
  if (d.role === 'admin') needs(c, 'owner');
  for (const a of d.access ?? []) await ours(c, a.id);
  await rule(tx(async (run) => {
    await run(`SELECT 1 FROM organisations WHERE id=$1 FOR UPDATE`, [c.get('org')]);
    if (d.frozen === false) { const { members } = await entitlements(c.get('org'), run); if ((await run(`SELECT count(*)::int n FROM org_members WHERE org_id=$1 AND NOT frozen`, [c.get('org')]))[0].n >= members) throw new Error('Your plan has no free places for team members.'); await run(`UPDATE org_members SET frozen=false WHERE org_id=$1 AND user_id=$2`, [c.get('org'), id]); }
    if (d.role) await run(`UPDATE org_members SET role=$3 WHERE org_id=$1 AND user_id=$2`, [c.get('org'), id, d.role]);
    if (d.access) { await run(`DELETE FROM ws_members WHERE org_id=$1 AND user_id=$2`, [c.get('org'), id]); for (const a of d.access) await run(`INSERT INTO ws_members (org_id, workspace_id, user_id, role) VALUES ($1,$2,$3,$4)`, [c.get('org'), a.id, id, a.role]); }
  }));
  await audit('Changed someone\'s access', { user: id, ...d }, by(c)); return c.json({ ok: true });
});
org.delete('/people/:id', async (c) => {
  needs(c, 'owner', 'admin'); const id = param(c, 'id'); await target(c, id);
  await sys(`DELETE FROM org_members WHERE org_id=$1 AND user_id=$2`, [c.get('org'), id]); await sys(`DELETE FROM sessions WHERE user_id=$1`, [id]);
  await audit('Removed someone', { user: id }, by(c)); return c.json({ ok: true });
});
org.post('/transfer', async (c) => {
  needs(c, 'owner'); const d = z.object({ to: z.uuid(), password: pw }).parse(await c.req.json()); await needPassword(c as any, d.password);
  await rule(tx(async (run) => {
    if (d.to === c.get('user').id || !(await run(`UPDATE org_members SET role='owner' WHERE org_id=$1 AND user_id=$2 AND NOT frozen RETURNING 1`, [c.get('org'), d.to])).length) throw new Error('Choose someone else who is already in the organisation.');
    await run(`UPDATE org_members SET role='admin' WHERE org_id=$1 AND user_id=$2`, [c.get('org'), c.get('user').id]);
  }));
  await audit('Transferred ownership', { to: d.to }, by(c)); return c.json({ ok: true });
});
org.get('/audit', async (c) => { needs(c, 'owner', 'admin'); return c.json(await sys(`SELECT a.id, a.who, a.action, a.detail, a.at, w.name business FROM audit a LEFT JOIN workspaces w ON w.id=a.workspace_id WHERE a.org_id=$1 ORDER BY a.at DESC, a.id DESC LIMIT 200`, [c.get('org')])); });
org.post('/support-access', async (c) => {
  needs(c, 'owner'); const { hours } = z.object({ hours: z.number().int().min(0).max(72) }).parse(await c.req.json());
  await sys(`UPDATE support_access SET expires_at=now() WHERE org_id=$1 AND expires_at > now()`, [c.get('org')]);
  if (hours) await sys(`INSERT INTO support_access (org_id, granted_by, expires_at) VALUES ($1,$2, now() + make_interval(hours => $3))`, [c.get('org'), c.get('user').id, hours]);
  await audit(hours ? `Let Vortiq support look for ${hours} hours` : 'Ended support access', {}, by(c)); return c.json({ ok: true });
});

// Usage and billing
const period = (c: any) => { const d = (k: string) => { const v = c.req.query(k); return v && !Number.isNaN(+new Date(v)) ? new Date(v) : null; }; return { from: d('from'), to: d('to'), ws: c.req.query('business') || null, agent: c.req.query('agent') || null }; };
org.get('/usage', async (c) => {
  needs(c, 'owner', 'admin'); const id = c.get('org'), s = await creditSummary(id);
  const [split, tariff, o, by_business] = await Promise.all([
    sys(`SELECT w.name business, u.workspace_id, u.agent, u.activity, count(*)::int n, -sum(u.credits)::int credits FROM usage_ledger u LEFT JOIN workspaces w ON w.id=u.workspace_id WHERE u.org_id=$1 AND u.kind='debit' AND u.at >= $2 GROUP BY 1,2,3,4 ORDER BY credits DESC`, [id, s.from]),
    sysOne(`SELECT version, weights FROM tariffs WHERE active_from <= now() ORDER BY version DESC LIMIT 1`),
    sysOne(`SELECT billing_state, grace_until, internal, cancel_at_end, next_plan, next_extra, extra_workspaces, period_start, period_end, keep_workspaces, keep_users, daily_credit_limit FROM organisations WHERE id=$1`, [id]),
    sys(`SELECT w.id, w.name, w.monthly_credit_cap cap, coalesce((SELECT -sum(credits) FROM usage_ledger u WHERE u.workspace_id=w.id AND kind='debit' AND at >= $2),0)::int used FROM workspaces w WHERE w.org_id=$1 AND w.status <> 'archived' ORDER BY w.created_at`, [id, s.from])]);
  return c.json({ summary: s, split, by_business, tariff, billing: { ...o, problem: billingProblem() ?? null }, entitlements: await entitlements(id), plans: await plansForSale(), addons: await addons() });
});
org.get('/ledger.csv', async (c) => {
  needs(c, 'owner', 'admin'); const f = period(c); if (f.ws) await ours(c, f.ws);
  await audit('Exported the credit ledger', {}, by(c));
  return csv(c as any, 'credit-ledger.csv', await sys(`SELECT u.at, w.name business, u.kind, u.credits, u.agent, u.activity, u.tariff_version, u.note, u.activity_key reference FROM usage_ledger u LEFT JOIN workspaces w ON w.id=u.workspace_id WHERE u.org_id=$1 AND ($2::timestamptz IS NULL OR u.at >= $2) AND ($3::timestamptz IS NULL OR u.at < $3) AND ($4::uuid IS NULL OR u.workspace_id=$4) AND ($5::text IS NULL OR u.agent=$5) ORDER BY u.id DESC LIMIT 50000`, [c.get('org'), f.from, f.to, f.ws, f.agent]));
});
org.get('/receipts', async (c) => { needs(c, 'owner'); return c.json(await rule(receipts(c.get('org')))); });
org.post('/billing/checkout', async (c) => { needs(c, 'owner'); const d = z.object({ plan: text(40) }).parse(await c.req.json()); return c.json({ url: await rule(startCheckout(c.get('org'), d.plan, c.get('user').email)) }); });
org.post('/billing/topup', async (c) => { needs(c, 'owner'); const d = z.object({ addon: text(40) }).parse(await c.req.json()); return c.json({ url: await rule(buyCredits(c.get('org'), d.addon, c.get('user').email)) }); });
org.post('/billing/portal', async (c) => { needs(c, 'owner'); return c.json({ url: await rule(portal(c.get('org'))) }); });
org.post('/billing/change', async (c) => {
  needs(c, 'owner'); const d = z.object({ plan: text(40), extras: z.number().int().min(0).max(50), preview: z.boolean().default(false) }).parse(await c.req.json());
  const r = await rule(changePlan(c.get('org'), d.plan, d.extras, d.preview)); if (!d.preview) await audit('Changed the plan', d, by(c)); return c.json(r);
});
org.put('/billing/keep', async (c) => {
  needs(c, 'owner'); const d = z.object({ businesses: z.array(z.uuid()).max(100), people: z.array(z.uuid()).max(500) }).parse(await c.req.json());
  for (const w of d.businesses) await ours(c, w);
  await sys(`UPDATE organisations SET keep_workspaces=$2, keep_users=$3 WHERE id=$1`, [c.get('org'), d.businesses, d.people]); return c.json({ ok: true });
});

// The platform console. No customer records here, only counts ----------------------------------------------------
const admin = new Hono<Env>();
admin.use('*', async (c, next) => { const u = c.get('user'); if (!u.platform_admin) throw new Problem(404, 'Not found'); if (!u.mfa_on) throw new Problem(403, 'Turn on two-step sign-in under Your account to open the console.'); await next(); });
admin.get('/', async (c) => {
  const orgs = await sys(`SELECT o.id, o.name, o.internal, o.stopped, o.suspended, o.billing_state, o.plan_id, o.extra_workspaces, o.period_end, o.created_at, p.price_pence, (SELECT u.email FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=o.id AND m.role='owner' LIMIT 1) owner,
    (SELECT count(*)::int FROM workspaces w WHERE w.org_id=o.id AND w.status='active') active, (SELECT count(*)::int FROM workspaces w WHERE w.org_id=o.id AND w.status <> 'archived') businesses,
    (SELECT coalesce(-sum(credits),0)::int FROM usage_ledger u WHERE u.org_id=o.id AND kind='debit' AND at > now() - interval '30 days') credits_used,
    (SELECT coalesce(sum(remaining),0)::int FROM credit_grants g WHERE g.org_id=o.id AND (expires_at IS NULL OR expires_at > now())) credits_left,
    (SELECT sum(cost * fx_to_gbp)::float FROM usage_ledger u WHERE u.org_id=o.id AND at > now() - interval '30 days') cost_gbp,
    (SELECT count(*)::int FROM usage_ledger u WHERE u.org_id=o.id AND model IS NOT NULL AND (cost IS NULL OR fx_to_gbp IS NULL) AND at > now() - interval '30 days') uncosted,
    (SELECT count(*)::int FROM usage_ledger u WHERE u.org_id=o.id AND kind='release' AND note LIKE 'Failed%' AND at > now() - interval '7 days') ai_failures,
    (SELECT max(expires_at) FROM support_access s WHERE s.org_id=o.id AND s.expires_at > now()) support_until
    FROM organisations o LEFT JOIN plans p ON p.id=o.plan_id AND p.version=o.plan_version ORDER BY o.created_at`);
  const jobs = await sys(`SELECT name, state::text, count(*)::int n FROM heyteam_jobs.job WHERE created_on > now() - interval '7 days' AND state IN ('failed','retry','created','active') GROUP BY 1,2 ORDER BY 1`).catch(() => []);
  return c.json({ orgs, jobs, plans: await sys(`SELECT id, name, version FROM plans ORDER BY price_pence NULLS LAST`), connections: await sys(`SELECT o.name org, w.name business, k.kind, k.last_error, k.last_error_at FROM connections k JOIN workspaces w ON w.id=k.workspace_id JOIN organisations o ON o.id=w.org_id WHERE k.last_error_at > now() - interval '7 days' AND (k.last_ok_at IS NULL OR k.last_error_at > k.last_ok_at) ORDER BY k.last_error_at DESC LIMIT 50`), stripe: await sys(`SELECT id, type, received_at FROM stripe_events WHERE done_at IS NULL AND received_at < now() - interval '10 minutes' ORDER BY received_at DESC LIMIT 20`), audit: await sys(`SELECT a.id, o.name org, a.who, a.action, a.at FROM audit a LEFT JOIN organisations o ON o.id=a.org_id ORDER BY a.at DESC LIMIT 50`) });
});
admin.post('/orgs', async (c) => {
  const d = z.object({ name: text(120).min(1), owner_email: z.email().max(200) }).parse(await c.req.json());
  const id = (await sysOne(`INSERT INTO organisations (name) VALUES ($1) RETURNING id`, [d.name])).id as string;
  const token = await rule(invite(id, c.get('user'), { email: d.owner_email, org_role: 'owner' }));
  await audit('Created an organisation', { name: d.name }, { org: id, user: c.get('user') }); return c.json({ id, link: `${config.appUrl}/join/${token}` });
});
admin.patch('/orgs/:id', async (c) => {
  const id = param(c, 'id'), d = z.strictObject({ suspended: z.boolean().optional(), credits: z.number().int().min(1).max(1e6).optional(), contract: z.object({ name: text(60).min(1), workspaces: z.number().int().min(1).max(500), members: z.number().int().min(1).max(5000), credits: z.number().int().min(0).max(1e7) }).optional(), reason: text(300).min(3) }).parse(await c.req.json());
  if (!(await sysOne(`SELECT 1 FROM organisations WHERE id=$1`, [id]))) throw new Problem(404, 'Not found');
  if (d.suspended !== undefined) await sys(`UPDATE organisations SET suspended=$2 WHERE id=$1 AND NOT internal`, [id, d.suspended]);
  if (d.credits) { const ends = new Date(); ends.setUTCFullYear(ends.getUTCFullYear() + 1); await grant(id, 'adjustment', d.credits, `admin:${id}:${Date.now()}`, ends, d.reason); }
  if (d.contract) await tx(async (run) => { // an Enterprise agreement, invoiced outside the app
    if ((await run(`SELECT stripe_subscription s FROM organisations WHERE id=$1 FOR UPDATE`, [id]))[0].s) throw new Problem(409, 'This organisation pays through Stripe. End that subscription first.');
    const k = d.contract!, plan = `contract-${id}`, v = ((await run(`SELECT max(version) v FROM plans WHERE id=$1`, [plan]))[0].v ?? 0) + 1, month = new Date().toISOString().slice(0, 7), end = new Date(); end.setUTCMonth(end.getUTCMonth() + 1, 1); end.setUTCHours(0, 0, 0, 0);
    await run(`INSERT INTO plans (id, version, name, workspaces, members, credits, autopilot, group_reporting, sellable) VALUES ($1,$2,$3,$4,$5,$6,true,true,false)`, [plan, v, k.name, k.workspaces, k.members, k.credits]);
    await run(`UPDATE organisations SET plan_id=$2, plan_version=$3, billing_state='active' WHERE id=$1`, [id, plan, v]);
    await grant(id, 'included', k.credits, `contract:${id}:${month}`, end, `${k.name} monthly credits`, run); await fitToPlan(run, id);
  });
  await audit('Platform change', d, { org: id, user: c.get('user') }); return c.json({ ok: true });
});

// Mounted last, because Hono copies routes at the moment it mounts them.
platform.route('/org/:org', org);
platform.route('/admin', admin);
