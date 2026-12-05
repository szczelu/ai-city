import type Anthropic from '@anthropic-ai/sdk';
import { z } from 'zod';
import { logAction } from '../core/audit.ts';
import { createApproval } from '../approvals/queue.ts';
import { securityAlarm } from '../notify/alerts.ts';

export type Risk = 'internal' | 'external';

export interface ToolContext {
  turnId: number | null;
  agentId: string;
  depth: number;
  signal: AbortSignal;
  /** Uruchamia innego agenta (używane przez delegate_task). */
  runAgent: (agentId: string, task: string, depth: number) => Promise<string>;
}

export interface ToolOutput { content: string; isError?: boolean }

interface BaseTool<S extends z.ZodType> {
  name: string;
  description: string;
  schema: S;
}
/** Narzędzie wewnętrzne: wykonuje się od razu (tylko workspace / wewnętrzny stan). */
export interface InternalTool<S extends z.ZodType = z.ZodType> extends BaseTool<S> {
  risk: 'internal';
  run: (input: z.infer<S>, ctx: ToolContext) => Promise<ToolOutput | string>;
}
/** Narzędzie zewnętrzne: tworzy wniosek; wykonuje je kod dopiero po zatwierdzeniu przez właściciela. */
export interface ExternalTool<S extends z.ZodType = z.ZodType> extends BaseTool<S> {
  risk: 'external';
  describe: (input: z.infer<S>) => { title: string; summary: string };
  execute: (input: z.infer<S>, meta: { approvalId: number; agentId: string }) => Promise<string>;
}
/** Narzędzie serwerowe Anthropic (np. web_search): wykonuje je API, my tylko je deklarujemy i logujemy. */
export interface ServerTool {
  name: string;
  risk: 'server';
  description: string;
  spec: () => Anthropic.Beta.BetaToolUnion;
}
export type ToolDef = InternalTool<any> | ExternalTool<any>;
const serverTools = new Map<string, ServerTool>();
export function registerServerTool(def: Omit<ServerTool, 'risk'>): void {
  if (serverTools.has(def.name)) throw new Error(`Narzędzie ${def.name} już zarejestrowane`);
  serverTools.set(def.name, { ...def, risk: 'server' });
}
export const isServerTool = (name: string) => serverTools.has(name);

const tools = new Map<string, ToolDef>();

export function registerTool<S extends z.ZodType>(def: InternalTool<S> | ExternalTool<S>): void {
  if (tools.has(def.name)) throw new Error(`Narzędzie ${def.name} już zarejestrowane`);
  tools.set(def.name, def as ToolDef);
}
export const getTool = (name: string) => tools.get(name);
export const toolNames = () => [...tools.keys(), ...serverTools.keys()].sort();
export const toolCatalog = () => [...tools.values(), ...serverTools.values()].map((t) => ({ name: t.name, risk: t.risk, description: t.description }));

export function toolSpecs(names: string[]): Anthropic.Beta.BetaToolUnion[] {
  return names.map((n): Anthropic.Beta.BetaToolUnion => {
    const st = serverTools.get(n);
    if (st) return st.spec();
    const t = tools.get(n);
    if (!t) throw new Error(`Nieznane narzędzie: ${n}`);
    const schema = z.toJSONSchema(t.schema) as Record<string, unknown>;
    delete schema.$schema;
    const prefix = t.risk === 'external' ? '[WYMAGA ZATWIERDZENIA WŁAŚCICIELA] ' : '';
    return { name: t.name, description: prefix + t.description, input_schema: schema as Anthropic.Beta.BetaTool.InputSchema };
  });
}

function shorten(v: unknown, n = 400): string {
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return s.length > n ? s.slice(0, n) + '…' : s;
}

/**
 * Jedyna droga wykonania narzędzia przez agenta. Sprawdza uprawnienia agenta, waliduje dane,
 * a narzędzia 'external' kieruje do kolejki zatwierdzeń zamiast je wykonywać.
 */
export async function invokeTool(name: string, rawInput: unknown, ctx: ToolContext, allowed: string[]): Promise<ToolOutput> {
  const tool = tools.get(name);
  if (!tool || !allowed.includes(name)) {
    logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'tool_blocked', tool: name, summary: `Zablokowano: agent nie ma uprawnień do "${name}"` });
    securityAlarm(`Agent ${ctx.agentId} próbował użyć narzędzia bez uprawnień: "${name}". Zablokowano.`, `tool:${ctx.agentId}:${name}`);
    return { content: `Brak uprawnień do narzędzia "${name}".`, isError: true };
  }
  const parsed = tool.schema.safeParse(rawInput);
  if (!parsed.success) {
    const msg = parsed.error.issues.map((i: z.core.$ZodIssue) => `${i.path.join('.')}: ${i.message}`).join('; ');
    logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'tool_result', tool: name, summary: `Błędne dane wejściowe: ${msg}`, data: { input: rawInput } });
    return { content: `Niepoprawne dane wejściowe: ${msg}`, isError: true };
  }
  const input = parsed.data;
  logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'tool_call', tool: name, summary: `${name}(${shorten(input, 200)})`, data: { input } });

  if (tool.risk === 'external') {
    const { title, summary } = tool.describe(input);
    const id = createApproval({ turnId: ctx.turnId, agentId: ctx.agentId, tool: name, input, title, summary });
    return { content: `Wniosek #${id} („${title}”) czeka na zatwierdzenie właściciela. Akcja NIE została jeszcze wykonana. Nie składaj tego samego wniosku ponownie; decyzję poznasz w kolejnej turze.` };
  }

  try {
    const out = await tool.run(input, ctx);
    const res = typeof out === 'string' ? { content: out } : out;
    logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'tool_result', tool: name, summary: shorten(res.content, 300), data: { isError: !!res.isError } });
    return res;
  } catch (e: any) {
    if (e?.name === 'StoppedError' || e?.name === 'BudgetError') throw e;
    const msg = e?.message ?? String(e);
    if (e?.name === 'PathGuardError') {
      securityAlarm(`Agent ${ctx.agentId} próbował wyjść poza folder roboczy (${name}): ${msg}. Zablokowano.`, `path:${ctx.agentId}`);
    }
    logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'tool_result', tool: name, summary: `Błąd: ${msg}` });
    return { content: `Błąd narzędzia: ${msg}`, isError: true };
  }
}
