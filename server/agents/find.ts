import { z } from 'zod';
import { config } from '../config.ts';
import { one, q } from '../db.ts';
import { think, untrusted, withTemplates } from '../llm.ts';
import { FACTS } from '../prompts.ts';
import { checkCompaniesHouse, enrichApollo, readWebsite, searchApollo, type Prospect } from '../integrations/prospects.ts';
import { createContact, readContact, sendDraft, type Contact } from '../tools.ts';
import { SAMPLE_PROSPECTS } from '../samples.ts';
import { enqueue } from '../queue.ts';
import { now } from '../clock.ts';

const Research = z.object({ hook: z.string(), pain: z.number(), reason: z.string() });

/** Fit and reachability are arithmetic. Only the pain signal needs judgement. */
export function scoreLead(p: { company_size: number | null; job_title: string; email: string | null; linkedin_url: string | null; industry: string; company: string }, pain: number) {
  const size = p.company_size ?? 0;
  const fit = (size >= 15 && size <= 150 ? 25 : size >= 10 && size <= 250 ? 12 : 0) + (/clean/i.test(`${p.industry} ${p.company}`) ? 15 : 0);
  const reach = (p.email ? 10 : 0) + (/owner|director|founder|operations|area manager/i.test(p.job_title) ? 7 : 0) + (p.linkedin_url ? 3 : 0);
  const parts = { fit, pain: Math.round(Math.max(0, Math.min(40, pain))), reach };
  return { score: parts.fit + parts.pain + parts.reach, parts };
}

export async function addProspect(p: Prospect, siteText: string, sample = false): Promise<Contact | null> {
  if (p.email && (await one(`SELECT 1 FROM contacts WHERE lower(email)=lower($1)`, [p.email]))) return null;
  const research = () => think({
    agent: 'HUNTER', tier: 'fast', schema: Research,
    prompt: `Company: ${p.company}, ${p.location}, about ${p.company_size ?? 'unknown'} staff.\nWebsite and public notes:\n${untrusted(siteText || '(nothing readable)')}`,
    fallback: () => ({ hook: sample ? siteText : '', pain: sample ? (/^Brightside/.test(p.company) ? 24 : 16 + (siteText.length * 7) % 23) : 10, reason: sample ? 'Hiring or growing across several sites' : 'No website research without OpenAI' }),
  });
  const { data } = await (sample ? withTemplates(research) : research()); // sample firms have no website to read
  const { score, parts } = scoreLead(p, data.pain);
  if (score < config.hunterMinScore) return null;
  const { apolloId, ...person } = p;
  const corporate = sample ? 'verified' : await checkCompaniesHouse(p.company);
  return createContact(
    { ...person, source: 'apollo', score, score_parts: parts, hook: data.hook || null, research: data.reason, corporate_status: corporate, is_sample: sample },
    'HUNTER', `Scored ${score} out of 100: fit ${parts.fit}, pain ${parts.pain}, reachable ${parts.reach}. ${data.reason}`);
}

export async function runHunter() {
  if (!config.apollo.apiKey) {
    if (!config.demoMode) return 'Apollo is not connected, so there is nowhere to search yet.';
    let added = 0;
    for (const s of SAMPLE_PROSPECTS) {
      if (added === 3) break;
      const c = await addProspect(s, s.note, true);
      if (c) { added++; await enqueue('agent', { name: 'SCRIBE', contactId: c.id }); }
    }
    return added ? `Added ${added} sample leads.` : 'All sample leads are already in the pipeline.';
  }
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
      await q(`INSERT INTO settings (key,value) VALUES ('hunter',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify({ page, seen: [...seen].slice(-20000) })]);
      const p = await enrichApollo(id);
      const c = p && (await addProspect(p, await readWebsite(p.website)));
      if (c) { added++; await enqueue('agent', { name: 'SCRIBE', contactId: c.id }); }
    }
    if (finished) page++;
  }
  await q(`INSERT INTO settings (key,value) VALUES ('hunter',$1) ON CONFLICT (key) DO UPDATE SET value=$1`, [JSON.stringify({ page, seen: [...seen].slice(-20000) })]);
  return `Researched ${looked} people and kept ${added} scoring ${config.hunterMinScore} or more.`;
}

const Sequence = z.object({ subject: z.string(), first: z.string(), followup_subject: z.string(), followup_1: z.string(), followup_2: z.string(), linkedin_note: z.string() });

export async function runScribe(contactId?: string) {
  const leads = contactId ? [await readContact(contactId)] : await q<Contact>(
    `SELECT * FROM contacts c WHERE stage='new_lead' AND NOT opted_out AND NOT EXISTS (SELECT 1 FROM messages m WHERE m.contact_id=c.id AND m.agent='SCRIBE') ORDER BY score DESC NULLS LAST LIMIT 20`);
  let n = 0;
  for (const c of leads) {
    if (c.opted_out || c.stage !== 'new_lead' || (await one(`SELECT 1 FROM messages WHERE contact_id=$1 AND agent='SCRIBE' AND status NOT IN ('rejected','cancelled')`, [c.id]))) continue;
    const asked = c.source === 'website';
    const { data, writtenBy, degraded } = await think({
      agent: 'SCRIBE', tier: 'writer', schema: Sequence,
      prompt: `${FACTS}\n\nRecipient: ${c.first_name}, ${c.job_title ?? ''} at ${c.company}, ${c.location ?? 'UK'}, about ${c.company_size ?? 'unknown'} staff.\n${asked ? 'They filled in our website form and asked to hear from us. Thank them.' : 'They have not heard from us before.'}\nHook found by research:\n${untrusted(c.hook || '(none: do not pretend to know anything specific)')}`,
      fallback: () => ({
        subject: asked ? 'Thanks for getting in touch' : '5am sick calls',
        first: `Hi ${c.first_name || 'there'},\n\n${asked ? 'Thanks for getting in touch through the website.' : c.hook ? `${c.hook.replace(/\.$/, '')}.` : `I am speaking to a few cleaning firms like ${c.company}.`}\n\nQuick question: when someone calls in sick at 5am, how are your supervisors finding cover right now? For most firms it is a WhatsApp group and a lot of phone calls.\n\nHeyTeam lets a supervisor offer the shift to their own crew in one go and see who has said yes. The basic account is free and we can help you set it up. Worth a look?\n\nNadeem`,
        followup_subject: asked ? 'Re: Thanks for getting in touch' : 'Re: 5am sick calls',
        followup_1: `Hi ${c.first_name || 'there'},\n\nOne thing supervisors tell us they want is to see at a glance who has accepted, instead of scrolling back through a group chat.\n\nIf that sounds familiar, you can try it free here: {{signup_link}}\n\nNadeem`,
        followup_2: `Hi ${c.first_name || 'there'},\n\nLast one from me. If finding cover is not a problem at ${c.company}, no need to reply. If it is, I am happy to show you how it works in 15 minutes: {{calendar_link}}\n\nNadeem`,
        linkedin_note: `Hi ${c.first_name || 'there'}, I run HeyTeam. We help cleaning firms offer shifts to their own crew and see who has accepted. Good to connect. Nadeem`,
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
  const { data, writtenBy } = await think({
    agent: 'ECHO', tier: 'writer', schema: Pieces,
    prompt: `${FACTS}\n\nNadeem's idea:\n${untrusted(idea)}\n\nWrite: a LinkedIn post (120 to 180 words, strong first line, no hashtags), a 30 to 60 second talking-head video script, and a short search-friendly web page (title plus about 200 words) for a phrase a buyer would really type.`,
    fallback: () => ({
      post_title: 'LinkedIn post', post: `${idea.trim()}\n\nEvery cleaning supervisor knows how this goes. The phone rings early, someone is off sick, and the next hour disappears into calls and a WhatsApp group.\n\nThe work itself is not the hard part. Finding out who is free is.\n\nThat is why we built HeyTeam. You offer the shift to your own crew and see who has accepted, in one place.\n\nHow does your team handle it today?`,
      video_title: '45 second video script', video_script: `[To camera]\nIt is 5am and a cleaner has just called in sick.\n\n${idea.trim()}\n\nMost supervisors open WhatsApp and start ringing round.\n\nWith HeyTeam you offer the shift to your own crew and see who says yes.\n\nThe basic account is free. Have a look at heyteam.ai.`,
      page_title: 'Cleaning staff shift cover app', page: `When a cleaner calls in sick, you need to know who is free. HeyTeam lets supervisors offer a shift to their own crew by app or optional text message and see who has accepted.\n\nSite notes, photos and updates stay with the job, so whoever covers the shift knows what to do.\n\nA worker still has to accept, so cover is never guaranteed, but you stop chasing replies across group chats.\n\nThe basic account is free and needs no card.`,
    }),
  });
  for (const [kind, title, body] of [['LinkedIn post', data.post_title, data.post], ['Video script', data.video_title, data.video_script], ['Web page', data.page_title, data.page]])
    await q(`INSERT INTO content (kind, idea, title, body, written_by, is_sample, created_at) VALUES ($1,$2,$3,$4,$5,$6,$7)`, [kind, idea, title, body, writtenBy, sample, now()]);
  return 'Drafted a post, a video script and a web page.';
}
