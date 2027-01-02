import { useCallback, useEffect, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { Play, RotateCcw, Square } from 'lucide-react';
import { agentTint, api, can, here, Load, Page, useGet, useToast, when } from '../lib';

type Node = { id: string; x: number; y: number; w: number; h: number; to: string; label: string; sub?: string };
const AG: [string, string][] = [['HUNTER', 'finds leads'], ['ECHO', 'drafts content'], ['SCRIBE', 'writes outreach'], ['CONCIERGE', 'answers replies'], ['BRIDGE', 'nudges sign-ups'], ['PILOT', 'guides new accounts'], ['ATLAS', 'tidies lists'], ['SENTRY', 'answers support'], ['PULSE', 'watches health'], ['UPLIFT', 'suggests upgrades'], ['ADVOCATE', 'asks for reviews']];
const agentY = (i: number) => 14 + i * 53;
const NODES: Node[] = [
  { id: 'apollo', x: 10, y: 14, w: 160, h: 42, to: '/settings', label: 'Apollo' }, { id: 'ideas', x: 10, y: 67, w: 160, h: 42, to: '/content', label: 'Your ideas' },
  { id: 'form', x: 10, y: 168, w: 160, h: 56, to: '/pipeline', label: 'Website form' }, { id: 'inbox', x: 10, y: 300, w: 160, h: 56, to: '/pipeline', label: 'Replies' }, { id: 'app', x: 10, y: 432, w: 160, h: 56, to: '/pipeline', label: 'Your app' },
  { id: 'CONDUCTOR', x: 250, y: 130, w: 150, h: 446, to: '/agents', label: 'CONDUCTOR' },
  ...AG.map(([id, sub], i) => ({ id, sub, x: 480, y: agentY(i), w: 190, h: 42, to: '/agents', label: id })),
  { id: 'approvals', x: 750, y: 130, w: 160, h: 96, to: '/approvals', label: 'Approvals' }, { id: 'tasks', x: 750, y: 420, w: 160, h: 96, to: '/tasks', label: 'Tasks' },
  { id: 'gate', x: 990, y: 130, w: 150, h: 96, to: '/system', label: 'Rules check' }, { id: 'sent', x: 990, y: 300, w: 150, h: 78, to: '/pipeline', label: 'Customer' },
];
const N = Object.fromEntries(NODES.map((n) => [n.id, n]));
const mid = (n: Node) => n.y + n.h / 2;
/** A smooth line from the right of one box to the left of the next. `ya` and `yb` pick the height on tall boxes. */
const link = (a: string, b: string, ya = mid(N[a]), yb = mid(N[b])) => { const x1 = N[a].x + N[a].w, x2 = N[b].x, m = (x1 + x2) / 2; return `M${x1},${ya} C${m},${ya} ${m},${yb} ${x2},${yb}`; };
const EDGES: Record<string, string> = {
  'apollo>HUNTER': link('apollo', 'HUNTER'), 'ideas>ECHO': link('ideas', 'ECHO'), 'HUNTER>CONDUCTOR': `M480,45 C400,45 325,60 325,130`,
  'form>CONDUCTOR': link('form', 'CONDUCTOR', undefined, 196), 'inbox>CONDUCTOR': link('inbox', 'CONDUCTOR', undefined, 328), 'app>CONDUCTOR': link('app', 'CONDUCTOR', undefined, 460),
  ...Object.fromEntries(AG.slice(2).map(([a]) => [`CONDUCTOR>${a}`, link('CONDUCTOR', a, mid(N[a]))])),
  ...Object.fromEntries(AG.slice(1).map(([a], i) => [`${a}>approvals`, link(a, 'approvals', mid(N[a]) - 5, 146 + i * 7)])),
  ...Object.fromEntries(['CONCIERGE', 'BRIDGE', 'PILOT', 'SENTRY', 'PULSE'].map((a, i) => [`${a}>tasks`, link(a, 'tasks', mid(N[a]) + 7, 440 + i * 14)])),
  'approvals>gate': link('approvals', 'gate'), 'gate>sent': 'M1065,226 L1065,300', 'sent>inbox': 'M1065,378 L1065,586 Q1065,606 1045,606 L225,606 Q205,606 205,586 L205,348 Q205,338 195,338 L170,338',
};

type Entry = { id: number; actor: string; action: string; why: string; company: string; contact_id: string };
/** Turn one timeline entry into the boxes and lines it travelled through. */
function route(e: Entry): { edges: string[]; at: string; stage?: string } {
  const a = e.actor, t = e.action, stage = /^Moved from .* to (.+)$/.exec(t)?.[1];
  if (stage) return { edges: [], at: 'CONDUCTOR', stage };
  if (/^Added to the pipeline/.test(t)) return { edges: a === 'HUNTER' ? ['apollo>HUNTER', 'HUNTER>CONDUCTOR'] : ['form>CONDUCTOR'], at: 'CONDUCTOR', stage: 'New lead' };
  if (/website form/.test(t)) return { edges: ['form>CONDUCTOR'], at: 'CONDUCTOR' };
  if (t === 'Sent us a message') return { edges: ['sent>inbox', 'inbox>CONDUCTOR'], at: 'CONDUCTOR' };
  if (/^Matched|sign-up link/.test(t)) return { edges: ['app>CONDUCTOR'], at: 'CONDUCTOR' };
  if (/^(Drafted|Prepared)/.test(t)) return { edges: [`CONDUCTOR>${a}`, `${a}>approvals`], at: 'approvals' };
  if (/^Approved/.test(t)) return { edges: ['approvals>gate'], at: 'gate' };
  if (/^(Sent|Simulated sending)/.test(t)) return { edges: ['gate>sent'], at: 'sent' };
  if (/^Created a task/.test(t)) return { edges: EDGES[`${a}>tasks`] ? [`${a}>tasks`] : [], at: 'tasks' };
  if (/^Health is/.test(t)) return { edges: ['app>CONDUCTOR', 'CONDUCTOR>PULSE'], at: 'PULSE' };
  if (/^(Blocked|Cancelled|Opted out)/.test(t)) return { edges: [], at: 'gate' };
  return { edges: [], at: N[a] ? a : 'CONDUCTOR' };
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

export default function Flow() {
  const toast = useToast(); const me = useGet('/me', 60000);
  const [data, setData] = useState<any>(null); const [err, setErr] = useState<any>(null); const [now, setNow] = useState<{ e: Entry; at: string; edges: string[]; stage?: string; replay: boolean } | null>(null); const [log, setLog] = useState<Entry[]>([]); const [mode, setMode] = useState<'live' | 'replay' | 'run'>('live');
  const queue = useRef<{ e: Entry; replay: boolean }[]>([]), last = useRef(0), recent = useRef<Entry[]>([]), alive = useRef(true), playing = useRef(false), stop = useRef(false);
  const dot = useRef<SVGCircleElement>(null), paths = useRef<Record<string, SVGPathElement | null>>({});

  const travel = useCallback(async (id: string, ms: number) => {
    const p = paths.current[id], d = dot.current; if (!p || !d || calm()) return;
    const len = p.getTotalLength(), t0 = performance.now(); d.style.opacity = '1';
    await new Promise<void>((done) => { const f = (t: number) => { const k = Math.min(1, (t - t0) / ms), q = p.getPointAtLength(len * (k < .5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2)); d.setAttribute('cx', String(q.x)); d.setAttribute('cy', String(q.y)); if (k < 1 && alive.current) requestAnimationFrame(f); else done(); }; requestAnimationFrame(f); });
    d.style.opacity = '0';
  }, []);
  const drain = useCallback(async () => {
    if (playing.current) return; playing.current = true;
    while (queue.current.length && alive.current) {
      const { e, replay } = queue.current.shift()!; const r = route(e);
      setNow({ e, ...r, at: r.edges[0]?.split('>')[0] ?? r.at, replay }); setLog((l) => [e, ...l.filter((x) => x.id !== e.id)].slice(0, 6));
      for (const id of r.edges) { await travel(id, id === 'sent>inbox' ? 900 : 480); if (!alive.current) break; }
      setNow({ e, ...r, replay }); await sleep(r.edges.length ? 420 : 620);
    }
    playing.current = false; if (alive.current) { setNow(null); setMode((m) => (m === 'replay' ? 'live' : m)); }
  }, [travel]);
  const poll = useCallback(async () => {
    try {
      const first = last.current === 0; const d = await api(`/flow${first ? '' : `?after=${last.current}`}`); if (!alive.current) return;
      setData(d); setErr(null);
      if (d.entries.length) { last.current = d.entries.at(-1).id; recent.current = [...recent.current, ...d.entries].slice(-24); }
      if (first) { setMode('replay'); queue.current = d.entries.map((e: Entry) => ({ e, replay: true })); }
      else if (d.entries.length) { queue.current = [...queue.current.filter((x) => !x.replay), ...d.entries.map((e: Entry) => ({ e, replay: false }))].slice(-60); setMode((m) => (m === 'replay' ? 'live' : m)); }
      void drain();
    } catch (e) { if (alive.current) setErr(e); }
  }, [drain]);
  useEffect(() => { alive.current = true; last.current = 0; void poll(); const t = setInterval(poll, 2500); return () => { alive.current = false; stop.current = true; queue.current = []; clearInterval(t); }; }, [poll]);

  const replay = () => { setMode('replay'); queue.current = recent.current.map((e) => ({ e, replay: true })); void drain(); };
  const halt = () => { stop.current = true; queue.current = []; setMode('live'); };
  const run = async () => {
    stop.current = false; queue.current = []; setMode('run');
    try {
      await api('/demo/restart', 'POST'); const { steps } = await api('/demo');
      for (let i = 0; i < steps.length && !stop.current && alive.current; i++) { await api('/demo/next', 'POST'); await poll(); while ((playing.current || queue.current.length) && !stop.current && alive.current) await sleep(150); }
    } catch (e) { toast((e as Error).message, true); }
    if (alive.current) setMode('live');
  };

  const c = data?.counts; const sub: Record<string, string> = c ? { apollo: `${c.leads} leads this week`, ideas: 'when you add one', form: `${c.forms} this week`, inbox: `${c.received} this week`, app: `${c.events} events this week`, approvals: `${c.approvals} waiting for you`, tasks: `${c.tasks} to do`, gate: `${c.scheduled} waiting to send`, sent: `${c.sent} ${data.live ? 'sent' : 'simulated'} this week` } : {};
  const lit = (id: string) => now?.at === id || now?.edges.some((e) => e.split('>').includes(id));
  return <Page title="Live flow" sub="Every box is a working part of the system. The dot follows each action as it happens." action={<div className="flex flex-wrap gap-2">
    {mode !== 'live' ? <button className="btn-plain" onClick={halt}><Square size={13} />Stop</button> : <button className="btn-plain" disabled={!data} onClick={replay}><RotateCcw size={15} />Replay recent</button>}
    {me.data?.demo && can('configure') && <button className="btn-main" disabled={mode === 'run' || !data} onClick={run}><Play size={14} />{mode === 'run' ? 'Running Sarah through' : 'Run a customer through'}</button>}</div>}>
    <Load q={{ data, error: err, refetch: poll }}>{data && <>
      <div data-tour="flow" className="card overflow-hidden">
        <div className="flex items-center gap-3 px-5 py-3 border-b border-line min-h-[62px]"><span className={`inline-flex items-center gap-2 font-semibold text-[13px] whitespace-nowrap ${now ? '' : 'text-soft'}`}><i className="size-2.5 rounded-full" style={{ background: now ? agentTint(now.e.actor) : '#94a3b8' }} />{!now ? 'Waiting for the next action' : now.replay ? 'Replaying' : 'Happening now'}</span>
          {now && <p className="min-w-0 truncate"><b className="font-semibold">{now.e.actor}</b> {now.e.action} <span className="text-soft">for {now.e.company}{now.e.why && `. ${now.e.why}`}</span></p>}</div>
        <div className="overflow-x-auto"><svg viewBox="0 0 1160 622" className="w-full min-w-[920px] block p-3" role="img" aria-label="Flowchart: leads, replies and app events go to CONDUCTOR, which hands work to eleven agents. Their drafts go to Approvals, then a rules check, then the customer. Work that needs a person goes to Tasks.">
          <defs><marker id="arrow" viewBox="0 0 8 8" refX="7" refY="4" markerWidth="6" markerHeight="6" orient="auto"><path d="M0,0 L8,4 L0,8z" fill="#aab4c8" /></marker></defs>
          {Object.entries(EDGES).map(([id, d]) => { const on = now?.edges.includes(id); return <path key={id} ref={(el) => { paths.current[id] = el; }} d={d} fill="none" stroke={on ? agentTint(now!.e.actor) : '#cfd6e4'} strokeWidth={on ? 2.5 : 1.25} markerEnd={on ? undefined : 'url(#arrow)'} />; })}
          {NODES.map((n) => { const on = lit(n.id), ag = data.agents[n.id], off = ag && !ag.enabled, dark = n.id === 'CONDUCTOR', col = ag && !dark ? agentTint(n.id) : '#0b1120', human = ['approvals', 'tasks'].includes(n.id);
            return <Link key={n.id} to={n.to} aria-label={`${n.label}. ${sub[n.id] ?? n.sub ?? ''}`}><g opacity={off ? .45 : 1} style={{ transition: 'filter .2s', filter: on ? `drop-shadow(0 0 9px ${col}80)` : undefined }}>
              <rect x={n.x} y={n.y} width={n.w} height={n.h} rx={9} fill={dark ? '#0b1120' : on && ag ? col : human ? '#fff8e6' : '#fff'} stroke={on ? col : human ? '#e8c877' : '#cbd3e1'} strokeWidth={on ? 2.5 : 1.25} />
              {ag && !dark && !on && <rect x={n.x + 9} y={n.y + 11} width={4} height={n.h - 22} rx={2} fill={col} />}
              {ag && !dark ? <><text x={n.x + 21} y={n.y + 18} fontSize="12.5" fontWeight="600" fill={on ? '#fff' : '#17213f'}>{n.label}</text><text x={n.x + 21} y={n.y + 33} fontSize="11" fill={on ? '#fff' : '#55607d'}>{off ? 'paused' : n.sub}</text><text x={n.x + n.w - 11} y={n.y + 26} fontSize="13" fontWeight="600" textAnchor="end" fill={on ? '#fff' : '#17213f'}>{ag.n}</text></>
                : dark ? <><text x={n.x + n.w / 2} y={mid(n) - 34} fontSize="15" fontWeight="600" textAnchor="middle" fill="#fff">CONDUCTOR</text>{['Reads every event,', 'moves the stage', 'and picks the agent'].map((l, i) => <text key={l} x={n.x + n.w / 2} y={mid(n) - 8 + i * 17} fontSize="12" textAnchor="middle" fill="#d5dcec">{l}</text>)}</>
                : <><text x={n.x + n.w / 2} y={mid(n) - (n.id === 'gate' || human ? 14 : 2)} fontSize="13.5" fontWeight="600" textAnchor="middle" fill="#17213f">{n.id === 'app' && here.biz.name.length < 15 ? `${here.biz.name} app` : n.label}</text><text x={n.x + n.w / 2} y={mid(n) + (n.id === 'gate' || human ? 4 : 14)} fontSize="11.5" textAnchor="middle" fill="#55607d">{sub[n.id]}</text>{(n.id === 'gate' || human) && <text x={n.x + n.w / 2} y={mid(n) + 22} fontSize="11" textAnchor="middle" fill="#55607d">{n.id === 'gate' ? 'hours, limits, opt-outs' : n.id === 'approvals' ? 'or autopilot, once earned' : 'calls, bugs, hard cases'}</text>}</>}
            </g></Link>; })}
          <text x={635} y={600} fontSize="11.5" textAnchor="middle" fill="#55607d">When they reply, the unsent messages stop and it starts again</text>
          <circle ref={dot} r="7" fill={now ? agentTint(now.e.actor) : '#0b1120'} stroke="#fff" strokeWidth="2.5" style={{ opacity: 0, pointerEvents: 'none' }} />
        </svg></div>
        <ol className="flex overflow-x-auto border-t border-line p-3 gap-1.5" aria-label="Pipeline stages">{data.stages.map((s: any) => { const on = now?.stage === s.label; return <li key={s.key} className={`flex-1 min-w-[104px] rounded-lg px-2.5 py-2 text-center transition-colors ${on ? 'bg-navy text-white' : 'bg-page'}`}><b className="block text-[18px] leading-tight font-semibold">{s.n}</b><span className={`text-[12px] ${on ? '' : 'text-soft'}`}>{s.label}</span></li>; })}</ol>
      </div>
      <section className="card p-5 mt-5"><h2 className="font-semibold text-[16px] mb-2">Last few actions shown</h2><p className="text-soft text-[13px] mb-1">Numbers beside each agent are its actions this week.</p><ol className="divide-y divide-line">{log.map((e) => <li key={e.id} className="py-2 grid sm:grid-cols-[120px_1fr] gap-x-3"><span className="inline-flex items-center gap-1.5 font-semibold text-[12.5px]"><i className="size-2 rounded-full" style={{ background: agentTint(e.actor) }} />{e.actor}</span><span>{e.action} <Link to={`/contacts/${e.contact_id}`} className="text-soft hover:underline">for {e.company}</Link></span></li>)}</ol></section><History /></>}</Load></Page>;
}

const KINDS = [['', 'Any result'], ['sent', 'Sent or simulated'], ['drafted', 'Drafted'], ['approved', 'Approved'], ['held', 'Held back or blocked'], ['task', 'Needs a person'], ['moved', 'Moved stage']];
/** The same actions as a list that can be searched, for finding out what happened and why. */
function History() {
  const [f, setF] = useState({ stage: '', status: '', from: '', to: '' }), [rows, setRows] = useState<any[] | null>(null), [err, setErr] = useState<any>(null), [more, setMore] = useState(false);
  const load = useCallback(async (before?: number) => {
    const p = new URLSearchParams(Object.entries(f).filter(([, v]) => v)); if (f.to) p.set('to', new Date(+new Date(f.to) + 864e5).toISOString().slice(0, 10)); if (before) p.set('before', String(before));
    try { const r = await api<any[]>(`/timeline?${p}`); setRows((old) => (before ? [...(old ?? []), ...r] : r)); setMore(r.length === 100); setErr(null); } catch (e) { setErr(e); }
  }, [f]);
  useEffect(() => { void load(); }, [load]);
  const pick = (k: string, label: string, list: string[][]) => <label><span className="sr-only">{label}</span><select className="field h-9 py-0 w-auto" value={(f as any)[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })}>{list.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></label>;
  return <section className="card p-5 mt-5"><div className="flex flex-wrap items-center gap-2 mb-3"><h2 className="font-semibold text-[16px] mr-auto">History</h2>{pick('stage', 'Stage', [['', 'Every stage'], ...['Find', 'Convert', 'Onboard', 'Support', 'Grow'].map((x) => [x, x])])}{pick('status', 'Result', KINDS)}
      <label className="flex items-center gap-1.5 text-soft">From<input type="date" className="field h-9 w-auto" value={f.from} onChange={(e) => setF({ ...f, from: e.target.value })} /></label><label className="flex items-center gap-1.5 text-soft">to<input type="date" className="field h-9 w-auto" value={f.to} onChange={(e) => setF({ ...f, to: e.target.value })} /></label></div>
    <Load q={{ data: rows, error: err, refetch: () => void load() }}>{rows?.length === 0 ? <p className="text-soft py-4">Nothing matches.</p> : <><div className="overflow-x-auto"><table className="w-full min-w-[760px]"><thead><tr className="text-left text-soft text-[13px]"><th className="font-medium py-1.5 pr-4">When</th><th className="font-medium pr-4">Who</th><th className="font-medium pr-4">What happened</th><th className="font-medium pr-4">Contact</th><th className="font-medium">Trace</th></tr></thead>
      <tbody>{rows?.map((t) => <tr key={t.id} className="border-t border-line align-top"><td className="py-2 pr-4 whitespace-nowrap text-soft text-[13px]">{when(t.at)}</td><td className="py-2 pr-4 whitespace-nowrap font-semibold text-[12.5px]">{t.actor}</td><td className="py-2 pr-4">{t.action}{t.why && <span className="block text-soft text-[13px]">{t.why}</span>}</td><td className="py-2 pr-4">{t.contact_id && <Link className="hover:underline" to={`/contacts/${t.contact_id}`}>{t.company}</Link>}</td><td className="py-2 text-soft text-[12px] font-mono" title={t.trace ?? ''}>{t.trace?.slice(0, 8)}</td></tr>)}</tbody></table></div>
      {more && <button className="btn-plain mt-3" onClick={() => void load(rows!.at(-1).id)}>Show more</button>}</>}</Load></section>;
}
