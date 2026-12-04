import { EventEmitter } from 'node:events';

/** Szyna zdarzeń dla żywego feedu w panelu (SSE). */
export const bus = new EventEmitter();
bus.setMaxListeners(100);

export type UiEvent =
  | { type: 'action'; action: unknown }
  | { type: 'approval'; approval: unknown }
  | { type: 'turn'; turn: unknown }
  | { type: 'task'; task: unknown }
  | { type: 'state' };

export function emit(ev: UiEvent): void {
  bus.emit('ui', ev);
}
