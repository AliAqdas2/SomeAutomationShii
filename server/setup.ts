// First-run setup, the dashboard password, and switching demo mode and live sending.
import { randomBytes, randomInt, scryptSync, timingSafeEqual } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { config, ghlReady } from './config.ts';
import { one, q } from './db.ts';
import { AGENTS, type AgentName } from './prompts.ts';
import { clearSamples, loadSamples } from './samples.ts';
import { saveSettings } from './settings.ts';
import { approvedCounts } from './tools.ts';
import { testConnection } from './integrations/ghl.ts';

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

type Admin = { salt: string; hash: string };
let admin: Admin | null = null;
const LETTERS = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
/** Shown only in the server log, so a stranger who finds the address first cannot claim it. */
export const setupCode = Array.from({ length: 12 }, () => LETTERS[randomInt(LETTERS.length)]).join('').replace(/(.{4})(?=.)/g, '$1-');

const derive = (p: string, salt: string) => scryptSync(p.normalize('NFKC'), salt, 32);
const eq = (a: string, b: string) => { const x = derive(a, 'compare'), y = derive(b, 'compare'); return timingSafeEqual(x, y); };
const hashed = (p: string): Admin => { const salt = randomBytes(16).toString('hex'); return { salt, hash: derive(p, salt).toString('hex') }; };

export async function loadAdmin() { admin = (await one(`SELECT value FROM settings WHERE key='admin'`))?.value ?? null; }
const matches = (p: string, a: Admin) => timingSafeEqual(derive(p, a.salt), Buffer.from(a.hash, 'hex'));
export const setupNeeded = () => !admin && !config.adminPassword && !config.adminDefault;
/** Changed in Settings first, then ADMIN_PASSWORD, then the built-in default. */
export const passwordOk = (p: string) => {
  if (admin) return matches(p, admin);
  if (config.adminPassword) return eq(p, config.adminPassword);
  return Boolean(config.adminDefault) && matches(p, config.adminDefault!);
};
export const loginOk = (email: string, p: string) => { const right = passwordOk(p); return eq(email.trim().toLowerCase(), config.adminEmail.toLowerCase()) && right; };
/** Part of every session signature, so changing the password signs everyone out. */
export const sessionStamp = () => admin?.hash ?? (config.adminPassword || config.adminDefault?.hash || '');
const strong = (p: string) => { if (p.length < 10) throw new Error('Use a password of 10 or more characters.'); };

export async function firstSetup(d: { code: string; password: string; publicUrl: string; demo: boolean }) {
  if (!setupNeeded()) throw new Error('Setup has already been done. Sign in instead.');
  if (!eq(d.code.replace(/[^a-z0-9]/gi, '').toUpperCase(), setupCode.replaceAll('-', ''))) throw new Error('That setup code is not right.');
  strong(d.password);
  await saveSettings({ PUBLIC_URL: d.publicUrl });
  const made = hashed(d.password);
  if (!(await q(`INSERT INTO settings (key,value) VALUES ('admin',$1) ON CONFLICT (key) DO NOTHING RETURNING key`, [JSON.stringify(made)])).length) throw new Error('Setup has already been done. Sign in instead.');
  admin = made;
  if (d.demo) await setDemo(true);
}
export async function changePassword(p: string) {
  strong(p);
  const made = hashed(p);
  await q(`INSERT INTO settings (key,value) VALUES ('admin',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify(made)]);
  admin = made;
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
  if (on && config.sendLive) throw new Error('Turn off live sending before starting demo mode.');
  await saveSettings({ DEMO_MODE: on ? 'on' : 'off' }, true);
  await applyDemo();
}
export async function setLive(on: boolean) {
  if (on) {
    if (config.demoMode) throw new Error('Turn off demo mode before sending real messages.');
    if (!ghlReady()) throw new Error('Connect GoHighLevel first. It is what sends the messages.');
    await testConnection();
  }
  await saveSettings({ SEND_MODE: on ? 'live' : 'dry_run' }, true);
  console.log(`Live sending turned ${on ? 'ON' : 'off'}`);
}
