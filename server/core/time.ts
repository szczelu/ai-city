export const TZ = 'Europe/Warsaw';

/** Data YYYY-MM-DD w strefie Europe/Warsaw (granica dziennego budżetu). */
export function warsawDate(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('sv-SE', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(d);
}

/** Czytelny opis chwili dla agentów, np. "czwartek, 4 grudnia 2026, 14:05". */
export function warsawHuman(d: Date = new Date()): string {
  return new Intl.DateTimeFormat('pl-PL', {
    timeZone: TZ, weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', hour: '2-digit', minute: '2-digit',
  }).format(d);
}
