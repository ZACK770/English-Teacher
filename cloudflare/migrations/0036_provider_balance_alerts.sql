CREATE TABLE provider_balance_alerts (
  provider TEXT NOT NULL,
  utc_day TEXT NOT NULL,
  PRIMARY KEY (provider, utc_day)
);
