-- Observed daily inference attempts, not the provider's billing/quota ledger.
CREATE TABLE IF NOT EXISTS ai_provider_usage_daily (
  provider_id TEXT NOT NULL,
  quota_scope TEXT NOT NULL,
  day_utc TEXT NOT NULL,
  model_id TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  successes INTEGER NOT NULL DEFAULT 0,
  rate_limits INTEGER NOT NULL DEFAULT 0,
  stream_starts INTEGER NOT NULL DEFAULT 0,
  usage_samples INTEGER NOT NULL DEFAULT 0,
  reported_tokens INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (provider_id, quota_scope, day_utc, model_id)
);
