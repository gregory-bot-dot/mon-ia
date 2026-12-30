-- Additive, isolated rate limits for fixed public APIs. No existing records changed.
CREATE TABLE IF NOT EXISTS ai_public_api_limits (
  provider TEXT PRIMARY KEY NOT NULL,
  lease_token TEXT NOT NULL,
  available_at INTEGER NOT NULL
);
