import { Link } from 'react-router-dom';
import { ArrowRight, Check, CircleCheck, CircleDashed, CircleMinus } from 'lucide-react';
import { AgentTag, Health, isAgent, Load, Page, STAGE_TINT, can, useGet, when } from '../lib';

const BANDS = [
  { name: 'Find', sub: 'Lead generation', stages: ['new_lead', 'in_sequence'] },
  { name: 'Convert', sub: 'Interest to sign-up', stages: ['replied', 'call_booked'] },
  { name: 'Onboard', sub: 'Get to first value', stages: ['free_account'] },
  { name: 'Support', sub: 'Answer and fix fast', stages: [] },
  { name: 'Grow', sub: 'Retain, upgrade, refer', stages: ['activated', 'paid', 'at_risk', 'advocate'] },
];
export default function Overview() {
  const q = useGet('/overview'); const d = q.data;
  return <Page title="Overview" sub="Where every contact is, what the agents have done, and what needs a person.">
    <Load q={q}>{d && <>
      <Progress />
      <div data-tour="todo" className="grid sm:grid-cols-2 gap-3 mb-6">
        {[['/approvals', d.counts.approvals, 'waiting for approval', 'Read, edit and approve what the agents wrote'], ['/tasks', d.counts.tasks, 'tasks for a person', d.counts.urgent ? `${d.counts.urgent} urgent` : 'Nothing urgent']].map(([to, n, l, s]) =>
          <Link key={to} to={to} className="group rounded-xl bg-navy text-white px-5 py-4 flex items-center gap-4 hover:bg-navy-2 transition-colors"><span className="text-[34px] leading-none font-semibold">{n}</span><span className="flex-1"><b className="block font-semibold">{l}</b><span className="text-white/75 text-[13px]">{s}</span></span><ArrowRight size={18} className="group-hover:translate-x-0.5 transition-transform" /></Link>)}
      </div>

      <section data-tour="stages" className="grid md:grid-cols-5 gap-1.5 mb-6" aria-label="The five stages">
        {BANDS.map((b, i) => <div key={b.name} className="flex flex-col">
          <div className="text-white pl-5 pr-4 py-3 rounded-lg md:rounded-none" style={{ background: STAGE_TINT[b.name], clipPath: window.innerWidth >= 768 ? `polygon(0 0, calc(100% - 14px) 0, 100% 50%, calc(100% - 14px) 100%, 0 100%${i ? ', 14px 50%' : ''})` : undefined, paddingLeft: i ? 28 : 18 }}>
            <h2 className="font-semibold text-[17px] leading-tight">{b.name}</h2><p className="text-[12px]">{b.sub}</p></div>
          <div className="card mt-1.5 p-4 flex-1 flex flex-col gap-4">
            {b.stages.length > 0 && <dl className="space-y-1">{b.stages.map((k) => { const s = d.stages.find((x: any) => x.key === k); return <div key={k} className="flex justify-between"><dt className="text-soft">{s.label}</dt><dd className="font-semibold tabular-nums">{s.n}</dd></div>; })}</dl>}
            <ul className={`space-y-3 ${b.stages.length ? 'border-t border-line pt-3' : ''}`}>{d.metrics.filter((m: any) => m.stage === b.name).map((m: any) => <li key={m.label}>
              <p className="text-[12.5px] text-soft leading-snug">{m.label}</p>
              <p className="text-[21px] font-semibold leading-tight">{m.value === null ? <span className="text-[14px] font-medium text-soft">No data yet</span> : <>{m.value}<span className="text-[14px] font-medium">{m.unit}</span></>}</p>
              <p className="text-[12px] text-soft flex items-start gap-1 [&>svg]:mt-[3px] [&>svg]:shrink-0">{m.ok === null ? <CircleDashed size={13} /> : m.ok ? <CircleCheck size={13} className="text-emerald-700" /> : <CircleMinus size={13} className="text-amber-700" />}<span>{m.ok === null ? 'Target' : m.ok ? 'On target' : 'Below target'}: {m.target}{m.basis && m.value !== null && <span className="block">{m.basis}</span>}</span></p></li>)}</ul></div>
        </div>)}
      </section>

      <div className="grid lg:grid-cols-[1fr_1.25fr] gap-6 items-start">
        <section className="card p-5"><h2 className="font-semibold text-[16px]">Customer health</h2><p className="text-soft text-[13px] mb-4">Scored daily from how much each customer uses the product.</p>
          {d.health.length ? <table className="w-full"><thead className="sr-only"><tr><th>Customer</th><th>Score</th><th>Status</th></tr></thead><tbody>{d.health.map((h: any) => <tr key={h.id} className="border-t border-line first:border-0">
            <td className="py-2 pr-3"><Link to={`/contacts/${h.id}`} className="font-medium hover:underline">{h.company}</Link></td>
            <td className="py-2 w-28 hidden sm:table-cell"><span className="block h-1.5 rounded-full bg-slate-200"><i className="block h-full rounded-full" style={{ width: `${h.health_score}%`, background: h.health_band === 'green' ? '#059669' : h.health_band === 'amber' ? '#d97706' : '#dc2626' }} /></span></td>
            <td className="py-2 pl-3 text-right"><Health band={h.health_band} score={h.health_score} /></td></tr>)}</tbody></table> : <p className="text-soft">Scores appear a week after an account is activated.</p>}</section>
        <section className="card p-5"><h2 className="font-semibold text-[16px] mb-3">Latest activity</h2>
          {d.feed.length ? <ol className="divide-y divide-line">{d.feed.map((t: any) => <li key={t.id} className="py-2.5 grid grid-cols-[104px_1fr] gap-3"><span>{isAgent(t.actor) ? <AgentTag name={t.actor} /> : <span className="font-medium text-[12.5px]">{t.actor}</span>}</span><span className="min-w-0">{t.action} <Link to={`/contacts/${t.contact_id}`} className="text-soft hover:underline">for {t.company}</Link><span className="block text-[12px] text-soft">{when(t.at)}</span></span></li>)}</ol> : <p className="text-soft">Nothing has happened yet.</p>}</section>
      </div></>}</Load></Page>;
}

/** What is left before this business can send for real, taken from the same checks the server enforces. */
function Progress() {
  const d = useGet('/setup', 60000).data; if (!d || d.ready) return null;
  const done = d.items.filter((i: any) => i.done).length, next = d.items.find((i: any) => !i.done);
  return <section data-tour="next" className="card p-5 mb-6 flex flex-wrap items-center gap-x-6 gap-y-3"><div className="flex-1 min-w-60"><p className="text-soft text-[13px]">Setup: {done} of {d.items.length} done before live sending can start</p><h2 className="font-semibold text-[16px]">Next: {next.label}</h2>
    <ol className="flex gap-1 mt-2 max-w-md" aria-hidden>{d.items.map((i: any) => <li key={i.key} title={i.label} className={`h-2 flex-1 rounded-full ${i.done ? 'bg-onboard' : 'bg-slate-200'}`} />)}</ol></div>
    {can('configure') ? <Link to="/setup" className="btn-main">Continue setup<ArrowRight size={15} /></Link> : <span className="text-soft flex items-center gap-1.5"><Check size={15} />An administrator does this</span>}</section>;
}
