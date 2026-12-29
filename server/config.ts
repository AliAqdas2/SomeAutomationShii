// Starting values. Almost everything here is changed in the app, on the Settings page, and saved in the database.
// Environment variables still work as defaults for anyone who prefers them.
const env = process.env;
const bool = (v: string | undefined, d: boolean) => (v === undefined || v === '' ? d : /^(1|true|yes|on)$/i.test(v));
const num = (v: string | undefined, d: number) => (v ? Number(v) : d);

export const config = {
  production: env.NODE_ENV === 'production',
  port: num(env.PORT, 3000),
  publicUrl: (env.PUBLIC_URL || 'http://localhost:3000').replace(/\/$/, ''),
  databaseUrl: env.DATABASE_URL || 'postgres://postgres:postgres@localhost:5432/heyteam',
  databaseSsl: bool(env.DATABASE_SSL, false),
  dataDir: env.DATA_DIR || './data',
  adminEmail: (env.ADMIN_EMAIL || 'nadeem.mohammed@deffinity.com').trim(),
  adminPassword: env.ADMIN_PASSWORD || '',
  /** The password a new install starts with, hashed. ADMIN_PASSWORD, or a password changed in Settings, replaces it. */
  adminDefault: { salt: '83d8bba6ab7bc408f4612f4604f5fc12', hash: '9a8f50d8550d3443031606e94bbdb51069dee263ceba0c2c3052d974e79d98d6' } as { salt: string; hash: string } | null,
  sessionSecret: env.SESSION_SECRET || '',
  webhookSecret: env.WEBHOOK_SECRET || '',

  /** Loads clearly labelled sample customers and the guided walkthrough. */
  demoMode: bool(env.DEMO_MODE, false),
  /** Nothing leaves the building unless this is exactly "live". */
  sendLive: env.SEND_MODE === 'live',

  openai: {
    apiKey: env.OPENAI_API_KEY || '',
    baseURL: env.OPENAI_BASE_URL || undefined,
    fast: env.OPENAI_MODEL_FAST || 'gpt-5.4-mini',
    writer: env.OPENAI_MODEL_WRITER || 'gpt-5.5',
    embedding: 'text-embedding-3-small',
  },
  ghl: {
    token: env.GHL_TOKEN || '',
    locationId: env.GHL_LOCATION_ID || '',
    pipelineName: env.GHL_PIPELINE_NAME || 'HeyTeam',
    fromEmail: env.GHL_FROM_EMAIL || '',
  },
  apollo: { apiKey: env.APOLLO_API_KEY || '', dailyLimit: num(env.APOLLO_DAILY_LIMIT, 20) },
  companiesHouseKey: env.COMPANIES_HOUSE_API_KEY || '',

  signupUrl: env.SIGNUP_URL || 'https://portal.heyteam.ai/signup',
  calendarUrl: env.CALENDAR_URL || 'https://calendly.com/-nadeemmohammed-/heyteam-discovery-call',
  timezone: 'Europe/London',
  quietFrom: 19,
  quietUntil: 8,
  weeklyTouchCap: 3,
  hunterMinScore: 70,
  /** HUNTER's Apollo search. Nadeem approves these. */
  hunter: { titles: ['Owner', 'Managing Director', 'Operations Manager', 'Area Manager'], keywords: ['commercial cleaning', 'contract cleaning'], locations: ['United Kingdom'] },
};

export const ghlReady = () => Boolean(config.ghl.token && config.ghl.locationId);
export const openaiReady = () => Boolean(config.openai.apiKey);
const clockText = (h: number) => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
export const quietText = () => `${clockText(config.quietFrom)} to ${clockText(config.quietUntil)} and weekends`;
