import { test } from 'node:test';
import assert from 'node:assert/strict';
import { testEnv } from './helpers.ts';

testEnv('budget');
const { costUsd, recordUsage, assertBudget, budgetStatus } = await import('../server/core/costs.ts');

test('koszt liczony wg cennika (Opus 5.5: $4 we / $20 wy za 1M)', () => {
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 1_000_000, output_tokens: 0 }), 4);
  assert.equal(costUsd('claude-opus-5-5', { input_tokens: 0, output_tokens: 1_000_000 }), 20);
  assert.equal(costUsd('claude-sonnet-5-5', { input_tokens: 0, output_tokens: 0, cache_read_input_tokens: 1_000_000 }), 0.1);
  assert.equal(costUsd('nieznany-model', { input_tokens: 1_000_000 }), 5); // ostrożnie: najdroższa stawka
});

test('twardy stop po przekroczeniu dziennego budżetu (20 zł)', () => {
  assert.doesNotThrow(() => assertBudget());
  // 1,1M tokenów wyjścia Opus = $22 ≈ 81 zł > 20 zł
  recordUsage({ turnId: null, agentId: 'test', model: 'claude-opus-5-5', usage: { output_tokens: 1_100_000 }, mock: true });
  assert.equal(budgetStatus().blocked, true);
  assert.throws(() => assertBudget(), /budżet wyczerpany/);
});
