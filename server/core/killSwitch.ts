import { getSetting, setSetting } from '../db/db.ts';
import { logAction } from './audit.ts';
import { emit } from './events.ts';

export class StoppedError extends Error {
  constructor(msg = 'Awaryjne zatrzymanie jest aktywne — agenci nie mogą działać.') { super(msg); this.name = 'StoppedError'; }
}

let controller = new AbortController();

export function isStopped(): boolean {
  return getSetting('kill_switch') === '1';
}

/** Sygnał przerywający wywołania API w toku. Zmienia się po każdym wznowieniu. */
export function abortSignal(): AbortSignal {
  return controller.signal;
}

export function assertRunning(): void {
  if (isStopped()) throw new StoppedError();
}

export function stopAll(reason: string, via: string): void {
  setSetting('kill_switch', '1');
  controller.abort(new StoppedError());
  logAction({ type: 'kill_switch', summary: `AWARYJNE ZATRZYMANIE (${via}): ${reason}` });
  emit({ type: 'state' });
}

export function resumeAll(via: string): void {
  setSetting('kill_switch', '0');
  controller = new AbortController();
  logAction({ type: 'kill_switch', summary: `Wznowiono pracę agentów (${via})` });
  emit({ type: 'state' });
}
