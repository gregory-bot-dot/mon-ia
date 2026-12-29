// One routing engine for all callers. Policies may differ by caller, but quota,
// timeout, error classification, model permissions and attempts are shared.
// The caller resolves only its own authorized credentials; this module never
// reads a Worker secret or the grants table itself.
import { ANGUS_PROVIDERS, CHAT_PROVIDERS, CHAT_MODES, DEFAULT_MODELS } from "./provider-catalog.js";
import { providerFailure, withProviderHealth } from "./ai-provider-health.js";
import { diagnosticFor, eligibleForFallback } from "./ai-provider-errors.js";

const candidate = (provider, model) => ({provider, model});

export function modelAllowed(profile, provider, model) {
  if (typeof model !== "string") return false;
  if (provider === "openrouter" && model !== "openrouter/free" && !model.endsWith(":free")) return false;
  if (profile === "chat") return Object.hasOwn(CHAT_PROVIDERS, provider) && CHAT_PROVIDERS[provider].models.includes(model);
  if (profile === "angus") {
    if (!Object.hasOwn(ANGUS_PROVIDERS, provider)) return false;
    const entry = ANGUS_PROVIDERS[provider];
    return [entry.model, entry.quotaFallbackModel, entry.visionModel, ...(entry.fallbackModels || [])].includes(model);
  }
  return false;
}

export function supportsImages(profile, provider, model) {
  if (!modelAllowed(profile, provider, model)) return false;
  if (provider === "groq") return false;
  if (provider === "gemini") return profile === "chat";
  if (provider === "openrouter") return profile === "angus" ? model === ANGUS_PROVIDERS.openrouter.visionModel : CHAT_MODES.vision.includes(model);
  return false;
}

export function chatPolicy({provider, model, hasImages = false, maxTokens}) {
  const primary = candidate(provider, model);
  return {
    profile:"chat", primary, hasImages, budgetMs:45000, maxAttempts:3,
    primaryTimeoutMs:maxTokens > 2048 ? 25000 : 15000,
    fallbackTimeoutMs:maxTokens > 2048 ? 25000 : 15000,
    fallbacks(error) {
      if (provider === "cloudflare") return []; // explicit trial only; never auto-replay native binding
      if (hasImages) {
        // Images never go to Groq or a text-only OpenRouter model. Gemini
        // remains isolated if explicitly selected for an image request.
        if (provider === "groq" || provider === "openrouter") {
          return CHAT_MODES.vision.map(id => candidate("openrouter", id));
        }
        return [];
      }
      if (provider === "groq") {
        const choices = [candidate("openrouter", DEFAULT_MODELS.openrouter)];
        if (Number(error?.status) === 429 && model !== ANGUS_PROVIDERS.groq.quotaFallbackModel) {
          choices.push(candidate("groq", ANGUS_PROVIDERS.groq.quotaFallbackModel));
        }
        return choices;
      }
      const choices = [];
      if (provider === "openrouter" && model !== DEFAULT_MODELS.openrouter) choices.push(candidate("openrouter", DEFAULT_MODELS.openrouter));
      choices.push(candidate("groq", DEFAULT_MODELS.groq));
      return choices;
    },
    reserveMs(current,pending) {
      return current.provider === "openrouter" && pending.some(item => item.provider === "groq" && item.model === ANGUS_PROVIDERS.groq.quotaFallbackModel) ? 10000 : 0;
    },
  };
}

// The AI HUB UI explicitly opts in to automatic routing. Manual selections and
// legacy clients keep chatPolicy, including their existing authorization rules.
export function autoChatPolicy({provider,model,hasImages=false,maxTokens,workersCompatible=false}) {
  const primary=candidate(provider,model);
  const knownText=[
    candidate("groq",DEFAULT_MODELS.groq),
    candidate("openrouter",DEFAULT_MODELS.openrouter),
    candidate("gemini",DEFAULT_MODELS.gemini),
    ...(workersCompatible&&maxTokens<=2048?[candidate("cloudflare",ANGUS_PROVIDERS.cloudflare.model)]:[]),
  ];
  const independent=(hasImages?[candidate("openrouter",ANGUS_PROVIDERS.openrouter.visionModel),candidate("gemini",DEFAULT_MODELS.gemini)]:knownText)
    .filter(item=>item.provider!==primary.provider);
  return {
    profile:"chat",primary,hasImages,budgetMs:45000,maxAttempts:4,
    primaryTimeoutMs:maxTokens>2048?25000:15000,
    fallbackTimeoutMs:maxTokens>2048?22000:15000,
    plannedFallbacks:independent,
    fallbacks(error) {
      const secondary=hasImages
        ? CHAT_MODES.vision.map(id=>candidate("openrouter",id))
        : [
            ...(provider==="openrouter"&&model!==DEFAULT_MODELS.openrouter?[candidate("openrouter",DEFAULT_MODELS.openrouter)]:[]),
            ...(provider==="groq"&&Number(error?.status)===429&&model!==ANGUS_PROVIDERS.groq.quotaFallbackModel?[candidate("groq",ANGUS_PROVIDERS.groq.quotaFallbackModel)]:[]),
          ];
      return [...independent,...secondary];
    },
    reserveMs(current,pending) {
      // Give other independent configured providers a chance within 45 s;
      // secondary models never consume time reserved for an independent pool.
      return Math.min(3,new Set(pending.filter(item=>item.provider!==current.provider).map(item=>item.provider)).size)*8000;
    },
  };
}

export function angusPolicy({primary, hasImages = false, complex = false, hasOpenRouter = false, hasGemini = false, hasWorkersAI = false}) {
  // Long text requests benefit from a larger Gemini window, but only
  // within the existing shared deadline (ANGUS itself times out at 65 s).
  const extendedGemini = complex && hasGemini && !hasImages;
  return {
    profile:"angus", primary, hasImages, budgetMs:58000, maxAttempts:4,
    primaryTimeoutMs:complex ? (hasWorkersAI&&extendedGemini&&hasOpenRouter&&primary.provider==="groq"?18000:extendedGemini && primary.provider !== "gemini" ? 24000 : 28000) : 18000,
    fallbackTimeoutMs:complex ? 22000 : 15000,
    attemptTimeoutMs(current, isPrimary) {
      if (extendedGemini && current.provider === "gemini") return 45000;
      if (current.provider === "cloudflare") return complex ? 28000 : 15000;
      return isPrimary ? this.primaryTimeoutMs : this.fallbackTimeoutMs;
    },
    fallbacks(error) {
      if (hasImages) return [];
      const groqQuota = primary.provider === "groq" && Number(error?.status) === 429;
      const generic = primary.provider === "groq" && hasOpenRouter ? [candidate("openrouter", ANGUS_PROVIDERS.openrouter.model)] : [];
      const gemini = hasGemini && primary.provider !== "gemini" ? [candidate("gemini", ANGUS_PROVIDERS.gemini.model)] : [];
      const cloudflare = hasWorkersAI && primary.provider !== "cloudflare" ? [candidate("cloudflare", ANGUS_PROVIDERS.cloudflare.model)] : [];
      const secondary = groqQuota ? [candidate("groq", ANGUS_PROVIDERS.groq.quotaFallbackModel)] : [];
      const specialist = hasOpenRouter ? ANGUS_PROVIDERS.openrouter.fallbackModels.map(model => candidate("openrouter", model)) : [];
      return error?.dailyQuota
        ? [...generic, ...gemini, ...cloudflare, ...secondary, ...specialist]
        : [...generic, ...gemini, ...cloudflare, ...specialist.slice(0,1), ...secondary, ...specialist.slice(1)];
    },
    reserveMs(current, pending, remainingMs=58000) {
      // If Cloudflare is available, keep a separate window for the fourth pool.
      // Without it preserve the existing Gemini reservation and maximum.
      const nativePending=pending.some(item=>item.provider==="cloudflare"&&current.provider!=="cloudflare");
      if (pending.some(item => item.provider === "gemini")) return nativePending?(extendedGemini?28000:18000):(extendedGemini ? 25000 : 17000);
      if(nativePending) {
        // When Gemini and Workers AI are the only remaining independent pools,
        // split the actual remaining window instead of starving the last one.
        return current.provider==="gemini"
          ? Math.floor(Math.min(complex?28000:15000,Math.max(0,remainingMs)/2))
          : complex?10000:8000;
      }
      // Preserve time for Groq 20b when quota on 120b made it a candidate.
      return current.provider === "openrouter" && pending.some(item => item.provider === "groq" && item.model === ANGUS_PROVIDERS.groq.quotaFallbackModel) ? 12000 : 0;
    },
  };
}

const keyOf = ({provider,model}) => provider + ":" + model;

// Candidate list and credentials come only from the caller's trusted routing
// policy. A failed authorization is never repaired by borrowing another key.
export async function routeAI({policy, credentials, db, execute}) {
  const {primary, profile} = policy;
  const credentialFor = provider => Object.hasOwn(credentials,provider) ? credentials[provider] : null;
  const deadline = Date.now() + policy.budgetMs;
  const pending = [primary];
  const visited = new Set();
  const denied = new Set();
  const attempts = [];
  let actualAttempts = 0;
  let primaryError = null;
  let lastError = null;
  let fallbackAttempted = false;
  let fallbackAvailable = false;

  while (pending.length && actualAttempts < policy.maxAttempts && Date.now() < deadline) {
    const current = pending.shift();
    const id = keyOf(current);
    if (visited.has(id)) continue;
    visited.add(id);
    const isPrimary = id === keyOf(primary);
    if (!isPrimary) fallbackAttempted = true;
    if (denied.has(current.provider)) continue;
    const key = credentialFor(current.provider);
    try {
      if (!modelAllowed(profile,current.provider,current.model)) {
        throw providerFailure(402, "MODEL_NOT_ALLOWED");
      }
      if (policy.hasImages && !supportsImages(profile,current.provider,current.model)) {
        throw Object.assign(providerFailure(400,"MODEL_INCOMPATIBLE"),{skipped:true});
      }
      if (!key) throw Object.assign(providerFailure(503,"CREDENTIAL_UNAVAILABLE"),{skipped:true});
      const future = isPrimary && policy.plannedFallbacks ? policy.plannedFallbacks : pending;
      const reserve = policy.reserveMs?.(current, future.filter(item => credentialFor(item.provider) && !denied.has(item.provider)),deadline-Date.now()) || 0;
      const cap = policy.attemptTimeoutMs?.(current,isPrimary) ?? (isPrimary ? policy.primaryTimeoutMs : policy.fallbackTimeoutMs);
      const attemptMs = Math.min(cap, deadline - Date.now() - reserve);
      if (attemptMs < 1000) throw Object.assign(providerFailure(408,"DEADLINE_EXCEEDED"),{skipped:true});
      const value = await withProviderHealth({db,providerId:current.provider,key,modelId:current.model,deadline:deadline-reserve,attemptMs}, timeoutMs => {
        actualAttempts++;
        return execute({...current,key,timeoutMs});
      });
      attempts.push(diagnosticFor(current,null,true));
      return {ok:true,value,selected:current,actualAttempts,attempts,fallbackUsed:!isPrimary,fallbackAttempted};
    } catch (error) {
      if (!isPrimary && error?.providerCode === "CREDENTIAL_UNAVAILABLE") continue;
      lastError = error;
      attempts.push(diagnosticFor(current,error));
      const blockedProvider = [401,402,403].includes(Number(error?.status)) || error?.providerWide === true;
      if (blockedProvider) denied.add(current.provider);
      // A native binding timeout cannot cancel the underlying invocation.
      if (current.provider==="cloudflare" && ["TimeoutError","AbortError"].includes(error?.name)) {
        if(isPrimary) primaryError=error;
        break;
      }
      if (isPrimary) {
        primaryError = error;
        // A primary authentication or payment failure is not an implicit
        // authorization to switch providers. Preserve the explicit failure.
        if (!eligibleForFallback(error)) break;
        const fallbacks = policy.fallbacks(error).filter(item => keyOf(item) !== id);
        fallbackAvailable = fallbacks.some(item => !!credentialFor(item.provider));
        pending.push(...fallbacks);
      } else if (!eligibleForFallback(error) && !blockedProvider) {
        // A genuinely invalid request is not worth replaying on every provider.
        break;
      }
    }
  }

  return {ok:false,primaryError,lastError,attempts,actualAttempts,fallbackAttempted,fallbackAvailable};
}
