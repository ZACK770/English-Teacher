-- New, separate cohort. Never modify an existing order or current-period grant.
CREATE TABLE start_intro_policy (
  id INTEGER PRIMARY KEY CHECK(id=1),
  enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
  effective_at TEXT
);
INSERT INTO start_intro_policy VALUES (1,0,NULL);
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
-- Applying the schema does not change a catalog or enable a price. A single
-- deliberate post-deployment update activates the catalog and policy together.
CREATE TRIGGER start_intro_activate AFTER UPDATE OF enabled ON start_intro_policy
WHEN OLD.enabled=0 AND NEW.enabled=1
BEGIN
  SELECT CASE WHEN NOT EXISTS (
    SELECT 1 FROM console_records r JOIN plans p ON p.id=r.id
    WHERE r.kind='packages' AND r.id='school-step'
      AND json_extract(r.body,'$.active')=1 AND json_extract(r.body,'$.billing')='monthly'
      AND json_extract(r.body,'$.price_ils')=59 AND p.price_agorot=5900
  ) THEN RAISE(ABORT,'Start catalog requires review') END;
  UPDATE console_records SET body=json_set(body,'$.minutes',180,'$.monthly_minutes',180,'$.price_ils',59,'$.first_month_price_ils',25)
    WHERE kind='packages' AND id='school-step';
  UPDATE plans SET included_minutes=180 WHERE id='school-step';
  UPDATE start_intro_policy SET effective_at=COALESCE(effective_at,strftime('%Y-%m-%dT%H:%M:%fZ','now')) WHERE id=NEW.id;
END;
