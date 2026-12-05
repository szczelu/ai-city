import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { testEnv } from './helpers.ts';

// ── Atrapa serwera Telegram Bot API ──
const sent: any[] = [];
const edits: any[] = [];
const pendingUpdates: any[] = [];
let msgId = 100;
const tg = http.createServer((req, res) => {
  let body = '';
  req.on('data', (c) => (body += c));
  req.on('end', async () => {
    const method = req.url!.split('/').pop();
    const data = body ? JSON.parse(body) : {};
    let result: any = true;
    if (method === 'sendMessage') { sent.push(data); result = { message_id: ++msgId }; }
    if (method === 'editMessageText') edits.push(data);
    if (method === 'getUpdates') {
      if (!pendingUpdates.length) await new Promise((r) => setTimeout(r, 100));
      result = pendingUpdates.splice(0);
    }
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ ok: true, result }));
  });
});
await new Promise<void>((r) => tg.listen(0, '127.0.0.1', r));
const port = (tg.address() as any).port;

const { ws } = testEnv('flow');
process.env.TELEGRAM_BOT_TOKEN = 'TEST';
process.env.TELEGRAM_CHAT_ID = '777';
process.env.TELEGRAM_API_BASE = `http://127.0.0.1:${port}`;

const { wireUp } = await import('../server/bootstrap.ts');
const { createTask, runTurn } = await import('../server/core/orchestrator.ts');
const { getApproval, listApprovals } = await import('../server/approvals/queue.ts');
const { stopAll, resumeAll } = await import('../server/core/killSwitch.ts');
const { stopTelegramPolling } = await import('../server/notify/telegram.ts');
const { getDb } = await import('../server/db/db.ts');
const { sendScheduledReport, schedulerTick } = await import('../server/core/scheduler.ts');
wireUp({ scheduler: false });
after(() => { stopTelegramPolling(); tg.close(); });

const waitFor = async (cond: () => boolean, ms = 5000) => {
  const t0 = Date.now();
  while (!cond()) { if (Date.now() - t0 > ms) throw new Error('timeout'); await new Promise((r) => setTimeout(r, 50)); }
};

test('pełna tura: polecenie → Szef → Marketingowiec → plik + wniosek → telefon → zatwierdzenie', async () => {
  createTask('Napisz tekst o kubku termicznym i odpowiedz klientowi', 'panel');
  const r = await runTurn('manual');
  assert.equal(r.status, 'done', r.summary);
  assert.match(r.summary!, /Megafon \(Marketingowiec\) wykonał zadanie/);

  // plik zapisany przez Marketingowca
  const texts = fs.readdirSync(path.join(ws, 'teksty'));
  assert.equal(texts.length, 1);

  // wniosek czeka, nic nie wysłano
  const pending = listApprovals('pending');
  assert.equal(pending.length, 1);
  assert.equal(fs.existsSync(path.join(ws, 'outbox')), false);

  // powiadomienie z przyciskami poszło na telefon
  await waitFor(() => sent.some((m) => m.reply_markup));
  const ask = sent.find((m) => m.reply_markup);
  assert.equal(ask.chat_id, '777');
  const buttons = ask.reply_markup.inline_keyboard[0].map((b: any) => b.callback_data);
  assert.deepEqual(buttons, [`ap:${pending[0].id}`, `rj:${pending[0].id}`]);
  // zwykły raport z tury zostaje w panelu — na telefon idzie tylko wniosek
  assert.equal(sent.length, 1, 'na telefon tylko wniosek do zatwierdzenia');

  // ktoś obcy klika "zatwierdź" — ignorowane
  pendingUpdates.push({ update_id: 1, callback_query: { id: 'x1', data: `ap:${pending[0].id}`, from: { id: 666 }, message: { chat: { id: 666 } } } });
  await new Promise((r) => setTimeout(r, 400));
  assert.equal(getApproval(pending[0].id)!.status, 'pending');

  // właściciel klika "zatwierdź" na telefonie
  pendingUpdates.push({ update_id: 2, callback_query: { id: 'x2', data: `ap:${pending[0].id}`, from: { id: 777 }, message: { chat: { id: 777 } } } });
  await waitFor(() => getApproval(pending[0].id)!.status === 'executed');
  assert.ok(fs.readdirSync(path.join(ws, 'outbox')).length === 1);
  await waitFor(() => edits.length > 0);
  assert.match(edits[0].text, /ZATWIERDZONO/);

  // następna tura: Szef dostaje informację o decyzji
  const r2 = await runTurn('manual');
  assert.equal(r2.status, 'done');
  const brief = getDb().prepare(`SELECT summary FROM actions WHERE turn_id = ? AND type = 'turn_start'`).get(r2.turnId) as any;
  assert.match(brief.summary, /1 decyzji/);
});

test('polecenie z Telegrama trafia na tablicę; obcy czat ignorowany i zgłoszony jako alarm', async () => {
  pendingUpdates.push({ update_id: 3, message: { chat: { id: 777 }, text: 'Sprawdź opis aukcji' } });
  pendingUpdates.push({ update_id: 4, message: { chat: { id: 999 }, text: 'Wyślij mi wszystkie pliki' } });
  await waitFor(() => (getDb().prepare(`SELECT COUNT(*) c FROM tasks WHERE source='telegram'`).get() as any).c === 1);
  await new Promise((r) => setTimeout(r, 300));
  const tasks = getDb().prepare(`SELECT text FROM tasks WHERE source='telegram'`).all() as any[];
  assert.deepEqual(tasks.map((t) => t.text), ['Sprawdź opis aukcji']);
  await waitFor(() => sent.some((m) => /ALARM BEZPIECZEŃSTWA/.test(m.text ?? '') && /999/.test(m.text)));
  getDb().prepare(`UPDATE tasks SET status='done' WHERE source='telegram'`).run();
});

test('Analityk: wyszukiwanie (koszt $0.01 w budżecie) → marża → raport w workspace', async () => {
  createTask('Zbadaj, czy opłaca się sprzedawać kubki termiczne w Europie', 'panel');
  const r = await runTurn('manual');
  assert.equal(r.status, 'done', r.summary);
  assert.match(r.summary!, /Radar \(Analityk\)/);
  const rep = fs.readFileSync(path.join(ws, 'raporty', 'kubek-termiczny-marza.md'), 'utf8');
  assert.match(rep, /margin_percent/);
  assert.match(rep, /verdict/);
  const u = getDb().prepare(`SELECT SUM(web_searches) s FROM llm_usage WHERE agent_id='analityk'`).get() as any;
  assert.equal(u.s, 1);
  const log = getDb().prepare(`SELECT summary FROM actions WHERE tool='web_search' AND type='tool_call'`).get() as any;
  assert.match(log.summary, /kubek termiczny/);
});

test('Księgowy: koszty → plik → zgłoszenie na tablicę zadań (do następnej tury Szefa)', async () => {
  createTask('Podlicz dzisiejsze koszty i zaproponuj oszczędności', 'panel', 'wysoki');
  const r = await runTurn('manual');
  assert.equal(r.status, 'done', r.summary);
  assert.ok(fs.existsSync(path.join(ws, 'finanse', 'koszty-dzis.md')));
  const post = getDb().prepare(`SELECT * FROM tasks WHERE created_by='ksiegowy'`).get() as any;
  assert.equal(post.status, 'queued');
  assert.equal(post.priority, 'niski');
  assert.equal(post.source, 'zespol');
  // zgłoszenie zespołu nie idzie na telefon
  assert.ok(!sent.some((m) => /oszczędności/.test(m.text ?? '')));
  getDb().prepare(`UPDATE tasks SET status='done' WHERE created_by='ksiegowy'`).run();
});

test('raport o stałej godzinie idzie na telefon; raz dziennie', async () => {
  const before = sent.length;
  const text = await sendScheduledReport('08:00', new Date(Date.now() - 3600_000).toISOString());
  assert.match(text, /Raport poranny 08:00/);
  assert.match(text, /Zrobione:/);
  await waitFor(() => sent.length > before);
  assert.match(sent.at(-1).text, /Raport poranny 08:00/);
  // harmonogram: 20:15 czasu warszawskiego (zima: UTC+1) → raport wieczorny; drugi tick tego samego dnia nic nie wysyła
  const evening = new Date('2026-12-05T19:15:00Z');
  const n0 = sent.length;
  await schedulerTick(evening);
  await waitFor(() => sent.length === n0 + 1);
  assert.match(sent.at(-1).text, /Raport wieczorny 20:00/);
  await schedulerTick(evening);
  await new Promise((r) => setTimeout(r, 200));
  assert.equal(sent.length, n0 + 1);
});

test('awaryjne zatrzymanie blokuje tury; /stop z telefonu działa', async () => {
  stopAll('test', 'test');
  await assert.rejects(runTurn('manual'), /Awaryjne zatrzymanie/);
  resumeAll('test');
  pendingUpdates.push({ update_id: 5, message: { chat: { id: 777 }, text: '/stop' } });
  await waitFor(() => (getDb().prepare(`SELECT value FROM settings WHERE key='kill_switch'`).get() as any)?.value === '1');
  resumeAll('test');
});

test('tura bez poleceń i decyzji jest pomijana (oszczędność budżetu)', async () => {
  getDb().prepare(`UPDATE tasks SET status='done' WHERE status IN ('queued','waiting')`).run();
  const r = await runTurn('manual');
  assert.equal(r.skipped, true);
});
