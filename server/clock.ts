import { AsyncLocalStorage } from 'node:async_hooks';
import { config } from './config.ts';

// The demo walkthrough replays 45 days through the real agents, so time is injectable.
const store = new AsyncLocalStorage<Date>();
export const now = () => new Date(store.getStore() ?? Date.now());
export const withClock = <T>(at: Date, fn: () => Promise<T>) => store.run(at, fn);

export const HOUR = 3600_000;
export const DAY = 24 * HOUR;
export const ago = (ms: number) => new Date(now().getTime() - ms);
export const ahead = (ms: number) => new Date(now().getTime() + ms);

const zones = new Map<string, Intl.DateTimeFormat>();
const fmt = () => { const z = config.timezone; if (!zones.has(z)) zones.set(z, new Intl.DateTimeFormat('en-GB', { timeZone: z, hour: 'numeric', hourCycle: 'h23', weekday: 'short' })); return zones.get(z)!; };
export function inSendWindow(d: Date) {
  const p = Object.fromEntries(fmt().formatToParts(d).map((x) => [x.type, x.value]));
  const hour = Number(p.hour);
  return !['Sat', 'Sun'].includes(p.weekday) && hour >= config.quietUntil && hour < config.quietFrom;
}
/** The first moment at or after `d` when we are allowed to message people. */
export function nextSendWindow(d: Date) {
  if (inSendWindow(d)) return d;
  const step = 15 * 60_000;
  let t = Math.ceil(d.getTime() / step) * step;
  while (!inSendWindow(new Date(t))) t += step;
  return new Date(t);
}
