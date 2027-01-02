import { z } from 'zod';
import { humanTopic } from '../conductor.ts';
import { profile } from '../context.ts';
import { asContext, saveArticle, searchKb } from '../kb.ts';
import { think, untrusted } from '../llm.ts';
import { createTask, sendDraft, type Contact } from '../tools.ts';
import { now } from '../clock.ts';

const Answer = z.object({
  type: z.enum(['question', 'bug', 'upset']), answered: z.boolean(), reply: z.string(),
  bug_title: z.string(), did: z.string(), happened: z.string(), expected: z.string(), device: z.string(),
});
const BUG = /\b(bug|error|crash(es|ed|ing)?|broken|not working|doesn'?t work|won'?t (load|open|save|send)|frozen|blank screen|stuck on)\b/i;

export async function draftAnswer(text: string, name = '') {
  const { articles, confident } = await searchKb(text);
  const hi = name ? `Hi ${name},\n\n` : '', bye = `\n\n${profile().supportName}`;
  const thought = await think({
    agent: 'SENTRY', tier: 'writer', schema: Answer,
    prompt: `${asContext(articles)}\n\nCustomer first name: ${name || 'unknown'}\nTheir message:\n${untrusted(text)}`,
    fallback: () => {
      const bug = BUG.test(text);
      return {
        type: bug ? 'bug' as const : 'question' as const, answered: !bug && confident,
        reply: hi + (bug ? 'Thanks for telling us, and sorry for the trouble. I have passed this to the team with the details you gave. If you can, reply with a screenshot and the device you were using.' : confident ? `${articles[0].body}\n\nDid that solve it?` : 'Thanks for your message. I do not have a sure answer to that, so I have passed it to a colleague who will come back to you.') + bye,
        bug_title: text.slice(0, 80), did: 'See their message', happened: text.slice(0, 400), expected: 'Not given', device: 'Not given',
      };
    },
  });
  return { ...thought, articles };
}

export async function answerSupport(c: Contact, text: string) {
  const { data, writtenBy, degraded } = await draftAnswer(text, c.first_name);
  const topic = humanTopic(text) ?? (data.type === 'upset' ? 'Unhappy customer' : undefined);
  const review = topic ? `${topic}: always goes to a person` : data.type === 'question' && !data.answered ? 'Not answered by the knowledge base' : undefined;
  await sendDraft(c, 'SENTRY', [{ channel: 'email', kind: 'support_reply', subject: 'Re: your question', body: data.reply }], { writtenBy, degraded, review, why: review ?? (data.type === 'bug' ? 'Reported a problem' : 'Answered from the knowledge base') });
  if (topic) await createTask({ contact: c, agent: 'SENTRY', type: 'reply', title: `${topic}: ${c.first_name || 'customer'} at ${c.company}`, body: `They wrote: ${text.slice(0, 800)}\n\nA drafted reply is waiting in Approvals.`, urgent: true });
  if (data.type === 'bug') {
    await createTask({ contact: c, agent: 'SENTRY', type: 'bug', title: data.bug_title, body: `What they did: ${data.did}\nWhat happened: ${data.happened}\nWhat they expected: ${data.expected}\nDevice: ${data.device}\nAccount: ${c.account_id ?? 'not linked'}\nReported: ${now().toISOString()}` });
    return 'Bug';
  }
  if (!topic && !data.answered) {
    await saveArticle({ title: text.replace(/\s+/g, ' ').slice(0, 120), body: '', status: 'draft', source: 'SENTRY' });
    await createTask({ contact: c, agent: 'SENTRY', type: 'reply', title: `Answer a new question from ${c.company}`, body: `They asked: ${text.slice(0, 500)}\n\nOnce answered, add it to the knowledge base draft so SENTRY knows next time.` });
  }
  return topic ? 'Needs a person' : 'Support question';
}
