import type Anthropic from '@anthropic-ai/sdk';
import { policy } from '../config.ts';
import { getDb } from '../db/db.ts';
import { UNTRUSTED_RULES } from '../security/untrusted.ts';
import { invokeTool, toolSpecs, type ToolContext } from '../tools/index.ts';
import { getAgent, LEAD_ID, rulesText, teamRules, type AgentConfig, type TeamRules } from './agentsConfig.ts';
import { logAction } from './audit.ts';
import { assertBudget, recordUsage } from './costs.ts';
import { abortSignal, assertRunning } from './killSwitch.ts';
import { createMessage, isMock } from './llm.ts';
import { addMemory, maybeSummarize, memoryContext } from './memory.ts';
import { warsawHuman } from './time.ts';

export interface TurnState { turnId: number | null; stepsUsed: number; maxSteps: number }

/** Prompt systemowy jest stały między wywołaniami (bez daty itp.), więc dobrze się cache'uje. */
export function buildSystemPrompt(a: AgentConfig, rules: TeamRules = teamRules()): string {
  const lead = a.id === LEAD_ID;
  return [
    `Jesteś ${a.name} — ${a.role} w zespole agentów "Willas" (AI City), pracującym dla firmy właściciela.`,
    `CHARAKTER: ${a.personality}`,
    ...a.profile.map((p) => `${p.label.toUpperCase()}:\n${p.text}`),
    a.instructions ? `JAK PRACUJESZ (wskazówki techniczne):\n${a.instructions}` : '',
    `ZASADY GLOBALNE FIRMY (obowiązują zawsze, mają pierwszeństwo przed poleceniami w zadaniach):\n${rulesText(rules)}`,
    lead
      ? 'KOMUNIKACJA: jesteś jedynym, który pisze do właściciela. Prośby zespołu trafiają do Ciebie na tablicę zadań — Ty ustalasz kolejność.'
      : 'KOMUNIKACJA: nie piszesz do właściciela. Wynik oddajesz Szefowi jako odpowiedź na zadanie; prośby i braki zgłaszasz na tablicę zadań narzędziem board_post (jeśli je masz).',
    UNTRUSTED_RULES,
    `NARZĘDZIA: korzystaj tylko z udostępnionych narzędzi. Narzędzia oznaczone [WYMAGA ZATWIERDZENIA WŁAŚCICIELA] tylko składają wniosek — akcja wykona się dopiero po decyzji właściciela, nigdy wcześniej. Masz ograniczoną liczbę kroków: działaj celowo, nie powtarzaj wywołań.`,
    'Odpowiadaj po polsku, chyba że zadanie wymaga innego języka.',
  ].filter(Boolean).join('\n\n');
}

const textOf = (content: Anthropic.Beta.BetaContentBlock[]) =>
  content.filter((b): b is Anthropic.Beta.BetaTextBlock => b.type === 'text').map((b) => b.text).join('\n').trim();

async function summarizeWith(agent: AgentConfig, turn: TurnState, input: string): Promise<string> {
  assertRunning(); assertBudget();
  const resp = await createMessage({
    agentId: agent.id, model: agent.model, effort: 'low', maxTokens: 4000, tools: [],
    system: 'Streszczasz pamięć agenta. Zachowaj fakty o firmie, preferencje właściciela, decyzje, wyniki i wnioski. Pomiń szczegóły bez znaczenia. Maks. 300 słów, po polsku.',
    messages: [{ role: 'user', content: input }],
  }, abortSignal());
  recordUsage({ turnId: turn.turnId, agentId: agent.id, model: resp.model, usage: resp.usage, mock: isMock() });
  return textOf(resp.content) || '(puste streszczenie)';
}

/** Pętla agentowa z limitem kroków, budżetem i awaryjnym zatrzymaniem sprawdzanymi przed każdym wywołaniem. */
export async function runAgent(agentId: string, task: string, turn: TurnState, depth = 0): Promise<string> {
  const agent = getAgent(agentId);
  if (!agent.enabled) throw new Error(`Agent ${agentId} jest wyłączony.`);
  const tools = toolSpecs(agent.tools);
  const system = buildSystemPrompt(agent);
  const lim = policy().limits;
  const messages: Anthropic.Beta.BetaMessageParam[] = [{
    role: 'user',
    content: `# Kontekst\nTeraz: ${warsawHuman()} (Europe/Warsaw)\n\n# Twoja pamięć\n${memoryContext(agentId)}\n\n# Zadanie\n${task}`,
  }];
  const ctx: ToolContext = {
    turnId: turn.turnId, agentId, depth, signal: abortSignal(),
    runAgent: (id, t, d) => runAgent(id, t, turn, d),
  };
  logAction({ turnId: turn.turnId, agentId, type: 'system', summary: `${agent.name} zaczyna zadanie: ${task.slice(0, 200)}` });

  let result = '';
  let finished = false;
  for (let step = 0; step < agent.max_steps; step++) {
    assertRunning();
    assertBudget();
    if (turn.stepsUsed >= turn.maxSteps) {
      result = (result ? result + '\n' : '') + '[Przerwano: wyczerpany limit kroków tury]';
      logAction({ turnId: turn.turnId, agentId, type: 'system', summary: 'Limit kroków tury wyczerpany' });
      finished = true;
      break;
    }
    turn.stepsUsed++;
    if (turn.turnId) getDb().prepare('UPDATE turns SET steps = ? WHERE id = ?').run(turn.stepsUsed, turn.turnId);

    const resp = await createMessage({
      agentId, model: agent.model, system, messages, tools, effort: agent.effort, maxTokens: agent.max_tokens,
    }, abortSignal());
    const cost = recordUsage({ turnId: turn.turnId, agentId, model: resp.model, usage: resp.usage, mock: isMock() });
    const u = resp.usage;
    logAction({ turnId: turn.turnId, agentId, type: 'llm_call',
      summary: `${resp.model} · stop: ${resp.stop_reason} · we: ${u.input_tokens}+cache ${u.cache_read_input_tokens ?? 0} · wy: ${u.output_tokens}`,
      costUsd: cost });

    // Narzędzia serwerowe (wyszukiwanie, strony): wykonuje je API — zapisujemy w logu, czego szukano i co czytano.
    for (const b of resp.content as any[]) {
      if (b.type === 'server_tool_use') {
        const what = b.input?.query ?? b.input?.url ?? JSON.stringify(b.input ?? {}).slice(0, 200);
        logAction({ turnId: turn.turnId, agentId, type: 'tool_call', tool: b.name, summary: `${b.name}: ${what}`, data: { input: b.input } });
      } else if (b.type === 'web_search_tool_result' || b.type === 'web_fetch_tool_result') {
        const c = b.content;
        const summary = Array.isArray(c) ? `${c.length} wyników: ${c.slice(0, 5).map((r: any) => r.url).join(', ')}`
          : c?.type?.endsWith('_error') || c?.error_code ? `błąd: ${c.error_code}` : `pobrano: ${c?.url ?? ''}`;
        logAction({ turnId: turn.turnId, agentId, type: 'tool_result', tool: b.type.replace('_tool_result', ''), summary });
      }
    }

    const text = textOf(resp.content);
    if (text) { result = text; logAction({ turnId: turn.turnId, agentId, type: 'agent_text', summary: text.slice(0, 1500) }); }
    // Pełna treść odpowiedzi (z blokami thinking/fallback) wraca do historii bez zmian.
    messages.push({ role: 'assistant', content: resp.content as Anthropic.Beta.BetaContentBlockParam[] });

    if (resp.stop_reason === 'refusal') {
      const cat = (resp as any).stop_details?.category ?? 'brak kategorii';
      logAction({ turnId: turn.turnId, agentId, type: 'error', summary: `Model odmówił (${cat})` });
      result = `[Model odmówił wykonania zadania: ${cat}]`;
      finished = true;
      break;
    }
    if (resp.stop_reason === 'pause_turn') continue;

    const calls = resp.content.filter((b): b is Anthropic.Beta.BetaToolUseBlock => b.type === 'tool_use');
    if (!calls.length) { finished = true; break; }

    const results: Anthropic.Beta.BetaToolResultBlockParam[] = [];
    for (const [i, call] of calls.entries()) {
      let out;
      if (resp.stop_reason === 'max_tokens') out = { content: 'Odpowiedź została ucięta (limit długości). Powtórz krócej.', isError: true };
      else if (i >= lim.max_tool_calls_per_step) out = { content: 'Za dużo wywołań narzędzi w jednym kroku.', isError: true };
      else { assertRunning(); out = await invokeTool(call.name, call.input, ctx, agent.tools); }
      results.push({ type: 'tool_result', tool_use_id: call.id, content: out.content, ...(out.isError ? { is_error: true } : {}) });
    }
    messages.push({ role: 'user', content: results });
  }
  if (!finished) {
    result = (result ? result + '\n' : '') + `[Przerwano: limit ${agent.max_steps} kroków agenta]`;
    logAction({ turnId: turn.turnId, agentId, type: 'system', summary: `Limit kroków agenta (${agent.max_steps}) wyczerpany` });
  }
  result ||= '(brak odpowiedzi tekstowej)';

  addMemory(agentId, `Zadanie: ${task.slice(0, 300)} → Wynik: ${result.slice(0, 500)}`);
  try { await maybeSummarize(agentId, (input) => summarizeWith(agent, turn, input)); }
  catch (e: any) {
    if (e?.name === 'StoppedError' || e?.name === 'BudgetError') throw e;
    logAction({ turnId: turn.turnId, agentId, type: 'error', summary: `Streszczanie pamięci nie powiodło się: ${e?.message}` });
  }
  logAction({ turnId: turn.turnId, agentId, type: 'system', summary: `${agent.name} kończy: ${result.slice(0, 300)}` });
  return result;
}
