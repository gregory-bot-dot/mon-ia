-- Autorisations ANGUS pour les clés API conservées comme secrets Cloudflare Worker.
CREATE TABLE IF NOT EXISTS ai_runtime_application_grants (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  provider_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (app_id, provider_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_runtime_grants_app_enabled
  ON ai_runtime_application_grants(app_id, enabled);
