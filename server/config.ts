import 'dotenv/config';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import YAML from 'yaml';
import { z } from 'zod';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

function resolveDir(value: string | undefined, fallback: string): string {
  const dir = path.resolve(ROOT, value && value.trim() ? value : fallback);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const apiKey = process.env.ANTHROPIC_API_KEY?.trim() ?? '';

export const env = {
  llmMode: (process.env.LLM_MODE?.trim() || (apiKey ? 'real' : 'mock')) as 'real' | 'mock',
  workspaceDir: resolveDir(process.env.WORKSPACE_DIR, 'workspace'),
  dataDir: resolveDir(process.env.DATA_DIR, 'data'),
  configDir: path.resolve(ROOT, process.env.CONFIG_DIR || 'config'),
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: Number(process.env.PORT || 8787),
  panelPassword: process.env.PANEL_PASSWORD ?? '',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID?.trim() ?? '',
  telegramApiBase: process.env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org',
  openaiKey: process.env.OPENAI_API_KEY?.trim() ?? '',
  geminiKey: process.env.GEMINI_API_KEY?.trim() ?? '',
  openaiBase: process.env.OPENAI_BASE_URL?.trim() || 'https://api.openai.com/v1',
  geminiBase: process.env.GEMINI_BASE_URL?.trim() || 'https://generativelanguage.googleapis.com/v1beta',
  imageMode: (process.env.IMAGE_MODE?.trim()
    || (process.env.OPENAI_API_KEY?.trim() || process.env.GEMINI_API_KEY?.trim() ? 'real' : 'mock')) as 'real' | 'mock',
};

const PolicySchema = z.object({
  web: z.object({
    max_searches_per_call: z.number().int().min(1).max(20),
    max_fetches_per_call: z.number().int().min(1).max(20),
    blocked_domains: z.array(z.string()),
  }),
  disk: z.object({ min_free_gb: z.number().min(0) }),
  waluta: z.object({ usd_pln: z.number().positive() }),
  limits: z.object({
    max_steps_per_turn: z.number().int().positive(),
    max_tool_calls_per_step: z.number().int().positive(),
    max_file_read_bytes: z.number().int().positive(),
    max_file_write_bytes: z.number().int().positive(),
    delegation_depth: z.number().int().min(0),
  }),
  memory: z.object({
    keep_recent: z.number().int().positive(),
    summarize_when_over: z.number().int().positive(),
  }),
  approvals: z.object({ expire_hours: z.number().positive() }),
});
export type Policy = z.infer<typeof PolicySchema>;

const PriceSchema = z.object({
  input: z.number(), output: z.number(), cache_write: z.number(), cache_read: z.number(),
});
const PricingSchema = z.object({ models: z.record(z.string(), PriceSchema), default: PriceSchema, web_search_usd: z.number().min(0).default(0.01) });
export type Price = z.infer<typeof PriceSchema>;

/** Czytane przy każdym użyciu, żeby zmiany w plikach działały bez restartu. */
export function policy(): Policy {
  const raw = YAML.parse(fs.readFileSync(path.join(env.configDir, 'policy.yaml'), 'utf8'));
  return PolicySchema.parse(raw);
}

export function pricing(): z.infer<typeof PricingSchema> {
  const raw = YAML.parse(fs.readFileSync(path.join(env.configDir, 'pricing.yaml'), 'utf8'));
  return PricingSchema.parse(raw);
}

const ProviderSchema = z.enum(['openai', 'gemini']);
const RouteSchema = z.object({ provider: ProviderSchema, model: z.string().min(1), quality: z.enum(['low', 'medium', 'high']).optional() });
const QualitySchema = z.object({ draft: RouteSchema, standard: RouteSchema, high: RouteSchema });
const ImagesSchema = z.object({
  max_attempts: z.number().int().min(1).max(10),
  pass_score: z.number().int().min(1).max(10),
  judge_model: z.string().min(1),
  daily_budget_usd: z.number().positive(),
  routes: z.object({ sketch: QualitySchema, sales: QualitySchema, text_heavy: QualitySchema }),
  fallback: z.object({ openai: RouteSchema, gemini: RouteSchema }),
  prices_usd: z.record(z.string(), z.number().min(0)),
  default_price_usd: z.number().min(0),
  charts: z.object({ width: z.number().int(), height: z.number().int(), background: z.string(), colors: z.array(z.string()).min(1) }),
});
export type ImagesConfig = z.infer<typeof ImagesSchema>;
export type ImageRoute = z.infer<typeof RouteSchema>;

export function imagesConfig(): ImagesConfig {
  const raw = YAML.parse(fs.readFileSync(path.join(env.configDir, 'images.yaml'), 'utf8'));
  return ImagesSchema.parse(raw);
}
