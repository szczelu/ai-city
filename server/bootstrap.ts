import { getDb } from './db/db.ts';
import { toolNames } from './tools/index.ts';
import { decide, listApprovals, setApprovalHooks } from './approvals/queue.ts';
import { getTeamYaml, parseTeamYaml } from './core/agentsConfig.ts';
import { budgetDecision, budgetStatus, setBudgetNotifier } from './core/costs.ts';
import { isStopped, resumeAll, stopAll } from './core/killSwitch.ts';
import { createTask } from './core/orchestrator.ts';
import { startScheduler } from './core/scheduler.ts';
import { startTurnInBackground } from './http/api.ts';
import { securityAlarm } from './notify/alerts.ts';
import { markApprovalMessage, sendApprovalRequest, sendBudgetQuestion, startTelegramPolling } from './notify/telegram.ts';

/** Łączy moduły: budżet → Telegram, wnioski → Telegram, komendy z Telegrama, harmonogram raportów. */
export function wireUp(opts: { scheduler?: boolean } = {}): void {
  getDb();
  parseTeamYaml(getTeamYaml(), toolNames()); // walidacja config/agents.yaml (w tym uprawnień) przy starcie

  // Ostrzeżenie 80% zostaje w panelu (feed); na telefon tylko przekroczenie — z pytaniem.
  setBudgetNotifier({ warn: () => {}, exceeded: (s) => { void sendBudgetQuestion(s); } });
  setApprovalHooks({ onCreated: sendApprovalRequest, onDecided: markApprovalMessage });

  startTelegramPolling({
    onCommandText: async (text) => { const t = createTask(text, 'telegram'); return `Przyjęto polecenie #${t.id}. Uruchom turę: /tura`; },
    onDecision: async (id, d) => {
      try { const r = await decide(id, d, 'telegram'); return `Wniosek #${id}: ${r.status}`; }
      catch (e: any) { return e.message; }
    },
    onBudget: async (d, day) => budgetDecision(d, 'telegram', day),
    onIntruder: (chatId) => securityAlarm(`Ktoś spoza Twojego czatu (chat_id ${chatId}) pisze do bota AI City. Zignorowano.`, `tg:${chatId}`),
    onTurn: async () => startTurnInBackground('telegram'),
    onStop: async () => { stopAll('komenda /stop', 'telegram'); return '⛔ Wszyscy agenci zatrzymani. /wznow aby wznowić.'; },
    onResume: async () => { resumeAll('telegram'); return '▶️ Praca wznowiona.'; },
    onStatus: async () => {
      const b = budgetStatus();
      return `Stan: ${isStopped() ? 'ZATRZYMANY' : 'aktywny'}\nKoszty dziś: ${b.spentUsd.toFixed(2)} / ${b.limitUsd.toFixed(2)} USD\nOczekujące wnioski: ${listApprovals('pending').length}`;
    },
  });
  if (opts.scheduler !== false) startScheduler();
}
