import { createContext, useCallback, useContext, useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { ArrowRight, Check, CircleHelp, ExternalLink, Eye, KeyRound, X } from 'lucide-react';
import { useGet } from './lib';
import { ABOUT, SETUP_ORDER, TOURS, type Ctx, type TourName } from './tour-steps';

/* ---- What is remembered, in this browser only ---- */
const KEY = 'heyteam-tour';
type Saved = { v: 1; welcomed: boolean; tour: TourName | null; step: string; paused: boolean; at: Partial<Record<TourName, string>>; done: Partial<Record<TourName, boolean>> };
const FRESH: Saved = { v: 1, welcomed: false, tour: null, step: '', paused: false, at: {}, done: {} };
const known = (t: unknown, id: unknown) => typeof t === 'string' && Object.hasOwn(TOURS, t) && TOURS[t as TourName].steps.some((s) => s.id === id);
function read(): Saved {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null');
    if (!s || s.v !== 1) return FRESH;
    const at = Object.fromEntries(Object.entries(s.at ?? {}).filter(([t, id]) => known(t, id)));
    const clean = { ...FRESH, welcomed: s.welcomed === true, at, done: { look: s.done?.look === true, setup: s.done?.setup === true } };
    return known(s.tour, s.step) ? { ...clean, tour: s.tour, step: s.step, paused: s.paused === true } : clean;
  } catch { return FRESH; }
}
const write = (s: Saved) => { try { localStorage.setItem(KEY, JSON.stringify(s)); } catch { /* private window: the tour still works, it is just not remembered */ } };

/* ---- Real setup state, so ticks are never guesses ---- */
export function useSetup(): Ctx | null {
  const f = useGet<any[]>('/settings', 60000).data, m = useGet('/settings/mode', 15000).data;
  if (!f || !m) return null;
  return { demo: m.demo, live: m.live, openai: m.openai, ghl: m.ghl, waiting: m.waiting, set: (k) => Boolean(f.find((x) => x.key === k)?.set), value: (k) => f.find((x) => x.key === k)?.value ?? '' };
}

type Api = { saved: Saved; start: (t: TourName, step?: string) => void; help: () => void };
const TourCtx = createContext<Api>({ saved: FRESH, start: () => {}, help: () => {} });
export const useTour = () => useContext(TourCtx);

export function TourHost({ children }: { children: ReactNode }) {
  const [saved, setSaved] = useState(read); const [help, setHelp] = useState(false); const nav = useNavigate(); const { pathname } = useLocation();
  const put = useCallback((p: Partial<Saved>) => setSaved((s) => ({ ...s, ...p })), []);
  useEffect(() => write(saved), [saved]);
  const go = useCallback((t: TourName, id: string) => {
    const step = TOURS[t].steps.find((s) => s.id === id) ?? TOURS[t].steps[0]; setHelp(false);
    setSaved((s) => ({ ...s, welcomed: true, tour: t, step: step.id, paused: false, at: { ...s.at, [t]: step.id } }));
    if (location.pathname !== step.path) nav(step.path);
  }, [nav]);
  const start = useCallback((t: TourName, id?: string) => go(t, id ?? TOURS[t].steps[0].id), [go]);
  const end = (finished: boolean) => setSaved((s) => ({ ...s, tour: null, step: '', paused: false, ...(finished && s.tour && { done: { ...s.done, [s.tour]: true }, at: { ...s.at, [s.tour]: undefined } }) }));
  const { tour, step: id } = saved; const steps = tour ? TOURS[tour].steps : []; const i = steps.findIndex((s) => s.id === id); const step = steps[i];
  const onPage = step && step.path === pathname && !saved.paused;
  return <TourCtx.Provider value={{ saved, start, help: () => setHelp(true) }}>{children}
    {!saved.welcomed && <Welcome start={start} skip={() => put({ welcomed: true })} />}
    {help && <Help close={() => setHelp(false)} path={pathname} start={start} saved={saved} />}
    {step && tour && !help && (onPage
      ? <Spot key={tour} tour={tour} i={i} go={(n) => go(tour, steps[n].id)} pause={() => put({ paused: true })} finish={() => end(true)} swap={() => { end(true); start('setup'); }} />
      : <div className="fixed bottom-4 left-4 z-30 bg-navy text-white rounded-xl shadow-lg pl-1.5 pr-1.5 py-1.5 flex items-center gap-1 lg:left-[248px] tour-late">
        <button className="btn bg-white text-navy hover:bg-page" onClick={() => go(tour, id)}>Continue: {step.title}</button><button aria-label="End the tour" className="size-9 grid place-items-center cursor-pointer" onClick={() => end(false)}><X size={16} /></button></div>)}
  </TourCtx.Provider>;
}

/* ---- One step: light up the real part of the screen and explain it beside it ---- */
type Box = { top: number; left: number; width: number; height: number };
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
const small = () => innerWidth < 768;
const find = (names: string[]) => { for (const n of names) { const el = document.querySelector<HTMLElement>(`[data-tour="${n}"]`); if (el?.getClientRects().length) return el; } return null; };
const GAP = 14, EDGE = 12;
function place(r: Box | null, w: number, h: number) {
  const W = document.documentElement.clientWidth, H = innerHeight; const fit = (v: number, size: number, max: number) => Math.max(EDGE, Math.min(v, max - size - EDGE));
  if (!r) return { left: (W - w) / 2, top: Math.max(EDGE, (H - h) / 2) };
  if (r.left + r.width + GAP + w <= W - EDGE) return { left: r.left + r.width + GAP, top: fit(r.top, h, H) };
  if (r.left - GAP - w >= EDGE) return { left: r.left - GAP - w, top: fit(r.top, h, H) };
  if (r.top + r.height + GAP + h <= H - EDGE) return { left: fit(r.left, w, W), top: r.top + r.height + GAP };
  if (r.top - GAP - h >= EDGE) return { left: fit(r.left, w, W), top: r.top - GAP - h };
  return { left: W - w - EDGE - 8, top: H - h - EDGE - 8 };
}

function Spot({ tour, i, go, pause, finish, swap }: { tour: TourName; i: number; go: (n: number) => void; pause: () => void; finish: () => void; swap: () => void }) {
  const { steps, name } = TOURS[tour]; const step = steps[i]; const ctx = useSetup(); const tid = useId();
  const [box, setBox] = useState<Box | null>(null); const [pos, setPos] = useState<{ left: number; top: number } | null>(null); const [unsaved, setUnsaved] = useState(false);
  const pop = useRef<HTMLDivElement>(null), title = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    let raf = 0, was = '', scrolled = false; const t0 = performance.now(); setUnsaved(false);
    title.current?.focus({ preventScroll: true }); pop.current?.querySelector('[data-scroll]')?.scrollTo(0, 0);
    const tick = () => {
      const el = step.target ? find(step.target) : null;
      if (el && !scrolled) {
        scrolled = true; const r = el.getBoundingClientRect(), room = small() ? innerHeight * .4 : innerHeight;
        scrollTo({ top: scrollY + r.top - Math.max(20, (room - r.height) / 2), behavior: calm() ? 'auto' : 'smooth' });
      }
      if (el?.dataset.dirty !== 'true') setUnsaved(false);
      const r = el?.getBoundingClientRect(); const b = r ? { top: r.top - 6, left: r.left - 6, width: r.width + 12, height: r.height + 12 } : null;
      const ready = Boolean(el) || !step.target || performance.now() - t0 > 1500; // give a loading page a moment before centring instead
      const w = pop.current?.offsetWidth ?? 380, h = pop.current?.offsetHeight ?? 300; const sig = JSON.stringify([b, w, h, innerWidth, innerHeight, ready]);
      if (ready && sig !== was) { was = sig; setBox(b); setPos(small() ? null : place(b, w, h)); }
      raf = requestAnimationFrame(tick);
    };
    tick(); return () => cancelAnimationFrame(raf);
  }, [step]);
  useEffect(() => { document.documentElement.classList.add('touring'); return () => document.documentElement.classList.remove('touring'); }, []);
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'Escape' && !e.defaultPrevented) pause(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); }, [pause]);

  const last = i === steps.length - 1; const done = ctx && step.done?.(ctx);
  const next = () => {
    const f = step.target && find(step.target);
    if (!unsaved && f?.dataset.dirty === 'true') { setUnsaved(true); return; }
    if (last) finish(); else go(i + 1);
  };
  const wall = 'fixed z-30'; const b = box;
  return <>
    {b ? <><div className={wall} style={{ top: 0, left: 0, right: 0, height: Math.max(0, b.top) }} /><div className={wall} style={{ top: Math.max(0, b.top + b.height), left: 0, right: 0, bottom: 0 }} /><div className={wall} style={{ top: b.top, height: b.height, left: 0, width: Math.max(0, b.left) }} /><div className={wall} style={{ top: b.top, height: b.height, left: b.left + b.width, right: 0 }} />
      <div aria-hidden data-tour-ring className="fixed z-30 rounded-2xl pointer-events-none" style={{ ...b, boxShadow: '0 0 0 3px #14b8a6, 0 0 0 9999px rgb(15 27 61 / .55)' }} /></> : <div className={`${wall} inset-0 bg-navy/55`} />}
    <div ref={pop} role="dialog" aria-labelledby={tid} className="fixed z-40 bg-white shadow-2xl flex flex-col inset-x-0 bottom-0 rounded-t-2xl max-h-[56vh] md:inset-auto md:w-[384px] md:rounded-2xl md:max-h-[calc(100vh-24px)]" style={pos ? { left: pos.left, top: pos.top } : undefined}>
      <div className="flex items-center gap-2 pl-5 pr-2 pt-3 text-[12.5px] text-soft"><span>{name}, {i + 1} of {steps.length}</span><button className="ml-auto size-9 grid place-items-center cursor-pointer hover:text-ink" aria-label="Close the tour. You can continue later" onClick={pause}><X size={17} /></button></div>
      <div className="px-5 pb-4 overflow-y-auto" data-scroll><h2 ref={title} id={tid} tabIndex={-1} className="font-semibold text-[18px] leading-snug outline-none">{step.title}</h2>
        {step.need && <p className="text-[13px] font-medium text-teal-800 mt-0.5">{step.need}</p>}
        <div className="tour-body mt-2">{ctx || typeof step.body !== 'function' ? (typeof step.body === 'function' ? step.body(ctx!) : step.body) : <p>Loading</p>}</div>
        {step.links?.map(([l, href]) => <a key={href} href={href} target="_blank" rel="noreferrer" className="btn-plain mt-3 mr-2"><ExternalLink size={14} />{l}</a>)}
        {step.done && ctx && <p role="status" className={`mt-3 flex items-center gap-2 font-medium ${done ? 'text-emerald-800' : 'text-soft'}`}>{done ? <Check size={16} strokeWidth={3} /> : <i className="size-3.5 rounded-full border-2 border-current" />}{done ? step.yes ?? 'Saved' : step.no ?? 'Not added yet'}</p>}
        {unsaved && <p role="alert" className="mt-3 bg-amber-50 text-amber-950 rounded-lg px-3 py-2">You typed something here but have not pressed Save. Save it first, or press the button again to move on without it.</p>}</div>
      <div className="flex items-center gap-2 px-5 py-3 border-t border-line">{i > 0 && <button className="btn-quiet -ml-2.5" onClick={() => go(i - 1)}>Back</button>}
        <span className="ml-auto" />{last && tour === 'look' ? <><button className="btn-quiet" onClick={finish}>Finish</button><button className="btn-main" onClick={swap}><KeyRound size={15} />Set up my keys</button></>
          : <button className="btn-main" onClick={next}>{last ? 'Finish' : step.done && !done ? 'Skip for now' : 'Next'}{!last && <ArrowRight size={15} />}</button>}</div></div></>;
}

/* ---- Windows ---- */
function Modal({ label, close, children }: { label: string; close: () => void; children: ReactNode }) {
  const d = useRef<HTMLDialogElement>(null);
  useEffect(() => { const el = d.current!; if (!el.open) el.showModal(); return () => el.close(); }, []);
  return <dialog ref={d} aria-label={label} onCancel={(e) => { e.preventDefault(); close(); }} className="m-auto w-[min(620px,calc(100vw-24px))] max-h-[calc(100dvh-24px)] rounded-2xl p-0 text-ink backdrop:bg-navy/60 overflow-y-auto">{children}</dialog>;
}

function Welcome({ start, skip }: { start: (t: TourName) => void; skip: () => void }) {
  return <Modal label="Welcome" close={skip}><div className="p-6 sm:p-8"><h2 className="text-[24px] font-semibold leading-tight">Welcome. Here is how this works</h2>
    <p className="mt-2">This app looks after sales and customer messages for HeyTeam. Eleven AI agents find leads, write messages, answer questions and watch for customers who are slipping away. You check their work.</p>
    <ol className="mt-5 space-y-3">{[['Agents write', 'They draft an email or reply when something happens, such as a new lead or a question.'], ['You approve', 'Drafts wait on the Approvals page. You can edit, approve or reject each one.'], ['It sends', 'Approved messages go out through GoHighLevel. Until you turn on live sending, nothing leaves the app.']].map(([t, s], n) => <li key={t} className="flex gap-3"><span className="size-7 rounded-full bg-navy text-white grid place-items-center font-semibold text-[13px] shrink-0">{n + 1}</span><span><b className="font-semibold">{t}.</b> {s}</span></li>)}</ol>
    <div className="bg-page rounded-xl p-4 mt-5"><h3 className="font-semibold">To make it work for real you will need</h3><ul className="mt-1.5 space-y-1">{[['An OpenAI key', 'so the agents can write'], ['A GoHighLevel token and location ID', 'so messages can be sent'], ['Apollo and Companies House keys', 'optional, to find and check leads']].map(([a, z]) => <li key={a} className="flex gap-2"><KeyRound size={15} className="mt-1 shrink-0 text-onboard" /><span><b className="font-medium">{a}</b>, {z}</span></li>)}</ul><p className="text-soft mt-2">The guide shows you where to get each one. You can look round without any of them.</p></div>
    <div className="flex flex-wrap gap-2 mt-6"><button autoFocus className="btn-main h-11" onClick={() => start('look')}><Eye size={16} />Show me round</button><button className="btn-plain h-11" onClick={() => start('setup')}><KeyRound size={15} />Set up my keys</button><button className="btn-quiet h-11" onClick={skip}>Skip</button></div>
    <p className="text-soft text-[13px] mt-3">You can open this again at any time with the Help button in the menu.</p></div></Modal>;
}

function Help({ close, path, start, saved }: { close: () => void; path: string; start: (t: TourName, id?: string) => void; saved: Saved }) {
  const here = ABOUT[path.startsWith('/contacts/') ? '/contacts' : path];
  return <Modal label="Help" close={close}><div className="p-6 sm:p-7"><div className="flex items-start"><h2 className="text-[20px] font-semibold flex-1">Help</h2><button aria-label="Close" className="size-9 -mt-1 -mr-2 grid place-items-center cursor-pointer" onClick={close}><X size={18} /></button></div>
    {here && <section className="mt-2"><h3 className="font-semibold">This page: {here.name}</h3><p className="mt-1">{here.what}</p><ul className="list-disc pl-5 mt-2 space-y-1">{here.can.map((x) => <li key={x}>{x}</li>)}</ul></section>}
    <section className="mt-6 divide-y divide-line border-y border-line">{(['look', 'setup'] as const).map((t) => { const T = TOURS[t], at = saved.at[t], n = T.steps.findIndex((s) => s.id === at);
      return <div key={t} className="py-4 flex flex-wrap items-center gap-2"><div className="flex-1 min-w-52"><h3 className="font-semibold">{T.name}</h3><p className="text-soft text-[13px]">{n > 0 ? `You stopped at step ${n + 1} of ${T.steps.length}.` : saved.done[t] ? 'Finished.' : T.sub}</p></div>
        {n > 0 && <button className="btn-main" onClick={() => start(t, at)}>Continue</button>}<button className={n > 0 ? 'btn-plain' : 'btn-main'} onClick={() => start(t)}>{n > 0 || saved.done[t] ? 'Start again' : 'Start'}</button></div>; })}</section>
    </div></Modal>;
}

export const HelpButton = ({ onOpen, className = '' }: { onOpen?: () => void; className?: string }) => { const t = useTour(); return <button className={`flex items-center gap-2 cursor-pointer ${className}`} onClick={() => { onOpen?.(); t.help(); }}><CircleHelp size={17} />Help and tour</button>; };

/** The one thing to do next, taken from what is really connected. */
export function NextStep() {
  const c = useSetup(), { start } = useTour(); if (!c) return null;
  const list = SETUP_ORDER(c), n = list.filter((x) => x.done).length, next = list.find((x) => !x.done); if (!next) return null;
  return <section data-tour="next" className="card p-5 mb-6 flex flex-wrap items-center gap-x-5 gap-y-3"><div className="flex-1 min-w-60"><p className="text-soft text-[13px]">Setup: {n} of {list.length} done</p><h2 className="font-semibold text-[16px]">Next: {next.title}</h2><p className="text-soft">{next.why}</p></div><button className="btn-main" onClick={() => start('setup', next.id)}>Show me how<ArrowRight size={15} /></button></section>;
}
