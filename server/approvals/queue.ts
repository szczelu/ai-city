import { securityAlarm } from '../notify/alerts.ts';
import crypto from 'node:crypto';
import { policy } from '../config.ts';
import { logAction } from '../core/audit.ts';
import { emit } from '../core/events.ts';
import { isStopped } from '../core/killSwitch.ts';
import { getDb, nowIso } from '../db/db.ts';
import { getTool } from '../tools/registry.ts';

export type ApprovalStatus = 'pending' | 'approved' | 'rejected' | 'executed' | 'failed' | 'expired';

export interface ApprovalRow {
  id: number; created_at: string; turn_id: number | null; agent_id: string; tool: string;
  title: string; summary: string; payload: string; payload_hash: string; status: ApprovalStatus;
  decided_at: string | null; decided_via: string | null; result: string | null; reported: number;
  telegram_message_id: number | null;
}

/** JSON ze stałą kolejnością kluczy — podstawa sumy kontrolnej "zamrożonej" akcji. */
export function stableJson(v: unknown): string {
  if (Array.isArray(v)) return '[' + v.map(stableJson).join(',') + ']';
  if (v && typeof v === 'object') {
    return '{' + Object.keys(v as object).sort().map((k) => JSON.stringify(k) + ':' + stableJson((v as any)[k])).join(',') + '}';
  }
  return JSON.stringify(v);
}
const hashOf = (tool: string, payload: string) => crypto.createHash('sha256').update(tool + '\n' + payload).digest('hex');

export interface ApprovalHooks {
  onCreated?: (row: ApprovalRow) => Promise<number | null>; // zwraca id wiadomości Telegram
  onDecided?: (row: ApprovalRow) => Promise<void>;
}
let hooks: ApprovalHooks = {};
export function setApprovalHooks(h: ApprovalHooks) { hooks = h; }

export function getApproval(id: number): ApprovalRow | undefined {
  return getDb().prepare('SELECT * FROM approvals WHERE id = ?').get(id) as ApprovalRow | undefined;
}

export function createApproval(a: { turnId: number | null; agentId: string; tool: string; input: unknown; title: string; summary: string }): number {
  const payload = stableJson(a.input);
  const info = getDb().prepare(`INSERT INTO approvals(created_at, turn_id, agent_id, tool, title, summary, payload, payload_hash, status)
    VALUES (?,?,?,?,?,?,?,?, 'pending')`).run(nowIso(), a.turnId, a.agentId, a.tool, a.title, a.summary, payload, hashOf(a.tool, payload));
  const id = Number(info.lastInsertRowid);
  const row = getApproval(id)!;
  logAction({ turnId: a.turnId, agentId: a.agentId, type: 'approval_requested', tool: a.tool, summary: `Wniosek #${id}: ${a.title}` });
  emit({ type: 'approval', approval: row });
  hooks.onCreated?.(row)
    .then((msgId) => { if (msgId) getDb().prepare('UPDATE approvals SET telegram_message_id = ? WHERE id = ?').run(msgId, id); })
    .catch((e) => logAction({ type: 'error', summary: `Powiadomienie o wniosku #${id} nie wyszło: ${e?.message ?? e}` }));
  return id;
}

export function listApprovals(status?: string, limit = 100): ApprovalRow[] {
  expireOld();
  if (status) return getDb().prepare('SELECT * FROM approvals WHERE status = ? ORDER BY id DESC LIMIT ?').all(status, limit) as ApprovalRow[];
  return getDb().prepare('SELECT * FROM approvals ORDER BY id DESC LIMIT ?').all(limit) as ApprovalRow[];
}

export function expireOld(): void {
  const cutoff = new Date(Date.now() - policy().approvals.expire_hours * 3600_000).toISOString();
  const rows = getDb().prepare(`SELECT id FROM approvals WHERE status = 'pending' AND created_at < ?`).all(cutoff) as { id: number }[];
  for (const r of rows) {
    getDb().prepare(`UPDATE approvals SET status='expired', decided_at=?, decided_via='system' WHERE id=? AND status='pending'`).run(nowIso(), r.id);
    logAction({ type: 'approval_decided', summary: `Wniosek #${r.id} wygasł bez decyzji` });
  }
}

/**
 * Decyzja właściciela. Zatwierdzenie wykonuje KOD (nie model), z dokładnie tą treścią,
 * którą właściciel widział — sprawdzamy sumę kontrolną przed wykonaniem.
 */
export async function decide(id: number, decision: 'approve' | 'reject', via: string): Promise<ApprovalRow> {
  const db = getDb();
  if (decision === 'approve' && isStopped()) throw new Error('Aktywne jest awaryjne zatrzymanie — najpierw wznów pracę.');
  const newStatus = decision === 'approve' ? 'approved' : 'rejected';
  // Atomowe przejście z 'pending' — chroni przed podwójnym kliknięciem (panel + telefon).
  const changed = db.prepare(`UPDATE approvals SET status=?, decided_at=?, decided_via=? WHERE id=? AND status='pending'`)
    .run(newStatus, nowIso(), via, id).changes;
  const row0 = getApproval(id);
  if (!row0) throw new Error(`Nie ma wniosku #${id}.`);
  if (!changed) throw new Error(`Wniosek #${id} jest już rozstrzygnięty (${row0.status}).`);
  logAction({ turnId: row0.turn_id, agentId: row0.agent_id, type: 'approval_decided', tool: row0.tool,
    summary: `Wniosek #${id} ${decision === 'approve' ? 'ZATWIERDZONY' : 'ODRZUCONY'} (${via})` });

  if (decision === 'approve') {
    let status: ApprovalStatus = 'executed';
    let result: string;
    try {
      if (hashOf(row0.tool, row0.payload) !== row0.payload_hash) {
        securityAlarm(`Wniosek #${id}: suma kontrolna się nie zgadza — treść zmieniono po złożeniu. Nie wykonano.`, `hash:${id}`);
        throw new Error('Suma kontrolna się nie zgadza — treść wniosku została zmieniona.');
      }
      const tool = getTool(row0.tool);
      if (!tool || tool.risk !== 'external') throw new Error(`Brak wykonawcy dla ${row0.tool}.`);
      const input = tool.schema.parse(JSON.parse(row0.payload));
      result = await tool.execute(input, { approvalId: id, agentId: row0.agent_id });
      logAction({ turnId: row0.turn_id, agentId: row0.agent_id, type: 'approval_executed', tool: row0.tool, summary: `Wniosek #${id} wykonany: ${result}` });
    } catch (e: any) {
      status = 'failed';
      result = `Błąd wykonania: ${e?.message ?? e}`;
      logAction({ turnId: row0.turn_id, agentId: row0.agent_id, type: 'approval_failed', tool: row0.tool, summary: `Wniosek #${id}: ${result}` });
    }
    db.prepare('UPDATE approvals SET status=?, result=? WHERE id=?').run(status, result, id);
  }
  const row = getApproval(id)!;
  emit({ type: 'approval', approval: row });
  await hooks.onDecided?.(row).catch(() => {});
  return row;
}

/** Decyzje, o których Dyrektor jeszcze nie wie (przekazywane na początku następnej tury). */
export function unreportedDecisions(): ApprovalRow[] {
  return getDb().prepare(`SELECT * FROM approvals WHERE status IN ('executed','rejected','failed','expired') AND reported = 0 ORDER BY id`).all() as ApprovalRow[];
}
export function markReported(ids: number[]): void {
  const st = getDb().prepare('UPDATE approvals SET reported = 1 WHERE id = ?');
  for (const id of ids) st.run(id);
}
