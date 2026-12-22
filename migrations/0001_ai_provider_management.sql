-- AI HUB — Gestion centralisée des fournisseurs IA
-- Première migration D1 : schéma uniquement, sans données ni secrets.
-- Les clés API seront chiffrées côté Worker avant insertion.

PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS ai_providers (
  provider_id TEXT PRIMARY KEY,
  display_name TEXT NOT NULL,
  endpoint TEXT NOT NULL,
  protocol TEXT NOT NULL DEFAULT 'openai-compatible',
  status TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'disabled', 'planned')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE IF NOT EXISTS ai_provider_models (
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  display_name TEXT,
  supports_text INTEGER NOT NULL DEFAULT 1
    CHECK (supports_text IN (0, 1)),
  supports_vision INTEGER NOT NULL DEFAULT 0
    CHECK (supports_vision IN (0, 1)),
  supports_tools INTEGER NOT NULL DEFAULT 0
    CHECK (supports_tools IN (0, 1)),
  cost_tier TEXT NOT NULL DEFAULT 'unknown'
    CHECK (cost_tier IN ('free', 'free-tier', 'paid', 'unknown')),
  status TEXT NOT NULL DEFAULT 'available'
    CHECK (status IN ('available', 'disabled', 'planned')),
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (provider_id, model_id),
  FOREIGN KEY (provider_id) REFERENCES ai_providers(provider_id)
    ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS ai_provider_credentials (
  id TEXT PRIMARY KEY,
  provider_id TEXT NOT NULL,
  owner_user_id TEXT,
  display_name TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  encryption_version TEXT NOT NULL DEFAULT 'v1',
  key_last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'disabled'
    CHECK (status IN ('active', 'disabled')),
  last_test_status TEXT NOT NULL DEFAULT 'untested'
    CHECK (last_test_status IN ('untested', 'success', 'failure')),
  last_tested_at TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (provider_id) REFERENCES ai_providers(provider_id)
);

CREATE INDEX IF NOT EXISTS idx_ai_credentials_provider_status
  ON ai_provider_credentials(provider_id, status);

CREATE INDEX IF NOT EXISTS idx_ai_credentials_owner
  ON ai_provider_credentials(owner_user_id);

CREATE TABLE IF NOT EXISTS ai_application_grants (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  credential_id TEXT NOT NULL,
  model_id TEXT,
  allow_generation INTEGER NOT NULL DEFAULT 1
    CHECK (allow_generation IN (0, 1)),
  allow_paid INTEGER NOT NULL DEFAULT 0
    CHECK (allow_paid IN (0, 1)),
  max_requests_per_day INTEGER,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (credential_id) REFERENCES ai_provider_credentials(id)
    ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ai_grants_app
  ON ai_application_grants(app_id);

CREATE TABLE IF NOT EXISTS ai_routing_policies (
  id TEXT PRIMARY KEY,
  app_id TEXT NOT NULL,
  owner_user_id TEXT,
  task_type TEXT NOT NULL DEFAULT 'general',
  primary_credential_id TEXT,
  fallback_credential_ids_json TEXT NOT NULL DEFAULT '[]',
  allow_paid_fallback INTEGER NOT NULL DEFAULT 0
    CHECK (allow_paid_fallback IN (0, 1)),
  max_cost_tier TEXT NOT NULL DEFAULT 'free'
    CHECK (max_cost_tier IN ('free', 'free-tier', 'paid', 'unknown')),
  enabled INTEGER NOT NULL DEFAULT 1
    CHECK (enabled IN (0, 1)),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (primary_credential_id) REFERENCES ai_provider_credentials(id)
);

CREATE INDEX IF NOT EXISTS idx_ai_routing_app_owner
  ON ai_routing_policies(app_id, owner_user_id, task_type);

CREATE TABLE IF NOT EXISTS ai_provider_usage (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL,
  app_id TEXT NOT NULL,
  user_id TEXT,
  credential_id TEXT,
  provider_id TEXT NOT NULL,
  model_id TEXT NOT NULL,
  status TEXT NOT NULL
    CHECK (status IN ('success', 'failure', 'fallback')),
  input_tokens INTEGER,
  output_tokens INTEGER,
  latency_ms INTEGER,
  error_code TEXT,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (credential_id) REFERENCES ai_provider_credentials(id)
);

CREATE INDEX IF NOT EXISTS idx_ai_usage_app_created
  ON ai_provider_usage(app_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_usage_user_created
  ON ai_provider_usage(user_id, created_at);

CREATE INDEX IF NOT EXISTS idx_ai_usage_request
  ON ai_provider_usage(request_id);
