import { useState, type FormEvent } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { Plus, Search, X } from 'lucide-react';
import { api, can, Health, Load, Page, Pill, useAct, useGet, when } from '../lib';

const TINT: Record<string, string> = { new_lead: 'find', in_sequence: 'find', replied: 'convert', call_booked: 'convert', free_account: 'onboard', activated: 'grow', paid: 'grow', at_risk: 'support', advocate: 'grow', nurture: 'soft' };
export default function Pipeline() {
  const [s, setS] = useState(''); const [add, setAdd] = useState(false); const [drag, setDrag] = useState<string | null>(null); const [over, setOver] = useState<string | null>(null);
  const q = useGet(`/contacts?q=${encodeURIComponent(s)}`); const act = useAct();
  const drop = (stage: string) => { const c = q.data?.contacts.find((x: any) => x.id === drag); setOver(null); setDrag(null); if (c && c.stage !== stage) act.mutate({ run: () => api(`/contacts/${c.id}`, 'PATCH', { stage }), done: `Moved ${c.company}` }); };
  return <Page title="Pipeline" sub={can('work') ? 'Agents move people forward. Drag a card to move someone yourself.' : 'Where everyone has got to.'} action={<div className="flex gap-2 w-full sm:w-auto"><label className="relative flex-1"><Search size={16} className="absolute left-3 top-2.5 text-soft" /><span className="sr-only">Search</span><input className="field pl-9 h-9 sm:w-60" placeholder="Name, company or town" value={s} onChange={(e) => setS(e.target.value)} /></label>{can('work') && <button className="btn-main" onClick={() => setAdd(true)}><Plus size={16} />Add a lead</button>}</div>}>
    {add && <AddLead close={() => setAdd(false)} />}
    <Load q={q}>{q.data && <div data-tour="pipeline" className="flex gap-3 overflow-x-auto pb-4 -mx-4 px-4 sm:-mx-8 sm:px-8">{q.data.stages.map((st: any) => { const list = q.data.contacts.filter((c: any) => c.stage === st.key);
      return <section key={st.key} onDragOver={(e) => { e.preventDefault(); setOver(st.key); }} onDrop={() => drop(st.key)} className={`w-[232px] shrink-0 rounded-xl p-2 transition-colors ${over === st.key && drag ? 'bg-blue-100' : 'bg-[#e9edf5]'}`}>
        <header className="px-2 pt-1 pb-2.5"><h2 className="font-semibold flex items-center gap-2"><i className="size-2.5 rounded-sm" style={{ background: `var(--color-${TINT[st.key]})` }} />{st.label}<span className="ml-auto text-soft tabular-nums">{list.length}</span></h2><p className="text-[12px] text-soft">{st.owner}</p></header>
        <div className="space-y-2 min-h-16">{list.map((c: any) => <Link key={c.id} to={`/contacts/${c.id}`} draggable={can('work')} onDragStart={() => setDrag(c.id)} onDragEnd={() => { setDrag(null); setOver(null); }} className="block bg-white rounded-lg border border-line p-3 hover:border-soft transition-colors">
          <b className="font-semibold leading-snug block">{c.company}</b><span className="text-soft text-[13px] block">{[c.first_name, c.last_name].filter(Boolean).join(' ')}{c.location && `, ${c.location}`}</span>
          <span className="flex flex-wrap gap-1 mt-2 empty:hidden">{c.waiting && <Pill tone="info">Draft waiting</Pill>}{c.opted_out && <Pill tone="bad">Opted out</Pill>}{c.health_band && <Health band={c.health_band} score={c.health_score} />}{!c.health_band && c.score !== null && <Pill>Score {c.score}</Pill>}{c.plan && c.plan !== 'free' && <Pill tone="good">{c.plan[0].toUpperCase() + c.plan.slice(1)}</Pill>}</span>
          <span className="block text-[12px] text-soft mt-2">Since {when(c.stage_changed_at)}</span></Link>)}</div></section>; })}</div>}</Load></Page>;
}
function AddLead({ close }: { close: () => void }) {
  const act = useAct(); const nav = useNavigate();
  const submit = (e: FormEvent<HTMLFormElement>) => { e.preventDefault(); const f = Object.fromEntries(new FormData(e.currentTarget)) as any; act.mutate({ run: async () => { const r = await api('/contacts', 'POST', { ...f, company_size: f.company_size ? Number(f.company_size) : null }); nav(`/contacts/${r.id}`); }, done: 'Added. SCRIBE is writing the first message.' }); };
  const F = ({ n, l, ...p }: any) => <div className={p.wide ? 'sm:col-span-2' : ''}><label className="label" htmlFor={n}>{l}</label><input id={n} name={n} className="field" {...{ ...p, wide: undefined }} /></div>;
  return <form onSubmit={submit} className="card p-5 mb-5 rise"><div className="flex justify-between mb-4"><h2 className="font-semibold text-[16px]">Add a lead</h2><button type="button" aria-label="Close" className="cursor-pointer" onClick={close}><X size={18} /></button></div>
    <div className="grid sm:grid-cols-2 gap-4"><F n="first_name" l="First name" required /><F n="last_name" l="Last name" /><F n="company" l="Company" required /><F n="email" l="Work email" type="email" required /><F n="job_title" l="Job title" /><F n="company_size" l="Number of staff" type="number" min={1} /><F n="hook" l="Something true and recent about them" placeholder="Saw you have opened a second office in Bolton" wide /></div>
    <button className="btn-main mt-4" disabled={act.isPending}>Add and write a message</button></form>;
}
