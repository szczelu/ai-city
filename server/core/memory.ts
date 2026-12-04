import { policy } from '../config.ts';
import { getDb, nowIso } from '../db/db.ts';
import { logAction } from './audit.ts';

export interface MemoryRow { id: number; agent_id: string; ts: string; kind: 'entry' | 'note' | 'summary'; content: string; archived: number }

export function addMemory(agentId: string, content: string, kind: MemoryRow['kind'] = 'entry'): void {
  getDb().prepare('INSERT INTO memory(agent_id, ts, kind, content) VALUES (?,?,?,?)').run(agentId, nowIso(), kind, content);
}

function active(agentId: string): MemoryRow[] {
  return getDb().prepare('SELECT * FROM memory WHERE agent_id = ? AND archived = 0 ORDER BY id').all(agentId) as MemoryRow[];
}

/** Tekst pamięci dołączany do zadania agenta: streszczenie + najnowsze wpisy. */
export function memoryContext(agentId: string): string {
  const rows = active(agentId);
  const summary = rows.filter((r) => r.kind === 'summary').at(-1);
  const recent = rows.filter((r) => r.kind !== 'summary').slice(-policy().memory.keep_recent);
  const parts: string[] = [];
  if (summary) parts.push(`Streszczenie wcześniejszych doświadczeń:\n${summary.content}`);
  if (recent.length) parts.push('Ostatnie wpisy:\n' + recent.map((r) => `- [${r.ts.slice(0, 16).replace('T', ' ')}] ${r.content}`).join('\n'));
  return parts.join('\n\n') || '(pamięć pusta — to Twoje pierwsze zadanie)';
}

export function memoryForUi(agentId: string) {
  return getDb().prepare('SELECT * FROM memory WHERE agent_id = ? ORDER BY id DESC LIMIT 200').all(agentId) as MemoryRow[];
}

/**
 * Gdy wpisów jest za dużo, starsze są streszczane (przez model) i archiwizowane.
 * Zarchiwizowane wpisy zostają w bazie do wglądu, ale nie trafiają już do kontekstu.
 */
export async function maybeSummarize(agentId: string, summarize: (text: string) => Promise<string>): Promise<void> {
  const { keep_recent, summarize_when_over } = policy().memory;
  const rows = active(agentId);
  const entries = rows.filter((r) => r.kind !== 'summary');
  if (entries.length <= summarize_when_over) return;
  const old = entries.slice(0, entries.length - keep_recent);
  const prevSummary = rows.filter((r) => r.kind === 'summary').at(-1);
  const input = (prevSummary ? `DOTYCHCZASOWE STRESZCZENIE:\n${prevSummary.content}\n\n` : '')
    + 'NOWE WPISY DO WŁĄCZENIA:\n' + old.map((r) => `- [${r.ts.slice(0, 10)}] ${r.content}`).join('\n');
  const summary = await summarize(input);
  const db = getDb();
  db.transaction(() => {
    addMemory(agentId, summary, 'summary');
    const st = db.prepare('UPDATE memory SET archived = 1 WHERE id = ?');
    for (const r of old) st.run(r.id);
    if (prevSummary) st.run(prevSummary.id);
  })();
  logAction({ agentId, type: 'memory', summary: `Streszczono ${old.length} starszych wpisów pamięci` });
}
