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
  agentsDir: path.join(ROOT, 'agents'),
  configDir: path.join(ROOT, 'config'),
  host: process.env.HOST?.trim() || '127.0.0.1',
  port: Number(process.env.PORT || 8787),
  panelPassword: process.env.PANEL_PASSWORD ?? '',
  telegramToken: process.env.TELEGRAM_BOT_TOKEN?.trim() ?? '',
  telegramChatId: process.env.TELEGRAM_CHAT_ID?.trim() ?? '',
  telegramApiBase: process.env.TELEGRAM_API_BASE?.trim() || 'https://api.telegram.org',
};

const PolicySchema = z.object({
  budget: z.object({
    daily_warn_pln: z.number().positive(),
    daily_hard_pln: z.number().positive(),
    usd_pln: z.number().positive(),
    call_reserve_pln: z.number().min(0),
  }),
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
const PricingSchema = z.object({ models: z.record(z.string(), PriceSchema), default: PriceSchema });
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
