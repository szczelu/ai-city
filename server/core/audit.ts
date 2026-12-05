import fs from 'node:fs';
import path from 'node:path';
import { env } from '../config.ts';
import { getDb, nowIso } from '../db/db.ts';
import { emit } from './events.ts';
import { warsawDate } from './time.ts';

export type ActionType =
  | 'turn_start' | 'turn_end' | 'llm_call' | 'agent_text' | 'tool_call' | 'tool_result' | 'tool_blocked'
  | 'approval_requested' | 'approval_decided' | 'approval_executed' | 'approval_failed'
  | 'budget' | 'kill_switch' | 'memory' | 'owner_command' | 'notify' | 'config' | 'error' | 'system'
  | 'alarm' | 'report' | 'board_post';

export interface ActionInput {
  turnId?: number | null;
  agentId?: string | null;
  type: ActionType;
  tool?: string | null;
  summary: string;
  data?: unknown;
  costUsd?: number | null;
}

/** Zapisuje akcję do SQLite (tylko dopisywanie) i do dziennego pliku JSONL. */
export function logAction(a: ActionInput): number {
  const ts = nowIso();
  const data = a.data === undefined ? null : JSON.stringify(a.data);
  const info = getDb().prepare(
    'INSERT INTO actions(ts, turn_id, agent_id, type, tool, summary, data, cost_usd) VALUES (?,?,?,?,?,?,?,?)',
  ).run(ts, a.turnId ?? null, a.agentId ?? null, a.type, a.tool ?? null, a.summary, data, a.costUsd ?? null);
  const row = { id: Number(info.lastInsertRowid), ts, turn_id: a.turnId ?? null, agent_id: a.agentId ?? null,
    type: a.type, tool: a.tool ?? null, summary: a.summary, data, cost_usd: a.costUsd ?? null };
  try {
    const dir = path.join(env.dataDir, 'logs');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${warsawDate()}.jsonl`), JSON.stringify(row) + '\n');
  } catch { /* log plikowy jest kopią — błąd nie przerywa pracy */ }
  emit({ type: 'action', action: row });
  return row.id;
}

export function recentActions(opts: { limit?: number; agentId?: string; turnId?: number } = {}): unknown[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (opts.agentId) { where.push('agent_id = ?'); args.push(opts.agentId); }
  if (opts.turnId) { where.push('turn_id = ?'); args.push(opts.turnId); }
  const sql = `SELECT * FROM actions ${where.length ? 'WHERE ' + where.join(' AND ') : ''} ORDER BY id DESC LIMIT ?`;
  return getDb().prepare(sql).all(...args, Math.min(opts.limit ?? 100, 1000));
}
