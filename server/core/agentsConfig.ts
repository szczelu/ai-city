import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { env } from '../config.ts';

export const AgentSchema = z.object({
  id: z.string().regex(/^[a-z0-9_-]+$/, 'id: tylko małe litery, cyfry, - i _'),
  name: z.string().min(1),
  role: z.string().min(1),
  enabled: z.boolean().default(true),
  model: z.string().min(1),
  effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  max_steps: z.number().int().min(1).max(50).default(10),
  max_tokens: z.number().int().min(1024).max(64000).default(16000),
  color: z.string().default('#ff2a4d'),
  avatar: z.string().default('🤖'),
  personality: z.string().min(1),
  goals: z.array(z.string()).default([]),
  system_prompt: z.string().min(1),
  tools: z.array(z.string()).default([]),
});
export type AgentConfig = z.infer<typeof AgentSchema>;

function fileFor(id: string): string {
  if (!/^[a-z0-9_-]+$/.test(id)) throw new Error('Niepoprawny identyfikator agenta.');
  return path.join(env.agentsDir, `${id}.yaml`);
}

export function listAgents(): AgentConfig[] {
  return fs.readdirSync(env.agentsDir)
    .filter((f) => f.endsWith('.yaml'))
    .sort()
    .map((f) => {
      const id = f.replace(/\.yaml$/, '');
      return parseAgentYaml(id, fs.readFileSync(path.join(env.agentsDir, f), 'utf8'));
    });
}

export function getAgent(id: string): AgentConfig {
  const file = fileFor(id);
  if (!fs.existsSync(file)) throw new Error(`Nie ma agenta "${id}".`);
  return parseAgentYaml(id, fs.readFileSync(file, 'utf8'));
}

export function getAgentYaml(id: string): string {
  return fs.readFileSync(fileFor(id), 'utf8');
}

export function parseAgentYaml(id: string, text: string, knownTools?: string[]): AgentConfig {
  let raw: unknown;
  try { raw = YAML.parse(text); } catch (e: any) { throw new Error(`Błąd składni YAML: ${e.message}`); }
  const res = AgentSchema.safeParse(raw);
  if (!res.success) {
    throw new Error('Błędy w konfiguracji: ' + res.error.issues.map((i) => `${i.path.join('.') || '(root)'}: ${i.message}`).join('; '));
  }
  if (res.data.id !== id) throw new Error(`Pole id ("${res.data.id}") musi być równe nazwie pliku ("${id}").`);
  if (knownTools) {
    const unknown = res.data.tools.filter((t) => !knownTools.includes(t));
    if (unknown.length) throw new Error(`Nieznane narzędzia: ${unknown.join(', ')}. Dostępne: ${knownTools.join(', ')}`);
  }
  return res.data;
}

/** Zapis z walidacją; poprzednia wersja trafia do data/agent-history. */
export function saveAgentYaml(id: string, text: string, knownTools: string[]): AgentConfig {
  const cfg = parseAgentYaml(id, text, knownTools);
  const file = fileFor(id);
  if (fs.existsSync(file)) {
    const hist = path.join(env.dataDir, 'agent-history');
    fs.mkdirSync(hist, { recursive: true });
    fs.copyFileSync(file, path.join(hist, `${id}.${Date.now()}.yaml`));
  }
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return cfg;
}
