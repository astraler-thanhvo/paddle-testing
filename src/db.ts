import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { config } from "./config";

mkdirSync(config.dataDir, { recursive: true });

export const db = new Database(`${config.dataDir}/paddle-testing.sqlite`, { create: true, strict: true });

db.exec(`
PRAGMA journal_mode = WAL;

CREATE TABLE IF NOT EXISTS webhooks (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  received_at     TEXT NOT NULL,
  event_id        TEXT,
  event_type      TEXT NOT NULL,
  occurred_at     TEXT,
  notification_id TEXT,
  entity_id       TEXT,
  entity_status   TEXT,
  subscription_id TEXT,
  transaction_id  TEXT,
  customer_id     TEXT,
  signature_valid INTEGER NOT NULL,
  response_status INTEGER NOT NULL,
  test_case       TEXT,
  file_path       TEXT NOT NULL,
  headers         TEXT NOT NULL,
  body            TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_webhooks_type ON webhooks(event_type);
CREATE INDEX IF NOT EXISTS idx_webhooks_sub  ON webhooks(subscription_id);
CREATE INDEX IF NOT EXISTS idx_webhooks_txn  ON webhooks(transaction_id);
CREATE INDEX IF NOT EXISTS idx_webhooks_case ON webhooks(test_case);

CREATE TABLE IF NOT EXISTS api_calls (
  id        INTEGER PRIMARY KEY AUTOINCREMENT,
  at        TEXT NOT NULL,
  test_case TEXT,
  method    TEXT NOT NULL,
  path      TEXT NOT NULL,
  request   TEXT,
  status    INTEGER,
  response  TEXT
);

CREATE TABLE IF NOT EXISTS settings (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Pins a Paddle entity (sub_/txn_/adj_...) to a test case so webhooks that
-- arrive later (e.g. renewals) are labeled correctly regardless of the global label.
CREATE TABLE IF NOT EXISTS entity_labels (
  entity_id  TEXT PRIMARY KEY,
  test_case  TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
`);
