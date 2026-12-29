import { providerFailure, retryDelayMs } from "./ai-provider-health.js";

const KNOWN_CODES = new Set(["tool_use_failed", "rate_limit", "rate_limit_exceeded", "quota", "insufficient_quota", "model_not_found"]);

// Provider error bodies are untrusted. Classify them without returning their
// text (which may include a key, a prompt, or private provider metadata).
export function classifyProviderError(providerId, status, retryAfter, payload) {
  const detail = payload?.error && typeof payload.error === "object" ? payload.error : payload;
  const rawCode = String(detail?.code ?? detail?.type ?? payload?.code ?? "");
  const rawMessage = String(detail?.message ?? (typeof payload?.error === "string" ? payload.error : "") ?? "").slice(0, 16384);
  const dailyQuota = status === 429 && /tokens per day|\bTPD\b|daily|free-models-per-day|requests per day/i.test(rawMessage + " " + rawCode);
  const providerWide = status === 429 && providerId === "openrouter" && /free-models-per-day|account-wide|key-wide|requests per day for (?:your|this) (?:key|account)/i.test(rawMessage + " " + rawCode);
  const code = KNOWN_CODES.has(rawCode.toLowerCase()) ? rawCode.toLowerCase() : "HTTP_" + status;
  const error = providerFailure(status, code, retryAfter || (dailyQuota ? "3600" : null));
  error.dailyQuota = dailyQuota;
  error.providerWide = providerWide;
  error.providerMessage = dailyQuota ? "Quota journalier atteint." : status === 429 ? "Quota ou limite temporaire atteint." : status === 404 ? "Modèle indisponible." : code === "tool_use_failed" ? "Appel d'outil non pris en charge." : "HTTP " + status;
  return error;
}

export function eligibleForFallback(error) {
  if (error?.providerCode === "MODEL_INCOMPATIBLE") return true;
  if (error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError") return true;
  const status = Number(error?.status);
  if (status === 400 && error?.providerCode === "tool_use_failed") return true;
  return status === 404 || status === 408 || status === 429 || status >= 500;
}

export function diagnosticFor(candidate, error, success = false) {
  if (success) return {...candidate, status:200, success:true};
  const status = Number(error?.status) || 0;
  const code = error?.providerCode || (error?.name === "TimeoutError" || error?.name === "AbortError" ? "TIMEOUT" : error instanceof TypeError ? "NETWORK_ERROR" : "PROVIDER_ERROR");
  return {
    ...candidate, status, code,
    message:typeof error?.providerMessage === "string" ? error.providerMessage : code,
    success:false,
    ...(error?.skipped ? {skipped:true} : {}),
    ...(Number.isFinite(error?.retryAfterMs) ? {retryAfterMs:error.retryAfterMs} : status === 429 ? {retryAfterMs:retryDelayMs(status,error?.retryAfter)} : {}),
  };
}

export function statusFromErrorPayload(payload) {
  const error = payload?.error;
  const code = error?.code ?? error?.status ?? error?.type;
  const numeric = Number(code);
  if (numeric >= 400 && numeric <= 599) return numeric;
  if (/rate.limit|quota|resource.exhausted/i.test(String(code))) return 429;
  if (/not.found/i.test(String(code))) return 404;
  if (/unauthenticated|invalid.api.key/i.test(String(code))) return 401;
  if (/permission.denied|forbidden/i.test(String(code))) return 403;
  if (/invalid.argument|tool_use_failed/i.test(String(code))) return 400;
  return 502;
}

// A retry hint is advisory, never a promise of availability. When timeouts or
// unavailable models coexist with quota limits, do not postpone other potential
// recovery paths for an entire daily quota window.
export function chainRetryDelayMs(attempts) {
  const hints = attempts.filter(item => item.status === 429 && Number.isFinite(item.retryAfterMs) && item.retryAfterMs > 0).map(item => item.retryAfterMs);
  if (!hints.length) return undefined;
  const mixed = attempts.some(item => item.status !== 429 && item.status !== 404);
  return Math.max(1000,Math.ceil(Math.min(...hints,mixed ? 60000 : 3600000)));
}
