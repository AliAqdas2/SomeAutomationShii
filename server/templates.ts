// What makes one business different from another. The engine has no business in it; everything specific lives in a profile.
// A profile is edited as a draft and only affects the agents once a person publishes it.
import { z } from 'zod';

const s = (n = 300) => z.string().trim().max(n);
const Step = z.object({ key: s(40).min(1), label: s(120).min(1), next: s(200).min(1), why: s(200), event: s(80).min(1), min: z.number().int().min(1).max(1000).default(1) });
const Trigger = z.object({ feature: s(80).min(1), event: s(80).min(1), atLeast: z.number().int().min(1).max(10000), windowDays: z.number().int().min(1).max(365), coolOffDays: z.number().int().min(1).max(730), did: s(200).min(1), benefit: s(400).min(1), subject: s(120).min(1) });
export const ProfileSchema = z.object({
  template: z.enum(['heyteam', 'inspect360', 'generic']),
  businessName: s(120).min(1), legalName: s(160).default(''), website: s(200).default(''), country: z.string().length(2), sector: s(120).default(''),
  /** One line: what the business sells and to whom. */
  product: s(400).default(''),
  goal: z.enum(['signup', 'demo', 'enquiry', 'quotation', 'onboarding', 'renewals', 'custom']).default('signup'), goalText: s(300).default(''),
  signer: s(80).default(''), teamName: s(80).default(''), supportName: s(80).default(''), voice: s(600).default(''),
  facts: z.array(s(300).min(1)).max(40),
  fit: z.object({ words: z.array(s(60).min(1)).max(20), sizeMin: z.number().int().min(1), sizeMax: z.number().int().max(100000), titles: z.array(s(60).min(1)).max(20), signals: s(400).default(''), exclude: z.array(s(120).min(1)).max(200) }),
  outreach: z.object({ subject: s(120), problem: s(400), offer: s(400), followup: s(500), lastPoint: s(200), linkedin: s(250) }),
  activation: z.object({ steps: z.array(Step).max(10), needs: z.array(s(40)).max(10), means: s(200) }),
  /** Every event type this business accepts, and the built-in meaning of the ones that have one. */
  events: z.object({ types: z.array(s(80).regex(/^[a-z0-9_.-]+$/)).max(60), map: z.record(s(80), z.enum(['account.created', 'plan.upgraded', 'plan.downgraded'])) }),
  health: z.object({ login: z.array(s(80)), use: z.array(s(80)), offer: z.array(s(80)), reply: z.array(s(80)), paperwork: z.array(s(80)), useWord: s(40) }),
  triggers: z.array(Trigger).max(20),
  escalation: s(200).default(''),
});
export type Profile = z.infer<typeof ProfileSchema>;
export type Trigger = Profile['triggers'][number];

const heyteam: Profile = {
  template: 'heyteam', businessName: 'HeyTeam', legalName: '', website: 'https://heyteam.ai', country: 'GB', sector: 'Commercial cleaning',
  product: 'UK job management software for service businesses such as commercial cleaning firms', goal: 'signup', goalText: '',
  signer: 'Nadeem', teamName: 'The HeyTeam team', supportName: 'HeyTeam support', voice: 'Warm, direct and practical. One idea per piece.',
  facts: [
    'A supervisor can offer a shift or job to their own crew in the app, or by optional text message, and see who accepts.',
    'HeyTeam cannot guarantee a job will be filled; a worker still has to accept.',
    'The basic account is free forever and needs no credit card.',
    'Customer details, site notes, photos and updates are kept on the job.',
    'Quotes can be spoken and turned into an editable draft; the user checks it before sending.',
    'Auto Cover (offers work again automatically when someone cancels) is part of the Pro plan.',
    'We can help people get set up.',
  ],
  fit: { words: ['clean'], sizeMin: 15, sizeMax: 150, titles: ['owner', 'director', 'founder', 'operations', 'area manager'], exclude: [],
    signals: 'new contracts, hiring cleaners, new sites, cover problems. Rate how likely they struggle to find shift cover' },
  outreach: {
    subject: '5am sick calls', problem: 'when someone calls in sick at 5am, how are your supervisors finding cover right now? For most firms it is a WhatsApp group and a lot of phone calls.',
    offer: 'HeyTeam lets a supervisor offer the shift to their own crew in one go and see who has said yes. The basic account is free and we can help you set it up.',
    followup: 'One thing supervisors tell us they want is to see at a glance who has accepted, instead of scrolling back through a group chat.\n\nIf that sounds familiar, you can try it free here: {{signup_link}}',
    lastPoint: 'finding cover', linkedin: 'I run HeyTeam. We help cleaning firms offer shifts to their own crew and see who has accepted. Good to connect.',
  },
  activation: {
    means: 'Offered a real job and a worker replied', needs: ['offer', 'reply'],
    steps: [
      { key: 'company', label: 'Company details added', next: 'Add your business name and your sites', why: 'so jobs show up in the right place', event: 'company.updated', min: 1 },
      { key: 'crew', label: '3 or more workers added', next: 'Add at least three people from your crew', why: 'so there is someone to offer a shift to', event: 'worker.added', min: 3 },
      { key: 'job', label: 'First job created', next: 'Create your first job with a customer, site, date and time', why: 'so you have something real to offer', event: 'job.created', min: 1 },
      { key: 'offer', label: 'First job offered to crew', next: 'Offer that job to your crew', why: 'so you can see who says yes without ringing round', event: 'job.offered', min: 1 },
      { key: 'reply', label: 'First worker reply received', next: 'Ask one of your crew to open the app and answer the offer', why: 'so you can see an accepted shift for yourself', event: 'job.offer_replied', min: 1 },
    ],
  },
  events: {
    types: ['account.created', 'company.updated', 'worker.added', 'job.created', 'job.offered', 'job.offer_replied', 'job.reoffered_manually', 'quote.sent', 'invoice.sent', 'user.login', 'plan.upgraded', 'plan.downgraded'],
    map: { 'account.created': 'account.created', 'plan.upgraded': 'plan.upgraded', 'plan.downgraded': 'plan.downgraded' },
  },
  health: { login: ['user.login'], use: ['job.created'], offer: ['job.offered'], reply: ['job.offer_replied'], paperwork: ['quote.sent', 'invoice.sent'], useWord: 'Jobs' },
  triggers: [
    { feature: 'Auto Cover', event: 'job.reoffered_manually', atLeast: 3, windowDays: 30, coolOffDays: 90, did: 're-offered a shift by hand {n} times this month after someone dropped out', benefit: 'Auto Cover offers the shift to the next people on your list for you when someone cancels. It is part of the Pro plan.', subject: 'Less ringing round when someone drops out' },
    { feature: 'More AI quote drafts', event: 'quote.sent', atLeast: 10, windowDays: 30, coolOffDays: 90, did: 'sent {n} quotes this month', benefit: 'You can speak the job details and get a draft quote to check, instead of typing each one. Paid plans include more of these every month.', subject: 'Less typing on quotes' },
  ],
  escalation: '',
};

/** Event names and the activation point are suggestions from the specification. Agree them with the Inspect360 team before going live. */
const inspect360: Profile = {
  template: 'inspect360', businessName: 'Inspect360', legalName: '', website: '', country: 'GB', sector: 'Property inspection',
  product: 'software for carrying out inspections and producing inspection reports', goal: 'demo', goalText: '',
  signer: 'Nadeem', teamName: 'The Inspect360 team', supportName: 'Inspect360 support', voice: 'Clear, practical and professional.',
  facts: ['Inspect360 is software for carrying out inspections and generating inspection reports.'],
  fit: { words: ['property', 'letting', 'housing', 'inspection'], sizeMin: 5, sizeMax: 250, titles: ['owner', 'director', 'founder', 'operations', 'property manager', 'lettings manager'], exclude: [], signals: 'growing portfolios, hiring inspectors or property managers, new contracts. Rate how likely inspections and reports take up a lot of their time' },
  outreach: {
    subject: 'Inspection reports', problem: 'how is your team putting inspection reports together at the moment?',
    offer: 'Inspect360 is software for carrying out inspections and generating the reports.',
    followup: 'If writing up reports after each visit is taking longer than it should, I am happy to show you how Inspect360 handles it: {{calendar_link}}',
    lastPoint: 'writing up inspections', linkedin: 'I work on Inspect360, software for inspections and inspection reports. Good to connect.',
  },
  activation: {
    means: 'Completed a first inspection and generated its report', needs: ['inspection', 'report'],
    steps: [
      { key: 'property', label: 'First property added', next: 'Add your first property', why: 'so there is somewhere to inspect', event: 'property.added', min: 1 },
      { key: 'inspection', label: 'First inspection completed', next: 'Complete your first inspection', why: 'so you can see how it works on a real visit', event: 'inspection.completed', min: 1 },
      { key: 'report', label: 'First report generated', next: 'Generate the report for that inspection', why: 'so you have something finished to share', event: 'report.generated', min: 1 },
    ],
  },
  events: {
    types: ['account.created', 'property.added', 'inspection.completed', 'report.generated', 'allowance.near_limit', 'units.added', 'user.login', 'plan.upgraded', 'plan.downgraded'],
    map: { 'account.created': 'account.created', 'plan.upgraded': 'plan.upgraded', 'plan.downgraded': 'plan.downgraded' },
  },
  health: { login: ['user.login'], use: ['inspection.completed'], offer: [], reply: [], paperwork: ['report.generated'], useWord: 'Inspections' },
  triggers: [
    { feature: 'A larger inspection allowance', event: 'allowance.near_limit', atLeast: 1, windowDays: 30, coolOffDays: 90, did: 'came close to your inspection allowance this month', benefit: 'A larger plan includes more inspections, so you do not have to hold any back.', subject: 'Your inspection allowance' },
  ],
  escalation: '',
};

export const genericProfile = (businessName: string): Profile => ({
  template: 'generic', businessName, legalName: '', website: '', country: 'GB', sector: '', product: '', goal: 'enquiry', goalText: '',
  signer: '', teamName: `The ${businessName} team`, supportName: `${businessName} support`, voice: '', facts: [],
  fit: { words: [], sizeMin: 5, sizeMax: 250, titles: ['owner', 'director', 'founder', 'manager'], exclude: [], signals: '' },
  outreach: { subject: '', problem: '', offer: '', followup: '', lastPoint: '', linkedin: '' },
  activation: { steps: [], needs: [], means: '' },
  events: { types: ['account.created', 'user.login', 'plan.upgraded', 'plan.downgraded'], map: { 'account.created': 'account.created', 'plan.upgraded': 'plan.upgraded', 'plan.downgraded': 'plan.downgraded' } },
  health: { login: ['user.login'], use: [], offer: [], reply: [], paperwork: [], useWord: 'Activity' }, triggers: [], escalation: '',
});
export const TEMPLATES = { heyteam, inspect360 };
export const templateFor = (t: string, name: string): Profile => structuredClone(t === 'heyteam' ? heyteam : t === 'inspect360' ? { ...inspect360, businessName: name } : genericProfile(name));

/** What is still missing before agents can write for this business. */
export function profileGaps(p: Profile): string[] {
  return ([[p.product, 'Say what the business sells'], [p.signer, 'Add the name messages are signed with'], [p.facts.length, 'Add at least one approved fact'], [p.outreach.problem, 'Add the question outreach opens with'], [p.outreach.offer, 'Add the one-line offer'], [p.outreach.subject, 'Add an email subject'], [p.fit.words.length, 'Describe the ideal customer'], [p.legalName, 'Add the legal name of the business']] as [unknown, string][]).filter(([ok]) => !ok).map(([, m]) => m);
}
