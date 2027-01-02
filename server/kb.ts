import { embedText } from './llm.ts';
import { ctx } from './context.ts';
import { hasVector, one, q } from './db.ts';

export type Article = { id: string; title: string; body: string; score: number };

/** Search published articles: by meaning when OpenAI and pgvector are there, otherwise by words. */
export async function searchKb(question: string, limit = 4): Promise<{ articles: Article[]; confident: boolean }> {
  const v = hasVector ? await embedText(question) : null;
  if (v) {
    const articles = await q<Article>(
      `SELECT id, title, body, 1 - (embedding <=> $1::vector) AS score FROM kb_articles WHERE status='published' AND embedding IS NOT NULL ORDER BY embedding <=> $1::vector LIMIT $2`, [v, limit]);
    if (articles.length) return { articles, confident: articles[0].score > 0.35 };
  }
  // Share of the question's meaningful words found in the article; title matches count extra.
  const articles = await q<Article>(
    `WITH w AS (SELECT DISTINCT unnest(tsvector_to_array(to_tsvector('english', $1))) AS l), n AS (SELECT greatest(count(*),1) AS n FROM w)
     SELECT a.id, a.title, a.body,
       ((SELECT count(*) FROM w WHERE l = ANY(tsvector_to_array(a.tsv)))::float / n.n
        + 0.5 * (SELECT count(*) FROM w WHERE l = ANY(tsvector_to_array(to_tsvector('english', a.title))))::float / n.n) AS score
     FROM kb_articles a, n WHERE a.status='published' ORDER BY score DESC, length(a.body) LIMIT $2`, [question, limit]);
  return { articles: articles.filter((a) => a.score > 0), confident: (articles[0]?.score ?? 0) >= 0.7 };
}

export async function saveArticle(a: { id?: string; slug?: string; title: string; body: string; status: string; source?: string }) {
  const row = a.id
    ? await one(`UPDATE kb_articles SET title=$2, body=$3, status=$4, updated_at=now() WHERE id=$1 RETURNING id`, [a.id, a.title, a.body, a.status])
    : await one(`INSERT INTO kb_articles (slug,title,body,status,source) VALUES ($1,$2,$3,$4,$5) ON CONFLICT (workspace_id, slug) DO NOTHING RETURNING id`, [a.slug ?? null, a.title, a.body, a.status, a.source ?? 'team']);
  if (row && hasVector) {
    const v = await embedText(`${a.title}\n${a.body}`);
    await q(`UPDATE kb_articles SET embedding=$2::vector WHERE id=$1`, [row.id, v]);
  }
  return row?.id as string | undefined;
}
/** Fill in embeddings for articles saved before OpenAI was connected. */
export async function backfillEmbeddings() {
  if (!hasVector) return;
  for (const a of await q(`SELECT id,title,body FROM kb_articles WHERE embedding IS NULL`)) {
    const v = await embedText(`${a.title}\n${a.body}`);
    if (!v) return;
    await q(`UPDATE kb_articles SET embedding=$2::vector WHERE id=$1`, [a.id, v]);
  }
}
export const asContext = (a: Article[]) => `ARTICLES\n${a.map((x) => `## ${x.title}\n${x.body}`).join('\n\n') || '(none found)'}`;

// Facts taken from heyteam.ai on 28 December 2026. Check them when the site changes.
const START: [string, string][] = [
  ['What is HeyTeam?', 'HeyTeam is job management software for UK service businesses, including commercial cleaning, trades and facilities management. You can organise your crew, keep track of jobs, send quotes and invoices, and follow up on payments from your phone or computer.'],
  ['Do I have to pay to start?', 'No. The Free plan is free forever and needs no credit card. You can move to a paid plan later if you need more.'],
  ['What does the Free plan include?', 'The Free plan includes 1 admin, up to 10 workers, 3 managed sites, 10 new jobs a month, 3 quotes and 3 invoices a month, 5 AI quote drafts in total and app job offers.'],
  ['What does the Growth plan include?', 'Growth is £29 a month including VAT. It includes 1 admin, up to 25 workers, 10 managed sites, unlimited jobs, customers, quotes and invoices, 25 AI quote drafts a month and a basic customer portal.'],
  ['What does the Pro plan include?', 'Pro is £99 a month including VAT. It includes 2 admins, up to 50 workers, 20 managed sites, unlimited jobs and invoices, 100 AI quote drafts a month, Auto Cover, the advanced customer portal, timesheets and leave.'],
  ['Is there an annual plan?', 'Yes. With annual billing you pay for 10 months up front and get 2 months free.'],
  ['Do you charge per worker?', 'No. Plans are priced per business, not per worker. Each plan has a limit on how many workers you can add.'],
  ['How do I offer a shift or job to my crew?', 'Create the job, then offer it to the people on your list. They get the offer in the app, or by text message if you have turned that on, and you can see who has accepted.'],
  ['Does it work for subcontractors?', 'Yes. Subcontractors can use the HeyTeam app or, where you have turned it on, reply to a text message offer. They need to opt in to texts first.'],
  ['Do my workers need to download the app?', 'They can use the HeyTeam app, or reply to an optional text message offer where you have turned that on. App notifications have no text charge.'],
  ['Can HeyTeam guarantee a shift is covered?', 'No. Offers go to people on your own list and someone still has to accept. Offers nobody has taken are shown clearly so you can try the next person.'],
  ['What is Auto Cover?', 'Auto Cover offers the work again automatically when someone cancels, using your own list and your rules. It is part of the Pro plan. A worker still has to accept.'],
  ['How do text messages work?', 'Texts are optional and use credits, charged per message segment. Workers must opt in, and you set a spending cap before any text is sent. App notifications have no text charge.'],
  ['What is a managed site?', 'A managed site is a regular location you look after on an ongoing basis, such as an office on a cleaning contract. One-off addresses do not count.'],
  ['How do I add a new site?', 'Add the site to your account with its address and access notes, then choose it when you create a job. Each plan has a limit on managed sites: 3 on Free, 10 on Growth and 20 on Pro.'],
  ['Can I speak a quote instead of typing it?', 'Yes. Speak the job details and HeyTeam turns them into a draft quote. You check and edit every line before it goes to the customer.'],
  ['How do invoices and payment reminders work?', 'You can create an invoice from completed work and send payment reminders that you have approved. Reminders prompt customers to pay but cannot make them pay.'],
  ['What does Charlie do?', 'Charlie is the assistant inside HeyTeam. It handles routine admin such as chasing quotes, invoice reminders and cover alerts, under rules you set. You can pause it at any time.'],
  ['Can my customers see job progress?', 'Yes. The customer portal lets customers review quotes and see progress. It is included from the Growth plan.'],
  ['Can workers add photos and notes?', 'Yes. Assigned workers and subcontractors can add updates, notes and before and after photos to a job.'],
  ['Does HeyTeam track timesheets and leave?', 'Yes, on the Pro plan. You can track hours and team leave alongside your jobs.'],
  ['Can I set up regular or recurring jobs?', 'Yes. HeyTeam supports recurring work, with repeat visits and schedules.'],
  ['Can I use HeyTeam if I work on my own?', 'Yes. You can keep customers, jobs, quotes and invoices together and add workers later.'],
  ['Can you help me get set up?', 'Yes. You can start on your own in minutes, or email hello@heyteam.ai and we will give you a hand. Larger or multi-site teams can book a call with us.'],
  ['How do I send you my crew list?', 'Please upload it securely inside your account. Never send a list of workers or customers by email.'],
  ['Who can see my crew and customers?', 'Your contacts stay yours. HeyTeam does not sell your data or share your crew or customers. Trusted providers such as hosting and message delivery process data under contract.'],
  ['How do I sign up or log in?', 'Sign up at portal.heyteam.ai/signup and log in at portal.heyteam.ai/auth.'],
  ['Who can see and edit jobs?', 'You can invite colleagues and choose who can see and edit jobs.'],
  ['How do I contact support?', 'Email hello@heyteam.ai or message us in the app.'],
  ['Does HeyTeam plan shifts with AI?', 'AI-assisted planning is not available yet. The website lists it as coming soon.'],
];
/** The starting articles are about HeyTeam, so only its own business gets them. */
export async function seedKb() {
  if (!ctx().ws.legacy) return;
  if (await one(`SELECT 1 FROM kb_articles LIMIT 1`)) return;
  for (const [title, body] of START) await saveArticle({ slug: title.toLowerCase().replace(/[^a-z0-9]+/g, '-'), title, body, status: 'published', source: 'heyteam.ai' });
}
