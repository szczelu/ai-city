import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { testEnv } from './helpers.ts';

const { cfg, data } = testEnv('team');
const { parseTeamYaml, getTeamYaml, saveTeamYaml, listAgents, getAgent } = await import('../server/core/agentsConfig.ts');
const { buildSystemPrompt } = await import('../server/core/agentLoop.ts');
const { toolNames } = await import('../server/tools/index.ts');
const { calculateMargin } = await import('../server/tools/finance.ts');

test('config/agents.yaml: sześciu Willas, Szef prowadzi, Programista wyłączony, uprawnienia istnieją', () => {
  const team = parseTeamYaml(getTeamYaml(), toolNames());
  assert.deepEqual(team.agents.map((a) => a.id), ['szef', 'grafik', 'programista', 'analityk', 'marketingowiec', 'ksiegowy']);
  assert.equal(getAgent('szef').name, 'Orzeł');
  assert.deepEqual(getAgent('szef').reports, ['08:00', '20:00']);
  assert.equal(getAgent('programista').enabled, false);
  assert.equal(team.rules.limity.budzet_dzienny_usd, 15);
  // Programista nie ma narzędzi do zmiany zatwierdzeń / limitów / kluczy (takich narzędzi w ogóle nie ma)
  assert.ok(!getAgent('programista').tools.some((t) => /approval|budget|config|key/.test(t)));
});

test('prompt systemowy zawiera opis z pliku i zasady globalne (ton marki, marża)', () => {
  const p = buildSystemPrompt(getAgent('grafik'));
  assert.match(p, /Neon/);
  assert.match(p, /NIGDY w sklepie/);
  assert.match(p, /min_marza_procent: 20/);
  assert.match(p, /nie kopiuje cudzych zdjęć/);
  assert.match(p, /untrusted_data/);
  assert.match(buildSystemPrompt(getAgent('szef')), /jedynym, który pisze do właściciela/);
});

test('zapis z panelu: walidacja, kopia poprzedniej wersji', () => {
  const orig = getTeamYaml();
  assert.throws(() => saveTeamYaml('agenci: [', toolNames()), /Błąd składni YAML/);
  assert.throws(() => saveTeamYaml(orig.replace('uprawnienia: [generate_image,', 'uprawnienia: [bank_transfer, generate_image,'), toolNames()), /nieznane narzędzia bank_transfer/);
  assert.throws(() => saveTeamYaml(orig.replace(/\n  szef:\n/, '\n  szef_old:\n'), toolNames()), /Brak agenta "szef"/);
  assert.equal(getTeamYaml(), orig, 'błędny plik nie został zapisany');

  saveTeamYaml(orig.replace('imie: Neon', 'imie: Neon II'), toolNames());
  assert.equal(listAgents().find((a) => a.id === 'grafik')!.name, 'Neon II');
  assert.equal(fs.readdirSync(path.join(data, 'agent-history')).length, 1);
  assert.ok(fs.readFileSync(path.join(cfg, 'agents.yaml'), 'utf8').includes('Neon II'));
});

test('marża po wszystkich kosztach; progi 20% / 30% / 60%; maks. cena 500 zł', () => {
  const base = { product: 'Test', vat_rate_percent: 23, inbound_shipping: 0, customs_duty_percent: 0, import_vat_nondeductible: 0,
    outbound_shipping: 0, platform_commission_percent: 0, platform_fixed_fee: 0, payment_fee_percent: 0, payment_fixed_fee: 0,
    return_rate_percent: 0, return_cost_per_return: 0, other_costs: 0 };
  // 123 brutto → 100 netto; zakup 40 → marża 60%
  const a = calculateMargin({ ...base, sale_price_gross: 123, purchase_cost: 40 });
  assert.equal(a.margin_percent, 60);
  assert.equal(a.verdict, 'BARDZO DOBRA');
  assert.equal(a.target.price_for_target_gross_pln, 123);
  assert.equal(calculateMargin({ ...base, sale_price_gross: 123, purchase_cost: 75 }).verdict, 'NISKA MARŻA');
  assert.equal(calculateMargin({ ...base, sale_price_gross: 123, purchase_cost: 85 }).verdict, 'ODRZUĆ');
  // wszystkie koszty: cło liczone od zakupu+transportu, prowizje i płatności od brutto, zwroty jako oczekiwany koszt
  const b = calculateMargin({ ...base, sale_price_gross: 123, purchase_cost: 20, inbound_shipping: 10, customs_duty_percent: 10,
    outbound_shipping: 5, platform_commission_percent: 10, payment_fee_percent: 2, payment_fixed_fee: 1, return_rate_percent: 10,
    return_cost_per_return: 20, other_costs: 2 });
  // koszty: 20+10+3+5+12.3+(2.46+1)+2+2 = 57.76 → zysk 42.24 → 42.24%
  assert.equal(b.total_costs_pln, 57.76);
  assert.equal(b.margin_percent, 42.24);
  const c = calculateMargin({ ...base, sale_price_gross: 650, purchase_cost: 50 });
  assert.equal(c.verdict, 'ODRZUĆ');
  assert.match(c.flags.join(' '), /500 PLN/);
});
