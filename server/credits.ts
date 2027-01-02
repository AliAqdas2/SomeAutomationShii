// AI activity credits. Reserve before the work, settle once when it succeeds, release when it does not. The ledger is append only.
import { randomUUID } from 'node:crypto';
import { config } from './config.ts';
import { ctx, trace } from './context.ts';
import { sys, sysOne, tx, type Run } from './db.ts';

export type Entitlements = { plan: string | null; plan_name: string; workspaces: number; members: number; credits: number; autopilot: boolean; group_reporting: boolean };
export async function entitlements(orgId: string, run: Run = sys): Promise<Entitlements> {
  const r = (await run(`SELECT o.extra_workspaces, p.* FROM organisations o LEFT JOIN plans p ON p.id=o.plan_id AND p.version=o.plan_version WHERE o.id=$1`, [orgId]))[0];
  if (!r?.id) return { plan: null, plan_name: 'No plan', workspaces: 0, members: 1, credits: 0, autopilot: false, group_reporting: false };
  return { plan: r.id, plan_name: r.name, workspaces: r.workspaces + r.extra_workspaces, members: r.members, credits: r.credits, autopilot: r.autopilot, group_reporting: r.group_reporting };
}

const periodOf = (o: any) => (o.period_start ? new Date(o.period_start) : new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), 1)));
const AVAILABLE = `SELECT coalesce((SELECT sum(remaining) FROM credit_grants WHERE org_id=$1 AND (expires_at IS NULL OR expires_at > now())),0)::int - coalesce((SELECT sum(credits) FROM reservations WHERE org_id=$1 AND status='open'),0)::int AS n`;
const USED = (ws: boolean) => `SELECT coalesce(-sum(credits),0)::int n FROM usage_ledger WHERE kind='debit' AND at >= $2 AND ${ws ? 'workspace_id' : 'org_id'}=$1`;

export type Ticket = { ok: true; id: string | null; key: string; credits: number; activity: string; tariff: number } | { ok: false; reason: string };
/** Hold credits for one activity. The organisation row is locked, so two jobs can never spend the same credit. */
export async function reserve(agent: string, activity: string, keyPart = ''): Promise<Ticket> {
  const { ws } = ctx(), key = trace() ? `${trace()}:${agent}:${activity}:${keyPart}` : randomUUID();
  return tx(async (run): Promise<Ticket> => {
    const o = (await run(`SELECT * FROM organisations WHERE id=$1 FOR UPDATE`, [ws.org_id]))[0];
    const t = (await run(`SELECT version, weights FROM tariffs WHERE active_from <= now() ORDER BY version DESC LIMIT 1`))[0];
    const credits = t.weights[activity]; if (typeof credits !== 'number') throw new Error(`No credit price for ${activity}`);
    const ok = (id: string | null): Ticket => ({ ok: true, id, key, credits, activity, tariff: t.version });
    if (!credits) return ok(null);
    const old = (await run(`SELECT id, status FROM reservations WHERE activity_key=$1`, [key]))[0];
    if (old?.status === 'settled') return ok(null); // a retry of something already paid for
    if (old?.status === 'open') return ok(old.id);
    const { n } = (await run(AVAILABLE, [ws.org_id]))[0], from = periodOf(o);
    if (n < credits) return { ok: false, reason: 'AI credits are used up' };
    const w = (await run(`SELECT monthly_credit_cap cap FROM workspaces WHERE id=$1`, [ws.id]))[0];
    const held = async (col: string, id: string) => (await run(`SELECT coalesce(sum(credits),0)::int n FROM reservations WHERE status='open' AND ${col}=$1`, [id]))[0].n as number;
    if (w.cap !== null && (await run(USED(true), [ws.id, from]))[0].n + (await held('workspace_id', ws.id)) + credits > w.cap) return { ok: false, reason: 'This business has reached its monthly credit budget' };
    if (o.daily_credit_limit !== null && (await run(USED(false), [ws.org_id, new Date(new Date().setUTCHours(0, 0, 0, 0))]))[0].n + (await held('org_id', ws.org_id)) + credits > o.daily_credit_limit) return { ok: false, reason: 'The daily credit limit has been reached' };
    if (old) { await run(`UPDATE reservations SET status='open', created_at=now() WHERE id=$1`, [old.id]); return ok(old.id); }
    return ok((await run(`INSERT INTO reservations (org_id, workspace_id, activity_key, agent, activity, credits) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id`, [ws.org_id, ws.id, key, agent, activity, credits]))[0].id);
  });
}

export type Spent = { model: string; tokensIn?: number; tokensOut?: number };
const cost = (s: Spent) => { const p = config.modelPrices[s.model]; return p && s.tokensIn !== undefined ? (s.tokensIn * p.in + (s.tokensOut ?? 0) * p.out) / 1e6 : null; };
/** Finish an activity. Failed work costs the customer nothing, but what it cost us is still written down. */
export async function settle(t: Ticket, agent: string, spent: Spent, success: boolean) {
  if (!t.ok) return;
  const { ws } = ctx();
  await tx(async (run) => {
    await run(`SELECT 1 FROM organisations WHERE id=$1 FOR UPDATE`, [ws.org_id]);
    const mine = t.id ? (await run(`UPDATE reservations SET status=$2 WHERE id=$1 AND status='open' RETURNING credits`, [t.id, success ? 'settled' : 'released']))[0] : undefined;
    const charge = success && mine ? mine.credits as number : 0;
    let left = charge;
    // Included credits go first, then bought ones, soonest to expire first.
    if (left) for (const g of await run(`SELECT id, remaining FROM credit_grants WHERE org_id=$1 AND remaining > 0 AND (expires_at IS NULL OR expires_at > now() - interval '1 hour') ORDER BY (kind='included') DESC, expires_at NULLS LAST, created_at`, [ws.org_id])) {
      const use = Math.min(left, g.remaining); await run(`UPDATE credit_grants SET remaining=remaining-$2 WHERE id=$1`, [g.id, use]); left -= use; if (!left) break;
    }
    const usd = cost(spent);
    await run(`INSERT INTO usage_ledger (org_id, workspace_id, kind, credits, agent, activity, activity_key, tariff_version, model, tokens_in, tokens_out, cost, currency, fx_to_gbp, trace, note) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16)`,
      [ws.org_id, ws.id, charge ? 'debit' : 'release', -charge, agent, t.activity, t.key, t.tariff, spent.model, spent.tokensIn ?? null, spent.tokensOut ?? null, usd, usd === null ? null : 'USD', usd === null || !config.usdToGbp ? null : config.usdToGbp, trace() ?? null, success ? (charge ? null : 'No charge') : 'Failed, not charged']);
  });
  if (success) await warn(ws.org_id, ws.id).catch((e) => console.error('credit alerts:', e.message));
}

/** Add credits once per key, however many times it is asked. */
export async function grant(orgId: string, kind: 'included' | 'topup' | 'adjustment', amount: number, key: string, expires: Date | null, note = '', run?: Run): Promise<boolean> {
  const go = async (r: Run) => {
    const g = await r(`INSERT INTO credit_grants (org_id, kind, amount, remaining, source_key, expires_at) VALUES ($1,$2,$3,$3,$4,$5) ON CONFLICT (source_key) DO NOTHING RETURNING id`, [orgId, kind, amount, key, expires]);
    if (g.length) await r(`INSERT INTO usage_ledger (org_id, kind, credits, activity_key, note) VALUES ($1,'grant',$2,$3,$4)`, [orgId, amount, key, note || kind]);
    return g.length > 0;
  };
  return run ? go(run) : tx(go);
}
/** Take back what is left of a grant, for a refund. Never goes below zero. */
export const reverseGrant = (key: string, note: string) => tx(async (run) => {
  const g = (await run(`SELECT id, org_id, remaining FROM credit_grants WHERE source_key=$1 FOR UPDATE`, [key]))[0];
  if (!g?.remaining) return;
  await run(`UPDATE credit_grants SET remaining=0 WHERE id=$1`, [g.id]);
  await run(`INSERT INTO usage_ledger (org_id, kind, credits, activity_key, note) VALUES ($1,'reversal',$2,$3,$4)`, [g.org_id, -g.remaining, key, note]);
});

/** Hourly: write off expired credits, let go of abandoned holds, and top up the internal test organisation each month. */
export async function creditUpkeep() {
  await tx(async (run) => {
    for (const g of await run(`SELECT id, org_id, remaining, source_key FROM credit_grants WHERE remaining > 0 AND expires_at < now() - interval '1 hour' FOR UPDATE`)) {
      await run(`UPDATE credit_grants SET remaining=0 WHERE id=$1`, [g.id]);
      await run(`INSERT INTO usage_ledger (org_id, kind, credits, activity_key, note) VALUES ($1,'expiry',$2,$3,'Unused credits expired')`, [g.org_id, -g.remaining, g.source_key]);
    }
    // A model call gives up after a minute, so after half an hour nothing can still be running.
    await run(`UPDATE reservations SET status='released' WHERE status='open' AND created_at < now() - interval '30 minutes'`);
  });
  const d = new Date(), month = d.toISOString().slice(0, 7), next = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1));
  for (const o of await sys(`SELECT o.id, o.internal, p.credits FROM organisations o JOIN plans p ON p.id=o.plan_id AND p.version=o.plan_version WHERE o.internal OR (o.plan_id LIKE 'contract-%' AND o.billing_state='active')`)) await grant(o.id, 'included', o.credits, `${o.internal ? 'internal' : 'contract'}:${o.id}:${month}`, next, 'Monthly credits');
}

export async function creditSummary(orgId: string) {
  const o = await sysOne(`SELECT * FROM organisations WHERE id=$1`, [orgId]), from = periodOf(o);
  const to = o.period_end ? new Date(o.period_end) : new Date(Date.UTC(from.getUTCFullYear(), from.getUTCMonth() + 1, 1));
  const [grants, held, used] = await Promise.all([
    sys(`SELECT kind, amount, remaining, expires_at, created_at FROM credit_grants WHERE org_id=$1 AND (expires_at IS NULL OR expires_at > now()) ORDER BY created_at DESC`, [orgId]),
    sysOne(`SELECT coalesce(sum(credits),0)::int n FROM reservations WHERE org_id=$1 AND status='open'`, [orgId]), sysOne(USED(false), [orgId, from])]);
  const sum = (k: boolean, f: 'amount' | 'remaining') => grants.filter((g) => (g.kind === 'included') === k).reduce((a, g) => a + g[f], 0);
  const days = Math.max(1, (Date.now() - +from) / 864e5), remaining = sum(true, 'remaining') + sum(false, 'remaining') - held.n;
  return { from, to, allowance: sum(true, 'amount'), included_left: sum(true, 'remaining'), bought_left: sum(false, 'remaining'), reserved: held.n as number, used: used.n as number, remaining, forecast: Math.round((used.n / days) * ((+to - +from) / 864e5)), grants };
}

async function warn(orgId: string, wsId: string) {
  const s = await creditSummary(orgId), stamp = s.from.toISOString().slice(0, 10);
  const note = async (scope: string, used: number, total: number, ws: string | null, who: string) => {
    for (const p of [50, 80, 100]) if (total > 0 && used * 100 >= total * p) await sys(`INSERT INTO alerts (org_id, workspace_id, kind, dedupe, message) VALUES ($1,$2,'credits',$3,$4) ON CONFLICT (dedupe) DO NOTHING`, [orgId, ws, `${scope}:${stamp}:${total}:${p}`, `${who} has used ${p}% of its AI credits for this period.`]);
  };
  await note(`org:${orgId}`, s.used, s.used + s.remaining + s.reserved, null, 'Your organisation');
  const w = await sysOne(`SELECT name, monthly_credit_cap cap FROM workspaces WHERE id=$1`, [wsId]);
  if (w?.cap) await note(`ws:${wsId}`, (await sysOne(USED(true), [wsId, s.from])).n, w.cap, wsId, w.name);
}
