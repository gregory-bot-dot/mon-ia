-- Provider health scoped to credential or quota pool; no secrets stored.
CREATE TABLE IF NOT EXISTS ai_provider_health (
  provider_id TEXT NOT NULL,
  quota_scope TEXT NOT NULL,
  model_id TEXT NOT NULL DEFAULT '',
  consecutive_failures INTEGER NOT NULL DEFAULT 0 CHECK (consecutive_failures >= 0),
  cooldown_until_ms INTEGER NOT NULL DEFAULT 0,
  last_http_status INTEGER,
  last_error_code TEXT,
  last_latency_ms INTEGER,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (provider_id, quota_scope, model_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_provider_health_cooldown
  ON ai_provider_health(cooldown_until_ms);
