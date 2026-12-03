-- Install the dormant policy before rollout. The owner-reviewed activation
-- transaction sets effective_at AFTER the exact new Worker is live. No stored
-- paid receipt, subscription balance, or standing order is updated.
INSERT OR IGNORE INTO console_settings(id,body) VALUES (
  'monthly-grant-policy:v1',
  json_object('effective_at',NULL,'carry_months',0)
);
