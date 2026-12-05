import { imagesConfig, policy, pricing } from '../config.ts';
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

export class ImageBudgetError extends Error {
  constructor(msg: string) { super(msg); this.name = 'ImageBudgetError'; }
}

export function imageSpentTodayUsd(day = warsawDate()): number {
  return (getDb().prepare('SELECT COALESCE(SUM(cost_usd),0) AS s FROM images WHERE day = ?').get(day) as { s: number }).s;
}

/** Łączne koszty dnia: model językowy + obrazy. */
export function spentTodayUsd(day = warsawDate()): number {
  const row = getDb().prepare('SELECT COALESCE(SUM(cost_usd),0) AS s FROM llm_usage WHERE day = ?').get(day) as { s: number };
  return row.s + imageSpentTodayUsd(day);
}

export function imageBudgetStatus() {
  const spentPln = usdToPln(imageSpentTodayUsd());
  const limitPln = imagesConfig().daily_budget_pln;
  return { spentPln, limitPln, remainingPln: Math.max(0, limitPln - spentPln) };
}

/**
 * Przed wygenerowaniem obrazu: sprawdza limit obrazów ORAZ limit ogólny, z kosztem tego obrazu.
 * Limit obrazów → ImageBudgetError (narzędzie kończy się łagodnie); limit ogólny → BudgetError (stop tury).
 */
export function assertImageBudget(nextCostUsd: number): void {
  assertBudget();
  const next = usdToPln(nextCostUsd);
  const img = imageBudgetStatus();
  if (img.spentPln + next > img.limitPln) {
    throw new ImageBudgetError(`Dzienny limit na obrazy: wydano ${img.spentPln.toFixed(2)} z ${img.limitPln} zł, kolejny obraz kosztowałby ok. ${next.toFixed(2)} zł.`);
  }
  const all = budgetStatus();
  if (all.spentPln + next > all.hardPln) {
    throw new BudgetError(`Obraz przekroczyłby dzienny budżet (${all.spentPln.toFixed(2)} + ${next.toFixed(2)} > ${all.hardPln} zł).`);
  }
}

/** Po zapisaniu kosztu obrazu: ostrzeżenia na telefon jak przy modelu językowym. */
export function afterImageCost(): void {
  const s = budgetStatus();
  const warnKey = `budget_warn_notified_${s.day}`;
  if (s.spentPln >= s.warnPln && !getSetting(warnKey)) {
    setSetting(warnKey, '1');
    const msg = `⚠️ Koszty dziś: ${s.spentPln.toFixed(2)} zł (próg ostrzeżenia ${s.warnPln} zł, twardy limit ${s.hardPln} zł).`;
    logAction({ type: 'budget', summary: msg });
    notifier(msg);
  }
  emit({ type: 'state' });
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
  const images = db.prepare(`SELECT provider, model, COUNT(*) AS count, SUM(cost_usd) AS cost_usd, SUM(mock) AS mock
    FROM images WHERE day = ? AND provider != 'code' GROUP BY provider, model ORDER BY cost_usd DESC`).all(warsawDate());
  const imageDays = db.prepare(`SELECT day, SUM(cost_usd) AS cost_usd FROM images GROUP BY day`).all() as { day: string; cost_usd: number }[];
  const imgByDay = new Map(imageDays.map((r) => [r.day, r.cost_usd]));
  const dayRows = (byDay as { day: string; cost_usd: number }[]).map((r) => ({ ...r, image_cost_usd: imgByDay.get(r.day) ?? 0 }));
  return { budget: budgetStatus(), imageBudget: imageBudgetStatus(), byAgent, byDay: dayRows, images };
}
