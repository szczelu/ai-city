import { logAction } from '../core/audit.ts';
import { notifyOwner } from './telegram.ts';

/**
 * Polityka powiadomień (config/agents.yaml → telegram_do_mnie):
 * na telefon trafiają TYLKO wnioski do zatwierdzenia (osobno, z przyciskami), przekroczenie budżetu,
 * awarie, alarmy bezpieczeństwa i raporty Szefa o stałych godzinach. Reszta zostaje w panelu.
 * Alarmy tego samego rodzaju są wysyłane najwyżej raz na 15 minut (żeby nie zasypać telefonu).
 */
const THROTTLE_MS = 15 * 60_000;
const lastSent = new Map<string, number>();

export type AlertKind = 'awaria' | 'bezpieczenstwo' | 'budzet';
const ICON: Record<AlertKind, string> = { awaria: '🔥 AWARIA', bezpieczenstwo: '🚨 ALARM BEZPIECZEŃSTWA', budzet: '💸 BUDŻET' };

export function alertOwner(kind: AlertKind, text: string, throttleKey: string = kind): void {
  const now = Date.now();
  const key = `${kind}:${throttleKey}`;
  logAction({ type: 'alarm', summary: `${ICON[kind]}: ${text.slice(0, 500)}` });
  if (now - (lastSent.get(key) ?? 0) < THROTTLE_MS) return;
  lastSent.set(key, now);
  void notifyOwner(`${ICON[kind]}\n\n${text}`);
}

export const securityAlarm = (text: string, key?: string) => alertOwner('bezpieczenstwo', text, key);
export const failureAlarm = (text: string, key?: string) => alertOwner('awaria', text, key);

/** Tylko dla testów. */
export function resetAlertThrottle(): void { lastSent.clear(); }
