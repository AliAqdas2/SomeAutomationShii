import './index.css';
import { StrictMode, useState, type FormEvent, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, NavLink, Navigate, Route, Routes } from 'react-router-dom';
import { Activity, BookOpen, Bot, Columns3, Inbox, LayoutDashboard, ListChecks, LogOut, Menu, PenLine, PlayCircle, Settings2, Users, Workflow, X } from 'lucide-react';
import { api, ApiError, Load, ToastHost, useGet } from './lib';
import { HelpButton, TourHost } from './Tour';
import Overview from './pages/Overview';
import Pipeline from './pages/Pipeline';
import Contact from './pages/Contact';
import Approvals from './pages/Approvals';
import Tasks from './pages/Tasks';
import Agents from './pages/Agents';
import Flow from './pages/Flow';
import Settings from './pages/Settings';
import Walkthrough from './pages/Walkthrough';
import { Content, Knowledge, Lists, System } from './pages/More';

const client = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) } } });

export const Mark = ({ size = 30 }: { size?: number }) => <svg width={size} height={size} viewBox="0 0 32 32" aria-hidden><rect width="32" height="32" rx="8" fill="#1b2850" /><path d="M7 9h7l5 7-5 7H7l5-7z" fill="#14b8a6" /><path d="M16 9h4l5 7-5 7h-4l5-7z" fill="#fff" /></svg>;

const Split = ({ children }: { children: ReactNode }) => <main className="min-h-screen grid lg:grid-cols-[1.1fr_1fr]">
    <section className="bg-navy text-white p-8 lg:p-14 flex flex-col justify-between gap-10">
      <div className="flex items-center gap-3 font-semibold"><Mark />HeyTeam automation</div>
      <div><h1 className="text-[32px] lg:text-[44px] leading-[1.12] font-semibold max-w-[14ch]">Agents do the chasing. You make the calls.</h1>
        <div className="hidden lg:grid grid-cols-5 gap-1.5 mt-12 max-w-xl">{[['Find', 'find'], ['Convert', 'convert'], ['Onboard', 'onboard'], ['Support', 'support'], ['Grow', 'grow']].map(([l, c]) => <div key={l}><i className="block h-1.5 rounded-sm" style={{ background: `var(--color-${c})` }} /><span className="block mt-2 text-[13px] font-medium">{l}</span></div>)}</div></div>
      <p className="hidden lg:block text-white/70">Creative Cloud Limited. Internal use only.</p>
    </section><section className="flex items-center p-8 lg:p-14">{children}</section></main>;

function Setup() {
  const qc = useQueryClient(); const [code, setCode] = useState(new URLSearchParams(location.hash.slice(1)).get('code') ?? ''); const [password, setPw] = useState(''); const [url, setUrl] = useState(location.origin); const [demo, setDemo] = useState(true); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(''); try { await api('/setup', 'POST', { code, password, public_url: url, demo }); history.replaceState(null, '', '/'); await qc.resetQueries(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  return <Split><form onSubmit={go} className="w-full max-w-sm space-y-4"><div><h2 className="text-[20px] font-semibold">Set up your dashboard</h2><p className="text-soft">This happens once. Keys and everything else come next, inside the app.</p></div>
    <div><label className="label" htmlFor="code">Setup code</label><input id="code" className="field h-11" autoComplete="off" value={code} onChange={(e) => setCode(e.target.value)} /><p className="text-soft text-[12.5px] mt-1">Shown at the end of ./deploy.sh and in the server log</p></div>
    <div><label className="label" htmlFor="newpw">Choose a password</label><input id="newpw" type="password" autoComplete="new-password" minLength={10} className="field h-11" value={password} onChange={(e) => setPw(e.target.value)} /><p className="text-soft text-[12.5px] mt-1">10 or more characters</p></div>
    <div><label className="label" htmlFor="site">Address of this site</label><input id="site" className="field h-11" value={url} onChange={(e) => setUrl(e.target.value)} /><p className="text-soft text-[12.5px] mt-1">Use the final https address. You can change it later in Settings</p></div>
    <label className="flex gap-2.5 items-start cursor-pointer"><input type="checkbox" className="mt-1 size-4 accent-navy" checked={demo} onChange={(e) => setDemo(e.target.checked)} /><span>Start with demo data<span className="block text-soft text-[12.5px]">Made-up customers to look around with. You can remove them in Settings</span></span></label>
    {err && <p role="alert" className="text-red-700">{err}</p>}<button className="btn-main h-11 w-full" disabled={busy || !code || password.length < 10}>{busy ? 'Setting up, a few seconds' : 'Finish setup'}</button></form></Split>;
}

function Login() {
  const qc = useQueryClient(); const [email, setEmail] = useState(''); const [password, set] = useState(''); const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const go = async (e: FormEvent) => { e.preventDefault(); setBusy(true); setErr(''); try { await api('/login', 'POST', { email, password }); await qc.resetQueries(); } catch (x) { setErr((x as Error).message); } setBusy(false); };
  return <Split><form onSubmit={go} className="w-full max-w-sm">
      <h2 className="text-[20px] font-semibold mb-5">Sign in</h2>
      <label className="label" htmlFor="email">Email</label><input id="email" type="email" autoFocus autoComplete="username" className="field h-11 mb-4" value={email} onChange={(e) => setEmail(e.target.value)} />
      <label className="label" htmlFor="pw">Password</label><input id="pw" type="password" autoComplete="current-password" className="field h-11" value={password} onChange={(e) => set(e.target.value)} />
      {err && <p role="alert" className="text-red-700 mt-2">{err}</p>}
      <button className="btn-main h-11 w-full mt-4" disabled={busy || !email || !password}>{busy ? 'Signing in' : 'Sign in'}</button></form></Split>;
}

function Shell() {
  const me = useGet('/me', 60000); const setup = useGet('/setup', 60000); const counts = useGet('/counts', 6000); const [open, setOpen] = useState(false); const qc = useQueryClient();
  if (me.error instanceof ApiError && me.error.status === 401) return !setup.data ? <div className="p-10"><Load q={setup}>{null}</Load></div> : setup.data.needed ? <Setup /> : <Login />;
  if (!me.data) return <div className="p-10"><Load q={me}>{null}</Load></div>;
  const nav = [
    ['/', 'Overview', LayoutDashboard], ['/flow', 'Live flow', Workflow], ['/approvals', 'Approvals', Inbox, counts.data?.approvals], ['/tasks', 'Tasks', ListChecks, counts.data?.tasks], ['/pipeline', 'Pipeline', Columns3], ['/agents', 'Agents', Bot],
    ['/knowledge', 'Knowledge', BookOpen], ['/content', 'Content', PenLine], ['/lists', 'Customer lists', Users], ...(me.data.demo ? [['/walkthrough', 'Walkthrough', PlayCircle]] : []), ['/system', 'System', Activity], ['/settings', 'Settings', Settings2],
  ] as [string, string, typeof Inbox, number?][];
  return <TourHost><div className="lg:grid lg:grid-cols-[232px_1fr] min-h-screen">
    <aside className="bg-navy text-white lg:sticky lg:top-0 lg:h-screen flex flex-col z-20">
      <div className="flex items-center gap-3 px-5 h-16 font-semibold"><Mark size={28} />HeyTeam<button className="lg:hidden ml-auto p-2 cursor-pointer" aria-label={open ? 'Close menu' : 'Open menu'} aria-expanded={open} onClick={() => setOpen(!open)}>{open ? <X /> : <Menu />}</button></div>
      <nav className={`${open ? 'block' : 'hidden'} lg:block px-3 pb-3 space-y-0.5 flex-1 overflow-y-auto`}>
        {nav.map(([to, label, Icon, n]) => <NavLink key={to} to={to} end={to === '/'} onClick={() => setOpen(false)} className={({ isActive }) => `flex items-center gap-3 rounded-lg px-3 h-10 font-medium transition-colors ${isActive ? 'bg-white text-navy' : 'text-white/80 hover:bg-navy-2 hover:text-white'}`}>
          <Icon size={17} />{label}{!!n && <span className="ml-auto rounded-md bg-teal-400 text-navy text-[12px] font-semibold px-1.5 min-w-5 text-center">{n}</span>}</NavLink>)}
      </nav>
      <div className={`${open ? 'block' : 'hidden'} lg:block p-5 border-t border-white/10 text-[13px] text-white/75`}>
        <p className="flex items-center gap-2"><i className={`size-2 rounded-full ${me.data.live ? 'bg-emerald-400' : 'bg-amber-400'}`} />{me.data.live ? 'Sending is live' : 'Dry run: nothing is sent'}</p>
        <HelpButton onOpen={() => setOpen(false)} className="mt-3 w-full h-10 px-3 rounded-lg bg-navy-2 text-white font-medium hover:bg-white hover:text-navy transition-colors" />
        <button className="flex items-center gap-2 mt-3 hover:text-white cursor-pointer" onClick={async () => { await api('/logout', 'POST'); await qc.resetQueries(); }}><LogOut size={15} />Sign out</button></div>
    </aside>
    <main className="min-w-0">
      {me.data.demo && <p className="bg-amber-50 border-b border-amber-200 text-amber-950 px-4 sm:px-8 py-2 text-[13px]"><b className="font-semibold">Demo mode.</b> The people, companies and figures here are made up.{!me.data.openai && ' Drafts use templates until OpenAI is connected.'}</p>}
      <Routes><Route path="/" element={<Overview />} /><Route path="/pipeline" element={<Pipeline />} /><Route path="/contacts/:id" element={<Contact />} /><Route path="/approvals" element={<Approvals />} /><Route path="/tasks" element={<Tasks />} />
        <Route path="/agents" element={<Agents />} /><Route path="/knowledge" element={<Knowledge />} /><Route path="/content" element={<Content />} /><Route path="/lists" element={<Lists />} /><Route path="/walkthrough" element={<Walkthrough />} /><Route path="/flow" element={<Flow />} /><Route path="/settings" element={<Settings />} /><Route path="/system" element={<System />} /><Route path="*" element={<Navigate to="/" replace />} /></Routes>
    </main></div></TourHost>;
}
createRoot(document.getElementById('root')!).render(<StrictMode><QueryClientProvider client={client}><ToastHost><BrowserRouter><Shell /></BrowserRouter></ToastHost></QueryClientProvider></StrictMode>);
