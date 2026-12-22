-- AI HUB — registre des services API non-IA
-- Migration additive : ne modifie aucune table existante.
CREATE TABLE IF NOT EXISTS ai_external_services (
  id TEXT PRIMARY KEY,
  owner_user_id TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'manual',
  external_id TEXT,
  name TEXT NOT NULL,
  category TEXT,
  description TEXT,
  website_url TEXT,
  documentation_url TEXT,
  auth_type TEXT,
  listed_health INTEGER,
  review_status TEXT NOT NULL DEFAULT 'discovered'
    CHECK (review_status IN ('discovered','verified','rejected')),
  raw_json TEXT NOT NULL DEFAULT '{}',
  discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  reviewed_at TEXT,
  UNIQUE(owner_user_id, source, external_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_external_services_owner_status
  ON ai_external_services(owner_user_id, review_status);
CREATE INDEX IF NOT EXISTS idx_ai_external_services_owner_category
  ON ai_external_services(owner_user_id, category);
