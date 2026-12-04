import { policy, pricing } from '../config.ts';
import { getDb, getSetting, nowIso, setSetting } from '../db/db.ts';
import { logAction } from './audit.ts';
import { emit } from './events.ts';
import { warsawDate } from './time.ts';

export class BudgetError extends Error {
  constructor(msg: string) { super(msg); this.name = 'BudgetError'; }
}

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
}

export function costUsd(model: string, u: UsageLike): number {
  const p = pricing();
  const price = p.models[model] ?? p.default;
  return ((u.input_tokens ?? 0) * price.input
    + (u.output_tokens ?? 0) * price.output
    + (u.cache_creation_input_tokens ?? 0) * price.cache_write
    + (u.cache_read_input_tokens ?? 0) * price.cache_read) / 1_000_000;
}

export function usdToPln(usd: number): number {
  return usd * policy().budget.usd_pln;
}

export function spentTodayUsd(day = warsawDate()): number {
  const row = getDb().prepare('SELECT COALESCE(SUM(cost_usd),0) AS s FROM llm_usage WHERE day = ?').get(day) as { s: number };
  return row.s;
}

export function budgetStatus() {
  const b = policy().budget;
  const spentUsd = spentTodayUsd();
  const spentPln = usdToPln(spentUsd);
  return {
    day: warsawDate(), spentUsd, spentPln,
    warnPln: b.daily_warn_pln, hardPln: b.daily_hard_pln, usdPln: b.usd_pln,
    remainingPln: Math.max(0, b.daily_hard_pln - spentPln),
    blocked: spentPln + b.call_reserve_pln >= b.daily_hard_pln,
  };
}

type Notifier = (text: string) => void;
let notifier: Notifier = () => {};
export function setBudgetNotifier(fn: Notifier) { notifier = fn; }

/** Twardy stop: wywoływane PRZED każdym zapytaniem do modelu. */
export function assertBudget(): void {
  const s = budgetStatus();
  if (s.blocked) {
    const key = `budget_hard_notified_${s.day}`;
    if (!getSetting(key)) {
      setSetting(key, '1');
      const msg = `⛔ Dzienny budżet wyczerpany: ${s.spentPln.toFixed(2)} zł z ${s.hardPln} zł. Agenci wstrzymani do północy.`;
      logAction({ type: 'budget', summary: msg });
      notifier(msg);
    }
    throw new BudgetError(`Dzienny budżet wyczerpany (${s.spentPln.toFixed(2)} / ${s.hardPln} zł).`);
  }
}

export function recordUsage(args: { turnId: number | null; agentId: string; model: string; usage: UsageLike; mock: boolean }): number {
  const cost = costUsd(args.model, args.usage);
  const u = args.usage;
  getDb().prepare(`INSERT INTO llm_usage(ts, day, turn_id, agent_id, model, input_tokens, output_tokens,
      cache_write_tokens, cache_read_tokens, cost_usd, mock) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(nowIso(), warsawDate(), args.turnId, args.agentId, args.model, u.input_tokens ?? 0, u.output_tokens ?? 0,
      u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0, cost, args.mock ? 1 : 0);
  if (args.turnId) getDb().prepare('UPDATE turns SET cost_usd = cost_usd + ? WHERE id = ?').run(cost, args.turnId);

  const s = budgetStatus();
  const warnKey = `budget_warn_notified_${s.day}`;
  if (s.spentPln >= s.warnPln && !getSetting(warnKey)) {
    setSetting(warnKey, '1');
    const msg = `⚠️ Koszty dziś: ${s.spentPln.toFixed(2)} zł (próg ostrzeżenia ${s.warnPln} zł, twardy limit ${s.hardPln} zł).`;
    logAction({ type: 'budget', summary: msg });
    notifier(msg);
  }
  emit({ type: 'state' });
  return cost;
}

export function costReport(days = 14) {
  const db = getDb();
  const byAgent = db.prepare(`SELECT agent_id, model, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
      SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(cost_usd) AS cost_usd, COUNT(*) AS calls
    FROM llm_usage WHERE day = ? GROUP BY agent_id, model ORDER BY cost_usd DESC`).all(warsawDate());
  const byDay = db.prepare(`SELECT day, SUM(cost_usd) AS cost_usd, SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens, COUNT(*) AS calls
    FROM llm_usage GROUP BY day ORDER BY day DESC LIMIT ?`).all(days);
  return { budget: budgetStatus(), byAgent, byDay };
}
