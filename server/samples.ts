// Fictional people and companies for demo mode. Every address uses the reserved example.com domain.
import { DAY, HOUR, nextSendWindow, now, withClock } from './clock.ts';
import { one, q } from './db.ts';
import { withTemplates } from './llm.ts';
import { approve, moveStage, readContact, sendDue, type Contact } from './tools.ts';
import { addProspect, runEcho, runScribe } from './agents/find.ts';
import { handleInbound, runBridge, trackSignupClick } from './agents/convert.ts';
import { handleAppEvent, runPilotStuck } from './agents/onboard.ts';
import { runAdvocate, runPulse, runUplift } from './agents/grow.ts';
import type { Prospect } from './integrations/prospects.ts';
import type { Stage } from './conductor.ts';

type Sample = Prospect & { note: string };
const person = (first: string, last: string, title: string, company: string, size: number, town: string, note: string): Sample => {
  const slug = company.toLowerCase().replace(/[^a-z]+/g, '-').replace(/-(ltd|llp)$/, '');
  return { first_name: first, last_name: last, job_title: title, company, company_size: size, location: town, note, industry: 'Commercial cleaning',
    email: `${first}.${last}@${slug}.example.com`.toLowerCase(), linkedin_url: `https://www.linkedin.com/in/example-${first}-${last}`.toLowerCase(), website: `https://${slug}.example.com` };
};
export const SARAH = person('Sarah', 'Whitlock', 'Operations Manager', 'Brightside Cleaning Ltd', 60, 'Salford', 'Saw Brightside is hiring cleaners for three new sites in Salford. Congratulations on the growth');

export const SAMPLE_PROSPECTS: Sample[] = [
  person('Grace', 'Adeyemi', 'Operations Manager', 'Northgate Office Cleaning Ltd', 85, 'Leeds', 'Saw you have just taken on the Wellington Place offices in Leeds'),
  person('Owen', 'Pritchard', 'Owner', 'Severn Vale Cleaning Ltd', 38, 'Gloucester', 'Saw your advert for early morning cleaners across Gloucester and Stroud'),
  person('Priya', 'Nair', 'Area Manager', 'Castlefield Contract Cleaning Ltd', 120, 'Manchester', 'Saw you are recruiting mobile supervisors for the north west'),
  person('Callum', 'Reid', 'Managing Director', 'Clydebank Cleaning Services Ltd', 72, 'Glasgow', 'Saw you have added two schools to your contracts this term'),
  person('Helen', 'Marsh', 'Operations Manager', 'Fenland Facilities Cleaning Ltd', 54, 'Peterborough', 'Saw you are looking for relief cleaners at short notice'),
  person('Tomasz', 'Zielinski', 'Owner', 'Harbour Cleaning Ltd', 29, 'Portsmouth', 'Saw you have opened a second depot in Portsmouth'),
];

type Path = { p: Sample; days: number; to: Stage; say?: string; support?: string; health?: 'green' | 'falling' | 'gone'; reoffers?: number; quotes?: number; plan?: string; steps?: number; out?: boolean; hold?: boolean };
const PATHS: Path[] = [
  { p: person('Amira', 'Hussain', 'Operations Manager', 'Mersey Shine Ltd', 64, 'Liverpool', 'Saw you have won the cleaning at two Liverpool business parks'), days: 1, to: 'new_lead' },
  { p: person('Daniel', 'Foster', 'Owner', 'Pennine Contract Cleaning Ltd', 45, 'Huddersfield', 'Saw your job advert asks for cleaners who can cover at short notice'), days: 1, to: 'new_lead' },
  { p: person('Lucy', 'Bennett', 'Area Manager', 'Solent Workplace Cleaning Ltd', 98, 'Southampton', 'Saw you now clean across eleven sites on the south coast'), days: 2, to: 'new_lead' },
  { p: person('Kwame', 'Boateng', 'Managing Director', 'Capital Clean Team Ltd', 140, 'Croydon', 'Saw you are hiring night supervisors in Croydon'), days: 3, to: 'in_sequence' },
  { p: person('Rachel', 'Dunn', 'Operations Manager', 'Tyne Office Care Ltd', 51, 'Gateshead', 'Saw you have expanded into Sunderland'), days: 4, to: 'in_sequence' },
  { p: person('Imran', 'Sheikh', 'Owner', 'Midland Sparkle Ltd', 33, 'Walsall', 'Saw you are recruiting weekend cleaners in Walsall'), days: 6, to: 'in_sequence' },
  { p: person('Beth', 'Lawson', 'Operations Manager', 'Avon Commercial Cleaning Ltd', 77, 'Bristol', 'Saw you have started a hospital contract in Bristol'), days: 8, to: 'in_sequence' },
  { p: person('Marcus', 'Cole', 'Area Manager', 'Trent Cleaning Group Ltd', 110, 'Nottingham', 'Saw you are advertising for relief cleaners across Nottingham'), days: 5, to: 'replied', say: 'Hi Nadeem, does it work for subcontractors too?', hold: true },
  { p: person('Fiona', 'Grant', 'Operations Manager', 'Lothian Office Cleaning Ltd', 48, 'Edinburgh', 'Saw you have taken on three new offices in Leith'), days: 6, to: 'replied', say: 'Sounds good, tell me more. We are drowning in WhatsApp messages.', hold: true },
  { p: person('Steve', 'Harding', 'Owner', 'Harding & Sons Cleaning Ltd', 26, 'Reading', 'Saw you are hiring early shift cleaners in Reading'), days: 7, to: 'replied', say: 'What would the price be for 26 staff, and is there a discount if we pay for the year?', hold: true },
  { p: person('Naomi', 'Clarke', 'Operations Manager', 'Cotswold Contract Cleaning Ltd', 59, 'Cheltenham', 'Saw you have added a chain of gyms to your contracts'), days: 11, to: 'replied', say: 'Yes interested. Can you show me how the offers work?' },
  { p: person('Gareth', 'Evans', 'Managing Director', 'Taff Valley Cleaning Ltd', 88, 'Cardiff', 'Saw you are recruiting for a new site in Cardiff Bay'), days: 9, to: 'call_booked', say: 'Yes, book me in for a call please.' },
  { p: person('Joanne', 'Peters', 'Operations Manager', 'Ribble Clean Ltd', 41, 'Preston', 'Saw you have just opened an office in Blackburn'), days: 10, to: 'call_booked', say: 'Interested. Please call me to talk it through.' },
  { p: person('Dev', 'Patel', 'Owner', 'Apex Workplace Cleaning Ltd', 36, 'Leicester', 'Saw your team is growing in Leicester'), days: 12, to: 'free_account', say: 'Yes keen to try it', steps: 2 },
  { p: person('Carol', 'Simmons', 'Operations Manager', 'Estuary Cleaning Ltd', 57, 'Southend', 'Saw you are hiring across Essex'), days: 14, to: 'free_account', say: 'Sounds good, will have a look', steps: 1 },
  { p: person('Liam', "O'Connor", 'Owner', 'Kestrel Cleaning Services Ltd', 31, 'Coventry', 'Saw you have picked up two warehouse contracts'), days: 11, to: 'free_account', say: 'Interested, signing up now', steps: 3 },
  { p: person('Tanya', 'Brooks', 'Operations Manager', 'Humber Facilities Cleaning Ltd', 69, 'Hull', 'Saw you now cover both sides of the Humber'), days: 34, to: 'activated', say: 'Yes interested', health: 'green', reoffers: 4 },
  { p: person('Peter', 'Osborne', 'Area Manager', 'Weald Office Cleaning Ltd', 44, 'Tunbridge Wells', 'Saw you are recruiting in Kent and Sussex'), days: 40, to: 'activated', say: 'Sounds good', health: 'green', quotes: 12 },
  { p: person('Shanice', 'Morgan', 'Owner', 'Evergreen Cleaning Ltd', 28, 'Birmingham', 'Saw you have won your first school contract'), days: 48, to: 'activated', say: 'Yes, tell me more', health: 'green' },
  { p: person('Robert', 'Flynn', 'Operations Manager', 'Quayside Cleaning Ltd', 52, 'Newcastle', 'Saw you clean several offices on the Quayside'), days: 44, to: 'activated', say: 'Interested', health: 'falling' },
  { p: person('Angela', 'Whitmore', 'Managing Director', 'Whitmore Commercial Cleaning Ltd', 105, 'Derby', 'Saw you have expanded to three counties'), days: 66, to: 'paid', say: 'Yes, interested', health: 'green', plan: 'growth', support: 'How do I add a new site to my account?' },
  { p: person('Yusuf', 'Demir', 'Operations Manager', 'Sterling Workplace Cleaning Ltd', 92, 'Milton Keynes', 'Saw you are hiring for a new logistics park'), days: 72, to: 'paid', say: 'Sounds good to me', health: 'green', plan: 'pro', support: 'The app keeps crashing when I upload a photo from my iPhone. It just goes to a blank screen.' },
  { p: person('Kerry', 'Shaw', 'Owner', 'Moorland Cleaning Ltd', 35, 'Sheffield', 'Saw you are looking for early cleaners in Sheffield'), days: 58, to: 'at_risk', say: 'Yes interested', health: 'gone', plan: 'growth' },
  { p: person('Hannah', 'Price', 'Operations Manager', 'Riverside Contract Cleaning Ltd', 63, 'York', 'Saw you have taken on a hotel group in York'), days: 95, to: 'advocate', say: 'Yes, tell me more', health: 'green', plan: 'pro' },
  { p: person('Colin', 'Webb', 'Owner', 'Webb Cleaning Services Ltd', 24, 'Swindon', 'Saw you are hiring in Swindon'), days: 15, to: 'nurture', say: 'Not right now, we are in the middle of a big contract change. Maybe later in the year.' },
  { p: person('Diane', 'Hobbs', 'Area Manager', 'Chiltern Office Cleaning Ltd', 80, 'High Wycombe', 'Saw you cover offices across Buckinghamshire'), days: 13, to: 'nurture', say: 'Not interested thanks, please remove me from your list.', out: true },
];

const at = (daysAgo: number, hour = 10) => { const d = new Date(Date.now() - daysAgo * DAY); d.setUTCHours(hour, 7, 0, 0); return d > new Date() ? new Date(Date.now() - 60_000) : d; };
export const windowed = (d: Date) => { const w = nextSendWindow(d); return w > new Date() ? d : w; };

export async function receive(contactId: string, body: string, kind = 'inbound', channel = 'email') {
  const m = (await one(`INSERT INTO messages (contact_id, direction, channel, kind, body, status, created_at) VALUES ($1,'in',$2,$3,$4,'received',$5) RETURNING id`, [contactId, channel, kind, body, now()]))!;
  const c = await readContact(contactId);
  await q(`INSERT INTO timeline (contact_id, actor, action, why, at) VALUES ($1,$2,'Sent us a message',$3,$4)`, [contactId, c.first_name || 'Contact', body.slice(0, 200), now()]);
  return m.id as string;
}
export const approveAll = async (contactId: string, by: string) => {
  const seqs = await q(`SELECT array_agg(id) ids FROM messages WHERE contact_id=$1 AND status='pending_approval' GROUP BY sequence_id`, [contactId]);
  for (const s of seqs) await approve(s.ids, by);
};
let n = 0;
export async function sampleEvent(account: string, type: string, when: Date, data: object = {}, handle = true) {
  const id = `smp_${account}_${Date.now()}_${n++}`;
  await q(`INSERT INTO events (id, type, account_id, payload, occurred_at, received_at, processed_at) VALUES ($1,$2,$3,$4,$5,$5,$6)`, [id, type, account, JSON.stringify(data), when, handle ? null : when]);
  if (handle) await withClock(when, () => handleAppEvent(id));
}

async function play(path: Path, i: number) {
  const t0 = path.days;
  const c = await withClock(at(t0, 6), () => addProspect(path.p, path.p.note, true));
  if (!c) return;
  await withClock(at(t0, 7), () => runScribe(c.id));
  if (path.to === 'new_lead') return;
  const start = windowed(at(t0 - 0.2, 9));
  await withClock(start, async () => { await approveAll(c.id, 'Nadeem'); await sendDue(c.id); });
  if (path.to === 'in_sequence') { for (let d = t0 - 1; d >= 0; d--) await withClock(at(d, 11), () => sendDue(c.id)); return; }

  const replyAt = path.hold ? new Date(Date.now() - (3 + i % 4) * 60_000) : windowed(new Date(+start + 2 * DAY));
  await withClock(replyAt, async () => handleInbound(await receive(c.id, path.say!)));
  if (path.hold || path.out) return;
  await withClock(new Date(+replyAt + (2 + (i % 4)) * 60_000), async () => { await approveAll(c.id, 'Nadeem'); await sendDue(c.id); });
  if (path.to === 'nurture') return;
  if (path.to === 'replied') { // opened the link and stopped there: BRIDGE will pick this up
    await withClock(new Date(+replyAt + 3 * HOUR), () => trackSignupClick(c.id));
    await runBridge(c.id); return;
  }
  if (path.to === 'call_booked') { await withClock(new Date(+replyAt + 2 * HOUR), () => moveStage(c.id, 'call_booked', 'CONDUCTOR', 'Booked a slot on the calendar')); return; }

  const acc = `smp_${1000 + i}`;
  const signup = new Date(+replyAt + 5 * HOUR);
  await withClock(new Date(+signup - 10 * 60_000), () => trackSignupClick(c.id));
  await sampleEvent(acc, 'account.created', signup, { ref: c.id });
  const steps: [string, object][] = [['company.updated', {}], ['worker.added', { worker_count: 8 }], ['job.created', {}], ['job.offered', {}], ['job.offer_replied', {}]];
  for (const [k, [type, data]] of steps.slice(0, path.steps ?? 5).entries()) {
    const when = new Date(+signup + (k + 1) * 7 * HOUR);
    await sampleEvent(acc, type, when, data);
    if (path.steps === undefined || k < path.steps - 1) await withClock(when, async () => { await approveAll(c.id, 'Nadeem'); await sendDue(c.id); });
  }
  if (path.steps !== undefined) return;

  // Everyday usage since activation, shaped by how healthy the account should look today.
  const activeFrom = Math.floor((Date.now() - +signup) / DAY) - 2;
  for (let d = activeFrom; d >= 0; d--) {
    const recent = d < 14;
    const uses = (path.health === 'green' && (d + i) % (2 + (i % 4)) !== 0) || (path.health === 'falling' ? !recent || d % 4 === 0 : d > 20);
    if (!uses) continue;
    await sampleEvent(acc, 'user.login', at(d, 6), {}, false);
    const jobs = path.health === 'falling' && !recent ? 2 : 1;
    for (let j = 0; j < jobs; j++) {
      await sampleEvent(acc, 'job.created', at(d, 7), {}, false);
      await sampleEvent(acc, 'job.offered', at(d, 7), {}, false);
      if ((d + j) % 6) await sampleEvent(acc, 'job.offer_replied', at(d, 8), {}, false);
    }
    if (d % 5 === 0) await sampleEvent(acc, 'invoice.sent', at(d, 9), {}, false);
  }
  for (let r = 0; r < (path.reoffers ?? 0); r++) await sampleEvent(acc, 'job.reoffered_manually', at(3 + r * 5, 5), {}, false);
  for (let r = 0; r < (path.quotes ?? 0); r++) await sampleEvent(acc, 'quote.sent', at(1 + r * 2, 12), {}, false);
  if (path.plan) await sampleEvent(acc, 'plan.upgraded', at(Math.max(3, t0 - 35)), { plan: path.plan });
  if (path.health === 'gone') await withClock(at(22), () => runPulse(c.id));
  if (path.to === 'advocate') {
    await withClock(at(20), async () => { await runPulse(c.id); await runAdvocate(c.id); await approveAll(c.id, 'Nadeem'); });
    await withClock(windowed(at(19)), () => sendDue(c.id));
    await withClock(at(12), () => moveStage(c.id, 'advocate', 'Nadeem', 'Left a Google review', true));
  }
  await runPulse(c.id);
  if (path.to !== 'advocate') { await runUplift(c.id); await runAdvocate(c.id); }
  if (path.support) await withClock(new Date(Date.now() - 25 * 60_000), async () => handleInbound(await receive(c.id, path.support!, 'support', 'in_app')));
}

export async function loadSamples() {
  await clearSamples();
  await withTemplates(async () => {
    for (const [i, p] of PATHS.entries()) await play(p, i);
    await runPilotStuck();
    await runEcho('What happens at 5am when a cleaner calls in sick', true);
  });
}
export async function clearSamples() {
  await q(`DELETE FROM contacts WHERE is_sample`);
  await q(`DELETE FROM events WHERE account_id LIKE 'smp\\_%'`);
  await q(`DELETE FROM content WHERE is_sample`);
  await q(`DELETE FROM settings WHERE key='walkthrough'`);
}

// The guided walkthrough: the playbook's "One customer, start to finish", run through the real agents. --------------
type Step = { day: number; agent: string; title: string; run: (c: Contact, at: Date) => Promise<unknown> };
const ACC = 'smp_brightside';
const flush = async (c: Contact, when: Date) => { await approveAll(c.id, 'Nadeem (demo)'); await withClock(windowed(when), () => sendDue(c.id)); };
export const WALK: Step[] = [
  { day: 0, agent: 'HUNTER', title: "Finds Sarah's firm, spots a hiring advert and scores it", run: async () => {} },
  { day: 1, agent: 'SCRIBE', title: 'Writes a personal email, a LinkedIn note and two follow-ups', run: async (c, t) => { await runScribe(c.id); await flush(c, t); } },
  { day: 4, agent: 'SCRIBE', title: 'Sends the first follow-up', run: (c, t) => withClock(windowed(new Date(+t + 2 * DAY)), () => sendDue(c.id)) },
  { day: 6, agent: 'CONCIERGE', title: 'Sarah asks a question and gets an answer from the knowledge base', run: async (c, t) => { await handleInbound(await receive(c.id, 'Does it work for subcontractors too?')); await flush(c, t); } },
  { day: 8, agent: 'BRIDGE', title: "She opened the sign-up page but didn't finish, so she gets one nudge", run: async (c, t) => { await withClock(new Date(+t - 30 * HOUR), () => trackSignupClick(c.id)); await runBridge(c.id); await flush(c, t); } },
  { day: 11, agent: 'PILOT', title: 'Sarah signs up and gets one clear next step', run: async (c, t) => { await sampleEvent(ACC, 'account.created', t, { ref: c.id }); await flush(c, t); } },
  { day: 12, agent: 'ATLAS', title: 'She uploads her crew list; ATLAS cleans it for a person to check', run: async (c, t) => {
    const { prepareImport } = await import('./agents/onboard.ts');
    const first = ['Ade', 'Maria', 'Jon', 'Kasia', 'Leroy', 'Nina', 'Paul', 'Rosa', 'Sam', 'Tess'], last = ['Okoro', 'Silva', 'Baker', 'Nowak', 'James', 'Hall'];
    const csv = ['Full name,Mobile number,Job title,Site', ...Array.from({ length: 58 }, (_, k) => `${first[k % 10]} ${last[Math.floor(k / 10)]},${k === 17 ? '07700 9' : k === 31 ? '07700 900030' : `07700 9000${String(k).padStart(2, '0')}`},Cleaner,${['Salford Quays', 'MediaCity', 'Trafford Park'][k % 3]}`)].join('\n');
    const d = prepareImport('crew', csv);
    await q(`INSERT INTO imports (contact_id, kind, filename, mapping, rows, issues, created_at) VALUES ($1,'crew','brightside-crew.csv',$2,$3,$4,$5)`, [c.id, JSON.stringify(d.mapping), JSON.stringify(d.rows), JSON.stringify(d.issues), t]);
    await q(`INSERT INTO timeline (contact_id, actor, action, why, at) VALUES ($1,'ATLAS',$2,$3,$4)`, [c.id, `Prepared ${d.rows.length} crew records as a draft`, `${d.issues.length} things for a person to check`, t]);
    await sampleEvent(ACC, 'company.updated', t); await sampleEvent(ACC, 'worker.added', new Date(+t + HOUR), { worker_count: 58 }); await flush(c, new Date(+t + HOUR));
  } },
  { day: 13, agent: 'PILOT', title: 'First job offered and two cleaners reply: the account is activated', run: async (c, t) => {
    await sampleEvent(ACC, 'job.created', t); await sampleEvent(ACC, 'job.offered', new Date(+t + 10 * 60_000)); await sampleEvent(ACC, 'job.offer_replied', new Date(+t + 25 * 60_000)); await sampleEvent(ACC, 'job.offer_replied', new Date(+t + 31 * 60_000)); } },
  { day: 18, agent: 'SENTRY', title: 'A 10pm support question, answered straight away', run: async (c, t) => { const late = new Date(t); late.setUTCHours(21, 30); await withClock(late, async () => { await handleInbound(await receive(c.id, 'How do I add a new site?', 'support', 'in_app')); await approveAll(c.id, 'Nadeem (demo)'); await sendDue(c.id); }); } },
  { day: 33, agent: 'UPLIFT', title: 'Three shifts re-offered by hand, so it suggests Auto Cover. She upgrades', run: async (c, t) => {
    for (let d = 19; d >= 0; d--) { const w = new Date(+t - d * DAY); for (const e of ['user.login', 'job.created', 'job.offered', 'job.offer_replied']) await sampleEvent(ACC, e, w, {}, false); if (d % 4 === 0) await sampleEvent(ACC, 'invoice.sent', w, {}, false); }
    for (const d of [12, 7, 2]) await sampleEvent(ACC, 'job.reoffered_manually', new Date(+t - d * DAY), {}, false);
    await runPulse(c.id); await runUplift(c.id); await flush(c, t); await sampleEvent(ACC, 'plan.upgraded', new Date(+t + 6 * HOUR), { plan: 'pro' }); } },
  { day: 48, agent: 'ADVOCATE', title: 'After a great month it asks for one short Google review', run: async (c, t) => {
    for (let d = 14; d >= 0; d--) { const w = new Date(+t - d * DAY); for (const e of ['user.login', 'job.created', 'job.offered', 'job.offer_replied']) await sampleEvent(ACC, e, w, {}, false); }
    await runPulse(c.id); await runAdvocate(c.id); await flush(c, t);
    await withClock(new Date(+t + 5 * HOUR), () => moveStage(c.id, 'advocate', 'Nadeem (demo)', 'Left a Google review', true)); } },
];

export async function walkState() {
  return ((await one(`SELECT value FROM settings WHERE key='walkthrough'`))?.value ?? { step: 0, contactId: null, base: null }) as { step: number; contactId: string | null; base: string | null };
}
let walking = false;
export async function walkNext() {
  if (walking) throw new Error('That step is still running.');
  walking = true;
  try {
    const s = await walkState();
    if (s.step >= WALK.length) return s;
    const base = s.base ? new Date(s.base) : at(50);
    const step = WALK[s.step], when = new Date(+base + step.day * DAY);
    if (!s.contactId) {
      await q(`DELETE FROM contacts WHERE email=$1 AND is_sample`, [SARAH.email]);
      await q(`DELETE FROM events WHERE account_id=$1`, [ACC]);
      const c = await withClock(when, () => addProspect(SARAH, SARAH.note, true));
      if (!c) throw new Error('Could not start the walkthrough. Reset the demo data and try again.');
      await q(`UPDATE contacts SET tags = array_append(tags,'walkthrough') WHERE id=$1`, [c.id]);
      s.contactId = c.id;
    } else {
      const c = await readContact(s.contactId);
      await withClock(when, async () => { await sendDue(c.id); await step.run(c, when); });
    }
    const next = { step: s.step + 1, contactId: s.contactId, base: base.toISOString() };
    await q(`INSERT INTO settings (key,value) VALUES ('walkthrough',$1) ON CONFLICT (workspace_id, key) DO UPDATE SET value=$1`, [JSON.stringify(next)]);
    return next;
  } finally { walking = false; }
}
export async function walkReset() {
  await q(`DELETE FROM contacts WHERE email=$1 AND is_sample`, [SARAH.email]);
  await q(`DELETE FROM events WHERE account_id=$1`, [ACC]);
  await q(`DELETE FROM settings WHERE key='walkthrough'`);
}
