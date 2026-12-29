// Persistent cooldowns. Scope must identify a quota pool, never an API key.
export function retryDelayMs(status, retryAfter, now = Date.now()) {
  if (Number(status) !== 429) return 0;
  const value = String(retryAfter ?? "").trim();
  if (value) {
    const seconds = Number(value);
    const delay = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - now;
    if (Number.isFinite(delay) && delay > 0) return Math.max(1000, delay);
  }
  return 60000;
}

export async function getProviderCooldown(db, providerId, quotaScope, modelId, now = Date.now()) {
  if (!db) return 0;
  const row = await db.prepare(
    "SELECT MAX(cooldown_until_ms) AS until_ms FROM ai_provider_health WHERE provider_id = ? AND quota_scope = ? AND model_id IN ('', ?)"
  ).bind(providerId, quotaScope, modelId).first();
  return Math.max(0, Number(row?.until_ms || 0) - now);
}

export async function recordProviderOutcome(db, {providerId, quotaScope, modelId = "", status, retryAfter, errorCode = null, latencyMs = null, success = false}, now = Date.now()) {
  if (!db) return;
  const cooldown = success ? 0 : retryDelayMs(status, retryAfter, now);
  await db.prepare(`INSERT INTO ai_provider_health
    (provider_id, quota_scope, model_id, consecutive_failures, cooldown_until_ms, last_http_status, last_error_code, last_latency_ms, updated_at_ms)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(provider_id, quota_scope, model_id) DO UPDATE SET
      consecutive_failures = CASE WHEN excluded.consecutive_failures = 0 THEN 0 ELSE ai_provider_health.consecutive_failures + 1 END,
      cooldown_until_ms = MAX(ai_provider_health.cooldown_until_ms, excluded.cooldown_until_ms),
      last_http_status = excluded.last_http_status,
      last_error_code = excluded.last_error_code,
      last_latency_ms = excluded.last_latency_ms,
      updated_at_ms = excluded.updated_at_ms`)
    .bind(providerId, quotaScope, modelId, success ? 0 : 1, cooldown ? now + cooldown : 0, status ?? null, errorCode, latencyMs, now).run();
}
