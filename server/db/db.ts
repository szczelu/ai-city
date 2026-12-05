import Database from 'better-sqlite3';
import path from 'node:path';
import { env } from '../config.ts';

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);

CREATE TABLE IF NOT EXISTS turns (
  id INTEGER PRIMARY KEY, started_at TEXT NOT NULL, ended_at TEXT,
  trigger TEXT NOT NULL, status TEXT NOT NULL, summary TEXT,
  steps INTEGER NOT NULL DEFAULT 0, cost_usd REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
  source TEXT NOT NULL, text TEXT NOT NULL, status TEXT NOT NULL,
  turn_id INTEGER, result TEXT
);

-- Pełny log akcji agentów: tylko dopisywanie (wymuszone triggerami)
CREATE TABLE IF NOT EXISTS actions (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, turn_id INTEGER, agent_id TEXT,
  type TEXT NOT NULL, tool TEXT, summary TEXT NOT NULL, data TEXT, cost_usd REAL
);
CREATE TRIGGER IF NOT EXISTS actions_no_update BEFORE UPDATE ON actions
  BEGIN SELECT RAISE(ABORT, 'log akcji jest tylko do dopisywania'); END;
CREATE TRIGGER IF NOT EXISTS actions_no_delete BEFORE DELETE ON actions
  BEGIN SELECT RAISE(ABORT, 'log akcji jest tylko do dopisywania'); END;

CREATE TABLE IF NOT EXISTS llm_usage (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, day TEXT NOT NULL, turn_id INTEGER,
  agent_id TEXT, model TEXT NOT NULL,
  input_tokens INTEGER NOT NULL, output_tokens INTEGER NOT NULL,
  cache_write_tokens INTEGER NOT NULL, cache_read_tokens INTEGER NOT NULL,
  cost_usd REAL NOT NULL, mock INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS llm_usage_day ON llm_usage(day);

CREATE TABLE IF NOT EXISTS approvals (
  id INTEGER PRIMARY KEY, created_at TEXT NOT NULL, turn_id INTEGER, agent_id TEXT NOT NULL,
  tool TEXT NOT NULL, title TEXT NOT NULL, summary TEXT NOT NULL,
  payload TEXT NOT NULL, payload_hash TEXT NOT NULL,
  status TEXT NOT NULL, decided_at TEXT, decided_via TEXT, result TEXT,
  reported INTEGER NOT NULL DEFAULT 0, telegram_message_id INTEGER
);

-- Obrazy i wykresy: każda próba z pętli jakości (model, prompt, ocena, koszt)
CREATE TABLE IF NOT EXISTS images (
  id INTEGER PRIMARY KEY, ts TEXT NOT NULL, day TEXT NOT NULL, job_id TEXT NOT NULL,
  turn_id INTEGER, agent_id TEXT, purpose TEXT NOT NULL, quality TEXT NOT NULL,
  provider TEXT NOT NULL, model TEXT NOT NULL, attempt INTEGER NOT NULL,
  brief TEXT, prompt TEXT NOT NULL, path TEXT NOT NULL,
  score INTEGER, critique TEXT, passed INTEGER NOT NULL DEFAULT 0, chosen INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0, mock INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS images_day ON images(day);
CREATE INDEX IF NOT EXISTS images_job ON images(job_id);

CREATE TABLE IF NOT EXISTS memory (
  id INTEGER PRIMARY KEY, agent_id TEXT NOT NULL, ts TEXT NOT NULL,
  kind TEXT NOT NULL, content TEXT NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS memory_agent ON memory(agent_id, archived);
`;

let db: Database.Database | null = null;

export function getDb(): Database.Database {
  if (!db) {
    db = new Database(path.join(env.dataDir, 'ai-city.sqlite'));
    db.exec(SCHEMA);
    migrate(db);
  }
  return db;
}

/** Dodaje kolumny z nowszych wersji do istniejącej bazy (bez utraty danych). */
function migrate(d: Database.Database): void {
  const add = (table: string, col: string, def: string) => {
    const cols = (d.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
    if (!cols.includes(col)) d.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  // wspólna tablica zadań: kto zgłosił, priorytet, dla kogo
  add('tasks', 'created_by', "TEXT NOT NULL DEFAULT 'wlasciciel'");
  add('tasks', 'priority', "TEXT NOT NULL DEFAULT 'normalny'");
  add('tasks', 'for_agent', 'TEXT');
  // wyszukiwania w sieci liczone osobno ($ za wyszukiwanie)
  add('llm_usage', 'web_searches', 'INTEGER NOT NULL DEFAULT 0');
  add('llm_usage', 'web_fetches', 'INTEGER NOT NULL DEFAULT 0');
}

export function getSetting(key: string): string | null {
  const row = getDb().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined;
  return row ? row.value : null;
}

export function setSetting(key: string, value: string): void {
  getDb().prepare('INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .run(key, value);
}

export const nowIso = () => new Date().toISOString();
