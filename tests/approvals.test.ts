import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { testEnv } from './helpers.ts';

const { ws } = testEnv('approvals');
const { invokeTool } = await import('../server/tools/index.ts');
const { decide, getApproval } = await import('../server/approvals/queue.ts');
const { getDb } = await import('../server/db/db.ts');
const { stopAll, resumeAll, abortSignal } = await import('../server/core/killSwitch.ts');

const ctx = { turnId: null, agentId: 'copywriter', depth: 1, signal: abortSignal(), runAgent: async () => '' };
const allowed = ['files_write', 'files_delete', 'request_send_message'];
const msg = { channel: 'email', to: 'klient@example.com', subject: 'Test', body: 'Dzień dobry', reason: 'test' };

test('akcja zewnętrzna NIE wykonuje się od razu — trafia do kolejki', async () => {
  const r = await invokeTool('request_send_message', msg, ctx, allowed);
  assert.match(r.content, /czeka na zatwierdzenie/);
  const id = Number(/#(\d+)/.exec(r.content)![1]);
  assert.equal(getApproval(id)!.status, 'pending');
  assert.equal(fs.existsSync(path.join(ws, 'outbox')), false);
});

test('zatwierdzenie wykonuje akcję dokładnie raz', async () => {
  const r = await invokeTool('request_send_message', msg, ctx, allowed);
  const id = Number(/#(\d+)/.exec(r.content)![1]);
  const done = await decide(id, 'approve', 'test');
  assert.equal(done.status, 'executed');
  assert.ok(fs.readdirSync(path.join(ws, 'outbox')).some((f) => f.includes(`wniosek-${id}`)));
  await assert.rejects(decide(id, 'approve', 'test'), /już rozstrzygnięty/);
  await assert.rejects(decide(id, 'reject', 'test'), /już rozstrzygnięty/);
});

test('odrzucenie nie wykonuje akcji', async () => {
  fs.writeFileSync(path.join(ws, 'zostaje.txt'), 'x');
  const r = await invokeTool('files_delete', { path: 'zostaje.txt', reason: 'porządki' }, ctx, allowed);
  const id = Number(/#(\d+)/.exec(r.content)![1]);
  assert.equal((await decide(id, 'reject', 'test')).status, 'rejected');
  assert.ok(fs.existsSync(path.join(ws, 'zostaje.txt')));
});

test('zmieniona po fakcie treść wniosku nie zostanie wykonana (suma kontrolna)', async () => {
  const r = await invokeTool('request_send_message', msg, ctx, allowed);
  const id = Number(/#(\d+)/.exec(r.content)![1]);
  const tampered = JSON.stringify({ ...msg, to: 'ktos-inny@example.com' });
  getDb().prepare('UPDATE approvals SET payload = ? WHERE id = ?').run(tampered, id);
  const res = await decide(id, 'approve', 'test');
  assert.equal(res.status, 'failed');
  assert.match(res.result!, /Suma kontrolna/);
});

test('agent nie może użyć narzędzia spoza swojej listy', async () => {
  const r = await invokeTool('files_delete', { path: 'x', reason: 'abc' }, ctx, ['files_write']);
  assert.equal(r.isError, true);
  assert.match(r.content, /Brak uprawnień/);
});

test('podczas awaryjnego zatrzymania nie da się zatwierdzić akcji', async () => {
  const r = await invokeTool('request_send_message', msg, ctx, allowed);
  const id = Number(/#(\d+)/.exec(r.content)![1]);
  stopAll('test', 'test');
  await assert.rejects(decide(id, 'approve', 'test'), /awaryjne zatrzymanie/);
  resumeAll('test');
  assert.equal((await decide(id, 'approve', 'test')).status, 'executed');
});

test('log akcji jest tylko do dopisywania', () => {
  assert.throws(() => getDb().prepare('DELETE FROM actions').run(), /tylko do dopisywania/);
  assert.throws(() => getDb().prepare("UPDATE actions SET summary = 'x'").run(), /tylko do dopisywania/);
});
