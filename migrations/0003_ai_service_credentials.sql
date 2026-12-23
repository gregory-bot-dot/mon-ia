-- Credentials for non-LLM services such as Tavily.
-- Secrets are encrypted by the Worker before they are stored.
CREATE TABLE IF NOT EXISTS ai_service_credentials (
  id TEXT PRIMARY KEY,
  service_id TEXT NOT NULL,
  owner_user_id TEXT NOT NULL,
  encrypted_api_key TEXT NOT NULL,
  encryption_version INTEGER NOT NULL DEFAULT 1,
  key_last4 TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending'
    CHECK (status IN ('pending', 'active', 'error', 'disabled')),
  last_tested_at TEXT,
  last_test_status TEXT NOT NULL DEFAULT 'untested'
    CHECK (last_test_status IN ('untested', 'success', 'invalid_key', 'provider_error')),
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE (service_id, owner_user_id)
);
CREATE INDEX IF NOT EXISTS idx_ai_service_credentials_owner
  ON ai_service_credentials(owner_user_id, service_id, status);
