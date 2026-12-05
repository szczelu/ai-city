import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

/** Izolowane środowisko testowe: osobny workspace i baza. Wywołać PRZED importem modułów serwera. */
export function testEnv(name: string) {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), `aicity-${name}-`));
  const ws = path.join(base, 'workspace');
  const data = path.join(base, 'data');
  const cfg = path.join(base, 'config');
  fs.mkdirSync(ws); fs.mkdirSync(data);
  // kopia konfiguracji — testy mogą ją zmieniać bez ruszania prawdziwych plików
  fs.cpSync(path.join(import.meta.dirname, '..', 'config'), cfg, { recursive: true });
  process.env.CONFIG_DIR = cfg;
  process.env.WORKSPACE_DIR = ws;
  process.env.DATA_DIR = data;
  process.env.LLM_MODE = 'mock';
  process.env.TELEGRAM_BOT_TOKEN = process.env.TELEGRAM_BOT_TOKEN ?? '';
  return { base, ws, data, cfg };
}
