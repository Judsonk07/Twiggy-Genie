import { createGoogle } from '@ai-sdk/google';
import { createGroq } from '@ai-sdk/groq';
import { createOpenRouter } from '@openrouter/ai-sdk-provider';
import type { LanguageModelV4 } from '@ai-sdk/provider';
import { DomainError } from '@/lib/domain/errors';

const PROVIDERS: Record<string, { key: string; model: (apiKey: string, id: string) => LanguageModelV4 }> = {
  openrouter: { key: 'OPENROUTER_API_KEY', model: (apiKey, id) => createOpenRouter({ apiKey, ...(process.env.OPENROUTER_BASE_URL && { baseURL: process.env.OPENROUTER_BASE_URL }) }).chat(id, { usage: { include: true } }) },
  google: { key: 'GOOGLE_GENERATIVE_AI_API_KEY', model: (apiKey, id) => createGoogle({ apiKey })(id) },
  groq: { key: 'GROQ_API_KEY', model: (apiKey, id) => createGroq({ apiKey })(id) },
};

export type Chosen = { model: LanguageModelV4; label: string };

function fromEnv(prefix: 'LLM' | 'LLM_FALLBACK'): Chosen | null {
  const name = process.env[`${prefix}_PROVIDER`]?.trim().toLowerCase();
  const id = process.env[`${prefix}_MODEL`]?.trim();
  if (!name || !id) return null;
  const provider = Object.hasOwn(PROVIDERS, name) ? PROVIDERS[name] : undefined;
  if (!provider) throw new Error(`${prefix}_PROVIDER must be one of: ${Object.keys(PROVIDERS).join(', ')}.`);
  const apiKey = process.env[provider.key]?.trim();
  return apiKey ? { model: provider.model(apiKey, id), label: `${name}/${id}` } : null;
}

/** Tries the second model whenever a call to the first one cannot be started, for example because of a rate limit. */
export function withFallback(first: LanguageModelV4, second: LanguageModelV4): LanguageModelV4 {
  const either = async <T>(run: (m: LanguageModelV4) => PromiseLike<T>, signal?: AbortSignal): Promise<T> => {
    try {
      return await run(first);
    } catch (error) {
      if (signal?.aborted) throw error;
      console.warn(`${first.modelId} failed, using ${second.modelId}:`, error instanceof Error ? error.message : error);
      return run(second);
    }
  };
  return {
    specificationVersion: 'v4', provider: first.provider, modelId: first.modelId, supportedUrls: first.supportedUrls,
    doGenerate: (options) => either((m) => m.doGenerate(options), options.abortSignal),
    doStream: (options) => either((m) => m.doStream(options), options.abortSignal),
  };
}

export function chooseModel(): Chosen {
  const main = fromEnv('LLM');
  const fallback = fromEnv('LLM_FALLBACK');
  if (main && fallback) return { model: withFallback(main.model, fallback.model), label: main.label };
  const only = main ?? fallback;
  if (!only) throw new DomainError('AGENT_UNAVAILABLE', 'Genie is not connected to a language model right now. Your cart and orders still work.');
  return only;
}
export const agentConfigured = (): boolean => (fromEnv('LLM') ?? fromEnv('LLM_FALLBACK')) !== null;
