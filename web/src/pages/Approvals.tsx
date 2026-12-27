import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { Pencil, TriangleAlert } from 'lucide-react';
import { AgentTag, api, CHANNEL, Empty, Load, Page, pretty, useAct, useGet, when } from '../lib';

export default function Approvals() {
  const q = useGet<any[]>('/approvals', 5000); const [sel, setSel] = useState<string | null>(null); const [f, setF] = useState('All');
  const all = q.data ?? []; const agents = ['All', ...new Set(all.map((a) => a.agent))]; const list = f === 'All' || !agents.includes(f) ? all : all.filter((a) => a.agent === f);
  const cur = list.find((a) => a.id === sel) ?? list[0];
  return <Page title="Approvals" sub="Agents draft, you decide. People waiting for a reply come first.">
    <Load q={q}>{all.length === 0 ? <Empty title="Nothing to approve">New drafts appear here as the agents write them.</Empty> : <>
      <div className="flex gap-1.5 overflow-x-auto mb-4 pb-1">{agents.map((a) => <button key={a} onClick={() => setF(a)} aria-pressed={f === a} className={`btn h-8 ${f === a ? 'bg-navy text-white' : 'bg-white border border-line hover:border-soft'}`}>{a} <span className="tabular-nums">{a === 'All' ? all.length : all.filter((x) => x.agent === a).length}</span></button>)}</div>
      <div className="grid lg:grid-cols-[340px_1fr] gap-5 items-start">
        <ul className="card divide-y divide-line overflow-hidden max-h-56 lg:max-h-[calc(100vh-240px)] overflow-y-auto">{list.map((a) => <li key={a.id}><button onClick={() => setSel(a.id)} aria-current={cur?.id === a.id} className={`w-full text-left px-4 py-3 cursor-pointer transition-colors ${cur?.id === a.id ? 'bg-blue-50' : 'hover:bg-page'}`}><span className="flex items-center"><AgentTag name={a.agent} />{a.review_reason && <TriangleAlert size={14} className="ml-2 text-amber-700" aria-label="Needs care" />}<span className="ml-auto text-[12px] text-soft">{when(a.created_at)}</span></span><b className="block font-semibold mt-0.5">{a.contact.company}</b><span className="text-soft text-[13px] line-clamp-1">{a.messages[0].subject ?? a.messages[0].body}</span></button></li>)}</ul>
        {cur && <Draft key={cur.id} a={cur} />}</div></>}</Load></Page>;
}
function Draft({ a }: { a: any }) {
  const act = useAct(); const [msgs, setMsgs] = useState<any[]>(a.messages); const [edit, setEdit] = useState<string | null>(null); const [no, setNo] = useState(false); const [why, setWhy] = useState('');
  useEffect(() => { setMsgs(a.messages); setEdit(null); }, [a.id]);
  const upd = (id: string, p: object) => setMsgs((l) => l.map((m) => (m.id === id ? { ...m, ...p } : m)));
  const c = a.contact; const needsCheck = a.messages[0].kind === 'cold' && c.corporate_status !== 'verified';
  const approve = () => act.mutate({ run: () => api('/approvals/approve', 'POST', { messages: msgs.map(({ id, subject, body }) => ({ id, subject, body })) }), done: (r) => r.status === 'scheduled' ? `Approved. Goes out ${when(r.scheduled_at)}${r.status_reason ? `: ${r.status_reason}` : ', outside quiet hours.'}` : r.status === 'simulated' ? 'Approved. Dry run, so nothing left the system.' : r.status === 'sent' ? 'Approved and sent.' : 'Approved.' });
  return <article data-tour="draft" className="card min-w-0">
    <header className="p-5 border-b border-line"><div className="flex flex-wrap gap-x-3 gap-y-1 items-baseline"><h2 className="text-[18px] font-semibold"><Link to={`/contacts/${c.id}`} className="hover:underline">{[c.first_name, c.last_name].filter(Boolean).join(' ')}{c.first_name && ', '}{c.company}</Link></h2><span className="text-soft">{c.job_title}</span></div>
      <p className="mt-1 text-soft">{a.why}</p>
      {a.their_message && <blockquote className="mt-3 bg-page rounded-lg px-4 py-3"><span className="block text-[12.5px] text-soft">They wrote</span>{a.their_message}</blockquote>}
      {a.review_reason && <p className="mt-3 bg-amber-50 text-amber-950 rounded-lg px-4 py-2.5 flex gap-2"><TriangleAlert size={17} className="shrink-0 mt-0.5 text-amber-700" />{a.review_reason}</p>}
      {needsCheck && <div className="mt-3 bg-amber-50 text-amber-950 rounded-lg px-4 py-3"><p>Cold outreach is only allowed to limited companies and LLPs. Check {c.company} on Companies House first.</p><button className="btn-plain mt-2" onClick={() => act.mutate({ run: () => api(`/contacts/${c.id}`, 'PATCH', { corporate_status: 'verified' }), done: 'Confirmed. You can approve this now.' })}>It is a limited company or LLP</button></div>}</header>
    <div className="p-5 space-y-5">{msgs.map((m) => <section key={m.id}><div className="flex items-center gap-2 text-[13px] text-soft mb-1.5"><b className="font-semibold text-ink">{CHANNEL[m.channel]}</b>{msgs.length > 1 && <span>{m.channel === 'linkedin' ? 'a person sends this' : m.offset_days ? `${m.offset_days} days later, if no reply` : 'first message'}</span>}<button className="btn-quiet h-7 ml-auto" onClick={() => setEdit(edit === m.id ? null : m.id)}><Pencil size={13} />{edit === m.id ? 'Done' : 'Edit'}</button></div>
      {edit === m.id ? <div className="space-y-2">{m.subject !== null && <input aria-label="Subject" className="field font-semibold" value={m.subject} onChange={(e) => upd(m.id, { subject: e.target.value })} />}<textarea aria-label="Message" className="field min-h-56" value={m.body} onChange={(e) => upd(m.id, { body: e.target.value })} /></div>
        : <div className="border border-line rounded-lg px-4 py-3">{m.subject && <p className="font-semibold mb-1">{m.subject}</p>}<p className="whitespace-pre-wrap max-w-[70ch]">{pretty(m.body)}</p></div>}</section>)}</div>
    <footer className="p-4 border-t border-line flex flex-wrap items-center gap-2 sticky bottom-0 bg-white rounded-b-xl">
      {no ? <form className="flex flex-1 gap-2" onSubmit={(e) => { e.preventDefault(); act.mutate({ run: () => api('/approvals/reject', 'POST', { ids: msgs.map((m) => m.id), reason: why }), done: 'Rejected' }); }}><input autoFocus aria-label="Reason" className="field" placeholder="What was wrong with it? (optional)" value={why} onChange={(e) => setWhy(e.target.value)} /><button className="btn-main">Reject</button><button type="button" className="btn-quiet" onClick={() => setNo(false)}>Back</button></form>
        : <><button className="btn-main" disabled={act.isPending || needsCheck} onClick={approve}>{msgs.length > 1 ? `Approve all ${msgs.length}` : 'Approve'}</button><button className="btn-plain" onClick={() => setNo(true)}>Reject</button><span className="ml-auto text-[12.5px] text-soft">Written by {a.written_by}</span></>}</footer></article>;
}
