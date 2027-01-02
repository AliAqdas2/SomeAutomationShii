// Small pieces every route file shares.
import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { getCookie, setCookie } from 'hono/cookie';
import { z } from 'zod';
import { sessionUser, startSession, type Can, type User } from './auth.ts';

type Status = 400 | 401 | 403 | 404 | 409 | 422 | 429;
export class Problem extends Error { status: Status; extra: object; constructor(status: Status, m: string, extra: object = {}) { super(m); this.status = status; this.extra = extra; } }
export type Env = { Variables: { user: User; can: Can[] } };
export type C = Context<Env>;
/** Turns a rule's own explanation into a 409 the screen can show. */
export const rule = async <T>(p: Promise<T>) => p.catch((e) => { throw e instanceof Problem || e instanceof z.ZodError || (e as any).code ? e : new Problem(409, (e as Error).message); });
export const same = (a: string, b: string) => { const h = (x: string) => createHash('sha256').update(x).digest(); return timingSafeEqual(h(a), h(b)); };
export const text = (n: number) => z.string().trim().max(n);
export const isUuid = (s: string) => /^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(s);
export const param = (c: Context, k: string) => { const v = c.req.param(k) ?? ''; if (!isUuid(v)) throw new Problem(404, 'Not found'); return v; };
export const ip = (c: Context) => c.req.header('x-forwarded-for')?.split(',').at(-1)?.trim() ?? 'local';

const hits = new Map<string, number[]>();
/** At most `n` of something in `ms`. Counted in memory, so it starts again with the server. */
export function limit(key: string, n: number, ms: number, message = 'That is too many at once. Wait a minute and try again.') {
  const recent = (hits.get(key) ?? []).filter((t) => t > Date.now() - ms);
  if (recent.length >= n) throw new Problem(429, message);
  if (hits.size > 20000) hits.clear();
  hits.set(key, [...recent, Date.now()]);
}
const fails = new Map<string, number[]>();
/** Ten wrong guesses in 15 minutes, from one address or at one account, and there is a wait. */
export async function guarded<T>(keys: string[], run: () => Promise<T>) {
  const recent = (k: string) => (fails.get(k) ?? []).filter((t) => t > Date.now() - 15 * 60_000);
  if (keys.some((k) => recent(k).length >= 10)) throw new Problem(429, 'Too many attempts. Try again in 15 minutes.');
  try { const r = await run(); for (const k of keys) fails.delete(k); return r; } catch (e) { if (fails.size > 20000) fails.clear(); for (const k of keys) fails.set(k, [...recent(k), Date.now()]); throw e; }
}
export const currentUser = (c: Context) => sessionUser(getCookie(c, 'session'));
export async function signIn(c: Context, userId: string) {
  setCookie(c, 'session', await startSession(userId), { httpOnly: true, sameSite: 'Strict', secure: c.req.header('x-forwarded-proto') === 'https', path: '/', maxAge: 7 * 86400 });
}
const cell = (v: unknown) => { const s = v === null || v === undefined ? '' : v instanceof Date ? v.toISOString() : String(v); return `"${(/^[=@\t\r]|^[+-](?!\d+(\.\d+)?$)/.test(s) ? `'${s}` : s).replaceAll('"', '""')}"`; };
export const csv = (c: Context, name: string, rows: Record<string, unknown>[]) => {
  const keys = Object.keys(rows[0] ?? { empty: '' });
  c.header('Content-Type', 'text/csv; charset=utf-8'); c.header('Content-Disposition', `attachment; filename="${name}"`); c.header('Cache-Control', 'no-store');
  return c.body([keys.join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\r\n'));
};
