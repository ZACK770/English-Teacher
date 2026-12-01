CREATE TABLE ops_runtime_settings (
  key TEXT PRIMARY KEY,
  value_json TEXT NOT NULL
);

CREATE TABLE provider_balance_ledger (
  id INTEGER PRIMARY KEY,
  provider TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('topup', 'set')),
  amount_cents INTEGER NOT NULL CHECK (amount_cents >= 0 AND (kind = 'set' OR amount_cents > 0)),
  note TEXT,
  created_at TEXT NOT NULL
);

CREATE INDEX provider_balance_ledger_provider ON provider_balance_ledger (provider, id);
