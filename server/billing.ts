// Stripe, one customer and one subscription per organisation. What people may use follows Stripe's own record, never the browser's word.
// Test keys only, unless BILLING_LIVE is also set.
import { createHmac, timingSafeEqual } from 'node:crypto';
import { config } from './config.ts';
import { grant, reverseGrant } from './credits.ts';
import { sys, sysOne, tx, type Run } from './db.ts';
import { audit, forget } from './workspaces.ts';

const liveKey = () => /^(sk|rk)_live_/.test(config.stripe.key);
export const billingProblem = () => (!config.stripe.key ? 'Billing is not connected yet.' : liveKey() && !config.stripe.live ? 'Real billing is switched off on this server.' : undefined);

const encode = (v: unknown, at: string, out: URLSearchParams) => {
  if (v === undefined || v === null) return;
  if (typeof v === 'object') for (const [k, x] of Object.entries(v)) encode(x, at ? `${at}[${k}]` : k, out); else out.append(at, String(v));
};
async function stripe(method: 'GET' | 'POST', path: string, body: object = {}, once?: string): Promise<any> {
  const bad = billingProblem(); if (bad) throw new Error(bad);
  const form = new URLSearchParams(); encode(body, '', form);
  const res = await fetch(`${config.stripe.api}/v1${path}${method === 'GET' && form.size ? `?${form}` : ''}`, {
    method, body: method === 'POST' ? form : undefined, signal: AbortSignal.timeout(20_000),
    headers: { Authorization: `Bearer ${config.stripe.key}`, 'Stripe-Version': '2025-03-31.basil', ...(once && { 'Idempotency-Key': once }) },
  });
  const j = (await res.json().catch(() => ({}))) as any;
  if (!res.ok) { console.error(`Stripe ${method} ${path.split('?')[0]}: ${res.status} ${j.error?.code ?? j.error?.type ?? ''}`); throw new Error(j.error?.type === 'card_error' ? j.error.message : 'The payment provider could not do that. Try again shortly.'); }
  return j;
}

type Plan = { id: string; version: number; name: string; price_pence: number | null; workspaces: number; members: number; credits: number; autopilot: boolean; group_reporting: boolean; stripe_price: string | null };
const planRow = (id: string, version?: number, run: Run = sys) => run<Plan>(`SELECT * FROM plans WHERE id=$1 AND ($2::int IS NULL OR version=$2) ORDER BY version DESC LIMIT 1`, [id, version ?? null]).then((r) => r[0]);
export const plansForSale = () => sys<Plan>(`SELECT DISTINCT ON (id) id, version, name, price_pence, workspaces, members, credits, autopilot, group_reporting FROM plans WHERE sellable ORDER BY id, version DESC`).then((r) => r.sort((a, b) => a.price_pence! - b.price_pence!));
export const addons = () => sys(`SELECT id, name, price_pence, credits, recurring FROM addons ORDER BY price_pence`);

/** Our price list is the source. Each price is made in Stripe the first time it is needed; test and live ones are kept apart. */
async function priceId(table: 'plans' | 'addons', r: { id: string; version?: number; name: string; price_pence: number | null; stripe_price: string | null }, recurring: boolean) {
  const mode = liveKey() ? 'live' : 'test', saved = (r.stripe_price ?? '').split(' ').find((x) => x.startsWith(`${mode}:`));
  if (saved) return saved.slice(5);
  const key = `vortiq-${table}-${r.id}-v${r.version ?? 1}-${r.price_pence}`;
  const p = await stripe('POST', '/prices', { currency: 'gbp', unit_amount: r.price_pence, tax_behavior: 'exclusive', ...(recurring && { recurring: { interval: 'month' } }), product_data: { name: `Vortiq ${r.name}` }, metadata: { vortiq: key } }, key);
  await sys(`UPDATE ${table} SET stripe_price=trim(coalesce(stripe_price,'') || ' ' || $2) WHERE id=$1 ${table === 'plans' ? 'AND version=$3' : ''}`, [r.id, `${mode}:${p.id}`, ...(table === 'plans' ? [r.version] : [])]);
  return p.id as string;
}
const orgRow = async (id: string) => { const o = await sysOne(`SELECT * FROM organisations WHERE id=$1`, [id]); if (!o) throw new Error('Organisation not found'); if (o.internal) throw new Error('This organisation is for internal testing and is never billed.'); return o; };
const back = (orgId: string) => `${config.appUrl}/app/org/${orgId}/billing`;

async function customer(o: any, email: string) {
  if (o.stripe_customer) return o.stripe_customer as string;
  const c = await stripe('POST', '/customers', { name: o.name, email, metadata: { org_id: o.id } }, `customer-${o.id}`);
  await sys(`UPDATE organisations SET stripe_customer=$2 WHERE id=$1 AND stripe_customer IS NULL`, [o.id, c.id]);
  return c.id as string;
}
const LIVE_SUB = ['active', 'grace'];
export async function startCheckout(orgId: string, planId: string, email: string) {
  const o = await orgRow(orgId), p = await planRow(planId);
  if (!p?.price_pence) throw new Error('That plan cannot be bought here.');
  if (o.stripe_subscription && [...LIVE_SUB, 'paused'].includes(o.billing_state) && (await stripe('GET', `/subscriptions/${o.stripe_subscription}`)).status !== 'canceled') throw new Error('You already have a subscription. Change the plan instead.');
  const s = await stripe('POST', '/checkout/sessions', {
    mode: 'subscription', customer: await customer(o, email), client_reference_id: orgId, line_items: [{ price: await priceId('plans', p, true), quantity: 1 }],
    metadata: { org_id: orgId, kind: 'subscription' }, subscription_data: { metadata: { org_id: orgId } }, success_url: `${back(orgId)}?paid=1`, cancel_url: back(orgId),
  });
  return s.url as string;
}
export async function buyCredits(orgId: string, addonId: string, email: string) {
  const o = await orgRow(orgId), a = await sysOne(`SELECT * FROM addons WHERE id=$1 AND NOT recurring`, [addonId]);
  if (!a) throw new Error('No such top-up'); if (o.billing_state !== 'active') throw new Error('Top-ups need an active subscription.');
  const s = await stripe('POST', '/checkout/sessions', { mode: 'payment', customer: await customer(o, email), client_reference_id: orgId, line_items: [{ price: await priceId('addons', a, false), quantity: 1 }], metadata: { org_id: orgId, kind: 'topup', addon: a.id }, success_url: `${back(orgId)}?paid=1`, cancel_url: back(orgId) });
  return s.url as string;
}
export async function portal(orgId: string) {
  const o = await orgRow(orgId); if (!o.stripe_customer) throw new Error('There is nothing to manage until you have a subscription.');
  return (await stripe('POST', '/billing_portal/sessions', { customer: o.stripe_customer, return_url: back(orgId) })).url as string;
}

/** Which plan and how many extra businesses a Stripe subscription is really for. */
async function contents(sub: any, run: Run = sys) {
  const mode = liveKey() ? 'live' : 'test', has = (r: any, price: string) => (r.stripe_price ?? '').split(' ').includes(`${mode}:${price}`);
  const plans = await run<Plan>(`SELECT * FROM plans WHERE stripe_price IS NOT NULL`), extra = (await run(`SELECT * FROM addons WHERE id='workspace'`))[0];
  let plan: Plan | undefined, planItem: any, extraItem: any;
  for (const i of sub.items.data) { const p = plans.find((x) => has(x, i.price.id)); if (p) { plan = p; planItem = i; } else if (has(extra, i.price.id)) extraItem = i; }
  return { plan, planItem, extraItem, extras: (extraItem?.quantity ?? 0) as number };
}
const change = async (o: any, plan: Plan, extras: number) => {
  const sub = await stripe('GET', `/subscriptions/${o.stripe_subscription}`), now = await contents(sub);
  if (!now.planItem) throw new Error('This subscription needs a person to look at it. Contact us.');
  const addon = await sysOne(`SELECT * FROM addons WHERE id='workspace'`);
  const items = [{ id: now.planItem.id, price: await priceId('plans', plan, true), quantity: 1 }, ...(now.extraItem ? [extras ? { id: now.extraItem.id, quantity: extras } : { id: now.extraItem.id, deleted: true }] : extras ? [{ price: await priceId('addons', addon, true), quantity: extras }] : [])];
  return { now, items };
};
/** More takes effect once Stripe says it is paid. Less takes effect when the current month ends. */
export async function changePlan(orgId: string, planId: string, extras: number, preview: boolean) {
  const o = await orgRow(orgId), p = await planRow(planId), cur = o.plan_id && (await planRow(o.plan_id, o.plan_version));
  if (!p?.price_pence || !cur) throw new Error('That plan cannot be chosen here.');
  if (o.billing_state !== 'active') throw new Error('Sort out the last payment first, using Manage billing.');
  const up = p.price_pence > cur.price_pence! || (p.id === cur.id && extras > o.extra_workspaces), down = p.price_pence < cur.price_pence! || extras < o.extra_workspaces;
  if (up && down) throw new Error('Make one change at a time.');
  const { now, items } = await change(o, p, extras);
  if (preview) {
    if (!up) return { now: false, due: 0, currency: 'GBP', from: o.period_end };
    const inv = await stripe('POST', '/invoices/create_preview', { customer: o.stripe_customer, subscription: o.stripe_subscription, subscription_details: { items, proration_behavior: 'always_invoice' } });
    return { now: true, due: inv.amount_due / 100, currency: 'GBP', from: new Date() };
  }
  if (up) {
    // A smaller plan already lined up for next month is undone first, so the price difference is worked out from what is in use today.
    if (now.plan?.id !== cur.id || now.extras !== o.extra_workspaces) { const same = await change(o, cur, o.extra_workspaces); await stripe('POST', `/subscriptions/${o.stripe_subscription}`, { items: same.items, proration_behavior: 'none' }); }
    const again = await change(o, p, extras);
    await stripe('POST', `/subscriptions/${o.stripe_subscription}`, { items: again.items, proration_behavior: 'always_invoice', payment_behavior: 'pending_if_incomplete' });
  } else await stripe('POST', `/subscriptions/${o.stripe_subscription}`, { items, proration_behavior: 'none' });
  await syncOrg(orgId);
  return { now: up, due: 0, currency: 'GBP', from: up ? new Date() : o.period_end };
}

const GRACE_DAYS = 7;
const notify = (run: Run, orgId: string, dedupe: string, message: string) => run(`INSERT INTO alerts (org_id, kind, dedupe, message) VALUES ($1,'billing',$2,$3) ON CONFLICT (dedupe) DO NOTHING`, [orgId, dedupe, message]);

/** Over the limit after a smaller plan starts: the owner's choices stay, the rest are frozen. Nothing is deleted. */
export async function fitToPlan(run: Run, orgId: string) {
  const o = (await run(`SELECT o.*, p.workspaces, p.members FROM organisations o JOIN plans p ON p.id=o.plan_id AND p.version=o.plan_version WHERE o.id=$1`, [orgId]))[0]; if (!o) return;
  const over = await run(`UPDATE workspaces SET status='frozen' WHERE id IN (SELECT id FROM workspaces WHERE org_id=$1 AND status IN ('draft','active') ORDER BY (id = ANY($2)) DESC, (status='active') DESC, created_at OFFSET $3) RETURNING id, name`, [orgId, o.keep_workspaces, o.workspaces + o.extra_workspaces]);
  for (const w of over) forget(w.id);
  const people = await run(`UPDATE org_members SET frozen=true WHERE org_id=$1 AND user_id IN (SELECT user_id FROM org_members WHERE org_id=$1 AND NOT frozen ORDER BY (role='owner') DESC, (user_id = ANY($2)) DESC, (role='admin') DESC, created_at OFFSET $3) RETURNING user_id`, [orgId, o.keep_users, o.members]);
  if (over.length || people.length) await notify(run, orgId, `fit:${orgId}:${+new Date(o.period_start ?? 0)}:${o.plan_id}:${o.extra_workspaces}`, `Your plan now covers fewer places. Frozen: ${[...over.map((w) => w.name), ...(people.length ? [`${people.length} team member${people.length === 1 ? '' : 's'}`] : [])].join(', ')}. Nothing was deleted.`);
}

/** Read the subscription from Stripe and make this organisation match it. Safe to run any number of times, in any order. */
export const syncOrg = (orgId: string) => tx(async (run) => {
  await run(`SELECT pg_advisory_xact_lock(hashtextextended($1, 7))`, [orgId]); // one at a time, so an older answer never overwrites a newer one
  const ref = (await run(`SELECT stripe_subscription s FROM organisations WHERE id=$1`, [orgId]))[0]?.s; if (!ref) return;
  const sub = await stripe('GET', `/subscriptions/${ref}`, { expand: ['latest_invoice'] }), { plan, extras } = await contents(sub, run);
  const o = (await run(`SELECT * FROM organisations WHERE id=$1 FOR UPDATE`, [orgId]))[0];
  const at = sub.current_period_start ? sub : sub.items.data[0], start = new Date(at.current_period_start * 1000), end = new Date(at.current_period_end * 1000);
  const inv = sub.latest_invoice, paid = inv?.status === 'paid';
  const set = (cols: Record<string, unknown>) => run(`UPDATE organisations SET ${Object.keys(cols).map((k, i) => `${k}=$${i + 2}`).join(', ')}, synced_at=now() WHERE id=$1`, [orgId, ...Object.values(cols)]);

  if (['canceled', 'unpaid', 'incomplete_expired', 'paused'].includes(sub.status)) {
    await set({ billing_state: 'paused', grace_until: null, next_plan: null, next_extra: null });
    return void (await notify(run, orgId, `ended:${ref}:${sub.status}:${+start}`, 'Your subscription has ended, so agents and sending are paused. Your data and manual work are still here.'));
  }
  if (sub.status === 'past_due') {
    const until = o.grace_until ?? new Date(Date.now() + GRACE_DAYS * 864e5);
    await set({ billing_state: +until > Date.now() ? 'grace' : 'paused', grace_until: until });
    return void (await notify(run, orgId, `failed:${inv?.id}`, `A payment did not go through. Update the card before ${new Date(until).toLocaleDateString('en-GB', { timeZone: 'Europe/London' })} or agents and sending will pause.`));
  }
  if (!['active', 'trialing'].includes(sub.status) || !plan) return void (await set({}));

  const renewed = !o.period_start || +start > +new Date(o.period_start) || !o.plan_id;
  if (renewed && !paid) return void (await set({ cancel_at_end: sub.cancel_at_period_end })); // the month has turned but the money has not arrived
  const old = o.plan_id ? await planRow(o.plan_id, o.plan_version, run) : undefined;
  const bigger = !old || plan.price_pence! >= (old.price_pence ?? 0), more = extras >= o.extra_workspaces;
  // In the middle of a month only increases apply. Decreases are remembered and shown.
  const use = renewed || (bigger && paid) ? plan : old!, useExtra = renewed || (more && paid) ? extras : o.extra_workspaces;
  await set({ billing_state: 'active', grace_until: null, plan_id: use.id, plan_version: use.version, extra_workspaces: useExtra, period_start: start, period_end: end, cancel_at_end: sub.cancel_at_period_end, next_plan: use.id === plan.id ? null : plan.id, next_extra: useExtra === extras ? null : extras });
  const spare = new Date(+end + 864e5); // covers the hour or so Stripe takes to collect a renewal
  if (renewed) {
    await run(`UPDATE credit_grants SET expires_at=now() - interval '2 hours' WHERE org_id=$1 AND kind='included' AND source_key LIKE 'sub:%' AND source_key NOT LIKE $2 AND expires_at > now()`, [orgId, `sub:${ref}:${at.current_period_start}%`]);
    await grant(orgId, 'included', plan.credits, `sub:${ref}:${at.current_period_start}`, spare, `${plan.name} monthly credits`, run);
    await fitToPlan(run, orgId);
  } else if (old && use.id !== old.id) {
    const left = Math.max(0, Math.min(1, (+end - inv.created * 1000) / (+end - +start)));
    await grant(orgId, 'included', Math.floor((use.credits - old.credits) * left), `sub:${ref}:${at.current_period_start}:${use.id}`, spare, `Upgrade to ${use.name}, for the rest of this month`, run);
  }
});

export function validSignature(raw: string, header: string) {
  const parts = header.split(',').map((x) => x.split('=') as [string, string]), t = Number(parts.find(([k]) => k === 't')?.[1]);
  if (!config.stripe.webhookSecret || !t || Math.abs(Date.now() / 1000 - t) > 300) return false;
  const want = createHmac('sha256', config.stripe.webhookSecret).update(`${t}.${raw}`).digest();
  return parts.some(([k, v]) => { if (k !== 'v1') return false; const got = Buffer.from(v, 'hex'); return got.length === want.length && timingSafeEqual(got, want); });
}
/** The event only says what to look at. The facts are fetched from Stripe. Throwing makes Stripe try again. */
export async function onStripeEvent(e: { id: string; type: string; livemode?: boolean; data: { object: any } }) {
  if (Boolean(e.livemode) !== liveKey()) throw new Error('This event is from the other Stripe mode');
  await sys(`INSERT INTO stripe_events (id, type) VALUES ($1,$2) ON CONFLICT DO NOTHING`, [e.id, e.type]);
  if ((await sysOne(`SELECT done_at FROM stripe_events WHERE id=$1`, [e.id])).done_at) return 'duplicate';
  const x = e.data.object;
  if (e.type.startsWith('checkout.session.')) {
    const s = await stripe('GET', `/checkout/sessions/${x.id}`), org = s.metadata?.org_id && (await sysOne(`SELECT id, stripe_customer FROM organisations WHERE id=$1 AND NOT internal`, [s.metadata.org_id]));
    if (org && s.customer === org.stripe_customer && s.payment_status === 'paid') {
      if (s.mode === 'subscription') { await sys(`UPDATE organisations SET stripe_subscription=$2, period_start=NULL WHERE id=$1 AND stripe_subscription IS DISTINCT FROM $2`, [org.id, s.subscription]); await syncOrg(org.id); }
      const a = s.metadata.kind === 'topup' && (await sysOne(`SELECT * FROM addons WHERE id=$1`, [s.metadata.addon]));
      if (a) { const ends = new Date(s.created * 1000); ends.setUTCFullYear(ends.getUTCFullYear() + 1); await grant(org.id, 'topup', a.credits, `topup:${s.id}`, ends, a.name); }
    }
  } else if (e.type === 'charge.refunded') {
    const c = await stripe('GET', `/charges/${x.id}`);
    const s = c.payment_intent && (await stripe('GET', '/checkout/sessions', { payment_intent: c.payment_intent })).data[0];
    if (s?.metadata?.kind === 'topup') { if (c.refunded) await reverseGrant(`topup:${s.id}`, 'Top-up refunded'); else await sys(`INSERT INTO alerts (org_id, kind, dedupe, message) VALUES ($1,'billing',$2,'A top-up was partly refunded. Check the credit balance by hand.') ON CONFLICT DO NOTHING`, [s.metadata.org_id, `part-refund:${c.id}`]); }
  } else {
    const o = await sysOne(`SELECT id FROM organisations WHERE stripe_customer=$1 AND stripe_subscription IS NOT NULL`, [typeof x.customer === 'string' ? x.customer : x.customer?.id ?? '']);
    if (o) await syncOrg(o.id);
  }
  await sys(`UPDATE stripe_events SET done_at=now() WHERE id=$1`, [e.id]);
  return 'done';
}
/** Hourly: end grace periods, and check each subscription against Stripe at least once a day. */
export async function billingUpkeep() {
  for (const o of await sys(`UPDATE organisations SET billing_state='paused' WHERE billing_state='grace' AND grace_until < now() RETURNING id`)) await audit('Paused after the grace period', {}, { org: o.id });
  if (!billingProblem()) for (const o of await sys(`SELECT id FROM organisations WHERE stripe_subscription IS NOT NULL AND (synced_at IS NULL OR synced_at < now() - interval '23 hours')`)) await syncOrg(o.id).catch((e) => console.error('billing check:', e.message));
}
export const receipts = async (orgId: string) => {
  const o = await sysOne(`SELECT stripe_customer c FROM organisations WHERE id=$1`, [orgId]); if (!o?.c || billingProblem()) return [];
  return (await stripe('GET', '/invoices', { customer: o.c, limit: 24 })).data.map((i: any) => ({ id: i.id, number: i.number, at: new Date(i.created * 1000), total: i.total / 100, currency: i.currency.toUpperCase(), status: i.status, url: i.hosted_invoice_url }));
};
