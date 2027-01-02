// Keys and settings entered in the app. Stored encrypted; a saved value wins over the same name in .env.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config, type WsConfig, wsConfig } from './config.ts';
import { ctx, type Ctx } from './context.ts';
import { q, sys } from './db.ts';

type Field = { key: string; group: string; label: string; help?: string; secret?: boolean; internal?: boolean; get: (c: WsConfig) => string; set: (c: WsConfig, v: string) => void; check?: (v: string) => string | undefined };
const https = (v: string) => { try { return new URL(v).protocol === 'https:' ? undefined : 'must start with https://'; } catch { return 'is not a web address'; } };
const zone = (v: string) => { try { new Intl.DateTimeFormat('en', { timeZone: v }); return undefined; } catch { return 'is not a known time zone, for example Europe/London'; } };

const range = (lo: number, hi: number) => (v: string) => (/^\d{1,3}$/.test(v) && +v >= lo && +v <= hi ? undefined : `must be from ${lo} to ${hi}`);
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const some = (v: string) => (list(v).length && list(v).length <= 20 ? undefined : 'needs 1 to 20 entries, separated by commas');
const site = (v: string) => (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(v) || (!https(v) && new URL(v).pathname === '/') ? undefined : 'must be an https:// address with nothing after the domain');

export const FIELDS: Field[] = [
  { key: 'PUBLIC_URL', group: 'This site', label: 'Address of this site', help: 'Used for the sign-up and unsubscribe links in messages', get: (c) => c.publicUrl, set: (c, v) => { c.publicUrl = v.replace(/\/$/, ''); }, check: site },
  { key: 'DEMO_MODE', group: '', label: 'Demo mode', internal: true, get: (c) => (c.demoMode ? 'on' : 'off'), set: (c, v) => { c.demoMode = v === 'on'; } },
  { key: 'SEND_MODE', group: '', label: 'Live sending', internal: true, get: (c) => (c.sendLive ? 'live' : 'dry_run'), set: (c, v) => { c.sendLive = v === 'live'; } },
  { key: 'OPENAI_API_KEY', group: 'OpenAI', label: 'API key', secret: true, get: (c) => c.openai.apiKey, set: (c, v) => { c.openai.apiKey = v; } },
  { key: 'OPENAI_MODEL_FAST', group: 'OpenAI', label: 'Model for sorting and scoring', get: (c) => c.openai.fast, set: (c, v) => { c.openai.fast = v; } },
  { key: 'OPENAI_MODEL_WRITER', group: 'OpenAI', label: 'Model for writing', get: (c) => c.openai.writer, set: (c, v) => { c.openai.writer = v; } },
  { key: 'GHL_TOKEN', group: 'GoHighLevel', label: 'Private integration token', secret: true, get: (c) => c.ghl.token, set: (c, v) => { c.ghl.token = v; } },
  { key: 'GHL_LOCATION_ID', group: 'GoHighLevel', label: 'Location ID', help: 'Use the sandbox sub-account first', get: (c) => c.ghl.locationId, set: (c, v) => { c.ghl.locationId = v; } },
  { key: 'GHL_PIPELINE_NAME', group: 'GoHighLevel', label: 'Pipeline name', get: (c) => c.ghl.pipelineName, set: (c, v) => { c.ghl.pipelineName = v; } },
  { key: 'GHL_FROM_EMAIL', group: 'GoHighLevel', label: 'Send emails from', help: 'Leave empty to use the GoHighLevel default', get: (c) => c.ghl.fromEmail, set: (c, v) => { c.ghl.fromEmail = v; }, check: (v) => (/^\S+@\S+\.\S+$/.test(v) ? undefined : 'is not an email address') },
  { key: 'APOLLO_API_KEY', group: 'Apollo', label: 'API key', secret: true, get: (c) => c.apollo.apiKey, set: (c, v) => { c.apollo.apiKey = v; } },
  { key: 'APOLLO_DAILY_LIMIT', group: 'Apollo', label: 'People to look up each day', help: 'Each one uses an Apollo credit', get: (c) => String(c.apollo.dailyLimit), set: (c, v) => { c.apollo.dailyLimit = Number(v); }, check: (v) => (/^\d{1,3}$/.test(v) && +v > 0 && +v <= 500 ? undefined : 'must be from 1 to 500') },
  { key: 'COMPANIES_HOUSE_API_KEY', group: 'Companies House', label: 'API key', secret: true, get: (c) => c.companiesHouseKey, set: (c, v) => { c.companiesHouseKey = v; } },
  { key: 'SIGNUP_URL', group: 'Links in messages', label: 'Sign-up page', get: (c) => c.signupUrl, set: (c, v) => { c.signupUrl = v; }, check: https },
  { key: 'CALENDAR_URL', group: 'Links in messages', label: 'Booking page', get: (c) => c.calendarUrl, set: (c, v) => { c.calendarUrl = v; }, check: https },
  { key: 'HUNTER_TITLES', group: 'Lead search', label: 'Job titles', help: 'Separate with commas', get: (c) => c.hunter.titles.join(', '), set: (c, v) => { c.hunter.titles = list(v); }, check: some },
  { key: 'HUNTER_KEYWORDS', group: 'Lead search', label: 'Types of firm', help: 'Separate with commas', get: (c) => c.hunter.keywords.join(', '), set: (c, v) => { c.hunter.keywords = list(v); }, check: some },
  { key: 'HUNTER_LOCATIONS', group: 'Lead search', label: 'Places', help: 'Separate with commas', get: (c) => c.hunter.locations.join(', '), set: (c, v) => { c.hunter.locations = list(v); }, check: some },
  { key: 'HUNTER_MIN_SCORE', group: 'Lead search', label: 'Lowest score to keep, out of 100', get: (c) => String(c.hunterMinScore), set: (c, v) => { c.hunterMinScore = Number(v); }, check: range(1, 100) },
  { key: 'SEND_FROM_HOUR', group: 'Sending rules', label: 'Start sending at (hour, UK time)', help: 'From 6 to 12', get: (c) => String(c.quietUntil), set: (c, v) => { c.quietUntil = Number(v); }, check: range(6, 12) },
  { key: 'SEND_UNTIL_HOUR', group: 'Sending rules', label: 'Stop sending at (hour, UK time)', help: 'From 13 to 21. For example 19 is 7pm. Nothing goes out at weekends', get: (c) => String(c.quietFrom), set: (c, v) => { c.quietFrom = Number(v); }, check: range(13, 21) },
  { key: 'TIMEZONE', group: 'Sending rules', label: 'Time zone', help: 'Sending hours follow this', get: (c) => c.timezone, set: (c, v) => { c.timezone = v; }, check: zone },
  { key: 'WEEKLY_CAP', group: 'Sending rules', label: 'Most messages per person per week', help: 'From 1 to 5', get: (c) => String(c.weeklyTouchCap), set: (c, v) => { c.weeklyTouchCap = Number(v); }, check: range(1, 5) },
  { key: 'WEBHOOK_SECRET', group: 'Webhooks', label: 'Shared secret', secret: true, help: 'The website, GoHighLevel and the HeyTeam app use this to prove who they are', get: (c) => c.webhookSecret, set: (c, v) => { c.webhookSecret = v; }, check: (v) => (v.length >= 32 ? undefined : 'needs 32 or more characters') },
];

/** Locks a secret to one place, so a copied row cannot be opened as another business's. */
export const secretBox = {
  key: () => Buffer.from(hkdfSync('sha256', config.sessionSecret, '', 'heyteam-settings-v1', 32)),
  seal(place: string, v: string) {
    const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', this.key(), iv).setAAD(Buffer.from(place));
    const body = Buffer.concat([c.update(v, 'utf8'), c.final()]);
    return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
  },
  open(place: string, s: string) {
    const b = Buffer.from(s, 'base64');
    const d = createDecipheriv('aes-256-gcm', this.key(), b.subarray(0, 12)).setAAD(Buffer.from(place)).setAuthTag(b.subarray(12, 28));
    return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
  },
};

/** Fill the current business's settings from what is saved. Runs inside that business. */
export async function loadSettings() {
  const { ws, config: c, saved } = ctx();
  Object.assign(c, wsConfig(ws.legacy)); saved.clear();
  for (const r of await q(`SELECT key, sealed, bound FROM app_keys`)) {
    const f = FIELDS.find((x) => x.key === r.key);
    if (!f) continue;
    try { f.set(c, secretBox.open(r.bound ? `${ws.id}:${r.key}` : r.key, r.sealed)); saved.set(r.key, 'ok'); } catch { saved.set(r.key, 'unreadable'); console.error(`${ws.name}: ${r.key} cannot be read. The master key has changed, so enter it again in Settings.`); }
  }
  if (!c.webhookSecret) await saveSettings({ WEBHOOK_SECRET: randomBytes(32).toString('hex') });
}

/** Save values. An empty value removes the saved one, which brings back the default. */
export async function saveSettings(values: Record<string, string>, internal = false) {
  const { ws, config: c, saved }: Ctx = ctx(); const base = wsConfig(ws.legacy);
  const todo = Object.entries(values).map(([key, raw]) => {
    const f = FIELDS.find((x) => x.key === key), v = raw.trim();
    if (!f || (f.internal && !internal)) throw new Error(`Unknown setting ${key}`);
    if (/[\r\n\0]/.test(v) || v.length > 500) throw new Error(`${f.group}: ${f.label} does not look right`);
    const bad = v && f.check?.(v);
    if (bad) throw new Error(`${f.group}: ${f.label} ${bad}`);
    if (!v && key === 'WEBHOOK_SECRET' && !f.get(base)) throw new Error('The webhook secret cannot be empty');
    return { f, v };
  });
  // Messages approved under the old sending rules go back for another look.
  if (todo.some(({ f, v }) => f.group === 'Sending rules' && (v || f.get(base)) !== f.get(c))) ws.policy_version = (await sys(`UPDATE workspaces SET policy_version=policy_version+1 WHERE id=$1 RETURNING policy_version`, [ws.id]))[0].policy_version;
  for (const { f, v } of todo) {
    if (v) await q(`INSERT INTO app_keys (key, sealed, bound) VALUES ($1,$2,true) ON CONFLICT (workspace_id, key) DO UPDATE SET sealed=$2, bound=true, updated_at=now()`, [f.key, secretBox.seal(`${ws.id}:${f.key}`, v)]);
    else await q(`DELETE FROM app_keys WHERE key=$1`, [f.key]);
    if (v) saved.set(f.key, 'ok'); else saved.delete(f.key);
    f.set(c, v || f.get(base));
  }
}

/** What the screen may see. Secrets are reduced to their last four characters, and hidden from people who cannot change them. */
export const listSettings = (canChange: boolean) => { const { config: c, saved, ws } = ctx(); return FIELDS.filter((f) => !f.internal && (f.key !== 'WEBHOOK_SECRET' || ws.legacy)).map((f) => {
  const v = f.get(c);
  return { key: f.key, group: f.group, label: f.label, help: f.help, secret: Boolean(f.secret), set: Boolean(v), unreadable: saved.get(f.key) === 'unreadable', source: saved.get(f.key) === 'ok' ? 'app' : v ? 'server' : 'none', value: f.secret ? (!canChange ? '' : v.length >= 12 ? `ends in ${v.slice(-4)}` : v ? 'saved' : '') : v };
}); };
