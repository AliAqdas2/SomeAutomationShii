import { Play } from 'lucide-react';
import { api, Load, Page, Pill, STAGE_TINT, Switch, useAct, useGet, when } from '../lib';

export default function Agents() {
  const q = useGet<any[]>('/agents'); const act = useAct();
  const set = (n: string, b: object, done: string) => act.mutate({ run: () => api(`/agents/${n}`, 'PATCH', b), done });
  const boss = q.data?.find((a) => a.name === 'CONDUCTOR');
  return <Page title="Agents" sub="Eleven agents with one job each, and one set of rules over all of them. An agent earns autopilot by having enough of its work approved.">
    <Load q={q}>{boss && <><section className="bg-navy text-white rounded-xl p-5 mb-6 flex flex-wrap gap-x-10 gap-y-2 items-center"><div className="flex-1 min-w-64"><h2 className="font-semibold text-[17px]">CONDUCTOR</h2><p className="text-white/80">{boss.job} It is plain code, so the rules hold every time.</p></div><p><b className="text-[24px] font-semibold">{boss.actions}</b> <span className="text-white/80">actions this week</span></p></section>
      {['Find', 'Convert', 'Onboard', 'Support', 'Grow'].map((s) => <section key={s} className="mb-7"><h2 className="font-semibold text-[16px] mb-2.5 flex items-center gap-2"><i className="h-4 w-1.5 rounded-sm" style={{ background: STAGE_TINT[s] }} />{s}</h2>
        <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-3">{q.data!.filter((a) => a.stage === s).map((a) => <article key={a.name} data-tour={a.name === 'SCRIBE' ? 'agent' : undefined} className={`card p-5 flex flex-col ${a.enabled ? '' : 'bg-page'}`}>
          <header className="flex items-start gap-3"><div className="flex-1"><h3 className="font-semibold text-[16px] leading-tight">{a.name}</h3><p className="text-soft text-[13px]">{a.title}</p></div>{!a.enabled && <Pill>Paused</Pill>}<Switch label={`${a.name} on or off`} on={a.enabled} onChange={(v) => set(a.name, { enabled: v }, v ? `${a.name} is on` : `${a.name} is paused`)} /></header>
          <p className="mt-3">{a.job}</p>
          <dl className="mt-3 text-[13px] space-y-1"><div className="flex justify-between gap-4"><dt className="text-soft">Starts when</dt><dd className="text-right">{a.wakes}</dd></div><div className="flex justify-between"><dt className="text-soft">Actions this week</dt><dd className="font-semibold">{a.actions}</dd></div></dl>
          <div className="mt-auto pt-4">{a.can_autopilot ? <div className="border-t border-line pt-3"><div className="flex items-center justify-between"><span className="font-medium">Autopilot</span><Switch label={`${a.name} autopilot`} on={a.autopilot} disabled={!a.autopilot && a.approved < a.needed} onChange={(v) => set(a.name, { autopilot: v }, v ? `${a.name} now sends on its own, within the rules` : `${a.name} needs approval again`)} /></div>
            {a.approved < a.needed ? <><span className="block h-1.5 rounded-full bg-slate-200 mt-2"><i className="block h-full rounded-full bg-onboard" style={{ width: `${(100 * a.approved) / a.needed}%` }} /></span><p className="text-[12.5px] text-soft mt-1">{a.approved} of {a.needed} approvals needed</p></> : <p className="text-[12.5px] text-soft mt-1">{a.approved} approved. {a.autopilot ? 'Risky wording still comes to you.' : 'Ready when you are.'}</p>}</div>
            : <p className="border-t border-line pt-3 text-[13px] text-soft">{a.name === 'HUNTER' ? 'Only adds leads. It never contacts anyone.' : 'A person always checks this work.'}</p>}
            {a.can_run && <div className="flex items-center gap-3 mt-3"><button className="btn-plain h-8" disabled={!a.enabled || act.isPending} onClick={() => act.mutate({ run: () => api(`/agents/${a.name}/run`, 'POST'), done: (r) => `${a.name}: ${r.result}` })}><Play size={13} />Run now</button>{a.last_run_at && <span className="text-[12.5px] text-soft">{when(a.last_run_at)}: {a.last_result}</span>}</div>}</div>
        </article>)}</div></section>)}</>}</Load></Page>;
}
