import fs from 'node:fs';
import path from 'node:path';
import YAML from 'yaml';
import { z } from 'zod';
import { env } from '../config.ts';

/** Agent prowadzący (jedyny, który pisze do właściciela). */
export const LEAD_ID = 'szef';
const TEAM_FILE = () => path.join(env.configDir, 'agents.yaml');

const LimitySchema = z.looseObject({
  max_cena_produktu_pln: z.number().positive(),
  min_marza_procent: z.number(),
  docelowa_marza_procent: z.number(),
  niska_marza_ponizej_procent: z.number(),
  budzet_dzienny_usd: z.number().positive(),
  budzet_ostrzezenie_procent: z.number().min(1).max(100),
  zwiekszenie_limitu_usd: z.number().positive().default(5),
  prog_zgody_wydatek_usd: z.number().positive().default(10),
});

const RulesSchema = z.looseObject({
  rynek: z.string(),
  nisza: z.string(),
  ton_marki: z.string(),
  limity: LimitySchema,
  zgoda_przed_dzialaniem: z.array(z.string()),
  telegram_do_mnie: z.string(),
});
export type TeamRules = z.infer<typeof RulesSchema>;

const TechSchema = z.object({
  wlaczony: z.boolean().default(true),
  awatar: z.string().default('🤖'),
  kolor: z.string().default('#ff2a4d'),
  model: z.string().min(1),
  wysilek: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
  max_krokow: z.number().int().min(1).max(50).default(10),
  max_tokenow: z.number().int().min(1024).max(64000).default(16000),
  uprawnienia: z.array(z.string()).default([]),
});

const AgentSchema = z.looseObject({
  imie: z.string().min(1),
  rola: z.string().optional(),
  charakter: z.string().min(1),
  zadania: z.string().min(1),
  raporty: z.array(z.string().regex(/^\d{2}:\d{2}$/, 'format HH:MM')).optional(),
  instrukcje: z.string().default(''),
  technika: TechSchema,
});

const TeamSchema = z.object({
  zasady_globalne: RulesSchema,
  agenci: z.record(z.string().regex(/^[a-z0-9_-]+$/, 'identyfikator agenta: małe litery, cyfry, - i _'), AgentSchema),
});

const ROLE_PL: Record<string, string> = {
  szef: 'Szef', grafik: 'Grafik', programista: 'Programista', analityk: 'Analityk', marketingowiec: 'Marketingowiec', ksiegowy: 'Księgowy',
};
const LABEL_PL: Record<string, string> = { charakter: 'Charakter', zadania: 'Zadania', 'narzędzia': 'Narzędzia', zasady: 'Zasady', uwagi: 'Uwagi', granice: 'Granice' };

export interface AgentConfig {
  id: string; name: string; role: string; enabled: boolean;
  model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; max_steps: number; max_tokens: number;
  color: string; avatar: string; personality: string;
  /** Pola opisowe (zadania, zasady, uwagi, granice, ...) w kolejności z pliku. */
  profile: { label: string; text: string }[];
  instructions: string; reports: string[]; tools: string[];
}

export interface Team { rules: TeamRules; agents: AgentConfig[] }

function toAgent(id: string, a: z.infer<typeof AgentSchema>): AgentConfig {
  const profile: { label: string; text: string }[] = [];
  for (const [k, v] of Object.entries(a)) {
    if (['imie', 'rola', 'charakter', 'raporty', 'instrukcje', 'technika'].includes(k)) continue;
    if (typeof v === 'string' && v.trim()) profile.push({ label: LABEL_PL[k] ?? k, text: v.trim() });
  }
  const t = a.technika;
  return {
    id, name: a.imie, role: a.rola ?? ROLE_PL[id] ?? id, enabled: t.wlaczony,
    model: t.model, effort: t.wysilek, max_steps: t.max_krokow, max_tokens: t.max_tokenow,
    color: t.kolor, avatar: t.awatar, personality: a.charakter.trim(),
    profile, instructions: a.instrukcje.trim(), reports: a.raporty ?? [], tools: t.uprawnienia,
  };
}

/** Parsuje i sprawdza cały plik zespołu. knownTools — lista istniejących narzędzi (walidacja uprawnień). */
export function parseTeamYaml(text: string, knownTools?: string[]): Team {
  let raw: unknown;
  try { raw = YAML.parse(text); } catch (e: any) { throw new Error(`Błąd składni YAML: ${e.message}`); }
  const res = TeamSchema.safeParse(raw);
  if (!res.success) {
    throw new Error('Błędy w konfiguracji: ' + res.error.issues.map((i) => `${i.path.join('.') || '(cały plik)'}: ${i.message}`).join('; '));
  }
  const lead = res.data.agenci[LEAD_ID];
  if (!lead) throw new Error(`Brak agenta "${LEAD_ID}" (Szef jest wymagany).`);
  if (!lead.technika.wlaczony) throw new Error('Szefa nie można wyłączyć — to on prowadzi tury.');
  const agents = Object.entries(res.data.agenci).map(([id, a]) => toAgent(id, a));
  if (knownTools) {
    for (const a of agents) {
      const unknown = a.tools.filter((t) => !knownTools.includes(t));
      if (unknown.length) throw new Error(`Agent ${a.id}: nieznane narzędzia ${unknown.join(', ')}. Dostępne: ${knownTools.join(', ')}`);
    }
  }
  return { rules: res.data.zasady_globalne, agents };
}

/** Czytane przy każdym użyciu — zmiany z panelu działają od następnego zadania. */
export function loadTeam(): Team {
  return parseTeamYaml(fs.readFileSync(TEAM_FILE(), 'utf8'));
}
export const listAgents = (): AgentConfig[] => loadTeam().agents;
export const teamRules = (): TeamRules => loadTeam().rules;
export function getAgent(id: string): AgentConfig {
  const a = listAgents().find((x) => x.id === id);
  if (!a) throw new Error(`Nie ma agenta "${id}".`);
  return a;
}
export const getTeamYaml = (): string => fs.readFileSync(TEAM_FILE(), 'utf8');

/** Zasady globalne jako tekst do promptu (stały między wywołaniami → dobrze się cache'uje). */
export function rulesText(rules: TeamRules): string {
  return YAML.stringify(rules).trim();
}

/** Zapis z walidacją; poprzednia wersja trafia do data/agent-history. */
export function saveTeamYaml(text: string, knownTools: string[]): Team {
  const team = parseTeamYaml(text, knownTools);
  const file = TEAM_FILE();
  const hist = path.join(env.dataDir, 'agent-history');
  fs.mkdirSync(hist, { recursive: true });
  if (fs.existsSync(file)) fs.copyFileSync(file, path.join(hist, `agents.${Date.now()}.yaml`));
  const tmp = file + '.tmp';
  fs.writeFileSync(tmp, text);
  fs.renameSync(tmp, file);
  return team;
}
