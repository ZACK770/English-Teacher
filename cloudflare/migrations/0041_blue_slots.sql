CREATE TABLE IF NOT EXISTS blue_slots (
  call_id TEXT PRIMARY KEY REFERENCES active_calls(call_id) ON DELETE CASCADE,
  owner_id TEXT NOT NULL
);
