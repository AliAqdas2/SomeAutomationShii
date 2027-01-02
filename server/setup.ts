// First run, and switching demo mode and live sending for one business.
import { randomBytes, randomInt } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { hashed, strong } from './auth.ts';
import { config, ghlReady } from './config.ts';
import { ctx } from './context.ts';
import { one, q, sys, sysOne, tx } from './db.ts';
import { seedKb } from './kb.ts';
import { AGENTS, type AgentName } from './prompts.ts';
import { clearSamples, loadSamples } from './samples.ts';
import { saveSettings } from './settings.ts';
import { profileGaps } from './templates.ts';
import { approvedCounts } from './tools.ts';
import { testConnection } from './integrations/ghl.ts';
import { audit, eachWorkspace, getCtx, inWorkspace, legacyWorkspace, prepareWorkspace } from './workspaces.ts';
import { creditUpkeep } from './credits.ts';

/** The key that locks saved settings lives in a file, not the database, so a copy of the database alone reveals nothing. */
export function loadMasterKey() {
  if (config.sessionSecret) { if (config.sessionSecret.length < 32) throw new Error('SESSION_SECRET needs 32 or more characters, or leave it out.'); return; }
  const file = join(config.dataDir, 'master.key');
  if (!existsSync(file)) {
    mkdirSync(config.dataDir, { recursive: true });
    writeFileSync(file, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  chmodSync(file, 0o600);
  config.sessionSecret = readFileSync(file, 'utf8').trim();
  if (config.sessionSecret.length < 32) throw new Error(`${file} is damaged. Restore it from a backup.`);
}

const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Shown only in the server log, so a stranger who finds the address first cannot claim it. */
export const setupCode = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');
export const setupNeeded = async () => !(await sysOne(`SELECT 1 FROM users LIMIT 1`));
const nameFrom = (email: string) => email.split('@')[0].split(/[._-]+/).filter(Boolean).map((x) => x[0].toUpperCase() + x.slice(1)).join(' ');

/** The first account owns the internal organisation and can open the platform console. */
async function addFirstOwner(a: { salt: string; hash: string }) {
  return tx(async (run) => {
    await run(`SELECT pg_advisory_xact_lock(7203152)`);
    if ((await run(`SELECT 1 FROM users LIMIT 1`)).length) return undefined;
    const u = (await run(`INSERT INTO users (email, name, salt, hash, platform_admin) VALUES ($1,$2,$3,$4,true) RETURNING id`, [config.adminEmail, nameFrom(config.adminEmail), a.salt, a.hash]))[0];
    await run(`INSERT INTO org_members (org_id, user_id, role) SELECT id, $1, 'owner' FROM organisations WHERE internal`, [u.id]);
    return u.id as string;
  });
}
export async function firstSetup(d: { code: string; password: string }) {
  if (!(await setupNeeded())) throw new Error('Setup has already been done. Sign in instead.');
  if (d.code.replace(/[^a-z0-9]/gi, '').toUpperCase() !== setupCode.replaceAll('-', '')) throw new Error('That setup code is not right.');
  strong(d.password);
  const id = await addFirstOwner(hashed(d.password));
  if (!id) throw new Error('Setup has already been done. Sign in instead.');
  return id;
}

/** Everything that must exist before the first request. Safe to run on every start. */
export async function prepareAll() {
  for (const w of await sys(`SELECT id FROM workspaces`)) await prepareWorkspace(w.id);
  const legacy = await legacyWorkspace();
  if (legacy) await inWorkspace(legacy, async () => {
    // The password used before the move carries over, then the old copy goes.
    const old = (await one(`SELECT value FROM settings WHERE key='admin'`))?.value as { salt: string; hash: string } | undefined;
    const start = old ?? (config.adminPassword ? hashed(config.adminPassword) : config.adminDefault);
    if (start && (await setupNeeded())) await addFirstOwner(start);
    if (old) await q(`DELETE FROM settings WHERE key='admin'`);
    await seedKb();
  });
  await creditUpkeep();
  await eachWorkspace('demo data', applyDemo);
}

/** Make the data match the mode: samples exist only in demo mode, and autopilot must be earned on real work. */
export async function applyDemo() {
  const { n } = (await one(`SELECT count(*)::int n FROM contacts WHERE is_sample`))!;
  if (config.demoMode) { if (!n) { console.log('Loading sample data...'); await loadSamples(); } return; }
  if (n) await clearSamples();
  const have = await approvedCounts();
  for (const a of await q(`SELECT name FROM agents WHERE autopilot`)) if ((have[a.name] ?? 0) < AGENTS[a.name as AgentName].needed) await q(`UPDATE agents SET autopilot=false WHERE name=$1`, [a.name]);
}
export async function setDemo(on: boolean) {
  if (on && ctx().profile.template !== 'heyteam') throw new Error('The sample customers are for HeyTeam. Use the simulation in Business setup instead.');
  if (on && config.sendLive) throw new Error('Turn off live sending before starting demo mode.');
  await saveSettings({ DEMO_MODE: on ? 'on' : 'off' }, true);
  await applyDemo();
}

export const CHECKS = { outreach: 'The outreach rules for our country and channels have been reviewed', data: 'Our privacy notice and data handling cover this use', sender: 'The sending address is ours and is set up correctly', suppression: 'People who have already opted out have been added', approvals: 'We know who approves messages and who deals with escalations' } as const;
/** Everything between this business and real sending, in words a person can act on. */
export async function readiness() {
  const { ws, profile } = ctx(), w = (await sysOne(`SELECT status, checks, stopped FROM workspaces WHERE id=$1`, [ws.id]))!;
  const published = Boolean(await one(`SELECT 1 FROM config_versions WHERE kind='profile' AND status='published'`)), gaps = profileGaps(profile);
  const items = [
    { key: 'profile', label: published && !gaps.length ? 'Business profile published' : published ? `Business profile: ${gaps[0].toLowerCase()}` : 'Publish the business profile', done: published && !gaps.length },
    { key: 'knowledge', label: 'At least one approved knowledge article', done: Boolean(await one(`SELECT 1 FROM kb_articles WHERE status='published' LIMIT 1`)) },
    { key: 'ghl', label: 'GoHighLevel connected, which is what sends messages', done: ghlReady() },
    ...Object.entries(CHECKS).map(([key, label]) => ({ key, label, done: Boolean(w.checks[key]) })),
    { key: 'simulation', label: 'Simulation run and read', done: Boolean(w.checks.simulation) },
    { key: 'demo', label: 'Demo mode off', done: !config.demoMode },
    { key: 'active', label: 'Business switched from draft to active', done: w.status === 'active' },
  ];
  return { items, ready: items.every((i) => i.done), checks: w.checks, status: w.status };
}
export async function setLive(on: boolean, channels: string[] = ['email']) {
  const { ws } = ctx();
  if (on) {
    if (config.demoMode) throw new Error('Turn off demo mode before sending real messages.');
    if (!ghlReady()) throw new Error('Connect GoHighLevel first. It is what sends the messages.');
    const missing = (await readiness()).items.find((i) => !i.done); if (missing) throw new Error(`Not ready yet. Still to do: ${missing.label}.`);
    for (const o of await sys(`SELECT id, name FROM workspaces WHERE id <> $1 AND status <> 'archived'`, [ws.id]))
      if ((await getCtx(o.id)).config.ghl.locationId === config.ghl.locationId) throw new Error('This GoHighLevel location is already used by another business. Each business needs its own.');
    await testConnection();
    await sys(`UPDATE workspaces SET checks = checks || $2 WHERE id=$1`, [ws.id, JSON.stringify({ channels })]);
  }
  await saveSettings({ SEND_MODE: on ? 'live' : 'dry_run' }, true);
  await audit(on ? 'Turned on live sending' : 'Turned off live sending', on ? { channels } : {});
}
