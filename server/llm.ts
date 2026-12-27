import { AsyncLocalStorage } from 'node:async_hooks';
import { Agent } from '@mastra/core/agent';
import { createOpenAI } from '@ai-sdk/openai';
import { embed } from 'ai';
import type { z } from 'zod';
import { config, openaiReady } from './config.ts';
import { AGENTS, type AgentName } from './prompts.ts';

const openai = () => createOpenAI({ apiKey: config.openai.apiKey || 'not-set', baseURL: config.openai.baseURL });
const cache = new Map<string, Agent>();
/** Call after the key or a model name changes. */
export const resetModels = () => cache.clear();

function mastraAgent(name: AgentName, tier: 'fast' | 'writer') {
  const id = `${name}-${tier}`;
  if (!cache.has(id)) cache.set(id, new Agent({ id, name, instructions: AGENTS[name].prompt, model: openai()(config.openai[tier]), maxRetries: 1 }));
  return cache.get(id)!;
}

/** Sample data is loaded with templates so it costs nothing and is instant. */
const templates = new AsyncLocalStorage<boolean>();
export const withTemplates = <T>(fn: () => Promise<T>) => templates.run(true, fn);

export type Thought<T> = { data: T; writtenBy: string; /** the model was expected but unavailable */ degraded: boolean };

/** Ask an agent for a typed answer. Without a key, or if OpenAI is down, use the template and say so. */
export async function think<S extends z.ZodType>(o: {
  agent: AgentName; tier: 'fast' | 'writer'; schema: S; prompt: string; fallback: () => z.infer<S>;
}): Promise<Thought<z.infer<S>>> {
  if (!openaiReady() || templates.getStore()) return { data: o.fallback(), writtenBy: 'template', degraded: false };
  try {
    const res = await mastraAgent(o.agent, o.tier).generate(o.prompt, {
      structuredOutput: { schema: o.schema as any },
      abortSignal: AbortSignal.timeout(60_000),
    });
    return { data: o.schema.parse(res.object), writtenBy: config.openai[o.tier], degraded: false };
  } catch (e) {
    console.error(`${o.agent}: OpenAI failed, using template:`, (e as Error).message);
    return { data: o.fallback(), writtenBy: 'template (OpenAI unavailable)', degraded: true };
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
