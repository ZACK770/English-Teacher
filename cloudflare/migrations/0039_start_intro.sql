-- New, separate cohort. Never modify an existing order or current-period grant.
CREATE TABLE start_intro_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  effective_at TEXT NOT NULL
);
INSERT INTO start_intro_policy VALUES (1,1,strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE start_intro_quotes (
  order_id TEXT PRIMARY KEY,
  customer_id TEXT NOT NULL REFERENCES customers(id),
  intro INTEGER NOT NULL CHECK (intro IN (0,1)),
  state TEXT NOT NULL CHECK (state IN ('reserved','paid','released','retained')),
  created_at TEXT NOT NULL
);
CREATE UNIQUE INDEX start_intro_pending_customer ON start_intro_quotes(customer_id) WHERE state='reserved';
CREATE INDEX start_intro_cap ON start_intro_quotes(intro,state);
CREATE TRIGGER start_intro_paid AFTER UPDATE OF state ON payment_orders
WHEN NEW.state='paid' AND OLD.state<>'paid'
BEGIN
  UPDATE start_intro_quotes SET state='paid' WHERE order_id=NEW.id;
END;
CREATE TRIGGER start_intro_cancelled_selection AFTER UPDATE OF state ON payment_orders
WHEN OLD.state='selected' AND NEW.state='cancelled'
BEGIN
  UPDATE start_intro_quotes SET state='released' WHERE order_id=NEW.id AND state='reserved';
END;
UPDATE console_records SET body=json_set(body,'$.minutes',180,'$.monthly_minutes',180,'$.price_ils',59,'$.first_month_price_ils',25)
WHERE kind='packages' AND id='school-step';
UPDATE plans SET included_minutes=180 WHERE id='school-step';
