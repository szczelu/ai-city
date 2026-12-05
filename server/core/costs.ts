import { imagesConfig, policy, pricing } from '../config.ts';
import { getDb, getSetting, nowIso, setSetting } from '../db/db.ts';
import { teamRules } from './agentsConfig.ts';
import { logAction } from './audit.ts';
import { emit } from './events.ts';
import { warsawDate } from './time.ts';

/**
 * Budżet dzienny w USD (config/agents.yaml → zasady_globalne.limity):
 * Claude + obrazy + wideo + wyszukiwanie. Ostrzeżenie przy X%, twardy stop przy 100%
 * (+ ewentualne zwiększenie przyciskiem „zwiększ limit” — tylko na dany dzień).
 */
export class BudgetError extends Error {
  constructor(msg: string) { super(msg); this.name = 'BudgetError'; }
}
export class ImageBudgetError extends Error {
  constructor(msg: string) { super(msg); this.name = 'ImageBudgetError'; }
}

export interface UsageLike {
  input_tokens?: number | null;
  output_tokens?: number | null;
  cache_creation_input_tokens?: number | null;
  cache_read_input_tokens?: number | null;
  server_tool_use?: { web_search_requests?: number | null; web_fetch_requests?: number | null } | null;
}

/** Rezerwa na jedno wywołanie — żeby ostatnie wywołanie nie przebiło limitu o dużo. */
const CALL_RESERVE_USD = 0.05;

export function costUsd(model: string, u: UsageLike): number {
  const p = pricing();
  const price = p.models[model] ?? p.default;
  return ((u.input_tokens ?? 0) * price.input
    + (u.output_tokens ?? 0) * price.output
    + (u.cache_creation_input_tokens ?? 0) * price.cache_write
    + (u.cache_read_input_tokens ?? 0) * price.cache_read) / 1_000_000
    + (u.server_tool_use?.web_search_requests ?? 0) * p.web_search_usd;
}

export const usdPln = () => policy().waluta.usd_pln;
export const usdToPln = (usd: number) => usd * usdPln();

export function imageSpentTodayUsd(day = warsawDate()): number {
  return (getDb().prepare('SELECT COALESCE(SUM(cost_usd),0) AS s FROM images WHERE day = ?').get(day) as { s: number }).s;
}

/** Łączne koszty dnia: model językowy (z wyszukiwaniem) + obrazy. */
export function spentTodayUsd(day = warsawDate()): number {
  const row = getDb().prepare('SELECT COALESCE(SUM(cost_usd),0) AS s FROM llm_usage WHERE day = ?').get(day) as { s: number };
  return row.s + imageSpentTodayUsd(day);
}

const extraKey = (day: string) => `budget_extra_usd_${day}`;
const askedKey = (day: string) => `budget_asked_${day}`;
const keepKey = (day: string) => `budget_keep_${day}`;
const warnKey = (day: string) => `budget_warn_notified_${day}`;

export function budgetStatus() {
  const l = teamRules().limity;
  const day = warsawDate();
  const spentUsd = spentTodayUsd(day);
  const extraUsd = Number(getSetting(extraKey(day)) ?? 0);
  const limitUsd = l.budzet_dzienny_usd + extraUsd;
  const warnUsd = limitUsd * l.budzet_ostrzezenie_procent / 100;
  return {
    day, spentUsd, baseLimitUsd: l.budzet_dzienny_usd, extraUsd, limitUsd, warnUsd,
    warnPercent: l.budzet_ostrzezenie_procent, stepUsd: l.zwiekszenie_limitu_usd,
    remainingUsd: Math.max(0, limitUsd - spentUsd),
    blocked: spentUsd + CALL_RESERVE_USD >= limitUsd,
    /** właściciel wybrał „zostaw” — do północy nie pytamy ponownie */
    keep: getSetting(keepKey(day)) === '1',
    usdPln: usdPln(),
  };
}
export type BudgetStatus = ReturnType<typeof budgetStatus>;

export function imageBudgetStatus() {
  const spentUsd = imageSpentTodayUsd();
  const limitUsd = imagesConfig().daily_budget_usd;
  return { spentUsd, limitUsd, remainingUsd: Math.max(0, limitUsd - spentUsd) };
}

export interface BudgetNotifier {
  warn: (text: string) => void;
  /** Przekroczenie: pytanie do właściciela z przyciskami „zwiększ limit / zostaw”. */
  exceeded: (s: BudgetStatus) => void;
}
let notifier: BudgetNotifier = { warn: () => {}, exceeded: () => {} };
export function setBudgetNotifier(n: BudgetNotifier) { notifier = n; }

function checkWarn(): void {
  const s = budgetStatus();
  if (s.spentUsd >= s.warnUsd && !s.blocked && !getSetting(warnKey(s.day))) {
    setSetting(warnKey(s.day), '1');
    const msg = `⚠️ Budżet dzienny: wydano ${s.spentUsd.toFixed(2)} z ${s.limitUsd.toFixed(2)} USD (${s.warnPercent}%).`;
    logAction({ type: 'budget', summary: msg });
    notifier.warn(msg);
  }
}

/** Twardy stop: wywoływane PRZED każdym zapytaniem do płatnego API. Zadania stoją, aż właściciel zdecyduje. */
export function assertBudget(): void {
  const s = budgetStatus();
  if (!s.blocked) return;
  if (!getSetting(askedKey(s.day)) && !s.keep) {
    setSetting(askedKey(s.day), String(s.limitUsd));
    const msg = `⛔ Budżet dzienny przekroczony: ${s.spentUsd.toFixed(2)} / ${s.limitUsd.toFixed(2)} USD. Zadania niekrytyczne wstrzymane — pytam właściciela.`;
    logAction({ type: 'budget', summary: msg });
    notifier.exceeded(s);
    emit({ type: 'state' });
  }
  throw new BudgetError(`Budżet dzienny wyczerpany (${s.spentUsd.toFixed(2)} / ${s.limitUsd.toFixed(2)} USD). Czekam na decyzję właściciela: zwiększ limit / zostaw.`);
}

/** Decyzja właściciela po przekroczeniu budżetu. day — dzień, którego dotyczyło pytanie (stare przyciski nie działają). */
export function budgetDecision(decision: 'raise' | 'keep', via: string, day = warsawDate()): string {
  if (day !== warsawDate()) return 'To pytanie dotyczyło innego dnia — limit już się odnowił.';
  const l = teamRules().limity;
  if (decision === 'raise') {
    const extra = Number(getSetting(extraKey(day)) ?? 0) + l.zwiekszenie_limitu_usd;
    setSetting(extraKey(day), String(extra));
    setSetting(askedKey(day), ''); // przy kolejnym przekroczeniu zapytamy znowu
    setSetting(keepKey(day), '');
    const s = budgetStatus();
    const msg = `Limit na dziś zwiększony o ${l.zwiekszenie_limitu_usd} USD → ${s.limitUsd.toFixed(2)} USD (decyzja: ${via}).`;
    logAction({ type: 'budget', summary: msg });
    emit({ type: 'state' });
    return msg;
  }
  setSetting(keepKey(day), '1');
  const msg = `Limit bez zmian — agenci czekają do północy (decyzja: ${via}).`;
  logAction({ type: 'budget', summary: msg });
  emit({ type: 'state' });
  return msg;
}

/**
 * Przed wygenerowaniem obrazu: sprawdza osobny limit obrazów ORAZ budżet dzienny, z kosztem tego obrazu.
 * Limit obrazów → ImageBudgetError (narzędzie kończy się łagodnie); budżet dzienny → BudgetError (stop tury).
 */
export function assertImageBudget(nextCostUsd: number): void {
  assertBudget();
  const img = imageBudgetStatus();
  if (img.spentUsd + nextCostUsd > img.limitUsd) {
    throw new ImageBudgetError(`Dzienny limit na obrazy: wydano ${img.spentUsd.toFixed(2)} z ${img.limitUsd} USD, kolejny obraz kosztowałby ok. ${nextCostUsd.toFixed(3)} USD.`);
  }
  const all = budgetStatus();
  if (all.spentUsd + nextCostUsd > all.limitUsd) {
    assertBudgetExceededNow();
  }
}
function assertBudgetExceededNow(): never {
  const s = budgetStatus();
  if (!getSetting(askedKey(s.day)) && !s.keep) {
    setSetting(askedKey(s.day), String(s.limitUsd));
    logAction({ type: 'budget', summary: `⛔ Obraz przekroczyłby budżet dzienny (${s.spentUsd.toFixed(2)} / ${s.limitUsd.toFixed(2)} USD).` });
    notifier.exceeded(s);
  }
  throw new BudgetError(`Obraz przekroczyłby budżet dzienny (${s.spentUsd.toFixed(2)} / ${s.limitUsd.toFixed(2)} USD).`);
}

/** Po zapisaniu kosztu obrazu. */
export function afterImageCost(): void {
  checkWarn();
  emit({ type: 'state' });
}

export function recordUsage(args: { turnId: number | null; agentId: string; model: string; usage: UsageLike; mock: boolean }): number {
  const cost = costUsd(args.model, args.usage);
  const u = args.usage;
  getDb().prepare(`INSERT INTO llm_usage(ts, day, turn_id, agent_id, model, input_tokens, output_tokens,
      cache_write_tokens, cache_read_tokens, cost_usd, mock, web_searches, web_fetches) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    .run(nowIso(), warsawDate(), args.turnId, args.agentId, args.model, u.input_tokens ?? 0, u.output_tokens ?? 0,
      u.cache_creation_input_tokens ?? 0, u.cache_read_input_tokens ?? 0, cost, args.mock ? 1 : 0,
      u.server_tool_use?.web_search_requests ?? 0, u.server_tool_use?.web_fetch_requests ?? 0);
  if (args.turnId) getDb().prepare('UPDATE turns SET cost_usd = cost_usd + ? WHERE id = ?').run(cost, args.turnId);
  checkWarn();
  emit({ type: 'state' });
  return cost;
}

export function costReport(days = 14) {
  const db = getDb();
  const byAgent = db.prepare(`SELECT agent_id, model, SUM(input_tokens) AS input_tokens, SUM(output_tokens) AS output_tokens,
      SUM(cache_read_tokens) AS cache_read_tokens, SUM(cache_write_tokens) AS cache_write_tokens,
      SUM(web_searches) AS web_searches, SUM(cost_usd) AS cost_usd, COUNT(*) AS calls
    FROM llm_usage WHERE day = ? GROUP BY agent_id, model ORDER BY cost_usd DESC`).all(warsawDate());
  const byDay = db.prepare(`SELECT day, SUM(cost_usd) AS cost_usd, SUM(input_tokens + output_tokens + cache_read_tokens + cache_write_tokens) AS tokens,
      SUM(web_searches) AS web_searches, COUNT(*) AS calls
    FROM llm_usage GROUP BY day ORDER BY day DESC LIMIT ?`).all(days);
  const images = db.prepare(`SELECT provider, model, COUNT(*) AS count, SUM(cost_usd) AS cost_usd, SUM(mock) AS mock
    FROM images WHERE day = ? AND provider != 'code' GROUP BY provider, model ORDER BY cost_usd DESC`).all(warsawDate());
  const imageDays = db.prepare(`SELECT day, SUM(cost_usd) AS cost_usd FROM images GROUP BY day`).all() as { day: string; cost_usd: number }[];
  const imgByDay = new Map(imageDays.map((r) => [r.day, r.cost_usd]));
  const dayRows = (byDay as { day: string; cost_usd: number }[]).map((r) => ({ ...r, image_cost_usd: imgByDay.get(r.day) ?? 0 }));
  return { budget: budgetStatus(), imageBudget: imageBudgetStatus(), byAgent, byDay: dayRows, images };
}
