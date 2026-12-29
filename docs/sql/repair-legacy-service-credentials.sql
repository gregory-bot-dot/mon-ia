-- MANUAL, TARGETED REPAIR ONLY: production schema observed 2026-12-29.
-- First verify that PRAGMA table_info(ai_service_credentials) contains NO
-- encryption_version column and confirm the D1 recovery point. Do not apply
-- this to a database already created with migration 0003.
-- This does not re-encrypt or expose any key. Legacy ciphertext must still
-- pass the application's AES-GCM authentication; invalid keys need retesting.
ALTER TABLE ai_service_credentials
  ADD COLUMN encryption_version INTEGER NOT NULL DEFAULT 1;
