INSERT INTO console_records(kind,id,body,created_at,updated_at) VALUES (
  'packages','school-hanukkah-start',
  '{"id":"school-hanukkah-start","name":"סטארט לחצי שנה — מבצע חנוכה","product":"school","billing":"one_time","price_ils":120,"minutes":60,"monthly_minutes":60,"sessions_per_week":3,"validity_days":180,"duration_months":6,"max_payments":6,"max_call_minutes":10,"active":true,"phone_enabled":true,"automated_purchase":false,"recommended":false}',
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now')
);

INSERT INTO plans(id,name,product,billing,price_agorot,included_minutes,validity_days,active,created_at,updated_at,domains_json)
SELECT 'school-hanukkah-start','סטארט לחצי שנה — מבצע חנוכה',product,'one_time',12000,60,180,0,
  strftime('%Y-%m-%dT%H:%M:%fZ','now'),strftime('%Y-%m-%dT%H:%M:%fZ','now'),domains_json
FROM plans WHERE id='school-step';

CREATE UNIQUE INDEX payment_orders_hanukkah_open
  ON payment_orders(customer_id) WHERE package_id='school-hanukkah-start' AND state IN ('selected','issued','awaiting_settlement');
