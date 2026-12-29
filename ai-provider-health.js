import { recordDailyUsage } from "./ai-provider-usage.js";
// Persistent model cooldowns shared by chat and ANGUS. Never store API keys.
export async function credentialScope(key) {
  return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(key))), b => b.toString(16).padStart(2, "0")).join("");
}

export function retryDelayMs(status, retryAfter, now = Date.now()) {
  if (Number(status) === 404) return 300000;
  if (Number(status) !== 429) return 0;
  const value = String(retryAfter ?? "").trim();
  if (value) {
    const seconds = Number(value);
    const delay = Number.isFinite(seconds) ? (seconds >= 0 ? seconds * 1000 : NaN) : Math.max(0, Date.parse(value) - now);
    if (Number.isFinite(delay)) return Math.min(7 * 86400000, Math.max(1000, delay));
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

export function providerFailure(status, providerCode, retryAfter = null) {
  return Object.assign(new Error(providerCode), { status, providerCode, retryAfter });
}

// A missing migration or temporary D1 problem must not block existing generation.
// Bound metadata operations separately from the inference deadline.
async function bestEffort(operation, fallback) {
  let timer;
  try {
    return await Promise.race([
      Promise.resolve().then(operation),
      new Promise(resolve => { timer = setTimeout(() => resolve(fallback), 500); }),
    ]);
  } catch {
    return fallback;
  } finally {
    clearTimeout(timer);
  }
}

export async function withProviderHealth({db, providerId, key, modelId, deadline, attemptMs}, execute) {
  const scope = db ? await credentialScope(key) : null;
  const remaining = scope
    ? await bestEffort(() => getProviderCooldown(db, providerId, scope, modelId), 0)
    : 0;
  if (remaining > 0) {
    const error = providerFailure(429, "COOLDOWN");
    error.retryAfterMs = remaining;
    error.skipped = true;
    throw error;
  }
  // Reserve time for the bounded outcome write; never start an upstream call
  // once the shared deadline has expired.
  const timeoutMs = Math.min(attemptMs, deadline - Date.now() - (scope ? 500 : 0));
  if (timeoutMs < 1000) {
    const error = providerFailure(408, "DEADLINE_EXCEEDED");
    error.skipped = true;
    throw error;
  }
  const start = Date.now();
  const record = (outcome,usage) => scope
    ? bestEffort(() => Promise.allSettled([
        recordProviderOutcome(db,{providerId,quotaScope:scope,modelId,latencyMs:Date.now()-start,...outcome}),
        recordDailyUsage(db,{providerId,quotaScope:scope,modelId,...usage}),
      ]),undefined)
    : Promise.resolve();
  try {
    const value = await execute(timeoutMs);
    await record({status:200,success:true},{status:200,success:true,streamStarted:value?.streamStarted===true,tokens:value?.reportedTokens});
    return value;
  } catch (error) {
    // Store only controlled codes; never persist response text or credentials.
    const status = Number(error?.status) || null;
    const controlledCodes = ["EMPTY_RESPONSE", "EMPTY_STREAM", "INVALID_STREAM", "INCOMPLETE_STREAM", "INVALID_RESPONSE", "INVALID_PLAN_JSON", "INVALID_PLAN_SCHEMA", "OUTPUT_TRUNCATED", "PAID_MODEL_BLOCKED"];
    const errorCode = controlledCodes.includes(error?.providerCode) ? error.providerCode : status ? "HTTP_" + status : error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : "PROVIDER_ERROR";
    await record({status, retryAfter:error?.retryAfter, errorCode, ...(error?.providerWide ? {modelId:""} : {})},{status,success:false,tokens:error?.reportedTokens});
    throw error;
  }
}
