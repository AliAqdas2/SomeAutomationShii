// CONDUCTOR: plain, deterministic rules. No language model decides whether a message may go out.
import { config, quietText } from './config.ts';
import { DAY, inSendWindow, nextSendWindow } from './clock.ts';

export const STAGES = [
  { key: 'new_lead', label: 'New lead', means: 'Researched and scored, not yet contacted', owner: 'HUNTER' },
  { key: 'in_sequence', label: 'In sequence', means: 'Receiving personalised outreach', owner: 'SCRIBE' },
  { key: 'replied', label: 'Replied', means: 'Has responded in any channel', owner: 'CONCIERGE' },
  { key: 'call_booked', label: 'Call booked', means: 'On the calendar', owner: 'Human' },
  { key: 'free_account', label: 'Free account', means: 'Signed up', owner: 'PILOT' },
  { key: 'activated', label: 'Activated', means: 'Reached first value', owner: 'PULSE' },
  { key: 'paid', label: 'Paid', means: 'On a paid plan', owner: 'PULSE + UPLIFT' },
  { key: 'at_risk', label: 'At risk', means: 'Health score red', owner: 'PULSE, then human' },
  { key: 'advocate', label: 'Advocate', means: 'Gave a review, case study or referral', owner: 'ADVOCATE' },
  { key: 'nurture', label: 'Nurture / Lost', means: 'Not now, or not a fit', owner: 'CONDUCTOR' },
] as const;
export type Stage = (typeof STAGES)[number]['key'];
export const stageLabel = (k: string) => STAGES.find((s) => s.key === k)?.label ?? k;

const rank: Record<Stage, number> = {
  new_lead: 0, in_sequence: 1, replied: 2, call_booked: 3, free_account: 4, activated: 5, paid: 6, advocate: 7, at_risk: -1, nurture: -1,
};
/** Agents only move people forward. Humans can move anyone anywhere. */
export function agentMayMove(from: Stage, to: Stage) {
  if (from === to) return false;
  const customer = rank[from] >= rank.free_account;
  if (to === 'at_risk') return customer;
  if (to === 'nurture') return !customer && from !== 'at_risk';
  if (from === 'at_risk') return to === 'activated' || to === 'paid' || to === 'free_account';
  if (from === 'nurture') return true;
  if (from === 'paid' && to === 'activated') return true; // plan.downgraded
  return rank[to] > rank[from];
}

export type Kind = 'cold' | 'requested' | 'reply' | 'support_reply' | 'nudge' | 'onboarding' | 'health' | 'offer' | 'advocacy' | 'checkin';
/** Answers to something the person just asked do not count towards the weekly cap. */
export const isAnswer = (k: string) => k === 'reply' || k === 'support_reply';

export type SendCheck = { ok: true } | { ok: false; action: 'block' | 'defer'; reason: string; until?: Date };
const PERSONAL = /@(gmail|googlemail|hotmail|outlook|live|yahoo|icloud|aol|btinternet|sky|virginmedia|protonmail|proton|msn|me)\./i;

/** The single gate every outbound message passes through, twice: on approval and again just before sending. */
export function canSend(
  c: { opted_out: boolean; email?: string | null; phone?: string | null; corporate_status: string },
  m: { kind: string; channel: string },
  recentTouches: Date[],
  at: Date,
  /** The business's country, and whether someone has confirmed the outreach rules for it. */
  place: { country: string; reviewed: boolean } = { country: 'GB', reviewed: true },
): SendCheck {
  const block = (reason: string): SendCheck => ({ ok: false, action: 'block', reason });
  if (c.opted_out && m.kind !== 'support_reply') return block('Opted out. We never message them again.');
  if (m.channel === 'email' && !c.email) return block('No email address on record.');
  if (m.channel === 'sms' && !c.phone) return block('No phone number on record.');
  if (m.kind === 'cold') {
    if (place.country !== 'GB' && !place.reviewed) return block('Cold outreach rules for this country have not been confirmed yet. Do this in Business setup.');
    if (c.corporate_status !== 'verified') return block('Cold outreach needs a confirmed limited company or LLP (PECR).');
    if (m.channel === 'email' && PERSONAL.test(c.email!)) return block('Cold outreach goes to work addresses only.');
  }
  if (m.kind === 'support_reply') return { ok: true };
  if (!isAnswer(m.kind)) {
    const week = recentTouches.filter((t) => t.getTime() > at.getTime() - 7 * DAY && t <= at).sort((a, b) => +a - +b);
    if (week.length >= config.weeklyTouchCap) {
      const until = nextSendWindow(new Date(+week[week.length - config.weeklyTouchCap] + 7 * DAY + 60_000));
      return { ok: false, action: 'defer', until, reason: `Already had ${week.length} messages this week.` };
    }
  }
  if (!inSendWindow(at)) return { ok: false, action: 'defer', until: nextSendWindow(at), reason: `Quiet hours (${quietText()}).` };
  return { ok: true };
}

/** Drop quoted history so our own "reply stop" footer is never read as an opt-out. */
export const stripQuoted = (t: string) =>
  t.split(/\r?\n(?:On .{5,200}wrote:|-{2,} ?Original Message|From: )/i)[0].split(/\r?\n/).filter((l) => !/^\s*>/.test(l)).join('\n').trim();

export const isOptOut = (text: string) =>
  /^\W*stop\W*($|\s+(emailing|messaging|contacting|texting|sending|it|this|please)\b)|\b(unsubscribe|opt(ing)?[ -]?out|not interested|no interest|(remove|take) (me|us) (from|off)|(stop|don'?t|do not) (emailing|contact(ing)?|messag(e|ing)|email|text(ing)?) (me|us))\b/i.test(stripQuoted(text));

const HUMAN: [RegExp, string][] = [
  [/\b(refund|charged|billing|invoice (is )?wrong|money back)\b/i, 'Billing or refund'],
  [/\b(cancel (my|our|the) (account|plan|subscription)|cancelling|leaving|close (my|our) account)\b/i, 'Cancellation'],
  [/\b(gdpr|delete (my|our|all) (data|account|details)|subject access)\b/i, 'Data deletion or privacy'],
  [/\b(solicitor|lawyer|legal|sue|contract terms?|liabilit)/i, 'Legal or contract'],
  [/\b(discount|cheaper|better price|price|pricing|how much|cost)\b/i, 'Pricing question'],
  [/\b(complain|complaint|disgrace|useless|terrible|awful|furious|fed up|ridiculous|unacceptable)/i, 'Unhappy customer'],
];
/** Topics that always go to a person, whatever the model thinks. */
export const humanTopic = (text: string) => HUMAN.find(([re]) => re.test(stripQuoted(text)))?.[1];

/** Outgoing wording that must be read by a person even when an agent is on autopilot. */
export function riskyWording(text: string): string | undefined {
  if (/\b(discount|% off|money[- ]back|refund)\b/i.test(text)) return 'Mentions a discount or refund';
  if (/\b(guarantee[ds]?|promise|we('|’)ll ensure)\b/i.test(text)) return 'Sounds like a promise';
  if (/£\s?\d/.test(text)) return 'Quotes a price';
  if (/\{\{(?!signup_link|calendar_link)[^}]*\}\}|\[[^\]]*(name|company|insert)[^\]]*\]/i.test(text)) return 'Has an unfilled placeholder';
  return undefined;
}
