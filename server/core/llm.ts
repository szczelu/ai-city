import Anthropic from '@anthropic-ai/sdk';
import { env } from '../config.ts';
import { mockCreateMessage } from './mockLlm.ts';

export type Effort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmRequest {
  agentId: string;
  model: string;
  system: string;
  messages: Anthropic.Beta.BetaMessageParam[];
  tools: Anthropic.Beta.BetaToolUnion[];
  effort: Effort;
  maxTokens: number;
  /** Wymuszony format odpowiedzi (structured outputs, JSON Schema). */
  jsonSchema?: Record<string, unknown>;
}

let client: Anthropic | null = null;
const getClient = () => (client ??= new Anthropic());

/** Modele z serwerowym fallbackiem po odmowie (beta server-side-fallback-2026-07-01). */
const FALLBACK_MODELS = /^claude-(opus-5-5|opus-5|sonnet-5-5|fable-5)/;

export const isMock = () => env.llmMode === 'mock';

export async function createMessage(req: LlmRequest, signal: AbortSignal): Promise<Anthropic.Beta.BetaMessage> {
  if (isMock()) return mockCreateMessage(req, signal);
  const useFallback = FALLBACK_MODELS.test(req.model);
  return getClient().beta.messages.create({
    model: req.model,
    max_tokens: req.maxTokens,
    // Stały prompt systemowy + stała lista narzędzi = trafienia w cache promptu (taniej).
    system: [{ type: 'text', text: req.system }],
    messages: req.messages,
    ...(req.tools.length ? { tools: req.tools } : {}),
    output_config: {
      effort: req.effort,
      ...(req.jsonSchema ? { format: { type: 'json_schema' as const, schema: req.jsonSchema } } : {}),
    },
    cache_control: { type: 'ephemeral' },
    ...(useFallback ? { betas: ['server-side-fallback-2026-07-01'], fallbacks: 'default' as const } : {}),
  }, { signal });
}
