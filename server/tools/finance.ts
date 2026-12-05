import { z } from 'zod';
import { teamRules } from '../core/agentsConfig.ts';
import { costReport } from '../core/costs.ts';
import { registerTool } from './registry.ts';

registerTool({
  name: 'costs_status',
  risk: 'internal',
  description: 'Stan kosztów API na dziś (USD): budżet dzienny, wydano, zostało, koszty per agent i model, obrazy, wyszukiwania.',
  schema: z.strictObject({}),
  run: async () => {
    const c = costReport(7);
    const b = c.budget;
    const lines = [
      `Dziś ${b.day}: wydano ${b.spentUsd.toFixed(4)} USD z ${b.limitUsd.toFixed(2)} USD (ostrzeżenie przy ${b.warnPercent}%${b.extraUsd ? `, limit zwiększony dziś o ${b.extraUsd} USD` : ''}). Zostało ${b.remainingUsd.toFixed(2)} USD.${b.blocked ? ' LIMIT WYCZERPANY.' : ''}`,
      `Obrazy dziś: ${c.imageBudget.spentUsd.toFixed(3)} / ${c.imageBudget.limitUsd} USD.`,
      'Per agent (dziś):',
      ...(c.byAgent as any[]).map((r) => `- ${r.agent_id} · ${r.model}: ${r.calls} wywołań, ${(r.cost_usd as number).toFixed(4)} USD, wyszukiwań ${r.web_searches ?? 0}`),
      'Ostatnie dni (Claude + obrazy):',
      ...(c.byDay as any[]).map((d) => `- ${d.day}: ${(d.cost_usd + d.image_cost_usd).toFixed(4)} USD`),
      'Uwaga: to koszty API (zmienne). Reklamy płatne liczone osobno; przychody — z integracją sklepu.',
    ];
    return lines.join('\n');
  },
});

const pct = z.number().min(0).max(100);
const money = z.number().min(0);

export const MarginInput = z.strictObject({
  product: z.string().min(2).describe('Nazwa produktu'),
  sale_price_gross: z.number().positive().describe('Cena sprzedaży dla klienta (brutto, z VAT), w PLN'),
  vat_rate_percent: pct.default(23).describe('Stawka VAT od sprzedaży w kraju klienta'),
  purchase_cost: money.describe('Koszt zakupu 1 szt. (netto, PLN)'),
  inbound_shipping: money.default(0).describe('Transport od dostawcy na 1 szt. (PLN)'),
  customs_duty_percent: pct.default(0).describe('Cło w % od wartości celnej (zakup + transport)'),
  import_vat_nondeductible: money.default(0).describe('VAT importowy, którego NIE odliczysz (PLN/szt.) — zwykle 0 dla czynnego podatnika VAT'),
  outbound_shipping: money.default(0).describe('Wysyłka do klienta opłacana przez sprzedawcę (PLN/szt.)'),
  platform_commission_percent: pct.default(0).describe('Prowizja platformy w % ceny brutto (np. Allegro, Shopify Payments)'),
  platform_fixed_fee: money.default(0).describe('Stała opłata platformy za sprzedaż (PLN)'),
  payment_fee_percent: pct.default(0).describe('Opłata operatora płatności w % ceny brutto'),
  payment_fixed_fee: money.default(0).describe('Stała opłata za transakcję (PLN)'),
  return_rate_percent: pct.default(0).describe('Odsetek zwrotów (%)'),
  return_cost_per_return: money.default(0).describe('Koszt jednego zwrotu (wysyłka zwrotna, utrata wartości, obsługa) w PLN'),
  other_costs: money.default(0).describe('Inne koszty na sztukę (pakowanie, magazyn) w PLN'),
});
export type MarginInputT = z.infer<typeof MarginInput>;

/**
 * Marża po WSZYSTKICH kosztach, liczona od przychodu netto (cena brutto bez VAT).
 * Reklamy celowo pominięte — liczone osobno (zasady_globalne.limity).
 */
export function calculateMargin(i: MarginInputT) {
  const l = teamRules().limity;
  const v = i.vat_rate_percent / 100;
  const net = i.sale_price_gross / (1 + v);
  const customsValue = i.purchase_cost + i.inbound_shipping;
  const duty = customsValue * i.customs_duty_percent / 100;
  const commission = i.sale_price_gross * i.platform_commission_percent / 100 + i.platform_fixed_fee;
  const payment = i.sale_price_gross * i.payment_fee_percent / 100 + i.payment_fixed_fee;
  const returns = i.return_rate_percent / 100 * i.return_cost_per_return;
  const fixed = i.purchase_cost + i.inbound_shipping + duty + i.import_vat_nondeductible + i.outbound_shipping
    + i.platform_fixed_fee + i.payment_fixed_fee + returns + i.other_costs;
  const pctOfGross = (i.platform_commission_percent + i.payment_fee_percent) / 100;
  const total = fixed + i.sale_price_gross * pctOfGross;
  const profit = net - total;
  const margin = net > 0 ? (profit / net) * 100 : -Infinity;

  // Cena brutto potrzebna do marży m: gross/(1+v)*(1-m) = fixed + gross*pctOfGross
  const priceFor = (mPct: number) => {
    const d = (1 - mPct / 100) / (1 + v) - pctOfGross;
    return d > 0 ? fixed / d : null;
  };
  let verdict: 'ODRZUĆ' | 'NISKA MARŻA' | 'OK' | 'BARDZO DOBRA';
  if (margin < l.min_marza_procent) verdict = 'ODRZUĆ';
  else if (margin < l.niska_marza_ponizej_procent) verdict = 'NISKA MARŻA';
  else if (margin < l.docelowa_marza_procent) verdict = 'OK';
  else verdict = 'BARDZO DOBRA';
  const flags: string[] = [];
  if (i.sale_price_gross > l.max_cena_produktu_pln) flags.push(`cena powyżej limitu ${l.max_cena_produktu_pln} PLN — produkt poza zasadami`);
  if (verdict === 'ODRZUĆ') flags.push(`marża poniżej minimum ${l.min_marza_procent}%`);
  if (verdict === 'NISKA MARŻA') flags.push(`niska marża (poniżej ${l.niska_marza_ponizej_procent}%)`);
  const r2 = (x: number) => Math.round(x * 100) / 100;
  return {
    product: i.product, verdict: i.sale_price_gross > l.max_cena_produktu_pln ? 'ODRZUĆ' : verdict, flags,
    margin_percent: r2(margin), profit_per_unit_pln: r2(profit), net_revenue_pln: r2(net), total_costs_pln: r2(total),
    breakdown_pln: {
      zakup: r2(i.purchase_cost), transport_od_dostawcy: r2(i.inbound_shipping), clo: r2(duty),
      vat_importowy_nieodliczalny: r2(i.import_vat_nondeductible), wysylka_do_klienta: r2(i.outbound_shipping),
      prowizje_platformy: r2(commission), oplaty_platnosci: r2(payment), zwroty: r2(returns), inne: r2(i.other_costs),
      vat_od_sprzedazy: r2(i.sale_price_gross - net),
    },
    target: {
      min_percent: l.min_marza_procent, low_below_percent: l.niska_marza_ponizej_procent, target_percent: l.docelowa_marza_procent,
      price_for_min_gross_pln: priceFor(l.min_marza_procent) && r2(priceFor(l.min_marza_procent)!),
      price_for_target_gross_pln: priceFor(l.docelowa_marza_procent) && r2(priceFor(l.docelowa_marza_procent)!),
    },
    note: 'Marża od przychodu netto, po wszystkich kosztach; bez reklam (liczone osobno). Analiza, nie porada podatkowa.',
  };
}

registerTool({
  name: 'calculate_margin',
  risk: 'internal',
  description: 'Liczy marżę produktu po WSZYSTKICH kosztach (zakup, transport, cło, VAT, prowizje, płatności, zwroty, inne; bez reklam) i ocenia ją wg zasad firmy (minimum, niska marża, docelowa, maks. cena). Podaje też cenę potrzebną do marży minimalnej i docelowej.',
  schema: MarginInput,
  run: async (input) => JSON.stringify(calculateMargin(input), null, 2),
});
