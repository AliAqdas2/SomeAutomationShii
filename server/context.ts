// Which business the current request or job belongs to. Everything that touches business data reads it from here.
import { AsyncLocalStorage } from 'node:async_hooks';
import type { WsConfig } from './config.ts';
import type { Profile } from './templates.ts';

export type Workspace = { id: string; org_id: string; slug: string; name: string; status: 'draft' | 'active' | 'frozen' | 'archived'; stopped: boolean; legacy: boolean; policy_version: number };
export type Ctx = { ws: Workspace; config: WsConfig; profile: Profile; saved: Map<string, 'ok' | 'unreadable'>; user?: { id: string; name: string } };

const store = new AsyncLocalStorage<Ctx>();
export const maybeCtx = () => store.getStore();
export function ctx(): Ctx {
  const c = store.getStore();
  if (!c) throw new Error('No business selected');
  return c;
}
export const withCtx = <T>(c: Ctx, fn: () => Promise<T>) => store.run(c, fn);
export const profile = () => ctx().profile;
/** The signed-in person, for the record of who did what. */
export const actor = () => store.getStore()?.user?.name ?? 'Human';

/** The background job being run. Ties together its log entries and makes sure a retry is not charged twice. */
const job = new AsyncLocalStorage<string>();
export const trace = () => job.getStore();
export const withTrace = <T>(id: string, fn: () => Promise<T>) => job.run(id, fn);
