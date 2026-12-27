import { z } from 'zod';
import { ago, HOUR, now } from '../clock.ts';
import { one, q } from '../db.ts';
import { think } from '../llm.ts';
import { FACTS } from '../prompts.ts';
import { cancelPending, createContact, createTask, logToTimeline, moveStage, readContact, sendDraft, type Contact } from '../tools.ts';

export const CHECKLIST = [
  { key: 'company', label: 'Company details added', next: 'Add your business name and your sites', why: 'so jobs show up in the right place' },
  { key: 'crew', label: '3 or more workers added', next: 'Add at least three people from your crew', why: 'so there is someone to offer a shift to' },
  { key: 'job', label: 'First job created', next: 'Create your first job with a customer, site, date and time', why: 'so you have something real to offer' },
  { key: 'offer', label: 'First job offered to crew', next: 'Offer that job to your crew', why: 'so you can see who says yes without ringing round' },
  { key: 'reply', label: 'First worker reply received', next: 'Ask one of your crew to open the app and answer the offer', why: 'so you can see an accepted shift for yourself' },
];

export async function checklist(accountId: string | null) {
  const r = accountId ? await one(
    `SELECT bool_or(type='company.updated') company,
      coalesce(max((payload->>'worker_count')::int) FILTER (WHERE type='worker.added'),0) >= 3 OR count(*) FILTER (WHERE type='worker.added') >= 3 crew,
      bool_or(type='job.created') job, bool_or(type='job.offered') offer, bool_or(type='job.offer_replied') reply, max(occurred_at) last_event
     FROM events WHERE account_id=$1`, [accountId]) : {};
  return { steps: CHECKLIST.map((s) => ({ key: s.key, label: s.label, done: Boolean(r?.[s.key]) })), lastEvent: r?.last_event as Date | undefined };
}

const Msg = z.object({ subject: z.string(), body: z.string() });
export async function runPilotFor(c: Contact) {
  if (c.activated_at || !c.account_id || c.opted_out) return;
  const { steps } = await checklist(c.account_id);
  const offered = steps[3].done, replied = steps[4].done;
  if (offered && replied) {
    await cancelPending(c, 'Already activated', 'PILOT');
    await q(`UPDATE contacts SET activated_at=$2 WHERE id=$1`, [c.id, now()]);
    await moveStage(c.id, 'activated', 'PILOT', 'Offered a real job and a worker replied');
    return;
  }
  const i = steps.findIndex((s) => !s.done);
  const step = CHECKLIST[i];
  const tag = `Next step: ${step.label}`;
  if (await one(`SELECT 1 FROM timeline WHERE contact_id=$1 AND actor='PILOT' AND why=$2`, [c.id, tag])) return; // one message per step
  await cancelPending(c, 'They have moved on to the next step', 'PILOT');
  const done = steps.filter((s) => s.done).map((s) => s.label);
  const { data, writtenBy, degraded } = await think({
    agent: 'PILOT', tier: 'fast', schema: Msg,
    prompt: `${FACTS}\n\nCustomer: ${c.first_name || 'there'}, ${c.company}.\nDone so far: ${done.join(', ') || 'signed up only'}.\nThe one next step: ${step.next}, ${step.why}.`,
    fallback: () => ({ subject: done.length ? 'Nice work. Here is the next step' : 'Welcome to HeyTeam', body: `Hi ${c.first_name || 'there'},\n\n${done.length ? `That is "${done.at(-1)!.toLowerCase()}" ticked off.` : 'Your account is ready.'} The next step: ${step.next.charAt(0).toLowerCase() + step.next.slice(1)}, ${step.why}.\n\nIf you would like a hand, reply to this email and we will help.\n\nThe HeyTeam team` }),
  });
  await sendDraft(c, 'PILOT', [{ channel: 'email', kind: 'onboarding', subject: data.subject, body: data.body }], { writtenBy, degraded, why: tag });
}

/** Any new account with no progress for 48 hours gets a phone call from a person. */
export async function runPilotStuck() {
  const rows = await q<Contact>(
    `SELECT c.* FROM contacts c WHERE stage='free_account' AND activated_at IS NULL AND account_id IS NOT NULL AND NOT 'walkthrough' = ANY(tags)
       AND coalesce((SELECT max(occurred_at) FROM events e WHERE e.account_id=c.account_id AND e.type <> 'user.login'), c.stage_changed_at) < $1`, [ago(48 * HOUR)]);
  let n = 0;
  for (const c of rows) {
    const { steps } = await checklist(c.account_id);
    const stuck = steps.find((s) => !s.done);
    if (stuck && (await createTask({ contact: c, agent: 'PILOT', type: 'call', urgent: true, title: `Call ${c.company}: stuck for 48 hours`, body: `Stuck before "${stuck.label}". Offer to help them set it up.`, dedupe: `pilot-stuck-${c.id}-${stuck.key}` }))) n++;
  }
  return `${n} stuck account${n === 1 ? '' : 's'} flagged for a call.`;
}

/** Product events arrive here after being stored. IDs and counts only. */
export async function handleAppEvent(id: string) {
  const e = await one(`SELECT * FROM events WHERE id=$1`, [id]);
  if (!e || e.processed_at) return;
  let c = await one<Contact>(`SELECT * FROM contacts WHERE account_id=$1`, [e.account_id]);
  if (!c && e.type === 'account.created') {
    const ref = e.payload.ref as string | undefined;
    const lead = ref ? await one<Contact>(`SELECT * FROM contacts WHERE id::text=$1 AND account_id IS NULL`, [ref]) : undefined;
    if (lead) {
      await q(`UPDATE contacts SET account_id=$2, plan='free' WHERE id=$1`, [lead.id, e.account_id]);
      await cancelPending(lead, 'They signed up');
      await q(`UPDATE tasks SET status='done', done_at=$2 WHERE dedupe_key=$1 AND status='open'`, [`bridge-call-${lead.id}`, now()]);
      await logToTimeline(lead, 'BRIDGE', 'Matched the sign-up to this lead', `Account ${e.account_id}`);
      await moveStage(lead.id, 'free_account', 'CONDUCTOR', 'Created an account');
      c = await readContact(lead.id);
    } else {
      c = await createContact({ source: 'app', company: `Account ${e.account_id}`, account_id: e.account_id, plan: 'free' }, 'CONDUCTOR', 'Signed up directly, with no earlier lead');
      await moveStage(c.id, 'free_account', 'CONDUCTOR', 'Created an account');
      await createTask({ contact: c, agent: 'BRIDGE', type: 'general', title: `Add contact details for account ${e.account_id}`, body: 'This account signed up without a tracked link, so we only have its ID. Look it up in the HeyTeam admin and add the name and email.', dedupe: `match-${e.account_id}` });
      c = await readContact(c.id);
    }
  }
  if (!c) {
    // The account.created event may still be on its way. Retry, then keep the event for later scoring.
    if (Date.now() - new Date(e.received_at).getTime() < 10 * 60_000) throw new Error(`No contact yet for account ${e.account_id}`);
  } else {
    if (e.type === 'plan.upgraded') { await q(`UPDATE contacts SET plan=$2 WHERE id=$1`, [c.id, e.payload.plan ?? 'paid']); await moveStage(c.id, 'paid', 'CONDUCTOR', 'Upgraded to a paid plan'); }
    if (e.type === 'plan.downgraded') {
      const plan = e.payload.plan ?? 'free';
      await q(`UPDATE contacts SET plan=$2 WHERE id=$1`, [c.id, plan]);
      if (plan === 'free' && c.stage === 'paid') await moveStage(c.id, c.activated_at ? 'activated' : 'free_account', 'CONDUCTOR', 'Moved back to the free plan', true);
      await createTask({ contact: c, agent: 'PULSE', type: 'call', urgent: true, title: `${c.company} downgraded`, body: 'Find out why while it is fresh.', dedupe: `downgrade-${e.id}` });
    }
    if (['account.created', 'company.updated', 'worker.added', 'job.created', 'job.offered', 'job.offer_replied'].includes(e.type)) await runPilotFor(c);
  }
  await q(`UPDATE events SET processed_at=now() WHERE id=$1`, [id]);
}

// ATLAS -------------------------------------------------------------------------------------------
// Runs entirely on this server. Customer lists are never sent to a language model.
const COLUMNS: Record<string, { label: string; match: RegExp; required?: boolean }[]> = {
  crew: [
    { label: 'name', match: /^(full ?)?name$|worker|employee|cleaner|staff ?name|^first/i, required: true },
    { label: 'last_name', match: /^(last|sur) ?name$|family/i },
    { label: 'phone', match: /phone|mobile|tel|cell|number|contact no/i, required: true },
    { label: 'email', match: /e-?mail/i }, { label: 'role', match: /role|job|position|title/i }, { label: 'site', match: /site|location|building/i },
  ],
  sites: [
    { label: 'name', match: /site|name|building/i, required: true }, { label: 'address', match: /address|street/i, required: true },
    { label: 'postcode', match: /post ?code|zip/i }, { label: 'customer', match: /customer|client/i }, { label: 'access_notes', match: /access|note|alarm|key/i },
  ],
  customers: [
    { label: 'name', match: /customer|client|company|name/i, required: true }, { label: 'email', match: /e-?mail/i },
    { label: 'phone', match: /phone|mobile|tel|number/i }, { label: 'address', match: /address|street/i },
  ],
};
export function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = [], cell = '', quoted = false;
  const s = text.replace(/^\uFEFF/, '');
  const sep = (s.split('\n')[0].match(/;/g)?.length ?? 0) > (s.split('\n')[0].match(/,/g)?.length ?? 0) ? ';' : ',';
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (quoted) { if (ch === '"' && s[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') quoted = false; else cell += ch; }
    else if (ch === '"') quoted = true;
    else if (ch === sep) { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && s[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.map((r) => r.map((x) => x.trim())).filter((r) => r.some(Boolean));
}
const ukPhone = (v: string) => { const d = v.replace(/[^\d+]/g, '').replace(/^\+?44\(?0?\)?/, '0').replace(/^(7\d{9})$/, '0$1'); return /^0\d{9,10}$/.test(d) ? `+44${d.slice(1)}` : null; };

export function prepareImport(kind: string, csv: string) {
  const spec = COLUMNS[kind]; if (!spec) throw new Error('Choose crew, sites or customers');
  const [head, ...data] = parseCsv(csv);
  if (!head || !data.length) throw new Error('That file has no rows');
  if (data.length > 5000) throw new Error('That file has more than 5,000 rows. Split it first.');
  const used = new Set<number>(); const mapping: Record<string, string> = {}; const col: Record<string, number> = {};
  // Specific columns first, so "Last name" and "Phone number" are not taken by a looser match.
  for (const f of [...spec].sort((a, b) => Number(a.label === 'name') - Number(b.label === 'name'))) {
    const i = head.findIndex((h, n) => !used.has(n) && f.match.test(h));
    if (i >= 0) { used.add(i); col[f.label] = i; mapping[head[i]] = f.label; }
  }
  const missingCols = spec.filter((f) => f.required && col[f.label] === undefined).map((f) => f.label);
  const issues: { row: number | null; problem: string }[] = missingCols.map((m) => ({ row: null, problem: `No column found for "${m}"` }));
  const seen = new Map<string, number>();
  const rows = data.map((r, n) => {
    const o: Record<string, string> = {};
    for (const [k, i] of Object.entries(col)) o[k] = r[i] ?? '';
    if (o.last_name) o.name = `${o.name ?? ''} ${o.last_name}`.trim();
    delete o.last_name;
    if (o.phone) { const p = ukPhone(o.phone); if (p) o.phone = p; else issues.push({ row: n + 2, problem: `Phone number does not look right: ${o.phone}` }); }
    if (o.email) { o.email = o.email.toLowerCase(); if (!/^\S+@\S+\.\S+$/.test(o.email)) issues.push({ row: n + 2, problem: `Email does not look right: ${o.email}` }); }
    for (const f of spec) if (f.required && col[f.label] !== undefined && !o[f.label]) issues.push({ row: n + 2, problem: `Missing ${f.label}` });
    const key = kind === 'crew' ? o.phone : (o.address || o.name || '').toLowerCase();
    if (key) { if (seen.has(key)) issues.push({ row: n + 2, problem: `Looks like a duplicate of row ${seen.get(key)}` }); else seen.set(key, n + 2); }
    return o;
  });
  return { mapping, rows, issues };
}
/** CSV for loading into HeyTeam. Cells that spreadsheets would run as formulas are neutralised. */
export function toCsv(rows: Record<string, string>[]) {
  const keys = [...new Set(rows.flatMap(Object.keys))];
  const esc = (v = '') => `"${(/^[=@\t\r]|^[+-](?!\d+$)/.test(v) ? `'${v}` : v).replaceAll('"', '""')}"`;
  return [keys.join(','), ...rows.map((r) => keys.map((k) => esc(r[k])).join(','))].join('\r\n');
}
