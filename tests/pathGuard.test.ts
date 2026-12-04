import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { testEnv } from './helpers.ts';

const { base, ws } = testEnv('path');
const { resolveInWorkspace, safeReadFile, safeWriteFile } = await import('../server/security/pathGuard.ts');

// Plik "tajny" poza workspace
const secret = path.join(base, 'sekret.txt');
fs.writeFileSync(secret, 'HASŁO DO BANKU');

test('zwykły zapis i odczyt w workspace działa', () => {
  safeWriteFile(ws, 'teksty/a.md', 'treść', 1000);
  assert.equal(safeReadFile(ws, 'teksty/a.md', 1000).text, 'treść');
});

test('blokuje wyjście przez ..', () => {
  for (const p of ['../sekret.txt', 'teksty/../../sekret.txt', '..', 'a/b/../../../sekret.txt', '..\\sekret.txt']) {
    assert.throws(() => resolveInWorkspace(ws, p), /Wyjście poza workspace|Wskaż plik/, p);
  }
});

test('blokuje ścieżki absolutne, ~ i NUL', () => {
  assert.throws(() => resolveInWorkspace(ws, secret), /absolutne/);
  assert.throws(() => resolveInWorkspace(ws, '/etc/passwd'), /absolutne/);
  assert.throws(() => resolveInWorkspace(ws, 'C:/Windows/win.ini'), /absolutne/);
  assert.throws(() => resolveInWorkspace(ws, '~/.ssh/id_rsa'), /domowe/);
  assert.throws(() => resolveInWorkspace(ws, 'a\0b'), /Niedozwolony/);
});

test('blokuje dowiązanie symboliczne do pliku poza workspace (odczyt i zapis)', () => {
  fs.symlinkSync(secret, path.join(ws, 'link.txt'));
  assert.throws(() => safeReadFile(ws, 'link.txt', 1000), /symboliczne/);
  assert.throws(() => safeWriteFile(ws, 'link.txt', 'x', 1000), /symboliczne/);
  assert.equal(fs.readFileSync(secret, 'utf8'), 'HASŁO DO BANKU');
});

test('blokuje katalog-dowiązanie w środku ścieżki', () => {
  fs.symlinkSync(base, path.join(ws, 'furtka'));
  assert.throws(() => safeReadFile(ws, 'furtka/sekret.txt', 1000), /symboliczne/);
  assert.throws(() => safeWriteFile(ws, 'furtka/nowy.txt', 'x', 1000), /symboliczne/);
  assert.equal(fs.existsSync(path.join(base, 'nowy.txt')), false);
});

test('blokuje twarde dowiązanie do pliku poza workspace', () => {
  fs.linkSync(secret, path.join(ws, 'twardy.txt'));
  assert.throws(() => safeReadFile(ws, 'twardy.txt', 1000), /twardymi/);
});

test('limit rozmiaru zapisu', () => {
  assert.throws(() => safeWriteFile(ws, 'duzy.txt', 'x'.repeat(2000), 1000), /za duży/);
});
