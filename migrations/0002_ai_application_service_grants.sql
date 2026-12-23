-- Autorisations des applications pour les API externes vérifiées.
CREATE TABLE IF NOT EXISTS ai_application_service_grants (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  service_id TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (service_id) REFERENCES ai_external_services(id) ON DELETE CASCADE,
  UNIQUE (app_id, service_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_service_grants_app_enabled
  ON ai_application_service_grants(app_id, enabled);