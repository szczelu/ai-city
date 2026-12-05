import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testEnv } from './helpers.ts';

testEnv('budget');
const { costUsd, recordUsage, assertBudget, budgetStatus, budgetDecision, setBudgetNotifier } = await import('../server/core/costs.ts');
const { getDb } = await import('../server/db/db.ts');

const asked: any[] = [];
const warned: string[] = [];
setBudgetNotifier({ warn: (t) => warned.push(t), exceeded: (s) => asked.push(s) });

test('koszt liczony wg cennika (Opus 5.5: $4 we / $20 wy za 1M) + wyszukiwania $0.01', () => {
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0 }), 4);
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 0, output_tokens: 1_000_000 }), 20);
  assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 0.1);
  assert.equal(costUsd('nieznany-model', { input_tokens: 1_000_000 }), 5); // ostrożnie: najdroższa stawka
  assert.equal(costUsd('claude-sonnet-5-5', { server_tool_use: { web_search_requests: 3 } }), 0.03);
});

test('budżet 15 USD: ostrzeżenie przy 80%, stop przy 100%, pytanie z przyciskami raz', () => {
  const s0 = budgetStatus();
  assert.equal(s0.limitUsd, 15);
  assert.equal(s0.warnUsd, 12);
  // 650 tys. tokenów wyjścia Opus = $13 → powyżej 80%
  recordUsage({ turnId: null, agentId: 'test', model: 'claude-opus-5-5', usage: { output_tokens: 650_000 }, mock: true });
  assert.equal(warned.length, 1);
  assert.doesNotThrow(() => assertBudget());
  // +$2.2 → $15.2 > $15
  recordUsage({ turnId: null, agentId: 'test', model: 'claude-opus-5-5', usage: { output_tokens: 110_000 }, mock: true });
  assert.equal(budgetStatus().blocked, true);
  assert.throws(() => assertBudget(), /Budżet dzienny wyczerpany/);
  assert.throws(() => assertBudget(), /Budżet dzienny wyczerpany/);
  assert.equal(asked.length, 1, 'pytanie do właściciela tylko raz');
  assert.equal((getDb().prepare('SELECT COUNT(*) c FROM llm_usage').get() as any).c, 2);
});

test('„zwiększ limit” dodaje 5 USD na dziś; „zostaw” — bez kolejnych pytań', () => {
  const msg = budgetDecision('raise', 'test');
  assert.match(msg, /20\.00 USD/);
  assert.equal(budgetStatus().blocked, false);
  assert.doesNotThrow(() => assertBudget());
  // stare przyciski z innego dnia nie działają
  assert.match(budgetDecision('raise', 'test', '2000-01-01'), /innego dnia/);
  assert.equal(budgetStatus().limitUsd, 20);

  recordUsage({ turnId: null, agentId: 'test', model: 'claude-opus-5-5', usage: { output_tokens: 260_000 }, mock: true }); // +$5.2
  assert.throws(() => assertBudget());
  assert.equal(asked.length, 2, 'po zwiększeniu limitu przy kolejnym przekroczeniu pytamy znowu');
  budgetDecision('keep', 'test');
  assert.equal(budgetStatus().keep, true);
  assert.throws(() => assertBudget());
  assert.equal(asked.length, 2);
});
