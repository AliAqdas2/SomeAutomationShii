import './index.css';
import { StrictMode, useEffect, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider, useQuery, useQueryClient } from '@tanstack/react-query';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import { Activity, BookOpen, Bot, Building2, ClipboardCheck, Columns3, CreditCard, Gauge, Inbox, LayoutDashboard, LayoutGrid, ListChecks, PenLine, PlayCircle, ScrollText, Settings2, Terminal, UserRound, Users, Workflow } from 'lucide-react';
import { ApiError, bossy, can, here, homeOf, Load, orgPage, place, ToastHost, top, useGet, type Biz, type Session } from './lib';
import { Join, Login, Setup } from './Entry';
import { SendingStatus, Shell, type NavItem } from './Shell';
import { HelpButton, TourHost } from './Tour';
import Overview from './pages/Overview';
import Pipeline from './pages/Pipeline';
import Contact from './pages/Contact';
import Approvals from './pages/Approvals';
import Tasks from './pages/Tasks';
import Agents from './pages/Agents';
import Agent from './pages/Agent';
import Flow from './pages/Flow';
import Settings from './pages/Settings';
import BusinessSetup from './pages/BusinessSetup';
import Walkthrough from './pages/Walkthrough';
import { Content, Knowledge, Lists } from './pages/More';
import System from './pages/System';
import { AllBusinesses, Businesses, Record_ } from './pages/Group';
import People from './pages/People';
import Billing from './pages/Billing';
import { Account, Console } from './pages/Account';

const client = new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 2 && !(e instanceof ApiError && e.status >= 400 && e.status < 500) } } });
const NOTICE = 'vortiq-notice';
const fix = (path: string) => { try { sessionStorage.setItem(NOTICE, 'That page is not available to you, so here is one that is.'); } catch { /* the notice is a courtesy */ } location.replace(path); return null; };

/** Where to go when the address does not name a place this person can open: the last one used, or else the first allowed. */
function start(s: Session) {
  const [o, w] = (s.last ?? '').split('/'), org = s.orgs.find((x) => x.id === o);
  if (org && w === 'all' && bossy(org)) return orgPage(o, 'all');
  if (org?.businesses.some((b) => b.id === w && b.status !== 'archived')) return homeOf(o, w);
  for (const x of s.orgs) { const b = x.businesses.find((y) => y.status === 'active') ?? x.businesses.find((y) => y.status !== 'archived'); if (b) return homeOf(x.id, b.id); }
  const boss = s.orgs.find(bossy); return boss ? orgPage(boss.id, 'businesses') : s.user.platform_admin ? '/app/admin' : '/app/account';
}

function Root() {
  const qc = useQueryClient(), q = useQuery<Session>({ queryKey: ['session'], queryFn: () => top('/session'), refetchInterval: 60000 });
  const out = q.error instanceof ApiError && q.error.status === 401;
  const first = useQuery<any>({ queryKey: ['first'], queryFn: () => top('/setup'), enabled: out });
  useEffect(() => { const f = () => { here.user = null as never; qc.clear(); location.reload(); }; addEventListener('signed-out', f); return () => removeEventListener('signed-out', f); }, [qc]);
  if (out) return first.data ? first.data.needed ? <Setup /> : <Login /> : <div className="p-10"><Load q={first}>{null}</Load></div>;
  const s = q.data; if (!s) return <div className="p-10"><Load q={q}>{null}</Load></div>;
  here.user = s.user;
  const path = location.pathname;
  if (path.startsWith('/app/account') || path.startsWith('/app/admin')) return <Above s={s} />;
  const org = s.orgs.find((o) => o.id === place.org), biz = org?.businesses.find((b) => b.id === place.ws);
  if (place.ws) return biz ? <Business s={s} org={org!} biz={biz} /> : s.user.platform_admin && s.user.mfa ? <Visit s={s} /> : fix(start(s));
  if (place.org) { if (!org || !bossy(org)) return fix(start(s)); here.org = org; return <Organisation s={s} />; }
  location.replace(start(s)); return null;
}

/** Support staff are not members, so the business itself says whether they may look. */
function Visit({ s }: { s: Session }) {
  const me = useGet('/me', 60000); if (me.error) return fix(start(s)); if (!me.data) return <div className="p-10"><Load q={me}>{null}</Load></div>;
  return <Business s={s} org={undefined} biz={{ id: place.ws, name: me.data.name, logo: null, status: 'active', stopped: false, template: me.data.template, legacy: false, role: 'viewer', can: me.data.can }} />;
}

function Business({ s, org, biz }: { s: Session; org: Session['orgs'][number] | undefined; biz: Biz }) {
  // An archived or over-limit business can be read but not changed.
  here.org = org as never; here.biz = ['draft', 'active'].includes(biz.status) ? biz : { ...biz, can: biz.can.filter((c) => c === 'view') };
  useEffect(() => { if (org) void top('/session/place', 'PUT', { place: `${org.id}/${biz.id}` }).catch(() => {}); }, []);
  const me = useGet('/me', 20000), counts = useGet('/counts', 6000);
  if (!me.data) return <div className="p-10"><Load q={me}>{null}</Load></div>;
  const nav: (NavItem | false)[] = [
    { to: '/overview', label: 'Overview', icon: LayoutDashboard }, { to: '/flow', label: 'Live flow', icon: Workflow }, { to: '/approvals', label: 'Approvals', icon: Inbox, n: counts.data?.approvals }, { to: '/tasks', label: 'Tasks', icon: ListChecks, n: counts.data?.tasks },
    { to: '/pipeline', label: 'Pipeline', icon: Columns3 }, { to: '/agents', label: 'Agents', icon: Bot }, { to: '/knowledge', label: 'Knowledge', icon: BookOpen }, { to: '/content', label: 'Content', icon: PenLine }, { to: '/lists', label: 'Customer lists', icon: Users },
    me.data.demo && can('configure') && { to: '/walkthrough', label: 'Walkthrough', icon: PlayCircle }, { to: '/setup', label: 'Business setup', icon: ClipboardCheck }, { to: '/system', label: 'System', icon: Activity }, can('configure') && { to: '/settings', label: 'Settings', icon: Settings2 }];
  return <TourHost><Shell s={s} nav={nav.filter((x) => x !== false)} status={<SendingStatus />} foot={(close) => <HelpButton onOpen={close} className="w-full h-10 px-3 rounded-lg bg-navy-2 text-white font-medium hover:bg-white hover:text-navy transition-colors" />}>
    <Notice /><Routes><Route path="/overview" element={<Overview />} /><Route path="/pipeline" element={<Pipeline />} /><Route path="/contacts/:id" element={<Contact />} /><Route path="/approvals" element={<Approvals />} /><Route path="/tasks" element={<Tasks />} />
      <Route path="/agents" element={<Agents />} /><Route path="/agents/:name" element={<Agent />} /><Route path="/knowledge" element={<Knowledge />} /><Route path="/content" element={<Content />} /><Route path="/lists" element={<Lists />} /><Route path="/walkthrough" element={<Walkthrough />} /><Route path="/flow" element={<Flow />} />
      <Route path="/setup" element={<BusinessSetup />} /><Route path="/system" element={<System />} />{can('configure') && <Route path="/settings" element={<Settings />} />}<Route path="*" element={<Navigate to="/overview" replace />} /></Routes></Shell></TourHost>;
}

function Organisation({ s }: { s: Session }) {
  useEffect(() => { void top('/session/place', 'PUT', { place: `${place.org}/all` }).catch(() => {}); }, []);
  const nav: NavItem[] = [{ to: '/all', label: 'All businesses', icon: LayoutGrid }, { to: '/businesses', label: 'Manage businesses', icon: Building2 }, { to: '/people', label: 'Team', icon: Users }, { to: '/billing', label: 'Usage and billing', icon: CreditCard }, { to: '/record', label: 'Controls and record', icon: ScrollText }];
  return <Shell s={s} nav={nav}><Notice /><Routes><Route path="/all" element={<AllBusinesses />} /><Route path="/businesses" element={<Businesses />} /><Route path="/people" element={<People />} /><Route path="/billing" element={<Billing />} /><Route path="/record" element={<Record_ />} /><Route path="*" element={<Navigate to="/all" replace />} /></Routes></Shell>;
}
function Above({ s }: { s: Session }) {
  const nav: NavItem[] = [{ to: '/app/account', label: 'Your account', icon: UserRound }, ...(s.user.platform_admin ? [{ to: '/app/admin', label: 'Platform console', icon: Terminal }] : [])];
  if (s.orgs.length) nav.unshift({ to: '/', label: 'Back to work', icon: Gauge });
  return <Shell s={s} nav={nav}><Routes><Route path="/app/account" element={<Account />} /><Route path="/app/admin" element={s.user.platform_admin ? <Console /> : <Navigate to="/app/account" replace />} /><Route path="/" element={<Leave to={start(s)} />} /><Route path="*" element={<Navigate to="/app/account" replace />} /></Routes></Shell>;
}
function Leave({ to }: { to: string }) { useEffect(() => location.replace(to), [to]); return null; }
function Notice() {
  const text = NOTICE_TEXT; if (!text) return null;
  return <p role="status" className="mx-4 sm:mx-8 mt-4 rounded-lg bg-blue-50 text-blue-950 px-4 py-2.5">{text}</p>;
}
const NOTICE_TEXT = (() => { try { const t = sessionStorage.getItem(NOTICE); sessionStorage.removeItem(NOTICE); return t; } catch { return null; } })();

const join = /^\/join\/([\w-]+)$/.exec(location.pathname)?.[1];
const Frame = ({ children }: { children: ReactNode }) => <StrictMode><QueryClientProvider client={client}><ToastHost>{children}</ToastHost></QueryClientProvider></StrictMode>;
createRoot(document.getElementById('root')!).render(<Frame>{join ? <Join token={join} /> : <BrowserRouter basename={place.base}><Root /></BrowserRouter>}</Frame>);
