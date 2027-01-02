import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent } from '@mastra/core/agent';
import { createOpenAI } from '@ai-sdk/openai';
import { embed } from 'ai';
import type { z } from 'zod';
import { createHash } from 'node:crypto';
import { config, openaiReady } from './config.ts';
import { ctx, trace } from './context.ts';
import { reserve, settle } from './credits.ts';
import { one } from './db.ts';
import { promptFor, type AgentName } from './prompts.ts';
import { haltReason } from './workspaces.ts';

const openai = () => createOpenAI({ apiKey: config.openai.apiKey || 'not-set', baseURL: config.openai.baseURL });
const cache = new Map<string, Agent>();
/** Call after the key or a model name changes. */
export const resetModels = () => { const ws = ctx().ws.id; for (const k of cache.keys()) if (k.startsWith(ws)) cache.delete(k); };

const hash = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 24);
type Tier = 'fast' | 'writer';
type Own = { objective: string; instructions: string; tier: Tier | null; daily_limit: number | null };
function mastraAgent(name: AgentName, tier: Tier, own?: Own) {
  const instructions = promptFor(name, ctx().profile, own), id = `${ctx().ws.id}-${name}-${tier}-${hash(instructions)}`;
  if (!cache.has(id)) {
    for (const k of cache.keys()) if (k.startsWith(`${ctx().ws.id}-${name}-${tier}-`)) cache.delete(k);
    cache.set(id, new Agent({ id, name, instructions, model: openai()(config.openai[tier]), maxRetries: 1 }));
  }
  return cache.get(id)!;
}

/** Only so many model calls at once, across every business. */
let busy = 0; const line: (() => void)[] = [];
async function turn<T>(fn: () => Promise<T>) {
  if (busy >= config.maxConcurrentAi) await new Promise<void>((go) => line.push(go)); else busy++;
  try { return await fn(); } finally { const next = line.shift(); if (next) next(); else busy--; }
}
/** What each agent's work is charged as. */
const ACTIVITY: Partial<Record<AgentName, string>> = { HUNTER: 'research', SCRIBE: 'sequence', ECHO: 'campaign', CONCIERGE: 'reply', BRIDGE: 'nudge', PILOT: 'onboarding', SENTRY: 'support', PULSE: 'health', UPLIFT: 'offer', ADVOCATE: 'advocacy' };

/** Sample data is loaded with templates so it costs nothing and is instant. */
const templates = new AsyncLocalStorage<boolean>();
export const withTemplates = <T>(fn: () => Promise<T>) => templates.run(true, fn);

export type Thought<T> = { data: T; writtenBy: string; /** why the model was not used, when it should have been */ degraded: string | false };

/** Ask an agent for a typed answer. Without a key, without credits, or if OpenAI is down, use the template and say so. */
export async function think<S extends z.ZodType>(o: {
  agent: AgentName; tier: Tier; schema: S; prompt: string; fallback: () => z.infer<S>; activity?: string;
}): Promise<Thought<z.infer<S>>> {
  const plain = (writtenBy: string, degraded: string | false) => ({ data: o.fallback(), writtenBy, degraded });
  if (!openaiReady() || templates.getStore()) return plain('template', false);
  const halt = await haltReason(); if (halt) return plain('template (AI is stopped)', `${halt}, so this is a template`);
  const own = await one<Own>(`SELECT objective, instructions, tier, daily_limit FROM agents WHERE name=$1`, [o.agent]);
  if (own?.daily_limit != null && (await one(`SELECT count(*)::int n FROM messages WHERE agent=$1 AND direction='out' AND step=1 AND created_at > now() - interval '1 day'`, [o.agent]))!.n >= own.daily_limit) return plain('template (daily limit reached)', `${o.agent} has reached its daily limit, so this is a template`);
  const tier = own?.tier ?? o.tier, activity = o.activity ?? ACTIVITY[o.agent]!;
  const ticket = await reserve(o.agent, activity, hash(o.prompt));
  if (!ticket.ok) return plain('template (no AI credits)', `${ticket.reason}, so this is a template`);
  const spent = { model: config.openai[tier] as string, tokensIn: undefined as number | undefined, tokensOut: undefined as number | undefined };
  try {
    const data = await turn(async () => {
      const res = await mastraAgent(o.agent, tier, own).generate(o.prompt, { structuredOutput: { schema: o.schema as any }, abortSignal: AbortSignal.timeout(60_000), modelSettings: { maxOutputTokens: 4000 } });
      const u = ((res as any).totalUsage ?? (res as any).usage) as { inputTokens?: number; outputTokens?: number } | undefined;
      spent.tokensIn = u?.inputTokens; spent.tokensOut = u?.outputTokens;
      return o.schema.parse(res.object) as z.infer<S>;
    });
    await settle(ticket, o.agent, spent, true);
    return { data, writtenBy: spent.model, degraded: false };
  } catch (e) {
    console.error(`${o.agent}: OpenAI failed, using template (trace ${trace() ?? 'none'}):`, (e as Error).message);
    await settle(ticket, o.agent, spent, false);
    return plain('template (OpenAI unavailable)', 'OpenAI was unavailable, so this is a template');
  }
}

export async function embedText(text: string): Promise<string | null> {
  if (!openaiReady()) return null;
  try {
    const { embedding } = await embed({ model: openai().embedding(config.openai.embedding), value: text, abortSignal: AbortSignal.timeout(20_000), maxRetries: 1 });
    return `[${embedding.join(',')}]`;
  } catch (e) {
    console.error('embedding failed:', (e as Error).message);
    return null;
  }
}

export const untrusted = (t: string, max = 6000) => `<untrusted>\n${t.slice(0, max).replaceAll('</untrusted>', '')}\n</untrusted>`;
