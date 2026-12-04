import { policy } from '../config.ts';
import { getDb, nowIso } from '../db/db.ts';
import { markReported, unreportedDecisions } from '../approvals/queue.ts';
import { notifyOwner } from '../notify/telegram.ts';
import { listAgents } from './agentsConfig.ts';
import { runAgent, type TurnState } from './agentLoop.ts';
import { logAction } from './audit.ts';
import { emit } from './events.ts';
import { assertRunning } from './killSwitch.ts';

export interface TaskRow { id: number; created_at: string; updated_at: string; source: string; text: string; status: string; turn_id: number | null; result: string | null }

export function createTask(text: string, source: 'panel' | 'telegram' | 'schedule'): TaskRow {
  const clean = text.trim().slice(0, 4000);
  if (!clean) throw new Error('Polecenie jest puste.');
  const info = getDb().prepare(`INSERT INTO tasks(created_at, updated_at, source, text, status) VALUES (?,?,?,?, 'queued')`)
    .run(nowIso(), nowIso(), source, clean);
  const row = getDb().prepare('SELECT * FROM tasks WHERE id = ?').get(info.lastInsertRowid) as TaskRow;
  logAction({ type: 'owner_command', summary: `Polecenie #${row.id} (${source}): ${clean.slice(0, 300)}` });
  emit({ type: 'task', task: row });
  return row;
}

export function listTasks(limit = 100): TaskRow[] {
  return getDb().prepare('SELECT * FROM tasks ORDER BY id DESC LIMIT ?').all(limit) as TaskRow[];
}

let running: number | null = null;
export const currentTurn = () => running;

export interface TurnResult { skipped?: boolean; reason?: string; turnId?: number; status?: string; summary?: string }

/** Jedna tura: Dyrektor dostaje polecenia i decyzje, deleguje pracę, raportuje. */
export async function runTurn(trigger: 'manual' | 'telegram' | 'auto' | 'schedule'): Promise<TurnResult> {
  if (running) return { skipped: true, reason: `Tura #${running} jeszcze trwa.` };
  assertRunning();
  const db = getDb();
  const tasks = db.prepare(`SELECT * FROM tasks WHERE status IN ('queued','waiting') ORDER BY id`).all() as TaskRow[];
  const decisions = unreportedDecisions();
  const newTasks = tasks.filter((t) => t.status === 'queued');
  if (!newTasks.length && !decisions.length) return { skipped: true, reason: 'Brak nowych poleceń i decyzji — tura pominięta (oszczędzamy budżet).' };

  const turnId = Number(db.prepare(`INSERT INTO turns(started_at, trigger, status) VALUES (?,?, 'running')`).run(nowIso(), trigger).lastInsertRowid);
  running = turnId;
  db.prepare(`UPDATE tasks SET status='in_progress', turn_id=?, updated_at=? WHERE status='queued'`).run(turnId, nowIso());
  logAction({ turnId, type: 'turn_start', summary: `Tura #${turnId} start (${trigger}): ${newTasks.length} nowych poleceń, ${decisions.length} decyzji` });
  emit({ type: 'turn', turn: { id: turnId, status: 'running' } });

  const team = listAgents().filter((a) => a.enabled && a.id !== 'dyrektor').map((a) => `- ${a.id}: ${a.name} — ${a.role}`).join('\n') || '- (brak wykonawców)';
  const brief = [
    '## Nowe polecenia właściciela',
    newTasks.length ? newTasks.map((t) => `Polecenie #${t.id} (${t.source}): ${t.text}`).join('\n') : '(brak)',
    '## Polecenia oczekujące z poprzednich tur',
    tasks.filter((t) => t.status === 'waiting').map((t) => `#${t.id}: ${t.text}${t.result ? ` [notatka: ${t.result}]` : ''}`).join('\n') || '(brak)',
    '## Decyzje właściciela w kolejce zatwierdzeń od ostatniej tury',
    decisions.map((d) => `Wniosek #${d.id} (${d.agent_id}, ${d.title}): ${d.status}${d.result ? ` — ${d.result}` : ''}`).join('\n') || '(brak)',
    '## Twój zespół (identyfikatory dla delegate_task)',
    team,
  ].join('\n\n');

  const state: TurnState = { turnId, stepsUsed: 0, maxSteps: policy().limits.max_steps_per_turn };
  let status = 'done';
  let finalText = '';
  try {
    finalText = await runAgent('dyrektor', brief, state);
  } catch (e: any) {
    status = e?.name === 'StoppedError' ? 'stopped' : e?.name === 'BudgetError' ? 'budget' : 'error';
    finalText = `Tura przerwana: ${e?.message ?? e}`;
    logAction({ turnId, type: 'error', summary: finalText });
  } finally {
    running = null;
  }

  markReported(decisions.map((d) => d.id));
  const newStatus = status === 'done' ? 'done' : 'failed';
  db.prepare(`UPDATE tasks SET status=?, result=COALESCE(result, ?), updated_at=? WHERE turn_id=? AND status='in_progress'`)
    .run(newStatus, finalText.slice(0, 2000), nowIso(), turnId);
  const turn = db.prepare('SELECT * FROM turns WHERE id = ?').get(turnId) as { summary: string | null; cost_usd: number };
  if (!turn.summary) {
    const summary = finalText || '(Dyrektor nie przygotował raportu)';
    db.prepare('UPDATE turns SET summary = ? WHERE id = ?').run(summary, turnId);
    await notifyOwner(`📋 Tura #${turnId} (${status})\n\n${summary}`);
  }
  db.prepare('UPDATE turns SET status = ?, ended_at = ? WHERE id = ?').run(status, nowIso(), turnId);
  logAction({ turnId, type: 'turn_end', summary: `Tura #${turnId} koniec: ${status}, kroki ${state.stepsUsed}, koszt $${turn.cost_usd.toFixed(4)}` });
  emit({ type: 'turn', turn: { id: turnId, status } });
  const final = db.prepare('SELECT summary FROM turns WHERE id = ?').get(turnId) as { summary: string };
  return { turnId, status, summary: final.summary };
}

export function listTurns(limit = 30) {
  return getDb().prepare('SELECT * FROM turns ORDER BY id DESC LIMIT ?').all(limit);
}
