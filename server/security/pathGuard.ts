import fs from 'node:fs';
import path from 'node:path';

export class PathGuardError extends Error {
  constructor(msg: string) { super(msg); this.name = 'PathGuardError'; }
}

/**
 * Zamienia ścieżkę podaną przez agenta na bezpieczną ścieżkę absolutną wewnątrz workspace.
 *
 * Blokuje:
 *  - ścieżki absolutne, litery dysków, znaki NUL, "~"
 *  - wyjście w górę przez "..", także po normalizacji
 *  - dowiązania symboliczne na KAŻDYM poziomie ścieżki (także w katalogach pośrednich)
 *  - twarde dowiązania do plików (nlink > 1), które mogłyby wskazywać na plik spoza workspace
 *  - root workspace, który sam jest dowiązaniem (porównujemy realpath)
 */
export function resolveInWorkspace(root: string, userPath: string, opts: { allowRoot?: boolean } = {}): string {
  if (typeof userPath !== 'string') throw new PathGuardError('Ścieżka musi być tekstem.');
  const p = userPath.trim().replace(/\\/g, '/');
  if (p.includes('\0')) throw new PathGuardError('Niedozwolony znak w ścieżce.');
  if (p.startsWith('~')) throw new PathGuardError('Ścieżki domowe (~) są zablokowane.');
  if (path.isAbsolute(p) || /^[a-zA-Z]:/.test(p)) throw new PathGuardError('Ścieżki absolutne są zablokowane — podaj ścieżkę względną w workspace.');

  const realRoot = fs.realpathSync(root);
  const target = path.resolve(realRoot, p === '' ? '.' : p);
  const rel = path.relative(realRoot, target);
  if (rel === '') {
    if (opts.allowRoot) return realRoot;
    throw new PathGuardError('Wskaż plik wewnątrz workspace.');
  }
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new PathGuardError('Wyjście poza workspace jest zablokowane.');

  // Sprawdź każdy istniejący człon ścieżki: żadnych dowiązań symbolicznych.
  let cur = realRoot;
  for (const part of rel.split(path.sep)) {
    cur = path.join(cur, part);
    let st: fs.Stats;
    try { st = fs.lstatSync(cur); } catch (e: any) {
      if (e.code === 'ENOENT') break; // dalsze człony jeszcze nie istnieją (zapis nowego pliku)
      throw e;
    }
    if (st.isSymbolicLink()) throw new PathGuardError('Dowiązania symboliczne są zablokowane.');
    if (st.isFile() && st.nlink > 1) throw new PathGuardError('Pliki z twardymi dowiązaniami są zablokowane.');
  }
  return target;
}

const O_NOFOLLOW = fs.constants.O_NOFOLLOW ?? 0;

/** Odczyt z O_NOFOLLOW: nawet gdyby ktoś podmienił plik na symlink po sprawdzeniu, open się nie powiedzie. */
export function safeReadFile(root: string, userPath: string, maxBytes: number): { text: string; bytes: number; truncated: boolean } {
  const abs = resolveInWorkspace(root, userPath);
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new PathGuardError('To nie jest zwykły plik.');
    const len = Math.min(st.size, maxBytes);
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, 0);
    return { text: buf.toString('utf8'), bytes: st.size, truncated: st.size > maxBytes };
  } finally { fs.closeSync(fd); }
}

export function safeWriteFile(root: string, userPath: string, content: string, maxBytes: number): string {
  const bytes = Buffer.byteLength(content, 'utf8');
  if (bytes > maxBytes) throw new PathGuardError(`Plik za duży (${bytes} B, limit ${maxBytes} B).`);
  const abs = resolveInWorkspace(root, userPath);
  // Tworzymy katalogi pośrednie po kolei, sprawdzając każdy (bez rekurencyjnego mkdir przez symlinki).
  const realRoot = fs.realpathSync(root);
  let cur = realRoot;
  const parts = path.relative(realRoot, path.dirname(abs)).split(path.sep).filter(Boolean);
  for (const part of parts) {
    cur = path.join(cur, part);
    try {
      const st = fs.lstatSync(cur);
      if (st.isSymbolicLink() || !st.isDirectory()) throw new PathGuardError('Niedozwolony element ścieżki.');
    } catch (e: any) {
      if (e.code !== 'ENOENT') throw e;
      fs.mkdirSync(cur);
    }
  }
  const fd = fs.openSync(abs, fs.constants.O_WRONLY | fs.constants.O_CREAT | fs.constants.O_TRUNC | O_NOFOLLOW, 0o644);
  try { fs.writeSync(fd, content); } finally { fs.closeSync(fd); }
  return abs;
}

export function relativeToWorkspace(root: string, abs: string): string {
  return path.relative(fs.realpathSync(root), abs).split(path.sep).join('/');
}

/** Zapis binarny (obrazy) — te same zabezpieczenia co przy tekście. */
export function safeWriteBytes(root: string, userPath: string, bytes: Buffer, maxBytes: number): string {
  if (bytes.length > maxBytes) throw new PathGuardError(`Plik za duży (${bytes.length} B, limit ${maxBytes} B).`);
  const abs = safeWriteFile(root, userPath, '', maxBytes); // tworzy katalogi i pusty plik z kontrolą dowiązań
  const fd = fs.openSync(abs, fs.constants.O_WRONLY | fs.constants.O_TRUNC | O_NOFOLLOW);
  try { fs.writeSync(fd, bytes); } finally { fs.closeSync(fd); }
  return abs;
}

/** Odczyt binarny (podgląd obrazów w panelu). */
export function safeReadBytes(root: string, userPath: string, maxBytes: number): Buffer {
  const abs = resolveInWorkspace(root, userPath);
  const fd = fs.openSync(abs, fs.constants.O_RDONLY | O_NOFOLLOW);
  try {
    const st = fs.fstatSync(fd);
    if (!st.isFile()) throw new PathGuardError('To nie jest zwykły plik.');
    if (st.size > maxBytes) throw new PathGuardError('Plik za duży do podglądu.');
    const buf = Buffer.alloc(st.size);
    fs.readSync(fd, buf, 0, st.size, 0);
    return buf;
  } finally { fs.closeSync(fd); }
}
