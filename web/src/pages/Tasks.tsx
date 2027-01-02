import { useState } from 'react';
import { Link } from 'react-router-dom';
import { Bug, Check, ClipboardList, Link2, MessageSquareText, Phone } from 'lucide-react';
import { AgentTag, api, can, Empty, here, Load, Page, Pill, useAct, useGet, useToast, when } from '../lib';

const ICON: Record<string, typeof Bug> = { bug: Bug, call: Phone, linkedin: Link2, reply: MessageSquareText };
export default function Tasks() {
  const [status, set] = useState('open'); const q = useGet<any[]>(`/tasks?status=${status}`); const act = useAct(); const toast = useToast();
  const give = (id: string, assignee: string | null) => act.mutate({ run: () => api(`/tasks/${id}`, 'PATCH', { assignee }), done: assignee ? 'This one is yours' : 'Back in the queue' });
  return <Page title="Tasks" sub="The moments that need judgement, trust or a phone call." action={<div className="flex gap-1.5">{['open', 'done'].map((s) => <button key={s} aria-pressed={status === s} onClick={() => set(s)} className={`btn h-8 ${status === s ? 'bg-navy text-white' : 'bg-white border border-line'}`}>{s === 'open' ? 'To do' : 'Done'}</button>)}</div>}>
    <Load q={q}>{q.data?.length === 0 ? <Empty title={status === 'open' ? 'Nothing needs you' : 'Nothing finished yet'}>Agents add a task when something needs a person.</Empty> : <ul className="space-y-2.5">{q.data?.map((t, i) => { const Icon = ICON[t.type] ?? ClipboardList;
      return <li key={t.id} data-tour={i ? undefined : 'task'} className="card p-4 flex gap-4 items-start"><span className={`size-9 rounded-lg grid place-items-center shrink-0 ${t.urgent ? 'bg-red-50 text-red-700' : 'bg-page text-soft'}`}><Icon size={18} /></span>
        <div className="flex-1 min-w-0"><div className="flex flex-wrap gap-2 items-center"><h2 className="font-semibold">{t.title}</h2>{t.urgent && t.status === 'open' && <Pill tone="bad">Urgent</Pill>}</div>{t.body && <p className="whitespace-pre-wrap text-soft mt-1 max-w-[75ch] break-words">{t.body}</p>}
          <p className="flex flex-wrap gap-x-4 gap-y-1 items-center mt-2 text-[13px] text-soft"><AgentTag name={t.agent} /><span>{when(t.done_at ?? t.created_at)}</span>{t.contact_id && <Link className="text-find hover:underline" to={`/contacts/${t.contact_id}`}>Open {t.company}</Link>}{t.type === 'call' && t.phone && <a className="text-find hover:underline" href={`tel:${t.phone}`}>{t.phone}</a>}
            {(t.type === 'linkedin' || t.type === 'bug') && <button className="text-find hover:underline cursor-pointer" onClick={() => navigator.clipboard.writeText(t.type === 'bug' ? `${t.title}\n\n${t.body}` : t.body).then(() => toast('Copied'), () => toast('Your browser blocked copying', true))}>Copy text</button>}
            {t.status === 'open' && <span>{t.assignee ? <>With {t.assignee}{can('approve') && <> <button className="text-find hover:underline cursor-pointer" onClick={() => give(t.id, null)}>Let go</button></>}</> : can('approve') ? <button className="text-find hover:underline cursor-pointer" onClick={() => give(t.id, here.user.name)}>Take this</button> : 'Nobody has this yet'}</span>}</p></div>
        {t.status === 'open' && can('approve') && <button className="btn-plain" onClick={() => act.mutate({ run: () => api(`/tasks/${t.id}/done`, 'POST'), done: 'Done' })}><Check size={15} /><span className="hidden sm:inline">Mark done</span></button>}</li>; })}</ul>}</Load></Page>;
}
