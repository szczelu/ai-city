import { z } from 'zod';
import { policy } from '../config.ts';
import { getAgent } from '../core/agentsConfig.ts';
import { addMemory } from '../core/memory.ts';
import { emit } from '../core/events.ts';
import { getDb, nowIso } from '../db/db.ts';
import { logAction } from '../core/audit.ts';
import { registerTool } from './registry.ts';

registerTool({
  name: 'delegate_task',
  risk: 'internal',
  description: 'Przekazuje zadanie członkowi zespołu i czeka na jego wynik. Opisz cel, oczekiwany rezultat i gdzie zapisać pliki.',
  schema: z.strictObject({
    agent_id: z.string().describe('Identyfikator agenta, np. "grafik", "analityk", "marketingowiec", "ksiegowy"'),
    task: z.string().min(10).describe('Pełny opis zadania'),
  }),
  run: async ({ agent_id, task }, ctx) => {
    if (agent_id === ctx.agentId) return { content: 'Nie możesz delegować zadania samemu sobie.', isError: true };
    if (ctx.depth >= policy().limits.delegation_depth) return { content: 'Przekroczona głębokość delegowania.', isError: true };
    let target;
    try { target = getAgent(agent_id); } catch { return { content: `Nie ma agenta "${agent_id}".`, isError: true }; }
    if (!target.enabled) return { content: `Agent ${agent_id} jest wyłączony.`, isError: true };
    const result = await ctx.runAgent(agent_id, task, ctx.depth + 1);
    return `Wynik od ${target.name} (${target.role}):\n${result}`;
  },
});

registerTool({
  name: 'report_to_owner',
  risk: 'internal',
  description: 'Zapisuje raport z tury dla właściciela (panel; raporty 08:00 i 20:00 idą też na Telegram). Wywołaj raz, na końcu tury.',
  schema: z.strictObject({ summary: z.string().min(10).describe('Raport po polsku: co zrobiono, co czeka na decyzję, co dalej') }),
  run: async ({ summary }, ctx) => {
    if (ctx.turnId) getDb().prepare('UPDATE turns SET summary = ? WHERE id = ?').run(summary, ctx.turnId);
    emit({ type: 'turn', turn: { id: ctx.turnId, summary } });
    return 'Raport zapisany.';
  },
});

registerTool({
  name: 'update_task',
  risk: 'internal',
  description: 'Zmienia status polecenia właściciela: done (zrobione), waiting (czeka na zatwierdzenie/dane), failed (niewykonalne).',
  schema: z.strictObject({
    task_id: z.number().int(),
    status: z.enum(['done', 'waiting', 'failed']),
    note: z.string().default(''),
  }),
  run: async ({ task_id, status, note }) => {
    const ch = getDb().prepare('UPDATE tasks SET status = ?, result = ?, updated_at = ? WHERE id = ?').run(status, note, nowIso(), task_id).changes;
    if (!ch) return { content: `Nie ma polecenia #${task_id}.`, isError: true };
    emit({ type: 'task', task: { id: task_id, status } });
    return `Polecenie #${task_id}: ${status}.`;
  },
});

registerTool({
  name: 'memory_note',
  risk: 'internal',
  description: 'Zapisuje ważną informację w Twojej pamięci długotrwałej (fakty o firmie, preferencje właściciela, wnioski).',
  schema: z.strictObject({ note: z.string().min(3).max(2000) }),
  run: async ({ note }, ctx) => {
    addMemory(ctx.agentId, note, 'note');
    return 'Zapisano w pamięci.';
  },
});

const BOARD_PER_TURN = 3;

registerTool({
  name: 'board_post',
  risk: 'internal',
  description: 'Zgłasza prośbę lub zadanie na wspólną tablicę zadań (do Szefa). Użyj, gdy potrzebujesz pracy innego agenta, danych albo decyzji. Szef ustali priorytet w następnej turze.',
  schema: z.strictObject({
    text: z.string().min(10).max(2000).describe('Czego potrzebujesz i po co (konkretnie)'),
    priority: z.enum(['niski', 'normalny', 'wysoki']).default('normalny'),
    for_agent: z.string().optional().describe('Kto według Ciebie powinien to zrobić (opcjonalnie)'),
  }),
  run: async ({ text, priority, for_agent }, ctx) => {
    const db = getDb();
    if (ctx.turnId) {
      const n = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE created_by = ? AND source = 'zespol' AND created_at >= (SELECT started_at FROM turns WHERE id = ?)`)
        .get(ctx.agentId, ctx.turnId) as { n: number }).n;
      if (n >= BOARD_PER_TURN) return { content: `Limit ${BOARD_PER_TURN} zgłoszeń na turę — połącz prośby w jedną.`, isError: true };
    }
    const info = db.prepare(`INSERT INTO tasks(created_at, updated_at, source, text, status, created_by, priority, for_agent) VALUES (?,?, 'zespol', ?, 'queued', ?, ?, ?)`)
      .run(nowIso(), nowIso(), text, ctx.agentId, priority, for_agent ?? null);
    const id = Number(info.lastInsertRowid);
    logAction({ turnId: ctx.turnId, agentId: ctx.agentId, type: 'board_post', summary: `Zgłoszenie #${id} (${priority}): ${text.slice(0, 200)}` });
    emit({ type: 'task', task: { id, status: 'queued' } });
    return `Zgłoszenie #${id} jest na tablicy zadań. Szef zajmie się nim w następnej turze.`;
  },
});
