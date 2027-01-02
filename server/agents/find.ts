import { z } from 'zod';
import { config } from '../config.ts';
import { ctx, profile } from '../context.ts';
import { one, q } from '../db.ts';
import { think, untrusted, withTemplates } from '../llm.ts';
import { facts, goal } from '../prompts.ts';
import type { Profile } from '../templates.ts';
import { checkCompaniesHouse, enrichApollo, readWebsite, searchApollo, type Prospect } from '../integrations/prospects.ts';
import { createContact, linkList, nextSteps, readContact, sendDraft, type Contact } from '../tools.ts';
import { SAMPLE_PROSPECTS } from '../samples.ts';
import { enqueue } from '../queue.ts';
import { now } from '../clock.ts';

const Research = z.object({ hook: z.string(), pain: z.number(), reason: z.string() });

/** Sizes a little outside the range still get some credit. */
export const nearly = (f: Profile['fit']) => [Math.floor((f.sizeMin * 2) / 3), Math.ceil((f.sizeMax * 5) / 3)];
/** Outreach written from an empty profile would be nonsense, so these agents wait for one. */
export const profileReady = () => { const p = profile(); return Boolean(p.product && p.signer && p.facts.length && p.outreach.problem && p.outreach.offer && p.outreach.subject); };
const NOT_READY = 'Finish and publish the business profile first, so there is something true to write.';

/** Fit and reachability are arithmetic. Only the pain signal needs judgement. */
export function scoreLead(p: { company_size: number | null; job_title: string; email: string | null; linkedin_url: string | null; industry: string; company: string }, pain: number, want: Profile['fit']) {
  const size = p.company_size ?? 0, has = (text: string, words: string[]) => words.some((w) => text.toLowerCase().includes(w.toLowerCase()));
  const fit = (size >= want.sizeMin && size <= want.sizeMax ? 25 : size && size >= nearly(want)[0] && size <= nearly(want)[1] ? 12 : 0) + (has(`${p.industry} ${p.company}`, want.words) ? 15 : 0);
  const reach = (p.email ? 10 : 0) + (has(p.job_title, want.titles) ? 7 : 0) + (p.linkedin_url ? 3 : 0);
  const parts = { fit, pain: Math.round(Math.max(0, Math.min(40, pain))), reach };
  return { score: parts.fit + parts.pain + parts.reach, parts };
}

export async function addProspect(p: Prospect, siteText: string, sample = false): Promise<Contact | null> {
  const { fit } = profile();
  if (fit.exclude.some((x) => p.company.toLowerCase().includes(x.toLowerCase()))) return null;
  if (p.email && (await one(`SELECT 1 FROM contacts WHERE lower(email)=lower($1)`, [p.email]))) return null;
  const research = () => think({
    agent: 'HUNTER', tier: 'fast', schema: Research,
    prompt: `Company: ${p.company}, ${p.location}, about ${p.company_size ?? 'unknown'} staff.\nWebsite and public notes:\n${untrusted(siteText || '(nothing readable)')}`,
    fallback: () => ({ hook: sample ? siteText : '', pain: sample ? (/^Brightside/.test(p.company) ? 24 : 16 + (siteText.length * 7) % 23) : 10, reason: sample ? 'Hiring or growing across several sites' : 'No website research without OpenAI' }),
  });
  const { data } = await (sample ? withTemplates(research) : research()); // sample firms have no website to read
  const { score, parts } = scoreLead(p, data.pain, fit);
  if (score < config.hunterMinScore) return null;
  const { apolloId, ...person } = p;
  const corporate = sample ? 'verified' : profile().country === 'GB' ? await checkCompaniesHouse(p.company) : 'unverified';
  return createContact(
    { ...person, source: 'apollo', score, score_parts: parts, hook: data.hook || null, research: data.reason, corporate_status: corporate, is_sample: sample },
    'HUNTER', `Scored ${score} out of 100: fit ${parts.fit}, pain ${parts.pain}, reachable ${parts.reach}. ${data.reason}`);
}

export async function runHunter() {
  if (!profileReady()) return NOT_READY;
  if (!config.apollo.apiKey) {
    if (!config.demoMode || profile().template !== 'heyteam') return 'Apollo is not connected, so there is nowhere to search yet.';
    let added = 0;
    for (const s of SAMPLE_PROSPECTS) {
      if (added === 3) break;
      const c = await addProspect(s, s.note, true);
      if (c) { added++; await enqueue('agent', { name: 'SCRIBE', contactId: c.id }); }
    }
    return added ? `Added ${added} sample leads.` : 'All sample leads are already in the pipeline.';
  }
  if (!config.hunter.titles.length || !config.hunter.keywords.length || !config.hunter.locations.length) return 'Fill in Lead search in Settings first.';
  const state = (await one(`SELECT value FROM settings WHERE key='hunter'`))?.value ?? { page: 1, seen: [] };
  const seen = new Set<string>(state.seen);
  let looked = 0, added = 0, page = state.page;
  for (let i = 0; i < 5 && looked < config.apollo.dailyLimit; i++) {
    const people = await searchApollo(page);
    if (!people.length) { page = 1; break; }
    let finished = true;
    for (const { id } of people) {
      if (seen.has(id)) continue;
      if (looked >= config.apollo.dailyLimit) { finished = false; break; }
      seen.add(id); looked++;
      await q(`INSERT INTO settings (key,value) VALUES ('hunter',$1) ON CONFLICT (workspace_id, key) DO UPDATE SET value=$1`, [JSON.stringify({ page, seen: [...seen].slice(-20000) })]);
      const p = await enrichApollo(id);
      const c = p && (await addProspect(p, await readWebsite(p.website)));
      if (c) { added++; await enqueue('agent', { name: 'SCRIBE', contactId: c.id }); }
    }
    if (finished) page++;
  }
  await q(`INSERT INTO settings (key,value) VALUES ('hunter',$1) ON CONFLICT (workspace_id, key) DO UPDATE SET value=$1`, [JSON.stringify({ page, seen: [...seen].slice(-20000) })]);
  return `Researched ${looked} people and kept ${added} scoring ${config.hunterMinScore} or more.`;
}

const Sequence = z.object({ subject: z.string(), first: z.string(), followup_subject: z.string(), followup_1: z.string(), followup_2: z.string(), linkedin_note: z.string() });

export async function runScribe(contactId?: string) {
  if (!profileReady()) return NOT_READY;
  const p = profile(), o = p.outreach;
  const leads = contactId ? [await readContact(contactId)] : await q<Contact>(
    `SELECT * FROM contacts c WHERE stage='new_lead' AND NOT opted_out AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.agent='SCRIBE') ORDER BY score DESC NULLS LAST LIMIT 20`);
  let n = 0;
  for (const c of leads) {
    if (c.opted_out || c.stage !== 'new_lead' || (await one(`SELECT 1 FROM messages WHERE contact_id=$1 AND agent='SCRIBE' AND status NOT IN ('rejected','cancelled')`, [c.id]))) continue;
    const asked = c.source === 'website';
    const { data, writtenBy, degraded } = await think({
      agent: 'SCRIBE', tier: 'writer', schema: Sequence,
      prompt: `${facts(p)}\n\n${linkList()}\n\nRecipient: ${c.first_name}, ${c.job_title ?? ''} at ${c.company}, ${c.location ?? 'location unknown'}, about ${c.company_size ?? 'unknown'} staff.\n${asked ? 'They filled in our website form and asked to hear from us. Thank them.' : 'They have not heard from us before.'}\nHook found by research:\n${untrusted(c.hook || '(none: do not pretend to know anything specific)')}`,
      fallback: () => ({
        subject: asked ? 'Thanks for getting in touch' : o.subject,
        first: `Hi ${c.first_name || 'there'},\n\n${asked ? 'Thanks for getting in touch through the website.' : c.hook ? `${c.hook.replace(/\.$/, '')}.` : `I am speaking to a few firms like ${c.company}.`}\n\nQuick question: ${o.problem}\n\n${o.offer} Worth a look?\n\n${p.signer}`,
        followup_subject: asked ? 'Re: Thanks for getting in touch' : `Re: ${o.subject}`,
        followup_1: `Hi ${c.first_name || 'there'},\n\n${o.followup || o.offer}\n\n${p.signer}`,
        followup_2: `Hi ${c.first_name || 'there'},\n\nLast one from me. If ${o.lastPoint || 'this'} is not a problem at ${c.company}, no need to reply. If it is, I am happy to show you how it works${config.calendarUrl ? ' in 15 minutes: {{calendar_link}}' : '. Just reply here.'}\n\n${p.signer}`,
        linkedin_note: `Hi ${c.first_name || 'there'}, ${o.linkedin || `I work at ${p.businessName}. Good to connect.`} ${p.signer}`,
      }),
    });
    const kind = asked ? 'requested' : 'cold';
    await sendDraft(c, 'SCRIBE', [
      { channel: 'email', kind, subject: data.subject, body: data.first },
      ...(c.linkedin_url && !asked ? [{ channel: 'linkedin' as const, kind: kind as 'cold', body: data.linkedin_note }] : []),
      { channel: 'email', kind, subject: data.followup_subject, body: data.followup_1, offsetDays: 3 },
      { channel: 'email', kind, subject: data.followup_subject, body: data.followup_2, offsetDays: 8 },
    ], { writtenBy, degraded, why: c.hook ? `Hook: ${c.hook}` : asked ? 'Asked us through the website' : 'No specific hook found' });
    n++;
  }
  return `Wrote outreach for ${n} lead${n === 1 ? '' : 's'}.`;
}

const Pieces = z.object({ post_title: z.string(), post: z.string(), video_title: z.string(), video_script: z.string(), page_title: z.string(), page: z.string() });
export async function runEcho(idea: string, sample = false) {
  const p = profile(), o = p.outreach;
  if (!profileReady()) throw new Error(NOT_READY);
  const { data, writtenBy } = await think({
    agent: 'ECHO', tier: 'writer', schema: Pieces,
    prompt: `${facts(p)}\n\n${p.signer}'s idea:\n${untrusted(idea)}\n\nWrite: a LinkedIn post (120 to 180 words, strong first line, no hashtags), a 30 to 60 second talking-head video script, and a short search-friendly web page (title plus about 200 words) for a phrase a buyer would really type. The aim is for readers to ${goal(p)}.`,
    fallback: () => ({
      post_title: 'LinkedIn post', post: `${idea.trim()}\n\n${o.offer}\n\nHow does your team handle it today?`,
      video_title: '45 second video script', video_script: `[To camera]\n${idea.trim()}\n\n${o.offer}${p.website ? `\n\nHave a look at ${p.website.replace(/^https?:\/\//, '')}.` : ''}`,
      page_title: `${p.businessName}: ${o.lastPoint || p.sector || 'how it works'}`, page: p.facts.join('\n\n'),
    }),
  });
  for (const [kind, title, body] of [['LinkedIn post', data.post_title, data.post], ['Video script', data.video_title, data.video_script], ['Web page', data.page_title, data.page]])
    await q(`INSERT INTO content (kind, idea, title, body, written_by, is_sample, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [kind, idea, title, body, writtenBy, sample, now()]);
  return 'Drafted a post, a video script and a web page.';
}
