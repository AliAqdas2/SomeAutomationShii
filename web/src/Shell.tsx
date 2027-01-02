// The frame around every signed-in page: the logo, the business selector, the menu and the sending status.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { NavLink } from 'react-router-dom';
import { Building2, ChevronsUpDown, Check, LayoutGrid, Loader2, LogOut, Menu, Plus, Search, ShieldAlert, Terminal, UserRound, X, type LucideIcon } from 'lucide-react';
import { Logo, Mark } from './brand';
import { api, Badge, BIZ_STATUS, bossy, can, here, homeOf, leave, mayLeave, org, orgPage, place, top, useAct, useGet, type Session } from './lib';

const SEARCH_FROM = 7;
function Selector({ s, go }: { s: Session; go: (url: string, name: string) => void }) {
  const [open, setOpen] = useState(false), [find, setFind] = useState(''); const box = useRef<HTMLDivElement>(null), button = useRef<HTMLButtonElement>(null);
  const mine = s.orgs.find((o) => o.id === place.org), all = s.orgs.flatMap((o) => o.businesses).filter((b) => b.status !== 'archived');
  const quota = useOrgPlaces(bossy(mine));
  useEffect(() => {
    if (!open) return; setFind('');
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    addEventListener('pointerdown', out); return () => removeEventListener('pointerdown', out);
  }, [open]);
  const keys = (e: React.KeyboardEvent) => {
    if (e.key === 'Escape' && open) { e.preventDefault(); setOpen(false); button.current?.focus(); return; }
    if (!open || !['ArrowDown', 'ArrowUp'].includes(e.key)) return; e.preventDefault();
    const items = [...box.current!.querySelectorAll<HTMLElement>('[data-item]')], i = items.indexOf(document.activeElement as HTMLElement);
    items[(i + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus();
  };
  const now = here.biz ?? null, title = now?.name ?? (place.org ? 'All businesses' : 'Choose a business');
  const row = 'flex items-center gap-2.5 w-full rounded-lg px-2 py-2 text-left hover:bg-page cursor-pointer';
  const link = (url: string, name: string, inner: ReactNode, current = false) => <a key={url} data-item href={url} aria-current={current || undefined} className={row} onClick={(e) => { if (e.metaKey || e.ctrlKey) return; e.preventDefault(); e.nativeEvent.stopImmediatePropagation(); setOpen(false); if (!current) go(url, name); }}>{inner}{current && <Check size={16} className="ml-auto shrink-0" />}</a>;
  return <div ref={box} className="relative px-3" onKeyDown={keys}>
    <button ref={button} aria-expanded={open} aria-haspopup="true" aria-label={`Business: ${title}. Change business`} onClick={() => setOpen(!open)} className="flex items-center gap-2.5 w-full rounded-lg border border-white/15 bg-navy-2 px-2.5 h-12 text-left cursor-pointer hover:border-white/40 transition-colors">
      {now ? <Badge biz={now} size={30} /> : <span className="size-[30px] rounded-lg bg-white/10 grid place-items-center shrink-0"><LayoutGrid size={16} /></span>}<span className="min-w-0 flex-1"><b className="block font-semibold leading-tight truncate">{title}</b><span className="block text-[12px] text-white/75 truncate">{mine?.name ?? 'Vortiq'}</span></span><ChevronsUpDown size={16} className="shrink-0 text-white/75" /></button>
    {open && <div className="absolute z-40 left-3 right-3 top-[54px] bg-white text-ink rounded-xl border border-line shadow-xl p-1.5 max-h-[70vh] overflow-y-auto">
      {all.length >= SEARCH_FROM && <label className="relative block mb-1"><Search size={15} className="absolute left-2.5 top-2.5 text-soft" /><span className="sr-only">Find a business</span><input autoFocus data-item className="field h-9 pl-8" placeholder="Find a business" value={find} onChange={(e) => setFind(e.target.value)} /></label>}
      {s.orgs.map((o) => { const list = o.businesses.filter((b) => b.status !== 'archived' && b.name.toLowerCase().includes(find.trim().toLowerCase()));
        return <div key={o.id}>{s.orgs.length > 1 && <p className="px-2 pt-2 pb-1 text-[12px] text-soft">{o.name}</p>}
          {bossy(o) && !find && link(orgPage(o.id, 'all'), 'All businesses', <><span className="size-7 rounded-lg bg-page grid place-items-center shrink-0"><LayoutGrid size={15} /></span><span className="font-medium">All businesses</span></>, place.org === o.id && !place.ws && location.pathname.endsWith('/all'))}
          {list.map((b) => link(homeOf(o.id, b.id), b.name, <><Badge biz={b} size={28} /><span className="min-w-0"><span className="block font-medium truncate">{b.name}</span>{b.status !== 'active' && <span className="block text-[12px] text-soft leading-tight">{BIZ_STATUS[b.status]}</span>}</span></>, b.id === place.ws))}</div>; })}
      {find && !all.some((b) => b.name.toLowerCase().includes(find.trim().toLowerCase())) && <p className="px-2 py-3 text-soft">No business with that name</p>}
      {bossy(mine) && !find && <div className="border-t border-line mt-1.5 pt-1.5">
        {quota.full ? <p className="px-2 py-2 text-[12.5px] text-soft">{quota.limit ? `All ${quota.limit} places in your plan are in use.` : 'Choose a plan to add a business.'} <a data-item className="text-find underline" href={orgPage(mine!.id, 'billing')}>See plans</a></p> : link(orgPage(mine!.id, 'businesses?add=1'), 'Add a business', <><span className="size-7 grid place-items-center shrink-0"><Plus size={16} /></span><span className="font-medium">Add a business</span></>)}
        {link(orgPage(mine!.id, 'businesses'), 'Manage businesses', <><span className="size-7 grid place-items-center shrink-0"><Building2 size={16} /></span><span className="font-medium">Manage businesses</span></>)}</div>}
    </div>}</div>;
}
function useOrgPlaces(ask: boolean) {
  const q = useQuery<any>({ queryKey: ['org', '/businesses'], queryFn: () => org('/businesses'), enabled: ask, staleTime: 60000 }); if (!q.data) return { full: false, limit: 0 };
  return { full: q.data.businesses.filter((b: any) => b.status !== 'archived').length >= q.data.limit, limit: q.data.limit };
}

export type NavItem = { to: string; label: string; icon: LucideIcon; n?: number };
export function Shell({ s, nav, foot, status, children }: { s: Session; nav: NavItem[]; foot?: (close: () => void) => ReactNode; status?: ReactNode; children: ReactNode }) {
  const [open, setOpen] = useState(false), [going, setGoing] = useState('');
  const go = (url: string, name: string) => { if (leave(url)) setGoing(name); };
  if (going) return <main className="min-h-screen grid place-items-center"><p role="status" className="flex items-center gap-2 text-soft"><Loader2 size={18} className="animate-spin" />Opening {going}</p></main>;
  const small = 'flex items-center gap-2 hover:text-white cursor-pointer'; const shown = open ? 'block' : 'hidden';
  return <div className="lg:grid lg:grid-cols-[240px_1fr] min-h-screen">
    <aside className="on-dark bg-navy text-white lg:sticky lg:top-0 lg:h-screen flex flex-col z-20">
      <div className="flex items-center gap-3 px-5 h-16"><a href="/" aria-label="Vortiq, home"><span className="hidden lg:block"><Logo width={118} /></span><span className="lg:hidden"><Mark size={30} /></span></a>{!open && <span className="lg:hidden font-semibold truncate">{here.biz?.name ?? 'Vortiq'}</span>}
        <button className="lg:hidden ml-auto p-2 cursor-pointer" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button></div>
      <div className={`${shown} lg:block pb-3`}><Selector s={s} go={go} /></div>
      <nav aria-label="Main" className={`${shown} lg:block px-3 pb-3 space-y-0.5 flex-1 overflow-y-auto`}>{nav.map(({ to, label, icon: Icon, n }) => <NavLink key={to} to={to} onClick={() => setOpen(false)} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 h-10 font-medium transition-colors ${isActive ? 'bg-white text-navy' : 'text-white/80 hover:bg-navy-2 hover:text-white'}`}>
        <Icon size={17} />{label}{!!n && <span className="ml-auto rounded-md bg-mint text-navy text-[12px] font-semibold px-1.5 min-w-5 text-center">{n}</span>}</NavLink>)}</nav>
      <div className={`${shown} lg:block p-5 border-t border-white/10 text-[13px] text-white/80 space-y-3`}>{foot?.(() => setOpen(false))}
        <a href="/app/account" className={small}><UserRound size={15} /><span className="truncate">{s.user.name}</span></a>
        {s.user.platform_admin && <a href="/app/admin" className={small}><Terminal size={15} />Platform console</a>}
        <button className={small} onClick={async () => { if (!mayLeave()) return; await top('/logout', 'POST').catch(() => {}); leave('/', true); }}><LogOut size={15} />Sign out</button></div>
    </aside>
    <main className="min-w-0">{status}{children}</main></div>;
}

/** Whether anything can really leave, at the top of every page in a business, with the brake beside it. */
export function SendingStatus() {
  const me = useGet('/me', 20000).data, act = useAct(); if (!me) return null;
  const stopped = /emergency stop/i.test(me.halt ?? ''), local = /this business/i.test(me.halt ?? '');
  const stop = (on: boolean) => { if (!on || confirm(`Stop ${here.biz.name}? Nothing will be sent and no agent will start new work. Replies and opt-outs are still recorded.`)) act.mutate({ run: () => api('/stop', 'POST', { on }), done: on ? 'Stopped. Nothing will be sent.' : 'The emergency stop is off' }); };
  const tone = me.halt ? 'bg-red-50 border-red-200 text-red-950' : me.live ? 'bg-emerald-50 border-emerald-200 text-emerald-950' : 'bg-amber-50 border-amber-200 text-amber-950';
  return <div role="status" className={`border-b px-4 sm:px-8 py-2 text-[13px] flex flex-wrap items-center gap-x-3 gap-y-1 ${tone}`}>
    <span className="flex-1 min-w-52"><b className="font-semibold">{me.halt ? 'Paused.' : me.live ? 'Live.' : me.demo ? 'Demo mode.' : 'Dry run.'}</b> {me.halt ? `${me.halt}. Nothing is being sent.` : me.live ? 'Approved messages reach real people.' : me.demo ? 'The people, companies and figures here are made up, and nothing is sent.' : 'Messages are written and recorded, but nothing is sent.'}{!me.openai && !me.halt && ' Drafts use templates until OpenAI is connected.'}</span>
    {stopped ? local && can('configure') && <button className="btn-plain h-7" disabled={act.isPending} onClick={() => stop(false)}>End the stop</button> : can('work') && !me.halt && <button className="btn h-7 border border-current/30 hover:bg-white" disabled={act.isPending} onClick={() => stop(true)}><ShieldAlert size={14} />Emergency stop</button>}</div>;
}
