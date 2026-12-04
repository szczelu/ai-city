import { getDb } from './db/db.ts';
import { toolNames } from './tools/index.ts';
import { decide, listApprovals, setApprovalHooks } from './approvals/queue.ts';
import { getAgentYaml, listAgents, parseAgentYaml } from './core/agentsConfig.ts';
import { budgetStatus, setBudgetNotifier } from './core/costs.ts';
import { isStopped, resumeAll, stopAll } from './core/killSwitch.ts';
import { createTask } from './core/orchestrator.ts';
import { startTurnInBackground } from './http/api.ts';
import { markApprovalMessage, notifyOwner, sendApprovalRequest, startTelegramPolling } from './notify/telegram.ts';

/** Łączy moduły: powiadomienia o budżecie, wnioski → Telegram, komendy z Telegrama. */
export function wireUp(): void {
  getDb();
  for (const a of listAgents()) parseAgentYaml(a.id, getAgentYaml(a.id), toolNames()); // walidacja narzędzi w YAML

  setBudgetNotifier((t) => { void notifyOwner(t); });
  setApprovalHooks({ onCreated: sendApprovalRequest, onDecided: markApprovalMessage });

  startTelegramPolling({
    onCommandText: async (text) => { const t = createTask(text, 'telegram'); return `Przyjęto polecenie #${t.id}. Uruchom turę: /tura`; },
    onDecision: async (id, d) => {
      try { const r = await decide(id, d, 'telegram'); return `Wniosek #${id}: ${r.status}`; }
      catch (e: any) { return e.message; }
    },
    onTurn: async () => startTurnInBackground('telegram'),
    onStop: async () => { stopAll('komenda /stop', 'telegram'); return '⛔ Wszyscy agenci zatrzymani. /wznow aby wznowić.'; },
    onResume: async () => { resumeAll('telegram'); return '▶️ Praca wznowiona.'; },
    onStatus: async () => {
      const b = budgetStatus();
      return `Stan: ${isStopped() ? 'ZATRZYMANY' : 'aktywny'}\nKoszty dziś: ${b.spentPln.toFixed(2)} / ${b.hardPln} zł\nOczekujące wnioski: ${listApprovals('pending').length}`;
    },
  });
}
