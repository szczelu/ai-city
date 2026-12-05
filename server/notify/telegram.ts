import { env } from '../config.ts';
import { logAction } from '../core/audit.ts';
import type { ApprovalRow } from '../approvals/queue.ts';

/**
 * Bot Telegram: powiadomienia + zatwierdzanie z telefonu.
 * Long polling (getUpdates) — nie wymaga publicznego adresu ani tunelu.
 * Reaguje WYŁĄCZNIE na czat właściciela (TELEGRAM_CHAT_ID).
 */
export const telegramEnabled = () => !!(env.telegramToken && env.telegramChatId);

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const cut = (s: string, n: number) => (s.length > n ? s.slice(0, n) + '…' : s);

async function api<T = any>(method: string, body: unknown, timeoutMs = 15000): Promise<T> {
  const res = await fetch(`${env.telegramApiBase}/bot${env.telegramToken}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const json = (await res.json()) as { ok: boolean; result: T; description?: string };
  if (!json.ok) throw new Error(`Telegram ${method}: ${json.description ?? res.status}`);
  return json.result;
}

export async function notifyOwner(text: string): Promise<void> {
  if (!telegramEnabled()) return;
  try {
    await api('sendMessage', { chat_id: env.telegramChatId, text: cut(text, 4000), disable_web_page_preview: true });
  } catch (e: any) {
    logAction({ type: 'error', summary: `Telegram: nie wysłano powiadomienia (${e.message})` });
  }
}

function approvalText(a: ApprovalRow): string {
  return `🛂 <b>Wniosek #${a.id}</b> — ${esc(a.title)}\nAgent: <b>${esc(a.agent_id)}</b>\n\n<pre>${esc(cut(a.summary, 3300))}</pre>`;
}

export async function sendApprovalRequest(a: ApprovalRow): Promise<number | null> {
  if (!telegramEnabled()) return null;
  const msg = await api<{ message_id: number }>('sendMessage', {
    chat_id: env.telegramChatId,
    text: approvalText(a),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[
      { text: '✅ Zatwierdź', callback_data: `ap:${a.id}` },
      { text: '❌ Odrzuć', callback_data: `rj:${a.id}` },
    ]] },
  });
  return msg.message_id;
}

const STATUS_PL: Record<string, string> = {
  executed: '✅ ZATWIERDZONO i wykonano', rejected: '❌ ODRZUCONO', failed: '⚠️ Zatwierdzono, ale wykonanie się nie powiodło',
  approved: '✅ ZATWIERDZONO', expired: '⌛ Wygasło',
};

export async function markApprovalMessage(a: ApprovalRow): Promise<void> {
  if (!telegramEnabled() || !a.telegram_message_id) return;
  try {
    await api('editMessageText', {
      chat_id: env.telegramChatId, message_id: a.telegram_message_id, parse_mode: 'HTML',
      text: approvalText(a) + `\n\n<b>${STATUS_PL[a.status] ?? a.status}</b> (${esc(a.decided_via ?? '')})${a.result ? '\n' + esc(cut(a.result, 300)) : ''}`,
    });
  } catch { /* wiadomość mogła zostać usunięta — bez znaczenia */ }
}

/** Przekroczony budżet: pytanie z przyciskami „zwiększ limit / zostaw” (ważne tylko tego dnia). */
export async function sendBudgetQuestion(b: { day: string; spentUsd: number; limitUsd: number; stepUsd: number }): Promise<void> {
  if (!telegramEnabled()) return;
  try {
    await api('sendMessage', {
      chat_id: env.telegramChatId,
      text: `💸 <b>Budżet dzienny przekroczony</b>
Wydano ${b.spentUsd.toFixed(2)} z ${b.limitUsd.toFixed(2)} USD (${esc(b.day)}).
Zadania niekrytyczne wstrzymane. Co robimy?`,
      parse_mode: 'HTML',
      reply_markup: { inline_keyboard: [[
        { text: `➕ Zwiększ limit (+${b.stepUsd} USD)`, callback_data: `bud:raise:${b.day}` },
        { text: '✋ Zostaw', callback_data: `bud:keep:${b.day}` },
      ]] },
    });
  } catch (e: any) {
    logAction({ type: 'error', summary: `Telegram: nie wysłano pytania o budżet (${e.message})` });
  }
}

export interface TelegramHandlers {
  onCommandText: (text: string) => Promise<string>;
  onDecision: (id: number, decision: 'approve' | 'reject') => Promise<string>;
  onTurn: () => Promise<string>;
  onStop: () => Promise<string>;
  onResume: () => Promise<string>;
  onStatus: () => Promise<string>;
  onBudget: (decision: 'raise' | 'keep', day: string) => Promise<string>;
  /** Alarm bezpieczeństwa (np. obcy czat pisze do bota). */
  onIntruder: (chatId: string) => void;
}

const HELP = `AI City — komendy:
/tura — uruchom następną turę
/status — stan, koszty, oczekujące wnioski
/stop — AWARYJNE ZATRZYMANIE wszystkich agentów
/wznow — wznów pracę
Każda inna wiadomość = nowe polecenie dla Szefa (Orła).`;

let polling = false;

export function startTelegramPolling(h: TelegramHandlers): void {
  if (!env.telegramToken) return;
  if (polling) return;
  polling = true;
  let offset = 0;
  const loop = async () => {
    while (polling) {
      try {
        const updates = await api<any[]>('getUpdates', { offset, timeout: 25, allowed_updates: ['message', 'callback_query'] }, 35000);
        for (const u of updates) {
          offset = u.update_id + 1;
          await handleUpdate(u, h).catch((e) => logAction({ type: 'error', summary: `Telegram: błąd obsługi (${e.message})` }));
        }
      } catch (e: any) {
        if (polling) await new Promise((r) => setTimeout(r, 5000));
      }
    }
  };
  loop();
  logAction({ type: 'system', summary: telegramEnabled() ? 'Telegram: bot aktywny' : 'Telegram: bot działa w trybie konfiguracji (brak TELEGRAM_CHAT_ID)' });
}

export function stopTelegramPolling() { polling = false; }

async function handleUpdate(u: any, h: TelegramHandlers): Promise<void> {
  const owner = env.telegramChatId;
  if (u.callback_query) {
    const cq = u.callback_query;
    const chatId = String(cq.message?.chat?.id ?? '');
    if (!owner || chatId !== owner || String(cq.from?.id) !== owner) {
      logAction({ type: 'system', summary: `Telegram: zignorowano kliknięcie z obcego czatu ${chatId}` });
      h.onIntruder(chatId);
      await api('answerCallbackQuery', { callback_query_id: cq.id, text: 'Brak uprawnień.' }).catch(() => {});
      return;
    }
    const m = /^(ap|rj):(\d+)$/.exec(cq.data ?? '');
    const b = /^bud:(raise|keep):(\d{4}-\d{2}-\d{2})$/.exec(cq.data ?? '');
    let reply = 'Nieznana akcja.';
    if (m) reply = await h.onDecision(Number(m[2]), m[1] === 'ap' ? 'approve' : 'reject');
    else if (b) {
      reply = await h.onBudget(b[1] as 'raise' | 'keep', b[2]);
      await api('editMessageReplyMarkup', { chat_id: owner, message_id: cq.message?.message_id, reply_markup: { inline_keyboard: [] } }).catch(() => {});
      await api('sendMessage', { chat_id: owner, text: reply }).catch(() => {});
    }
    await api('answerCallbackQuery', { callback_query_id: cq.id, text: cut(reply, 190) }).catch(() => {});
    return;
  }
  const msg = u.message;
  if (!msg?.text) return;
  const chatId = String(msg.chat.id);
  if (!owner || chatId !== owner) {
    // Pomoc w konfiguracji: podajemy tylko identyfikator czatu, nic więcej.
    if (msg.text.startsWith('/start')) {
      await api('sendMessage', { chat_id: chatId, text: `Twój chat_id: ${chatId}\nWpisz go jako TELEGRAM_CHAT_ID w pliku .env i zrestartuj AI City.` }).catch(() => {});
    }
    logAction({ type: 'system', summary: `Telegram: wiadomość z nieautoryzowanego czatu ${chatId} zignorowana` });
    if (owner) h.onIntruder(chatId); // bez TELEGRAM_CHAT_ID to zwykła konfiguracja, nie alarm
    return;
  }
  const text = String(msg.text).trim();
  const cmd = text.split(/\s+/)[0].toLowerCase().replace(/@.*$/, '');
  let reply: string;
  switch (cmd) {
    case '/start': case '/help': case '/pomoc': reply = HELP; break;
    case '/tura': reply = await h.onTurn(); break;
    case '/stop': reply = await h.onStop(); break;
    case '/wznow': case '/wznów': reply = await h.onResume(); break;
    case '/status': reply = await h.onStatus(); break;
    default: reply = await h.onCommandText(text);
  }
  await api('sendMessage', { chat_id: owner, text: cut(reply, 4000) });
}
