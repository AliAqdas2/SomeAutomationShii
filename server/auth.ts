// People, sign-in and who may do what. Every request is checked here against the database, whatever the address bar says.
import { createHash, createHmac, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
import { sys, sysOne, tx } from './db.ts';
import { secretBox } from './settings.ts';
import { entitlements } from './credits.ts';

export const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const derive = (p: string, salt: string) => scryptSync(p.normalize('NFKC'), salt, 32);
export const hashed = (p: string) => { const salt = randomBytes(16).toString('hex'); return { salt, hash: derive(p, salt).toString('hex') }; };
export const matches = (p: string, a: { salt: string; hash: string }) => timingSafeEqual(derive(p, a.salt), Buffer.from(a.hash, 'hex'));
export const strong = (p: string) => { if (p.length < 10) throw new Error('Use a password of 10 or more characters.'); };

export type User = { id: string; email: string; name: string; platform_admin: boolean; mfa_on: boolean; last_place: string | null };
const DECOY = hashed(randomBytes(12).toString('hex'));
/** Takes as long for an unknown email as for a wrong password. */
export async function findLogin(email: string, password: string): Promise<(User & { mfa_sealed: string | null }) | undefined> {
  const u = await sysOne(`SELECT * FROM users WHERE lower(email)=lower($1)`, [email.trim()]);
  return matches(password, u ?? DECOY) && u ? u : undefined;
}
export const passwordOk = async (userId: string, p: string) => matches(p, (await sysOne(`SELECT salt, hash FROM users WHERE id=$1`, [userId])) ?? DECOY);

const WEEK = 7 * 864e5;
export async function startSession(userId: string) {
  const token = randomBytes(32).toString('base64url');
  await sys(`DELETE FROM sessions WHERE expires_at < now()`);
  await sys(`INSERT INTO sessions (token_hash, user_id, expires_at) VALUES ($1,$2,$3)`, [sha(token), userId, new Date(Date.now() + WEEK)]);
  return token;
}
export const sessionUser = (token: string | undefined) => (token ? sysOne<User>(`SELECT u.id, u.email, u.name, u.platform_admin, u.mfa_on, u.last_place FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=$1 AND s.expires_at > now()`, [sha(token)]) : Promise.resolve(undefined));
export const endSession = (token: string) => sys(`DELETE FROM sessions WHERE token_hash=$1`, [sha(token)]);
export async function changePassword(userId: string, p: string) {
  strong(p); const h = hashed(p);
  await sys(`UPDATE users SET salt=$2, hash=$3 WHERE id=$1`, [userId, h.salt, h.hash]);
  await sys(`DELETE FROM sessions WHERE user_id=$1`, [userId]);
}

// Two-step sign-in (RFC 6238) --------------------------------------------------------------------------
const B32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const b32 = (b: Buffer) => { let bits = '', out = ''; for (const x of b) bits += x.toString(2).padStart(8, '0'); for (let i = 0; i < bits.length; i += 5) out += B32[parseInt(bits.slice(i, i + 5).padEnd(5, '0'), 2)]; return out; };
const un32 = (s: string) => { let bits = ''; for (const ch of s) bits += B32.indexOf(ch).toString(2).padStart(5, '0'); return Buffer.from(bits.match(/.{8}/g)!.map((x) => parseInt(x, 2))); };
export function totp(secret: string, step: number) {
  const b = Buffer.alloc(8); b.writeBigUInt64BE(BigInt(step));
  const h = createHmac('sha1', un32(secret)).update(b).digest(), o = h[19] & 15;
  return String((h.readUInt32BE(o) & 0x7fffffff) % 1e6).padStart(6, '0');
}
export async function newMfa(u: User) {
  const secret = b32(randomBytes(20));
  await sys(`UPDATE users SET mfa_sealed=$2, mfa_last=NULL WHERE id=$1 AND NOT mfa_on`, [u.id, secretBox.seal(`mfa:${u.id}`, secret)]);
  return { secret, link: `otpauth://totp/Vortiq:${encodeURIComponent(u.email)}?secret=${secret}&issuer=Vortiq` };
}
/** Each code works once. */
export async function mfaOk(userId: string, code: string) {
  const u = await sysOne(`SELECT mfa_sealed FROM users WHERE id=$1`, [userId]); if (!u?.mfa_sealed) return false;
  const secret = secretBox.open(`mfa:${userId}`, u.mfa_sealed), t = Math.floor(Date.now() / 30000);
  for (const s of [t, t - 1, t + 1]) if (totp(secret, s) === code.replace(/\s/g, '')) return (await sys(`UPDATE users SET mfa_last=$2 WHERE id=$1 AND (mfa_last IS NULL OR mfa_last < $2) RETURNING id`, [userId, s])).length > 0;
  return false;
}

// Roles --------------------------------------------------------------------------------------------------
export type OrgRole = 'owner' | 'admin' | 'member';
export type WsRole = 'business_admin' | 'manager' | 'approver' | 'viewer';
/** view: read. approve: decide on drafts and finish tasks. work: contacts, content, lists. configure: agents, knowledge, connections, rules. golive: turn real sending on. */
export type Can = 'view' | 'approve' | 'work' | 'configure' | 'golive';
const CAN: Record<OrgRole | WsRole, Can[]> = {
  owner: ['view', 'approve', 'work', 'configure', 'golive'], admin: ['view', 'approve', 'work', 'configure', 'golive'], member: [],
  business_admin: ['view', 'approve', 'work', 'configure'], manager: ['view', 'approve', 'work'], approver: ['view', 'approve'], viewer: ['view'],
};
export async function wsAccess(userId: string, wsId: string): Promise<{ role: OrgRole | WsRole; can: Can[]; org_id: string; status: string; support?: boolean } | undefined> {
  const r = await sysOne(`SELECT w.org_id, w.status, om.role org_role, wm.role ws_role FROM workspaces w JOIN organisations o ON o.id=w.org_id JOIN org_members om ON om.org_id=w.org_id AND om.user_id=$1 LEFT JOIN ws_members wm ON wm.workspace_id=w.id AND wm.user_id=$1 WHERE w.id=$2 AND NOT o.suspended AND NOT om.frozen`, [userId, wsId]);
  if (!r) { // platform staff may look, never touch, and only while the customer allows it
    const s = await sysOne(`SELECT w.org_id, w.status FROM workspaces w JOIN support_access s ON s.org_id=w.org_id AND s.expires_at > now() JOIN users u ON u.id=$1 AND u.platform_admin AND u.mfa_on WHERE w.id=$2 LIMIT 1`, [userId, wsId]);
    return s && { role: 'viewer', can: CAN.viewer, org_id: s.org_id, status: s.status, support: true };
  }
  const role = (r.org_role === 'member' ? r.ws_role : r.org_role) as OrgRole | WsRole | null;
  return role ? { role, can: CAN[role], org_id: r.org_id, status: r.status } : undefined;
}
export const orgRole = async (userId: string, orgId: string) => (await sysOne(`SELECT m.role FROM org_members m JOIN organisations o ON o.id=m.org_id WHERE m.user_id=$1 AND m.org_id=$2 AND NOT o.suspended AND NOT m.frozen`, [userId, orgId]))?.role as OrgRole | undefined;

/** Every organisation and business this person may open, and nothing else. */
export async function places(userId: string) {
  const rows = await sys(`SELECT o.id org_id, o.name org, om.role org_role, o.internal, o.stopped org_stopped, w.id, w.name, w.slug, w.logo, w.status, w.stopped, w.template, w.legacy, CASE WHEN om.role='member' THEN wm.role ELSE om.role END role
    FROM org_members om JOIN organisations o ON o.id=om.org_id LEFT JOIN workspaces w ON w.org_id=o.id AND (om.role <> 'member' OR w.id IN (SELECT workspace_id FROM ws_members WHERE user_id=$1)) LEFT JOIN ws_members wm ON wm.workspace_id=w.id AND wm.user_id=$1
    WHERE om.user_id=$1 AND NOT o.suspended AND NOT om.frozen ORDER BY o.created_at, w.created_at, w.name`, [userId]);
  const orgs = new Map<string, any>();
  for (const r of rows) {
    if (!orgs.has(r.org_id)) orgs.set(r.org_id, { id: r.org_id, name: r.org, role: r.org_role, internal: r.internal, stopped: r.org_stopped, businesses: [] });
    if (r.id) orgs.get(r.org_id).businesses.push({ id: r.id, name: r.name, slug: r.slug, logo: r.logo, status: r.status, stopped: r.stopped, template: r.template, legacy: r.legacy, role: r.role, can: CAN[r.role as WsRole] });
  }
  return [...orgs.values()];
}

// Invitations ----------------------------------------------------------------------------------------------
export async function invite(orgId: string, by: User, d: { email: string; org_role: OrgRole; workspace_id?: string; ws_role?: WsRole }) {
  const token = randomBytes(32).toString('base64url');
  await tx(async (run) => {
    await run(`SELECT 1 FROM organisations WHERE id=$1 FOR UPDATE`, [orgId]);
    if (d.workspace_id && !(await run(`SELECT 1 FROM workspaces WHERE id=$1 AND org_id=$2`, [d.workspace_id, orgId])).length) throw new Error('That business does not exist');
    if (d.org_role === 'member' && !(d.workspace_id && d.ws_role)) throw new Error('Choose a business and a role for them.');
    const already = (await run(`SELECT 1 FROM org_members m JOIN users u ON u.id=m.user_id WHERE m.org_id=$1 AND lower(u.email)=lower($2)`, [orgId, d.email])).length;
    const { members } = await entitlements(orgId, run);
    const { n } = (await run(`SELECT (SELECT count(*) FROM org_members WHERE org_id=$1 AND NOT frozen)::int + (SELECT count(DISTINCT lower(email)) FROM invitations WHERE org_id=$1 AND used_at IS NULL AND expires_at > now() AND lower(email) <> lower($2))::int n`, [orgId, d.email]))[0];
    if (!already && d.org_role !== 'owner' && n >= members) throw new Error(`Your plan includes ${members} team members. Remove someone, or upgrade to add more.`);
    await run(`UPDATE invitations SET expires_at=now() WHERE org_id=$1 AND lower(email)=lower($2) AND used_at IS NULL AND workspace_id IS NOT DISTINCT FROM $3`, [orgId, d.email, d.workspace_id ?? null]);
    await run(`INSERT INTO invitations (token_hash, org_id, email, org_role, workspace_id, ws_role, invited_by, expires_at) VALUES ($1,$2,$3,$4,$5,$6,$7, now() + interval '7 days')`, [sha(token), orgId, d.email, d.org_role, d.org_role === 'member' ? d.workspace_id : null, d.org_role === 'member' ? d.ws_role : null, by.id]);
  });
  return token;
}
export const readInvite = (token: string) => sysOne(`SELECT i.email, i.org_role, i.ws_role, o.name org, w.name business, EXISTS (SELECT 1 FROM users u WHERE lower(u.email)=lower(i.email)) has_account FROM invitations i JOIN organisations o ON o.id=i.org_id LEFT JOIN workspaces w ON w.id=i.workspace_id WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now()`, [sha(token)]);
/** One use only. Someone who already has an account must prove it with their password. */
export const acceptInvite = (token: string, name: string, password: string) => tx(async (run) => {
  const i = (await run(`UPDATE invitations SET used_at=now() WHERE token_hash=$1 AND used_at IS NULL AND expires_at > now() RETURNING *`, [sha(token)]))[0];
  if (!i) throw new Error('This invitation has been used or has run out. Ask for a new one.');
  let u = (await run(`SELECT id, salt, hash FROM users WHERE lower(email)=lower($1)`, [i.email]))[0];
  if (u) { if (!matches(password, u)) throw new Error('That password is not right for your existing account.'); } else {
    strong(password); if (!name.trim()) throw new Error('Add your name.');
    const h = hashed(password); u = (await run(`INSERT INTO users (email, name, salt, hash) VALUES ($1,$2,$3,$4) RETURNING id`, [i.email, name.trim(), h.salt, h.hash]))[0];
  }
  await run(`INSERT INTO org_members (org_id, user_id, role) VALUES ($1,$2,$3) ON CONFLICT (org_id, user_id) DO UPDATE SET role=CASE WHEN org_members.role='member' THEN excluded.role ELSE org_members.role END`, [i.org_id, u.id, i.org_role]);
  if (i.workspace_id) await run(`INSERT INTO ws_members (org_id, workspace_id, user_id, role) VALUES ($1,$2,$3,$4) ON CONFLICT (workspace_id, user_id) DO UPDATE SET role=excluded.role`, [i.org_id, i.workspace_id, u.id, i.ws_role]);
  return { userId: u.id as string, orgId: i.org_id as string };
});
