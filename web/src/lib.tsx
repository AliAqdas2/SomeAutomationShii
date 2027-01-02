import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Check, Loader2, TriangleAlert, X } from 'lucide-react';

/** Where this page is. Moving to another business loads the page afresh, so this never changes and nothing from the last business can linger. */
const at = /^\/app\/org\/([0-9a-f-]{36})(?:\/business\/([0-9a-f-]{36}))?(?=\/|$)/.exec(location.pathname);
export const place = { org: at?.[1] ?? '', ws: at?.[2] ?? '', base: at?.[0] ?? '/' };
export type Can = 'view' | 'approve' | 'work' | 'configure' | 'golive';
export type Biz = { id: string; name: string; logo: string | null; status: string; stopped: boolean; template: string; legacy: boolean; role: string; can: Can[] };
export type Org = { id: string; name: string; role: 'owner' | 'admin' | 'member'; internal: boolean; stopped: boolean; businesses: Biz[] };
export type Session = { user: { id: string; name: string; email: string; mfa: boolean; platform_admin: boolean }; last: string | null; orgs: Org[] };
/** Who is signed in and the business on screen. Set once, before any page is drawn. */
export const here = { user: null as unknown as Session['user'], biz: null as unknown as Biz, org: null as unknown as Org };
export const can = (what: Can) => here.biz.can.includes(what);
export const bossy = (o?: Org) => Boolean(o) && o!.role !== 'member';
export const homeOf = (org: string, ws: string, page = 'overview') => `/app/org/${org}/business/${ws}/${page}`;
export const orgPage = (org: string, page: string) => `/app/org/${org}/${page}`;

export const ROLE: Record<string, string> = { owner: 'Owner', admin: 'Administrator', member: 'Member', business_admin: 'Business administrator', manager: 'Manager', approver: 'Approver', viewer: 'Viewer' };
export const BIZ_STATUS: Record<string, string> = { draft: 'Draft', active: 'Active', archived: 'Archived', frozen: 'Over plan limit' };

const typing = () => Boolean(document.querySelector('[data-dirty="true"]'));
let leaving = false;
/** Ask before losing anything typed but not saved. */
export const mayLeave = () => !typing() || confirm('You have changes here that are not saved. Leave without saving them?');
export function leave(url: string, sure = false) { if (!sure && !mayLeave()) return false; leaving = true; location.assign(url); return true; }
addEventListener('beforeunload', (e) => { if (!leaving && typing()) e.preventDefault(); });
addEventListener('pageshow', (e) => { if (e.persisted) location.reload(); }); // the back button must not bring back an old screen
document.addEventListener('click', (e) => { const a = (e.target as Element).closest?.('a[href]'); if (a && !(a as HTMLAnchorElement).target && !a.hasAttribute('download') && !e.metaKey && !e.ctrlKey && typing()) { if (!mayLeave()) { e.preventDefault(); e.stopPropagation(); } else { leaving = true; setTimeout(() => { leaving = false; }, 1500); } } }, true);

export class ApiError extends Error { status: number; code: boolean; constructor(status: number, m: string, code = false) { super(m); this.status = status; this.code = code; } }
/** Ask the server for something above any one business. */
export async function top<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path.replace(/\/$/, '')}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
    .catch(() => { throw new ApiError(0, 'Could not reach the server. Check your connection and try again.'); });
  const json = await res.json().catch(() => ({}));
  if (res.status === 401 && here.user) dispatchEvent(new Event('signed-out'));
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'Something went wrong', json.code);
  return json;
}
/** Ask the server about the business on screen. */
export const api = <T = any,>(path: string, method = 'GET', body?: unknown) => top<T>(`/w/${place.ws}${path}`, method, body);
export const org = <T = any,>(path: string, method = 'GET', body?: unknown) => top<T>(`/org/${place.org}${path}`, method, body);
export const useGet = <T = any,>(path: string, every = 6000) => useQuery<T>({ queryKey: [path], queryFn: () => api<T>(path), refetchInterval: every });
export const useTop = <T = any,>(path: string, enabled = true, every = 30000) => useQuery<T>({ queryKey: ['top', path], queryFn: () => top<T>(path), refetchInterval: every, enabled });
export const useOrg = <T = any,>(path: string, every = 30000) => useQuery<T>({ queryKey: ['org', path], queryFn: () => org<T>(path), refetchInterval: every, enabled: Boolean(place.org) });

const Toasts = createContext<(m: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(Toasts);
export function ToastHost({ children }: { children: ReactNode }) {
  const [list, set] = useState<{ id: number; m: string; bad?: boolean }[]>([]);
  const push = useCallback((m: string, bad?: boolean) => { const id = Math.random(); set((l) => [...l.slice(-2), { id, m, bad }]); setTimeout(() => set((l) => l.filter((x) => x.id !== id)), bad ? 8000 : 4500); }, []);
  return <Toasts.Provider value={push}>{children}
    <div role="status" className="toasts fixed bottom-4 right-4 left-4 sm:left-auto z-50 space-y-2 sm:w-96">
      {list.map((t) => <div key={t.id} className="rise flex gap-2.5 items-start bg-navy text-white rounded-xl px-4 py-3 shadow-lg">
        {t.bad ? <TriangleAlert size={17} className="text-amber-300 mt-0.5 shrink-0" /> : <Check size={17} className="text-mint mt-0.5 shrink-0" />}<span className="flex-1">{t.m}</span>
        <button aria-label="Dismiss" className="cursor-pointer" onClick={() => set((l) => l.filter((x) => x.id !== t.id))}><X size={15} /></button></div>)}
    </div></Toasts.Provider>;
}
/** Do something, refresh every view, and say how it went. */
export function useAct() {
  const qc = useQueryClient(); const toast = useToast();
  return useMutation({
    mutationFn: async ({ run, done }: { run: () => Promise<any>; done?: string | ((r: any) => string) }) => { const r = await run(); return { r, done }; },
    onSuccess: ({ r, done }) => { if (done) toast(typeof done === 'function' ? done(r) : done); },
    onError: (e) => toast(e.message, true),
    onSettled: () => qc.invalidateQueries(),
  });
}

export const STAGE_TINT: Record<string, string> = { Find: 'var(--color-find)', Convert: 'var(--color-convert)', Onboard: 'var(--color-onboard)', Support: 'var(--color-support)', Grow: 'var(--color-grow)', All: 'var(--color-navy)' };
const OF: Record<string, string> = { HUNTER: 'Find', SCRIBE: 'Find', ECHO: 'Find', CONCIERGE: 'Convert', BRIDGE: 'Convert', PILOT: 'Onboard', ATLAS: 'Onboard', SENTRY: 'Support', PULSE: 'Grow', UPLIFT: 'Grow', ADVOCATE: 'Grow', CONDUCTOR: 'All' };
export const agentTint = (n: string) => STAGE_TINT[OF[n]] ?? 'var(--color-soft)';
export const isAgent = (n: string) => n in OF;

export function AgentTag({ name }: { name: string }) {
  return <span className="inline-flex items-center gap-1.5 font-semibold text-[12.5px] whitespace-nowrap"><i className="size-2 rounded-full shrink-0" style={{ background: agentTint(name) }} />{name}</span>;
}
export function Pill({ children, tone = 'plain' }: { children: ReactNode; tone?: 'plain' | 'good' | 'warn' | 'bad' | 'info' }) {
  const c = { plain: 'bg-page text-soft', good: 'bg-emerald-50 text-emerald-800', warn: 'bg-amber-50 text-amber-900', bad: 'bg-red-50 text-red-800', info: 'bg-blue-50 text-blue-800' }[tone];
  return <span className={`inline-flex items-center gap-1 rounded-md px-2 py-0.5 text-[12px] font-medium whitespace-nowrap ${c}`}>{children}</span>;
}
export const Health = ({ band, score }: { band: string; score?: number }) => <Pill tone={band === 'green' ? 'good' : band === 'amber' ? 'warn' : 'bad'}>{band === 'green' ? 'Healthy' : band === 'amber' ? 'Slipping' : 'At risk'}{score !== undefined && ` ${score}`}</Pill>;

export function Page({ title, sub, action, children }: { title: string; sub?: string; action?: ReactNode; children: ReactNode }) {
  useEffect(() => { document.title = [title, here.biz?.name, 'Vortiq'].filter(Boolean).join(' · '); }, [title]);
  return <div className="px-4 sm:px-8 py-6 sm:py-8 max-w-[1320px] mx-auto">
    <header className="flex flex-wrap items-end justify-between gap-4 mb-6"><div><h1 className="text-[26px] leading-tight font-semibold">{title}</h1>{sub && <p className="text-soft mt-1 max-w-[65ch]">{sub}</p>}</div>{action}</header>
    {children}</div>;
}
export function Load({ q, children }: { q: { data: any; error: any; refetch: () => void }; children: ReactNode }) {
  if (q.data) return <>{children}</>;
  if (q.error) return <div className="card p-6"><p className="font-medium">{q.error.message}</p><button className="btn-plain mt-3" onClick={() => q.refetch()}>Try again</button></div>;
  return <div className="flex items-center gap-2 text-soft py-10"><Loader2 size={17} className="animate-spin" />Loading</div>;
}
export const Empty = ({ title, children }: { title: string; children?: ReactNode }) => <div data-tour="empty" className="card px-6 py-12 text-center"><p className="font-semibold text-[16px]">{title}</p>{children && <p className="text-soft mt-1 max-w-[50ch] mx-auto">{children}</p>}</div>;
export function Switch({ on, onChange, label, disabled }: { on: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean }) {
  return <button role="switch" aria-checked={on} aria-label={label} disabled={disabled} onClick={() => onChange(!on)} className={`relative w-10 h-6 rounded-full transition-colors cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed shrink-0 ${on ? 'bg-grow' : 'bg-slate-300'}`}><i className={`absolute top-1 left-1 size-4 rounded-full bg-white transition-transform ${on ? 'translate-x-4' : ''}`} /></button>;
}

export function when(d: string | null | undefined) {
  if (!d) return '';
  const t = new Date(d), diff = (Date.now() - +t) / 60000;
  if (diff >= 0 && diff < 1) return 'just now';
  if (diff >= 0 && diff < 60) return `${Math.floor(diff)} min ago`;
  const time = t.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  const day = (x: Date) => x.toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
  if (day(t) === day(new Date())) return `today ${time}`;
  if (day(t) === day(new Date(Date.now() - 864e5))) return `yesterday ${time}`;
  return `${t.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })} ${time}`;
}
export const CHANNEL: Record<string, string> = { email: 'Email', sms: 'Text', linkedin: 'LinkedIn', in_app: 'In app', chat: 'Website chat' };
/** Show link placeholders the way the reader will meet them. */
export const pretty = (t: string) => t.split(/(\{\{\w+\}\})/).map((p, i) => p === '{{signup_link}}' ? <span key={i} className="text-find underline">sign-up link</span> : p === '{{calendar_link}}' ? <span key={i} className="text-find underline">booking link</span> : p);

export const money = (n: number, currency = 'GBP') => new Intl.NumberFormat('en-GB', { style: 'currency', currency, maximumFractionDigits: Number.isInteger(n) ? 0 : 2 }).format(n);
export const num = (n: number) => n.toLocaleString('en-GB');
export const date = (d: string | null | undefined) => (d ? new Date(d).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '');
export const initials = (n: string) => n.split(/\s+/).filter(Boolean).slice(0, 2).map((x) => x[0].toUpperCase()).join('') || '?';
export function Badge({ biz, size = 32 }: { biz: { name: string; logo: string | null }; size?: number }) {
  return biz.logo ? <img src={biz.logo} alt="" width={size} height={size} className="rounded-lg object-contain bg-white shrink-0" style={{ width: size, height: size }} />
    : <span aria-hidden className="rounded-lg bg-violet text-navy grid place-items-center font-semibold shrink-0" style={{ width: size, height: size, fontSize: size * .38 }}>{initials(biz.name)}</span>;
}
export function Field({ label, help, children, id }: { label: string; help?: ReactNode; id: string; children: ReactNode }) {
  return <div><label className="label" htmlFor={id}>{label}</label>{children}{help && <p className="text-soft text-[12.5px] mt-1">{help}</p>}</div>;
}
export const Bar = ({ part, of, tone = 'var(--color-onboard)', label }: { part: number; of: number; tone?: string; label: string }) => <span role="img" aria-label={label} className="block h-2 rounded-full bg-slate-200 overflow-hidden"><i className="block h-full rounded-full" style={{ width: `${of > 0 ? Math.min(100, (100 * part) / of) : 0}%`, background: tone }} /></span>;
/** A value to hand to someone else, with a button that copies it. */
export function CopyBox({ value, label }: { value: string; label: string }) {
  const toast = useToast();
  return <div className="flex gap-2"><input readOnly aria-label={label} className="field font-mono text-[12.5px]" value={value} onFocus={(e) => e.target.select()} /><button type="button" className="btn-plain h-[42px]" onClick={() => navigator.clipboard.writeText(value).then(() => toast('Copied'), () => toast('Your browser blocked copying', true))}>Copy</button></div>;
}
