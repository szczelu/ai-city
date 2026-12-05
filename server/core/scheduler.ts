import { listApprovals } from '../approvals/queue.ts';
import { getDb, getSetting, setSetting } from '../db/db.ts';
import { failureAlarm } from '../notify/alerts.ts';
import { notifyOwner } from '../notify/telegram.ts';
import { getAgent, LEAD_ID } from './agentsConfig.ts';
import { logAction } from './audit.ts';
import { budgetStatus } from './costs.ts';
import { isStopped } from './killSwitch.ts';
import { currentTurn, runTurn } from './orchestrator.ts';
import { minutesOf, warsawDate, warsawHM } from './time.ts';

/**
 * Raporty Szefa o stałych godzinach (config/agents.yaml → agenci.szef.raporty, Europe/Warsaw).
 * Każdy raport najwyżej raz dziennie. Spóźniony (np. serwer był wyłączony) wysyłamy do 3 h po czasie.
 * Gdy budżet jest wyczerpany albo agenci zatrzymani — raport składa kod (bez kosztów API).
 */
const LATE_WINDOW_MIN = 180;

const slotName = (hm: string) => (minutesOf(hm) < 12 * 60 ? 'poranny' : 'wieczorny');

/** Fakty z ostatnich godzin — liczone przez kod, nie przez model. */
export function reportFacts(sinceIso: string): string {
  const db = getDb();
  const done = db.prepare(`SELECT id, text FROM tasks WHERE status='done' AND updated_at >= ? ORDER BY id`).all(sinceIso) as { id: number; text: string }[];
  const failed = db.prepare(`SELECT id, text FROM tasks WHERE status='failed' AND updated_at >= ? ORDER BY id`).all(sinceIso) as { id: number; text: string }[];
  const open = (db.prepare(`SELECT COUNT(*) AS n FROM tasks WHERE status IN ('queued','waiting','in_progress')`).get() as { n: number }).n;
  const pending = listApprovals('pending');
  const b = budgetStatus();
  const cut = (s: string) => (s.length > 90 ? s.slice(0, 90) + '…' : s);
  return [
    `Zrobione: ${done.length}${done.length ? '\n' + done.slice(0, 8).map((t) => `  ✓ #${t.id} ${cut(t.text)}`).join('\n') : ''}`,
    `Nieudane: ${failed.length}${failed.length ? '\n' + failed.slice(0, 5).map((t) => `  ✗ #${t.id} ${cut(t.text)}`).join('\n') : ''}`,
    `Otwarte na tablicy: ${open}`,
    `Czeka na Twoją zgodę: ${pending.length}${pending.length ? ' (' + pending.slice(0, 5).map((p) => `#${p.id}`).join(', ') + ')' : ''}`,
    `Koszty dziś: ${b.spentUsd.toFixed(2)} / ${b.limitUsd.toFixed(2)} USD${b.blocked ? ' — LIMIT WYCZERPANY' : ''}`,
    isStopped() ? 'Stan: AWARYJNIE ZATRZYMANY' : '',
  ].filter(Boolean).join('\n');
}

export async function sendScheduledReport(hm: string, sinceIso: string): Promise<string> {
  const title = `🦅 Raport ${slotName(hm)} ${hm}`;
  const facts = reportFacts(sinceIso);
  const b = budgetStatus();
  let body: string;
  if (isStopped() || b.blocked) {
    body = `${facts}\n\n(Raport przygotowany automatycznie — ${isStopped() ? 'agenci zatrzymani' : 'budżet wyczerpany'}.)`;
  } else {
    const brief = [
      `## RAPORT ZAPLANOWANY ${hm} (${slotName(hm)})`,
      'Ta wiadomość trafi do właściciela na Telegram. Przejrzyj tablicę i zakończ turę narzędziem report_to_owner:',
      'maks. 12 linii — co zrobione, co czeka na jego zgodę (numery wniosków), problemy, plan do następnego raportu.',
      'Fakty policzone przez system (nie zmieniaj liczb):',
      facts,
    ].join('\n');
    const r = await runTurn('schedule', brief);
    body = r.status === 'done' && r.summary ? r.summary : `${facts}\n\n(Szef nie dokończył raportu: ${r.reason ?? r.status ?? 'nieznany powód'})`;
  }
  const text = `${title}\n\n${body}`;
  await notifyOwner(text);
  logAction({ agentId: LEAD_ID, type: 'report', summary: `${title} wysłany` });
  return text;
}

let timer: NodeJS.Timeout | null = null;
let busy = false;

export async function schedulerTick(now = new Date()): Promise<void> {
  if (busy) return;
  let slots: string[];
  try { slots = getAgent(LEAD_ID).reports; } catch { return; }
  const day = warsawDate(now);
  const nowMin = minutesOf(warsawHM(now));
  for (const hm of slots) {
    const key = `report_sent_${day}_${hm}`;
    const late = nowMin - minutesOf(hm);
    if (late < 0 || late > LATE_WINDOW_MIN || getSetting(key)) continue;
    if (currentTurn()) return; // poczekaj, aż bieżąca tura się skończy
    setSetting(key, '1');
    const prev = getSetting('report_last_iso') ?? new Date(now.getTime() - 12 * 3600_000).toISOString();
    setSetting('report_last_iso', now.toISOString());
    busy = true;
    try { await sendScheduledReport(hm, prev); }
    catch (e: any) { failureAlarm(`Raport ${hm} nie powstał: ${e?.message ?? e}`, 'report'); }
    finally { busy = false; }
  }
}

export function startScheduler(): void {
  if (timer) return;
  timer = setInterval(() => { void schedulerTick(); }, 30_000);
  timer.unref();
  void schedulerTick();
}
export function stopScheduler(): void { if (timer) clearInterval(timer); timer = null; }
