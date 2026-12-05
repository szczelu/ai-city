import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { Resvg } from '@resvg/resvg-js';
import { testEnv } from './helpers.ts';

// Atrapy API OpenAI i Gemini: sprawdzamy kształt zapytań wysyłanych przez adaptery.
const png = Buffer.from(new Resvg('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="red"/></svg>').render().asPng());
const seen: { url: string; headers: http.IncomingHttpHeaders; body: any }[] = [];
const srv = http.createServer((req, res) => {
  let b = '';
  req.on('data', (c) => (b += c));
  req.on('end', () => {
    seen.push({ url: req.url!, headers: req.headers, body: b ? JSON.parse(b) : null });
    res.setHeader('content-type', 'application/json');
    if (req.url === '/openai/images/generations') return res.end(JSON.stringify({ data: [{ b64_json: png.toString('base64') }] }));
    if (req.url!.startsWith('/gemini/models/')) {
      return res.end(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'ok' }, { inlineData: { mimeType: 'image/png', data: png.toString('base64') } }] } }] }));
    }
    res.statusCode = 404; res.end('{}');
  });
});
await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
after(() => srv.close());
const base = `http://127.0.0.1:${(srv.address() as any).port}`;

const { ws } = testEnv('providers');
Object.assign(process.env, { IMAGE_MODE: 'real', OPENAI_API_KEY: 'sk-test', GEMINI_API_KEY: 'g-test', OPENAI_BASE_URL: `${base}/openai`, GEMINI_BASE_URL: `${base}/gemini`, MOCK_JUDGE_SCORES: '9' });
const { runImageJob, pickRoute } = await import('../server/images/router.ts');
const { env } = await import('../server/config.ts');

const job = (purpose: 'sales' | 'text_heavy', over = {}) => ({ agentId: 'grafik', turnId: null, brief: 'Test', name: 'test', prompt: 'A red square, studio light, minimal background', purpose, quality: 'standard' as const, aspect: '16:9' as const, ...over });

test('Nano Banana (Gemini): poprawne zapytanie generateContent i zapis obrazu', async () => {
  const out = await runImageJob(job('sales'));
  const req = seen.find((s) => s.url.startsWith('/gemini/'))!;
  assert.equal(req.url, '/gemini/models/gemini-3.1-flash-image:generateContent');
  assert.equal(req.headers['x-goog-api-key'], 'g-test');
  assert.deepEqual(req.body.generationConfig, { responseModalities: ['TEXT', 'IMAGE'], imageConfig: { aspectRatio: '16:9' } });
  assert.equal(req.body.contents[0].parts[0].text, 'A red square, studio light, minimal background');
  const file = /obrazy\/\S+\.png/.exec(out)![0];
  assert.deepEqual(fs.readFileSync(path.join(ws, file)), png);
});

test('GPT Image (OpenAI): poprawne zapytanie images/generations', async () => {
  await runImageJob(job('text_heavy', { required_text: 'PROMOCJA -20%' }));
  const req = seen.find((s) => s.url === '/openai/images/generations')!;
  assert.equal(req.headers.authorization, 'Bearer sk-test');
  assert.deepEqual(req.body, { model: 'gpt-image-2', prompt: 'A red square, studio light, minimal background', size: '1536x1024', quality: 'medium', n: 1, output_format: 'png' });
});

test('brak klucza Gemini → model zastępczy OpenAI (zapisane w logu)', () => {
  env.geminiKey = '';
  const r = pickRoute('sales', 'standard');
  assert.equal(r.route.provider, 'openai');
  assert.match(r.note, /Brak klucza GEMINI/);
  env.openaiKey = '';
  assert.throws(() => pickRoute('sales', 'standard'), /Brak kluczy API/);
});
