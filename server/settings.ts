// Keys and settings entered in the app. Stored encrypted; a saved value wins over the same name in .env.
import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { config } from './config.ts';
import { q } from './db.ts';

type Field = { key: string; group: string; label: string; help?: string; secret?: boolean; internal?: boolean; get: () => string; set: (v: string) => void; check?: (v: string) => string | undefined };
const https = (v: string) => { try { return new URL(v).protocol === 'https:' ? undefined : 'must start with https://'; } catch { return 'is not a web address'; } };
const o = config.openai, g = config.ghl, a = config.apollo;

const range = (lo: number, hi: number) => (v: string) => (/^\d{1,3}$/.test(v) && +v >= lo && +v <= hi ? undefined : `must be from ${lo} to ${hi}`);
const list = (v: string) => v.split(',').map((x) => x.trim()).filter(Boolean);
const some = (v: string) => (list(v).length && list(v).length <= 20 ? undefined : 'needs 1 to 20 entries, separated by commas');
const site = (v: string) => (/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?\/?$/.test(v) || (!https(v) && new URL(v).pathname === '/') ? undefined : 'must be an https:// address with nothing after the domain');

export const FIELDS: Field[] = [
  { key: 'PUBLIC_URL', group: 'This site', label: 'Address of this site', help: 'Used for the sign-up and unsubscribe links in messages', get: () => config.publicUrl, set: (v) => { config.publicUrl = v.replace(/\/$/, ''); }, check: site },
  { key: 'DEMO_MODE', group: '', label: 'Demo mode', internal: true, get: () => (config.demoMode ? 'on' : 'off'), set: (v) => { config.demoMode = v === 'on'; } },
  { key: 'SEND_MODE', group: '', label: 'Live sending', internal: true, get: () => (config.sendLive ? 'live' : 'dry_run'), set: (v) => { config.sendLive = v === 'live'; } },
  { key: 'OPENAI_API_KEY', group: 'OpenAI', label: 'API key', secret: true, get: () => o.apiKey, set: (v) => { o.apiKey = v; } },
  { key: 'OPENAI_MODEL_FAST', group: 'OpenAI', label: 'Model for sorting and scoring', get: () => o.fast, set: (v) => { o.fast = v; } },
  { key: 'OPENAI_MODEL_WRITER', group: 'OpenAI', label: 'Model for writing', get: () => o.writer, set: (v) => { o.writer = v; } },
  { key: 'GHL_TOKEN', group: 'GoHighLevel', label: 'Private integration token', secret: true, get: () => g.token, set: (v) => { g.token = v; } },
  { key: 'GHL_LOCATION_ID', group: 'GoHighLevel', label: 'Location ID', help: 'Use the sandbox sub-account first', get: () => g.locationId, set: (v) => { g.locationId = v; } },
  { key: 'GHL_PIPELINE_NAME', group: 'GoHighLevel', label: 'Pipeline name', get: () => g.pipelineName, set: (v) => { g.pipelineName = v; } },
  { key: 'GHL_FROM_EMAIL', group: 'GoHighLevel', label: 'Send emails from', help: 'Leave empty to use the GoHighLevel default', get: () => g.fromEmail, set: (v) => { g.fromEmail = v; }, check: (v) => (/^\S+@\S+\.\S+$/.test(v) ? undefined : 'is not an email address') },
  { key: 'APOLLO_API_KEY', group: 'Apollo', label: 'API key', secret: true, get: () => a.apiKey, set: (v) => { a.apiKey = v; } },
  { key: 'APOLLO_DAILY_LIMIT', group: 'Apollo', label: 'People to look up each day', help: 'Each one uses an Apollo credit', get: () => String(a.dailyLimit), set: (v) => { a.dailyLimit = Number(v); }, check: (v) => (/^\d{1,3}$/.test(v) && +v > 0 && +v <= 500 ? undefined : 'must be from 1 to 500') },
  { key: 'COMPANIES_HOUSE_API_KEY', group: 'Companies House', label: 'API key', secret: true, get: () => config.companiesHouseKey, set: (v) => { config.companiesHouseKey = v; } },
  { key: 'SIGNUP_URL', group: 'Links in messages', label: 'Sign-up page', get: () => config.signupUrl, set: (v) => { config.signupUrl = v; }, check: https },
  { key: 'CALENDAR_URL', group: 'Links in messages', label: 'Booking page', get: () => config.calendarUrl, set: (v) => { config.calendarUrl = v; }, check: https },
  { key: 'HUNTER_TITLES', group: 'Lead search', label: 'Job titles', help: 'Separate with commas', get: () => config.hunter.titles.join(', '), set: (v) => { config.hunter.titles = list(v); }, check: some },
  { key: 'HUNTER_KEYWORDS', group: 'Lead search', label: 'Types of firm', help: 'Separate with commas', get: () => config.hunter.keywords.join(', '), set: (v) => { config.hunter.keywords = list(v); }, check: some },
  { key: 'HUNTER_LOCATIONS', group: 'Lead search', label: 'Places', help: 'Separate with commas', get: () => config.hunter.locations.join(', '), set: (v) => { config.hunter.locations = list(v); }, check: some },
  { key: 'HUNTER_MIN_SCORE', group: 'Lead search', label: 'Lowest score to keep, out of 100', get: () => String(config.hunterMinScore), set: (v) => { config.hunterMinScore = Number(v); }, check: range(1, 100) },
  { key: 'SEND_FROM_HOUR', group: 'Sending rules', label: 'Start sending at (hour, UK time)', help: 'From 6 to 12', get: () => String(config.quietUntil), set: (v) => { config.quietUntil = Number(v); }, check: range(6, 12) },
  { key: 'SEND_UNTIL_HOUR', group: 'Sending rules', label: 'Stop sending at (hour, UK time)', help: 'From 13 to 21. For example 19 is 7pm. Nothing goes out at weekends', get: () => String(config.quietFrom), set: (v) => { config.quietFrom = Number(v); }, check: range(13, 21) },
  { key: 'WEEKLY_CAP', group: 'Sending rules', label: 'Most messages per person per week', help: 'From 1 to 5', get: () => String(config.weeklyTouchCap), set: (v) => { config.weeklyTouchCap = Number(v); }, check: range(1, 5) },
  { key: 'WEBHOOK_SECRET', group: 'Webhooks', label: 'Shared secret', secret: true, help: 'The website, GoHighLevel and the HeyTeam app use this to prove who they are', get: () => config.webhookSecret, set: (v) => { config.webhookSecret = v; }, check: (v) => (v.length >= 32 ? undefined : 'needs 32 or more characters') },
];
const fromEnv = new Map(FIELDS.map((f) => [f.key, f.get()]));
const saved = new Map<string, 'ok' | 'unreadable'>();

const boxKey = () => Buffer.from(hkdfSync('sha256', config.sessionSecret, '', 'heyteam-settings-v1', 32));
function seal(key: string, v: string) {
  const iv = randomBytes(12), c = createCipheriv('aes-256-gcm', boxKey(), iv).setAAD(Buffer.from(key));
  const body = Buffer.concat([c.update(v, 'utf8'), c.final()]);
  return Buffer.concat([iv, c.getAuthTag(), body]).toString('base64');
}
function open(key: string, s: string) {
  const b = Buffer.from(s, 'base64');
  const d = createDecipheriv('aes-256-gcm', boxKey(), b.subarray(0, 12)).setAAD(Buffer.from(key)).setAuthTag(b.subarray(12, 28));
  return Buffer.concat([d.update(b.subarray(28)), d.final()]).toString('utf8');
}

export async function loadSettings() {
  await q(`CREATE TABLE IF NOT EXISTS app_keys (key text PRIMARY KEY, sealed text NOT NULL, updated_at timestamptz NOT NULL DEFAULT now())`);
  for (const r of await q(`SELECT key, sealed FROM app_keys`)) {
    const f = FIELDS.find((x) => x.key === r.key);
    if (!f) continue;
    try { f.set(open(r.key, r.sealed)); saved.set(r.key, 'ok'); } catch { saved.set(r.key, 'unreadable'); console.error(`${r.key} cannot be read. The master key has changed, so enter it again in Settings.`); }
  }
  if (!config.webhookSecret) await saveSettings({ WEBHOOK_SECRET: randomBytes(32).toString('hex') });
}

/** Save values. An empty value removes the saved one, which brings back the .env value or default. */
export async function saveSettings(values: Record<string, string>, internal = false) {
  const todo = Object.entries(values).map(([key, raw]) => {
    const f = FIELDS.find((x) => x.key === key), v = raw.trim();
    if (!f || (f.internal && !internal)) throw new Error(`Unknown setting ${key}`);
    if (/[\r\n\0]/.test(v) || v.length > 500) throw new Error(`${f.group}: ${f.label} does not look right`);
    const bad = v && f.check?.(v);
    if (bad) throw new Error(`${f.group}: ${f.label} ${bad}`);
    if (!v && key === 'WEBHOOK_SECRET' && !fromEnv.get(key)) throw new Error('The webhook secret cannot be empty');
    return { f, v };
  });
  for (const { f, v } of todo) {
    if (v) await q(`INSERT INTO app_keys (key, sealed) VALUES ($1,$2) ON CONFLICT (key) DO UPDATE SET sealed=$2, updated_at=now()`, [f.key, seal(f.key, v)]);
    else await q(`DELETE FROM app_keys WHERE key=$1`, [f.key]);
    if (v) saved.set(f.key, 'ok'); else saved.delete(f.key);
    f.set(v || fromEnv.get(f.key)!);
  }
}

/** What the screen may see. Secrets are reduced to their last four characters. */
export const listSettings = () => FIELDS.filter((f) => !f.internal).map((f) => {
  const v = f.get();
  return { key: f.key, group: f.group, label: f.label, help: f.help, secret: Boolean(f.secret), set: Boolean(v), unreadable: saved.get(f.key) === 'unreadable', source: saved.get(f.key) === 'ok' ? 'app' : v ? 'server' : 'none', value: f.secret ? (v.length >= 12 ? `ends in ${v.slice(-4)}` : v ? 'saved' : '') : v };
});
