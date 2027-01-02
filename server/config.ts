// Platform values come from the environment. Business values are separate for every workspace and are changed on its Settings page.
import { maybeCtx } from './context.ts';
const env = process.env;
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v: string | undefined, d: number) => (v ? Number(v) : d);

const platform = {
  production: env.NODE_ENV === 'production',
  port: num(env.PORT, 3000),
  appUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/heyteam',
  databaseSsl: bool(env.DATABASE_SSL, false),
  dataDir: env.DATA_DIR || './data',
  adminEmail: (env.ADMIN_EMAIL || 'nadeem.mohammed@deffinity.com').trim(),
  adminPassword: env.ADMIN_PASSWORD || '',
  /** The password a new install starts with, hashed. Used once, to create the first owner. */
  adminDefault: { salt: '83d8bba6ab7bc408f4612f4604f5fc12', hash: '9a8f50d8550d3443031606e94bbdb51069dee263ceba0c2c3052d974e79d98d6' } as { salt: string; hash: string } | null,
  sessionSecret: env.SESSION_SECRET || '',
  stripe: {
    key: env.STRIPE_SECRET_KEY || '', webhookSecret: env.STRIPE_WEBHOOK_SECRET || '', api: env.STRIPE_API_BASE || 'https://api.stripe.com',
    /** Real money needs this as well as a live key. */
    live: bool(env.BILLING_LIVE, false),
  },
  /** JSON, in US dollars per million tokens: {"model":{"in":1,"out":2}}. Costs stay blank for models not listed. */
  modelPrices: JSON.parse(env.MODEL_PRICES || '{}') as Record<string, { in: number; out: number }>,
  usdToGbp: num(env.USD_TO_GBP, 0),
  maxConcurrentAi: num(env.MAX_CONCURRENT_AI, 4),
};

/** Starting values for one business. Only the original HeyTeam workspace may use connector keys from the environment. */
export const wsConfig = (legacy = false) => ({
  publicUrl: platform.appUrl,
  webhookSecret: (legacy && env.WEBHOOK_SECRET) || '',
  /** Loads clearly labelled sample customers and the guided walkthrough. */
  demoMode: legacy && bool(env.DEMO_MODE, false),
  /** Nothing leaves the building unless an owner has turned this on for this business. */
  sendLive: legacy && env.SEND_MODE === 'live',
  openai: {
    apiKey: env.OPENAI_API_KEY || '',
    baseURL: env.OPENAI_BASE_URL || undefined,
    fast: env.OPENAI_MODEL_FAST || 'gpt-5.4-mini',
    writer: env.OPENAI_MODEL_WRITER || 'gpt-5.5',
    embedding: 'text-embedding-3-small',
  },
  ghl: {
    token: (legacy && env.GHL_TOKEN) || '', locationId: (legacy && env.GHL_LOCATION_ID) || '',
    pipelineName: (legacy && env.GHL_PIPELINE_NAME) || (legacy ? 'HeyTeam' : 'Vortiq'), fromEmail: (legacy && env.GHL_FROM_EMAIL) || '',
  },
  apollo: { apiKey: (legacy && env.APOLLO_API_KEY) || '', dailyLimit: num(legacy ? env.APOLLO_DAILY_LIMIT : '', 20) },
  companiesHouseKey: (legacy && env.COMPANIES_HOUSE_API_KEY) || '',
  signupUrl: legacy ? env.SIGNUP_URL || 'https://portal.heyteam.ai/signup' : '',
  calendarUrl: legacy ? env.CALENDAR_URL || 'https://calendly.com/-nadeemmohammed-/heyteam-discovery-call' : '',
  timezone: 'Europe/London',
  quietFrom: 19,
  quietUntil: 8,
  weeklyTouchCap: 3,
  hunterMinScore: 70,
  /** HUNTER's Apollo search. */
  hunter: legacy ? { titles: ['Owner', 'Managing Director', 'Operations Manager', 'Area Manager'], keywords: ['commercial cleaning', 'contract cleaning'], locations: ['United Kingdom'] }
    : { titles: [] as string[], keywords: [] as string[], locations: [] as string[] },
});
export type WsConfig = ReturnType<typeof wsConfig>;
const safe = wsConfig();

/** Reads the current business's value when there is one. Outside a business, business values are harmless defaults with no keys. */
export const config = new Proxy(platform, {
  get: (t, k) => (k in t ? (t as any)[k] : ((maybeCtx()?.config ?? safe) as any)[k]),
  set: (t, k, v) => { if (k in t) (t as any)[k] = v; else ((maybeCtx()?.config ?? safe) as any)[k] = v; return true; },
}) as typeof platform & WsConfig;

export const ghlReady = () => Boolean(config.ghl.token && config.ghl.locationId);
export const openaiReady = () => Boolean(config.openai.apiKey);
const clockText = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
export const quietText = () => `${clockText(config.quietFrom)} to ${clockText(config.quietUntil)} and weekends`;
