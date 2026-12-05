import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { testEnv } from './helpers.ts';

const { ws } = testEnv('images');
process.env.IMAGE_MODE = 'mock';
await import('../server/tools/index.ts');
const { pickRoute, runImageJob } = await import('../server/images/router.ts');
const { invokeTool } = await import('../server/tools/registry.ts');
const { abortSignal } = await import('../server/core/killSwitch.ts');
const { getDb, nowIso } = await import('../server/db/db.ts');
const { warsawDate } = await import('../server/core/time.ts');

const job = (over = {}) => ({
  agentId: 'grafik', turnId: null, brief: 'Zdjęcie główne oferty', name: 'Kubek Termiczny',
  prompt: 'Product photo of a black thermal mug on an oak table, soft light', purpose: 'sales' as const,
  quality: 'standard' as const, aspect: '1:1' as const, ...over,
});
const rowsFor = (jobId: string) => getDb().prepare('SELECT * FROM images WHERE job_id = ? ORDER BY attempt').all(jobId) as any[];
const jobIdOf = (out: string) => /Zadanie: ([0-9a-f]+)/.exec(out)![1];

test('router: cel × jakość → model z config/images.yaml', () => {
  assert.deepEqual(pickRoute('sales', 'standard').route, { provider: 'gemini', model: 'gemini-3.1-flash-image' });
  assert.equal(pickRoute('sales', 'high').route.model, 'gemini-3-pro-image');
  assert.equal(pickRoute('text_heavy', 'high').route.provider, 'openai');
  assert.equal(pickRoute('sketch', 'high').route.quality, 'low'); // szkice zawsze najtańsze
});

test('pętla jakości: słaba 1. próba → poprawiony prompt → 2. próba zaliczona', async () => {
  delete process.env.MOCK_JUDGE_SCORES; // demo: 6, potem 9
  const out = await runImageJob(job());
  const rows = rowsFor(jobIdOf(out));
  assert.equal(rows.length, 2);
  assert.deepEqual(rows.map((r) => r.score), [6, 9]);
  assert.equal(rows[1].chosen, 1);
  assert.equal(rows[0].chosen, 0);
  assert.notEqual(rows[1].prompt, rows[0].prompt, 'druga próba ma poprawiony prompt');
  assert.match(rows[0].critique, /Wady|defects/);
  for (const r of rows) assert.ok(fs.existsSync(path.join(ws, r.path)), r.path);
  assert.match(out, /ocena 9\/10, zaliczony/);
});

test('limit prób: przy samych słabych ocenach kończy po max_attempts i wybiera najlepszą', async () => {
  process.env.MOCK_JUDGE_SCORES = '4,7,5,6';
  const out = await runImageJob(job({ name: 'trudny' }));
  delete process.env.MOCK_JUDGE_SCORES;
  const rows = rowsFor(jobIdOf(out));
  assert.equal(rows.length, 4);
  assert.equal(rows.find((r) => r.chosen)!.score, 7);
  assert.match(out, /NIE osiągnął progu/);
  assert.match(out, /Wyczerpano limit 4 prób/);
});

test('model i prompt każdej próby są zapisane w logu akcji', () => {
  const logs = getDb().prepare(`SELECT summary FROM actions WHERE tool = 'generate_image' AND summary LIKE 'Obraz %'`).all() as any[];
  assert.ok(logs.length >= 6);
  assert.match(logs[0].summary, /gemini\/gemini-3\.1-flash-image[\s\S]*Prompt: /);
});

test('dzienny limit na obrazy: generowanie zatrzymuje się łagodnie', async () => {
  // symulujemy wcześniejsze wydatki na obrazy: 1,30 $ ≈ 4,81 zł z limitu 5 zł
  getDb().prepare(`INSERT INTO images(ts, day, job_id, purpose, quality, provider, model, attempt, prompt, path, cost_usd) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
    .run(nowIso(), warsawDate(), 'stare', 'sales', 'high', 'gemini', 'x', 1, 'x', 'x.png', 1.3);
  const out = await runImageJob(job({ name: 'ponad-limit' }));
  assert.match(out, /Nie wygenerowano obrazu\. Dzienny limit na obrazy/);
});

test('wykres rysowany kodem: PNG + SVG, polskie znaki, źródło danych', async () => {
  const ctx = { turnId: null, agentId: 'grafik', depth: 1, signal: abortSignal(), runAgent: async () => '' };
  const r = await invokeTool('create_chart', {
    name: 'Sprzedaż ../../etc', title: 'Sprzedaż kubków — źródła ruchu', chart_type: 'pie',
    data: [{ label: 'Allegro', value: 62.5 }, { label: 'AliExpress', value: 37.5 }], unit: '%', source: 'raport-listopad.md',
  }, ctx, ['create_chart']);
  assert.ok(!r.isError, r.content);
  const png = /wykresy\/[^\s]+\.png/.exec(r.content)![0];
  assert.ok(png.startsWith('wykresy/sprzedaz-etc-'), 'nazwa oczyszczona, bez ../');
  const pngBytes = fs.readFileSync(path.join(ws, png));
  assert.equal(pngBytes.subarray(1, 4).toString(), 'PNG');
  const svg = fs.readFileSync(path.join(ws, png.replace(/\.png$/, '.svg')), 'utf8');
  assert.match(svg, /Sprzedaż kubków — źródła ruchu/);
  assert.match(svg, /Źródło: raport-listopad\.md/);
});

test('generate_image odrzuca cel "wykres" (wykresy tylko kodem)', async () => {
  const ctx = { turnId: null, agentId: 'grafik', depth: 1, signal: abortSignal(), runAgent: async () => '' };
  const r = await invokeTool('generate_image', { ...job(), purpose: 'chart', brief: 'wykres sprzedaży' }, ctx, ['generate_image']);
  assert.equal(r.isError, true);
});
