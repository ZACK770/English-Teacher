-- Durable do-not-contact requests for nonessential outbound campaigns.
-- Both account and known phones are retained so a changed or re-created
-- customer record cannot silently restore permission to call an old number.
CREATE TABLE IF NOT EXISTS contact_suppressions (
  kind TEXT NOT NULL CHECK(kind IN ('customer','phone')),
  subject TEXT NOT NULL,
  requested_at TEXT NOT NULL,
  actor TEXT NOT NULL,
  PRIMARY KEY(kind,subject)
);
