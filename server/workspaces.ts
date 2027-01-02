// Creating, loading and changing businesses. A loaded business is kept in memory; every change goes through here or reload().
import { createHash, randomBytes } from 'node:crypto';
import { config, wsConfig } from './config.ts';
import { ctx, maybeCtx, withCtx, type Ctx, type Workspace } from './context.ts';
import { one, q, sys, sysOne, tx } from './db.ts';
import { loadSettings, secretBox } from './settings.ts';
import { AGENTS } from './prompts.ts';
import { genericProfile, ProfileSchema, profileGaps, templateFor, type Profile } from './templates.ts';
import { entitlements } from './credits.ts';

const cache = new Map<string, Promise<Ctx>>();
const COLS = 'id, org_id, slug, name, status, stopped, legacy, policy_version';

async function load(id: string): Promise<Ctx> {
  const ws = await sysOne<Workspace>(`SELECT ${COLS} FROM workspaces WHERE id=$1`, [id]);
  if (!ws) throw new Error('That business does not exist');
  const c: Ctx = { ws, config: wsConfig(ws.legacy), profile: genericProfile(ws.name), saved: new Map() };
  await withCtx(c, async () => {
    await loadSettings();
    const p = await one(`SELECT data FROM config_versions WHERE kind='profile' AND ref='main' AND status='published'`);
    if (p) c.profile = ProfileSchema.parse(p.data);
  });
  return c;
}
export function getCtx(id: string) {
  if (!cache.has(id)) { const p = load(id); cache.set(id, p); p.catch(() => cache.delete(id)); }
  return cache.get(id)!;
}
export const forget = (id: string) => void cache.delete(id);
/** Do something as one business, optionally for a signed-in person. */
export const inWorkspace = async <T>(id: string, fn: () => Promise<T>, user?: Ctx['user']): Promise<T> => {
  const c = await getCtx(id);
  // The person is per request, everything else is shared, so settings changed here are seen everywhere.
  return withCtx(user ? Object.create(c, { user: { value: user, enumerable: true } }) : c, fn);
};
/** Run something for each live business, a few at a time, so a slow one does not hold up the rest. One failing does not stop the others. */
export async function eachWorkspace(what: string, fn: () => Promise<unknown>) {
  const todo = await sys(`SELECT w.id, w.name FROM workspaces w JOIN organisations o ON o.id=w.org_id WHERE w.status IN ('draft','active') AND NOT o.suspended ORDER BY w.created_at`);
  await Promise.all(Array.from({ length: 4 }, async () => {
    for (let w; (w = todo.shift());) await inWorkspace(w.id, fn).catch((e) => console.error(`${what} for ${w.name}:`, (e as Error).message));
  }));
}
export const legacyWorkspace = async () => (await sysOne(`SELECT id FROM workspaces WHERE legacy AND status <> 'archived'`))?.id as string | undefined;

/** Why this business may not send or start paid work right now. Always read fresh, never from memory. */
export async function haltReason(): Promise<string | undefined> {
  const r = await sysOne(`SELECT w.status, w.stopped, o.stopped org_stopped, o.suspended, o.billing_state FROM workspaces w JOIN organisations o ON o.id=w.org_id WHERE w.id=$1`, [ctx().ws.id]);
  return !r || r.suspended ? 'This account is suspended' : r.org_stopped ? 'The emergency stop is on for every business' : r.stopped ? 'The emergency stop is on for this business'
    : r.status === 'archived' ? 'This business is archived' : r.status === 'frozen' ? 'This business is over the plan limit' : ['none', 'paused'].includes(r.billing_state) ? 'The subscription is not active' : undefined;
}

export async function audit(action: string, detail: object = {}, at?: { org?: string; ws?: string; user?: { id: string; name: string } }) {
  const c = maybeCtx(), u = at?.user ?? c?.user;
  await sys(`INSERT INTO audit (org_id, workspace_id, user_id, who, action, detail) VALUES ($1,$2,$3,$4,$5,$6)`, [at?.org ?? c?.ws.org_id ?? null, at?.ws ?? (at?.org ? null : c?.ws.id ?? null), u?.id ?? null, u?.name ?? 'System', action, JSON.stringify(detail)]);
}

const KINDS = ['app', 'website', 'ghl', 'support'] as const;
/** Everything a business needs to exist. Safe to run again. */
export async function prepareWorkspace(id: string) {
  for (const kind of KINDS) await sys(`INSERT INTO connections (workspace_id, kind, sealed) VALUES ($1,$2,$3) ON CONFLICT (workspace_id, kind) DO NOTHING`, [id, kind, secretBox.seal(`${id}:connection:${kind}`, randomBytes(32).toString('hex'))]);
  await inWorkspace(id, async () => { for (const name of Object.keys(AGENTS)) await q(`INSERT INTO agents (name) VALUES ($1) ON CONFLICT DO NOTHING`, [name]); });
}
export const connectionSecret = (c: { workspace_id: string; kind: string; sealed: string }) => secretBox.open(`${c.workspace_id}:connection:${c.kind}`, c.sealed);
export async function newConnectionSecret(kind: string) {
  const id = ctx().ws.id, v = randomBytes(32).toString('hex');
  await sys(`UPDATE connections SET sealed=$3 WHERE workspace_id=$1 AND kind=$2`, [id, kind, secretBox.seal(`${id}:connection:${kind}`, v)]);
  return v;
}

const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 40) || 'business';
export async function createWorkspace(orgId: string, name: string, template: 'generic' | 'heyteam' | 'inspect360' = 'generic') {
  const id = await tx(async (run) => {
    await run(`SELECT 1 FROM organisations WHERE id=$1 FOR UPDATE`, [orgId]); // two people pressing Add at once cannot both take the last place
    const { workspaces } = await entitlements(orgId, run);
    const { n } = (await run(`SELECT count(*)::int n FROM workspaces WHERE org_id=$1 AND status <> 'archived'`, [orgId]))[0];
    if (n >= workspaces) throw new Error(`Your plan includes ${workspaces} active business${workspaces === 1 ? '' : 'es'}. Archive one, or upgrade to add more.`);
    const taken = new Set((await run(`SELECT slug FROM workspaces WHERE org_id=$1`, [orgId])).map((x) => x.slug)); let slug = slugify(name);
    for (let i = 2; taken.has(slug); i++) slug = `${slugify(name)}-${i}`;
    return (await run(`INSERT INTO workspaces (org_id, slug, name, template) VALUES ($1,$2,$3,$4) RETURNING id`, [orgId, slug, name, template]))[0].id as string;
  });
  await prepareWorkspace(id);
  await inWorkspace(id, async () => { await saveDraft('profile', 'main', templateFor(template, name)); });
  return id;
}
export async function setStatus(orgId: string, id: string, to: 'active' | 'draft' | 'archived') {
  await tx(async (run) => {
    await run(`SELECT 1 FROM organisations WHERE id=$1 FOR UPDATE`, [orgId]);
    const w = (await run(`SELECT status FROM workspaces WHERE id=$1 AND org_id=$2`, [id, orgId]))[0];
    if (!w) throw new Error('That business does not exist');
    if (to !== 'archived' && ['archived', 'frozen'].includes(w.status)) {
      const { workspaces } = await entitlements(orgId, run);
      const { n } = (await run(`SELECT count(*)::int n FROM workspaces WHERE org_id=$1 AND status IN ('draft','active')`, [orgId]))[0];
      if (n >= workspaces) throw new Error(`Your plan includes ${workspaces} active business${workspaces === 1 ? '' : 'es'}. Archive another one first, or upgrade.`);
    }
    await run(`UPDATE workspaces SET status=$2, archived_at=CASE WHEN $2='archived' THEN now() END WHERE id=$1`, [id, to]);
  });
  forget(id);
}

// Drafts and published versions ----------------------------------------------------------------------
export type VersionKind = 'profile' | 'agent' | 'article';
export async function saveDraft(kind: VersionKind, ref: string, data: object) {
  await q(`UPDATE config_versions SET status='replaced' WHERE kind=$1 AND ref=$2 AND status='draft'`, [kind, ref]);
  return (await one(`INSERT INTO config_versions (kind, ref, version, status, data, who) SELECT $1,$2,coalesce(max(version),0)+1,'draft',$3,$4 FROM config_versions WHERE kind=$1 AND ref=$2 RETURNING version`, [kind, ref, JSON.stringify(data), ctx().user?.name ?? 'Setup']))!.version as number;
}
export const versions = (kind: VersionKind, ref: string) => q(`SELECT version, status, data, who, at FROM config_versions WHERE kind=$1 AND ref=$2 ORDER BY version DESC LIMIT 50`, [kind, ref]);
async function markPublished(kind: VersionKind, ref: string, version: number) {
  const v = await one(`SELECT data FROM config_versions WHERE kind=$1 AND ref=$2 AND version=$3`, [kind, ref, version]);
  if (!v) throw new Error('That version does not exist');
  await q(`UPDATE config_versions SET status=CASE WHEN version=$3 THEN 'published' ELSE 'replaced' END WHERE kind=$1 AND ref=$2 AND (version=$3 OR status='published')`, [kind, ref, version]);
  return v.data;
}
export async function publishProfile(version: number) {
  const c = ctx(), p = ProfileSchema.parse(await markPublished('profile', 'main', version)) as Profile;
  const r = (await sys(`UPDATE workspaces SET name=$2, policy_version=policy_version+1 WHERE id=$1 RETURNING policy_version`, [c.ws.id, p.businessName]))[0];
  c.ws.policy_version = r.policy_version; c.ws.name = p.businessName;
  forget(c.ws.id);
  await audit('Published the business profile', { version });
  return profileGaps(p);
}
export async function publishAgent(name: string, version: number) {
  const d = await markPublished('agent', name, version);
  // A changed agent has to be trusted again, so autopilot goes off.
  await q(`UPDATE agents SET objective=$2, instructions=$3, daily_limit=$4, tier=$5, version=$6, autopilot=false WHERE name=$1`, [name, d.objective, d.instructions, d.daily_limit, d.tier, version]);
  await audit('Published agent instructions', { agent: name, version });
}

// Opt-outs that outlive the contact ----------------------------------------------------------------
const print = (kind: string, v: string) => createHash('sha256').update(`${kind}:${v}`).digest('hex');
export const fingerprints = (c: { email?: string | null; phone?: string | null }) => [c.email && print('email', c.email.toLowerCase()), c.phone && print('phone', c.phone.replace(/[^\d+]/g, ''))].filter(Boolean) as string[];
export async function suppress(c: { email?: string | null; phone?: string | null }, reason: string) {
  const { ws } = ctx();
  for (const f of fingerprints(c)) await sys(`INSERT INTO suppressions (org_id, workspace_id, fingerprint, reason) VALUES ($1,$2,$3,$4) ON CONFLICT DO NOTHING`, [ws.org_id, ws.id, f, reason]);
}
/** Opted out here, or anywhere in the organisation when its businesses share opt-outs. */
export async function isSuppressed(c: { email?: string | null; phone?: string | null }) {
  const f = fingerprints(c), { ws } = ctx();
  return f.length > 0 && Boolean(await sysOne(`SELECT 1 FROM suppressions s JOIN organisations o ON o.id=s.org_id WHERE s.org_id=$1 AND s.fingerprint = ANY($2) AND (s.workspace_id=$3 OR o.shared_optout) LIMIT 1`, [ws.org_id, f, ws.id]));
}
export const appUrl = () => config.appUrl;
