import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { Check, ChevronRight, RotateCcw } from 'lucide-react';
import { AgentTag, agentTint, api, isAgent, Load, Page, pretty, useAct, useGet } from '../lib';

export default function Walkthrough() {
  const q = useGet('/demo', 60000); const d = q.data; const act = useAct();
  const contact = useGet(d?.contactId ? `/contacts/${d.contactId}` : '/me', 60000); const c = d?.contactId ? contact.data : null;
  const next = () => act.mutate({ run: () => api('/demo/next', 'POST') });
  useEffect(() => { const k = (e: KeyboardEvent) => { if (e.key === 'ArrowRight' && !act.isPending && d && d.step < d.steps.length) next(); }; addEventListener('keydown', k); return () => removeEventListener('keydown', k); });
  const cur = d && d.step > 0 ? d.steps[d.step - 1] : null; const finished = d && d.step >= d.steps.length;
  const cutoff = c?.timeline?.length ? c.timeline.filter((t: any) => t.actor === cur?.agent)[0]?.at : null;
  const msg = c?.messages?.filter((m: any) => m.agent === cur?.agent && ['simulated', 'sent'].includes(m.status)).sort((a: any, b: any) => +new Date(b.sent_at) - +new Date(a.sent_at))[0];
  const theirs = msg && ['CONCIERGE', 'SENTRY'].includes(cur?.agent) ? c.messages.filter((m: any) => m.direction === 'in' && m.sent_at === null && new Date(m.created_at) <= new Date(msg.sent_at)).sort((a: any, b: any) => +new Date(b.created_at) - +new Date(a.created_at))[0] : null;
  const recent = cutoff ? c.timeline.filter((t: any) => Math.abs(+new Date(t.at) - +new Date(cutoff)) < 3 * 864e5).slice(0, 7) : [];
  return <Page title="One customer, start to finish" sub="Sarah is an example operations manager at a 60-person cleaning firm. Each step runs the real agents and rules, with the calendar wound back seven weeks."
    action={<div className="flex gap-2"><button className="btn-plain" disabled={act.isPending || !d?.step} onClick={() => act.mutate({ run: () => api('/demo/restart', 'POST') })}><RotateCcw size={15} />Start again</button><button className="btn-main" disabled={act.isPending || finished} onClick={next}>{finished ? 'Finished' : act.isPending ? 'Running' : d?.step ? 'Next step' : 'Start'}{!finished && <ChevronRight size={16} />}</button></div>}>
    <Load q={q}>{d && <div className="grid lg:grid-cols-[380px_1fr] gap-6 items-start">
      <ol className="card p-2">{d.steps.map((s: any, i: number) => { const done = i < d.step, now = i === d.step - 1; return <li key={i} className={`flex gap-3 rounded-lg px-3 py-2 ${now ? 'bg-page' : ''} ${done ? '' : 'text-soft'}`}><span className="mt-0.5 size-6 rounded-full grid place-items-center text-[11px] font-semibold shrink-0" style={done ? { background: agentTint(s.agent), color: 'white' } : { border: '1px solid var(--color-line)' }}>{done ? <Check size={13} strokeWidth={3} /> : i + 1}</span><span><b className="font-semibold">{s.agent}</b> <span className="text-soft text-[12.5px]">day {s.day}</span><span className="block text-[13px] leading-snug">{s.title}</span></span></li>; })}</ol>
      <div key={d.step} className="space-y-4 min-w-0 rise">
        {!cur && <div className="card p-8"><h2 className="text-[20px] font-semibold">Follow Sarah from stranger to advocate</h2><p className="text-soft mt-2 max-w-[60ch]">Press Start, then use Next step or the right arrow key. You will see what each agent wrote, why it acted, and where the rules held something back.</p></div>}
        {cur && c && <>
          <section className="rounded-xl text-white p-6" style={{ background: agentTint(cur.agent) }}><p className="font-medium">Day {cur.day}, {cur.agent}</p><h2 className="text-[22px] font-semibold leading-snug mt-1 max-w-[34ch]">{cur.title}</h2><p className="mt-3 text-[13px]">Sarah is now in <b className="font-semibold">{c.stages.find((s: any) => s.key === c.contact.stage)?.label}</b></p></section>
          {cur.agent === 'HUNTER' && <section className="card p-5 grid sm:grid-cols-[auto_1fr] gap-6 items-center"><p className="text-[44px] font-semibold leading-none">{c.contact.score}<span className="text-[16px] text-soft"> / 100</span></p><p>{c.contact.hook}. Fit {c.contact.score_parts.fit} of 40, signs they need it {c.contact.score_parts.pain} of 40, easy to reach {c.contact.score_parts.reach} of 20.</p></section>}
          {cur.agent === 'ATLAS' && <section className="card p-5 flex flex-wrap items-center gap-4"><p className="flex-1">58 crew records are ready as a draft. Two rows need a look: one short phone number and one duplicate.</p><Link to="/lists" className="btn-plain">Open the list</Link></section>}
          {cur.agent === 'PILOT' && c.contact.activated_at && d.step === 8 && <section className="card p-5"><p className="font-semibold text-[16px]">Activated</p><p className="text-soft">The account offered a real job and a worker replied. Any reminder still waiting was cancelled.</p></section>}
          {theirs && <section className="bg-white border border-line rounded-xl p-5 mr-8 sm:mr-24"><p className="text-[12.5px] text-soft">Sarah wrote</p><p>{theirs.body}</p></section>}
          {msg && !(cur.agent === 'PILOT' && d.step === 8) && <section className="card p-5"><p className="text-[12.5px] text-soft mb-1">{cur.agent} wrote</p>{msg.subject && <p className="font-semibold text-[16px]">{msg.subject}</p>}<p className="whitespace-pre-wrap max-w-[65ch] mt-1">{pretty(msg.body)}</p></section>}
          <section className="card p-5"><h3 className="font-semibold mb-2">What happened</h3><ol className="divide-y divide-line">{recent.map((t: any) => <li key={t.id} className="py-2 grid grid-cols-[112px_1fr] gap-3">{isAgent(t.actor) ? <AgentTag name={t.actor} /> : <span className="font-medium text-[12.5px]">{t.actor}</span>}<span>{t.action}{t.why && <span className="block text-soft text-[13px]">{t.why}</span>}</span></li>)}</ol><Link to={`/contacts/${d.contactId}`} className="inline-block mt-3 text-find hover:underline">See her full timeline</Link></section></>}
      </div></div>}</Load></Page>;
}
