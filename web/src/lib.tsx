import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from 'react';
import { Check, Loader2, TriangleAlert, X } from 'lucide-react';

export class ApiError extends Error { status: number; constructor(status: number, m: string) { super(m); this.status = status; } }
export async function api<T = any>(path: string, method = 'GET', body?: unknown): Promise<T> {
  const res = await fetch(`/api${path}`, { method, headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined })
    .catch(() => { throw new ApiError(0, 'Could not reach the server. Check your connection and try again.'); });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError(res.status, json.error ?? 'Something went wrong');
  return json;
}
export const useGet = <T = any,>(path: string, every = 6000) => useQuery<T>({ queryKey: [path], queryFn: () => api<T>(path), refetchInterval: every });

const Toasts = createContext<(m: string, bad?: boolean) => void>(() => {});
export const useToast = () => useContext(Toasts);
export function ToastHost({ children }: { children: ReactNode }) {
  const [list, set] = useState<{ id: number; m: string; bad?: boolean }[]>([]);
  const push = useCallback((m: string, bad?: boolean) => { const id = Math.random(); set((l) => [...l.slice(-2), { id, m, bad }]); setTimeout(() => set((l) => l.filter((x) => x.id !== id)), bad ? 8000 : 4500); }, []);
  return <Toasts.Provider value={push}>{children}
    <div role="status" className="toasts fixed bottom-4 right-4 left-4 sm:left-auto z-50 space-y-2 sm:w-96">
      {list.map((t) => <div key={t.id} className="rise flex gap-2.5 items-start bg-navy text-white rounded-xl px-4 py-3 shadow-lg">
        {t.bad ? <TriangleAlert size={17} className="text-amber-300 mt-0.5 shrink-0" /> : <Check size={17} className="text-teal-300 mt-0.5 shrink-0" />}<span className="flex-1">{t.m}</span>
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
  useEffect(() => { document.title = `${title} · HeyTeam automation`; }, [title]);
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
