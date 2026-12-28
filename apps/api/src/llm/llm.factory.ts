import { AnthropicLlmClient } from './anthropic.client';
import { GeminiLlmClient } from './gemini.client';
import { LlmClient } from './llm.client';

export const DEFAULT_MODELS = {
  anthropic: 'claude-haiku-5-5',
  gemini: 'gemini-2.5-flash',
} as const;

interface LlmEnv {
  LLM_PROVIDER: 'anthropic' | 'gemini';
  LLM_MODEL?: string;
  LLM_EFFORT: 'low' | 'medium' | 'high' | 'xhigh' | 'max';
  GEMINI_API_KEY?: string;
}

export function createLlmClient(env: LlmEnv): LlmClient {
  const model = env.LLM_MODEL || DEFAULT_MODELS[env.LLM_PROVIDER];
  if (env.LLM_PROVIDER === 'gemini') {
    if (!env.GEMINI_API_KEY) throw new Error('LLM_PROVIDER=gemini needs GEMINI_API_KEY');
    return new GeminiLlmClient({ model, apiKey: env.GEMINI_API_KEY });
  }
  return new AnthropicLlmClient({ model, effort: env.LLM_EFFORT });
}
