// Point d'entrée serveur-à-serveur pour les missions ANGUS.
// ANGUS est authentifié par un jeton de service et signe l'identité utilisateur
// déjà vérifiée par son API. Les clés des fournisseurs restent dans AI HUB.
import { getActiveApplicationProviderCredential } from "./provider-management.js";

import { ANGUS_PROVIDERS as PROVIDERS } from "./provider-catalog.js";
import { providerFailure, withProviderHealth } from "./ai-provider-health.js";
import { angusOutputBudget, recentHistory } from "./ai-token-budget.js";

function eligibleForFallback(error) {
  if (error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError") return true;
  const status = Number(error?.status);
  if (status === 400 && error?.providerCode === "tool_use_failed") return true;
  return status === 404 || status === 408 || status === 429 || status >= 500 || error?.message === "AI_PROVIDER_EMPTY_RESPONSE";
}

async function activeKey(env, userId, providerId) {
  try {
    return await getActiveApplicationProviderCredential(env, "angus", providerId);
  } catch (error) {
    console.error("[AI_HUB_ANGUS_AI] granted credential unavailable", {
      appId: "angus",
      providerId,
      reason: error instanceof Error ? error.message : "unknown",
    });
    return null;
  }
}

function buildMessages(input) {
  const finalDocument = input.mode === "conversation" && /RÉVISION FINALE AUTONOME|RÉPARATION CIBLÉE DU DOSSIER FINAL/i.test(input.message);
  const sections = [
    "Tu es le moteur IA d'ANGUS. Réponds en français sauf demande contraire.",
    "Mode de mission : " + String(input.mode || "conversation"),
  ];
  if (Array.isArray(input.skills)) {
    for (const skill of input.skills.slice(0, input.mode === "mission_plan" ? 12 : 30)) {
      if (!skill || typeof skill !== "object") continue;
      sections.push("COMPÉTENCE — " + String(skill.name || skill.id || "Compétence") + "\n" + String(skill.instructions || skill.description || "").slice(0, input.mode === "mission_plan" ? 1800 : finalDocument ? 1200 : 6000));
    }
  }
  if (input.mode === "mission_plan") {
    const allowedSkillIds = Array.isArray(input.skills)
      ? input.skills.map((skill) => skill && typeof skill.id === "string" ? skill.id : null).filter(Boolean)
      : [];
    sections.push([
      "CONTRAT OBLIGATOIRE — PLAN DE MISSION ANGUS",
      "Réponds uniquement par un objet JSON valide, sans Markdown, sans bloc de code et sans texte avant ou après.",
      "Cette étape est une planification pure : tu ne disposes d’aucun outil appelable et tu ne dois jamais tenter d’en appeler un.",
      "L'objet doit contenir exactement ces quatre clés : title (chaîne), objective (chaîne), clarificationQuestions (tableau de chaînes), steps (tableau).",
      "Chaque étape doit contenir exactement : title (chaîne), description (chaîne), skillIds (tableau de chaînes), dependsOn (tableau d'entiers).",
      "Les seuls identifiants de compétence autorisés sont ceux de cette liste exacte : " + JSON.stringify(allowedSkillIds) + ". N'invente aucun identifiant. Utilise [] si aucune compétence n'est nécessaire.",
      "Prépare de 1 à 20 étapes. Dans dependsOn, utilise uniquement les indices zéro-based d'étapes précédentes, jamais l'étape courante ni une étape future.",
      "Si aucune précision indispensable ne manque, clarificationQuestions doit être []. Si une précision réellement indispensable manque, pose de 1 à 5 questions courtes dans clarificationQuestions et renvoie steps: [].",
      "N'ajoute aucune autre clé. Respecte strictement les types et le format JSON."
    ].join("\n"));
  }
  if (input.mode !== "mission_plan" && Array.isArray(input.tools)) {
    for (const tool of input.tools.slice(0, 20)) {
      if (!tool || typeof tool !== "object") continue;
      sections.push("OUTIL DISPONIBLE — " + String(tool.name || tool.id || "Outil") + "\n" + String(tool.description || "").slice(0, 2000));
    }
  }
  if (typeof input.webSearchContext === "string" && input.webSearchContext.trim()) {
    sections.push("CONTEXTE DOCUMENTAIRE ET RÉSULTATS DE RECHERCHE :\n" + input.webSearchContext.slice(0, input.mode === "mission_plan" ? 12000 : 100000));
  }
  const messages = [{ role: "system", content: sections.join("\n\n") }];
  if (input.mode !== "mission_plan" && Array.isArray(input.history)) {
    const history = input.history.slice(-20).filter(item => item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string");
    messages.push(...recentHistory(history));

  }
  const images = Array.isArray(input.images) ? input.images.slice(0, 3) : [];
  const validImages = images.filter((image) =>
    image && typeof image.mimeType === "string" &&
    ["image/jpeg", "image/png", "image/webp"].includes(image.mimeType) &&
    typeof image.data === "string" &&
    image.data.length > 0 &&
    image.data.length <= 7000000
  );
  if (input.mode === "image_analysis" && validImages.length) {
    messages.push({
      role: "user",
      content: [
        { type: "text", text: input.message },
        ...validImages.map((image) => ({
          type: "image_url",
          image_url: { url: "data:" + image.mimeType + ";base64," + image.data },
        })),
      ],
    });
  } else {
    messages.push({ role: "user", content: input.message.slice(0, input.mode === "mission_plan" ? 12000 : 200000) });
  }
  return messages;
}

async function callProvider(providerId, apiKey, messages, mode, timeoutMs = 35000, modelOverride = null) {
  const provider = PROVIDERS[providerId];
  const model = mode === "image_analysis" && provider.visionModel
    ? provider.visionModel
    : (modelOverride || provider.model);
  const prompt = messages.at(-1)?.content;
  const maxTokens = angusOutputBudget(mode, prompt);
  if (providerId === "openrouter" && model !== "openrouter/free" && !model.endsWith(":free")) {
    throw providerFailure(402, "PAID_MODEL_BLOCKED");
  }
  const response = await fetch(provider.endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
      ...(providerId === "openrouter" ? { "X-Title": "AI HUB ANGUS" } : {}),
    },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      temperature: 0.2,
      max_tokens: maxTokens,
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!response.ok) {
    const responseText = await response.text().catch(() => "");
    let providerCode = "";
    let providerMessage = "";
    try {
      const payload = JSON.parse(responseText);
      const detail = payload?.error && typeof payload.error === "object"
        ? payload.error
        : payload;
      providerCode = String(detail?.code || payload?.code || detail?.type || "").slice(0, 80);
      providerMessage = String(detail?.message || detail?.error || payload?.message || "").replace(/(?:Bearer\s+)[A-Za-z0-9._~-]+/gi, "[secret masqué]").replace(/\b(sk-[A-Za-z0-9_-]{8,}|gsk_[A-Za-z0-9_-]{8,})\b/g, "[secret masqué]").replace(/\s+/g, " ").trim().slice(0, 240);
    } catch {
      providerMessage = "";
    }
    const error = new Error("AI_PROVIDER_HTTP_" + response.status);
    error.status = response.status;
    error.retryAfter = response.headers.get("Retry-After") || (response.status === 429 && /tokens per day|\bTPD\b|daily/i.test(providerMessage) ? "3600" : null);
    error.providerWide = response.status === 429 && providerId === "openrouter" && /free-models-per-day|account-wide|key-wide|requests per day for (?:your|this) (?:key|account)/i.test(providerMessage);
    error.providerCode = providerCode;
    error.providerMessage = providerMessage;
    throw error;
  }
  let data;
  try { data = await response.json(); } catch { throw providerFailure(502, "INVALID_RESPONSE"); }
  if (data?.choices?.[0]?.finish_reason === "length") {
    const error = new Error("AI_PROVIDER_OUTPUT_TRUNCATED");
    error.status = 502;
    error.providerCode = "OUTPUT_TRUNCATED";
    throw error;
  }
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw providerFailure(502, "EMPTY_RESPONSE");
  }
  if (mode === "mission_plan") {
    let plan;
    try { plan = JSON.parse(content); } catch { throw providerFailure(502, "INVALID_PLAN_JSON"); }
    const fields = ["title", "objective", "clarificationQuestions", "steps"];
    if (!plan || Array.isArray(plan) || typeof plan !== "object" || Object.keys(plan).length !== fields.length ||
        !fields.every(field => Object.hasOwn(plan, field)) ||
        typeof plan.title !== "string" || typeof plan.objective !== "string" ||
        !Array.isArray(plan.clarificationQuestions) || !plan.clarificationQuestions.every(q => typeof q === "string") ||
        !Array.isArray(plan.steps) || plan.steps.length > 20 ||
        (plan.clarificationQuestions.length ? plan.steps.length !== 0 : plan.steps.length === 0) ||
        plan.steps.some((step,index) => !step || typeof step !== "object" || typeof step.title !== "string" ||
          typeof step.description !== "string" || !Array.isArray(step.skillIds) || !step.skillIds.every(id => typeof id === "string") ||
          !Array.isArray(step.dependsOn) || !step.dependsOn.every(dep => Number.isInteger(dep) && dep >= 0 && dep < index))) {
      throw providerFailure(502, "INVALID_PLAN_SCHEMA");
    }
  }
  return content.trim();
}

function decodeSignature(value) {
  const normalized = value.replace(/-/g, "+").replace(/_/g, "/");
  const binary = atob(normalized + "=".repeat((4 - normalized.length % 4) % 4));
  return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

async function verifyAngusDelegation(secret, userId, timestamp, rawBody, signature) {
  const time = Number(timestamp);
  if (!secret || !userId || userId.length > 128 || !Number.isFinite(time) || Math.abs(Date.now() - time) > 60000 || !signature) return false;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(secret),
      { name: "HMAC", hash: "SHA-256" },
      false,
      ["verify"],
    );
    return await crypto.subtle.verify(
      "HMAC",
      key,
      decodeSignature(signature),
      new TextEncoder().encode(userId + "\n" + timestamp + "\n" + rawBody),
    );
  } catch {
    return false;
  }
}

export async function handleAngusAICompletion(request, env, cors, userId) {
  if (request.method !== "POST") {
    return new Response(JSON.stringify({ error: "Méthode non autorisée." }), {
      status: 405,
      headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
    });
  }
  let input;
  try {
    const raw = await request.text();
    if (new TextEncoder().encode(raw).byteLength > 8_000_000) {
      return new Response(JSON.stringify({ error: "Requête IA trop volumineuse." }), {
        status: 413,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
    const timestamp = request.headers.get("X-Angus-Timestamp") || "";
    const signature = request.headers.get("X-Angus-Signature") || "";
    if (!await verifyAngusDelegation(env.ANGUS_SERVICE_TOKEN, userId, timestamp, raw, signature)) {
      return new Response(JSON.stringify({ error: "Délégation ANGUS invalide ou expirée.", code: "ANGUS_DELEGATION_INVALID" }), {
        status: 401,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
    input = JSON.parse(raw);
  } catch {
    return new Response(JSON.stringify({ error: "Corps JSON invalide." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
    });
  }
  if (!input || typeof input.message !== "string" || !input.message.trim() || input.message.length > 200000) {
    return new Response(JSON.stringify({ error: "Message de mission invalide." }), {
      status: 400,
      headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
    });
  }

  const [groqKey, openrouterKey] = await Promise.all([
    activeKey(env, userId, "groq"),
    activeKey(env, userId, "openrouter"),
  ]);
  let attempted = 0;
  let deadline;
  async function guardedCall(id, key, messages, mode, timeout, override = null) {
    const model = mode === "image_analysis" && PROVIDERS[id].visionModel ? PROVIDERS[id].visionModel : override || PROVIDERS[id].model;
    return withProviderHealth({db:env.DB,providerId:id,key,modelId:model,deadline,attemptMs:timeout}, budget => {
      attempted++;
      return callProvider(id, key, messages, mode, budget, override);
    });
  }
  const imageMode = input.mode === "image_analysis" && Array.isArray(input.images) && input.images.length > 0;
  const primaryId = imageMode
    ? (openrouterKey ? "openrouter" : null)
    : (groqKey ? "groq" : openrouterKey ? "openrouter" : null);
  if (!primaryId) {
    return new Response(JSON.stringify({ error: "Aucun fournisseur IA actif et testé n'est disponible dans AI HUB pour cet utilisateur.", code: "AI_PROVIDER_NOT_CONFIGURED" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
    });
  }
  const fallbackId = !imageMode && primaryId === "groq" && openrouterKey ? "openrouter" : null;
  const keys = { groq: groqKey, openrouter: openrouterKey };
  const messages = buildMessages(input);
  let usedProvider = primaryId;
  let usedModel = imageMode ? PROVIDERS.openrouter.visionModel : PROVIDERS[primaryId].model;
  let content;
  deadline = Date.now() + 58000;
  const complex = input.mode === "mission_plan" || input.mode === "image_analysis" || input.message.length > 2000 ||
    /VÉRIFICATEUR INDÉPENDANT ANGUS|RÉVISION FINALE AUTONOME|RÉPARATION CIBLÉE DU DOSSIER FINAL/i.test(input.message);
  try {
    content = await guardedCall(primaryId, keys[primaryId], messages, input.mode, complex ? 28000 : 18000);
    usedModel = input.mode === "image_analysis" && PROVIDERS[primaryId].visionModel
      ? PROVIDERS[primaryId].visionModel
      : PROVIDERS[primaryId].model;
  } catch (error) {
    const useSmallGroq = !imageMode && primaryId === "groq" && Number(error?.status) === 429;
    const openrouterOnlyFallback = !imageMode && primaryId === "openrouter" && openrouterKey;
    if ((!fallbackId && !useSmallGroq && !openrouterOnlyFallback) || !eligibleForFallback(error)) {
      const status = Number(error?.status) || 502;
      const diagnostic = { provider: primaryId, model: PROVIDERS[primaryId].model, status, code: String(error?.providerCode || ""), message: String(error?.providerMessage || "") };
      console.error("[AI_HUB_ANGUS_AI] primary provider failed", diagnostic);
      return new Response(JSON.stringify({ error: "Le fournisseur IA principal a échoué.", code: "AI_PROVIDER_FAILED", provider: primaryId, diagnostic, retryable: eligibleForFallback(error) }), {
        status: status >= 400 && status <= 599 ? status : 502,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
    const dailyQuota = useSmallGroq && /tokens per day|\bTPD\b|daily/i.test(error?.providerMessage || "");
    const generic = fallbackId ? [{ provider: "openrouter", model: PROVIDERS.openrouter.model }] : [];
    const secondary = useSmallGroq ? [{ provider: "groq", model: PROVIDERS.groq.quotaFallbackModel }] : [];
    const specialist = fallbackId || openrouterOnlyFallback ? PROVIDERS.openrouter.fallbackModels.map(model => ({ provider: "openrouter", model })) : [];
    // Give the smaller Groq model a chance before exhausting the deadline
    // on several OpenRouter specialists. Keep OpenRouter Free first.
    const candidates = dailyQuota
      ? [...generic, ...secondary, ...specialist]
      : [...generic, ...specialist.slice(0, 1), ...secondary, ...specialist.slice(1)];
    const fallbackAttempts = [];
    let openrouterDenied = primaryId === "openrouter" && error?.providerWide === true;
    let smallGroqAttempted = false;
    for (const candidate of candidates) {
      if (attempted >= 4 || Date.now() >= deadline) break;
      if (candidate.provider === "openrouter" && openrouterDenied) continue;
      const reserve = candidate.provider === "openrouter" && useSmallGroq && !smallGroqAttempted ? 12000 : 0;
      const maxAttempt = complex ? 22000 : 15000;
      const timeout = Math.min(maxAttempt, deadline - Date.now() - reserve);
      if (timeout < 1000) continue;
      if (candidate.provider === "groq") smallGroqAttempted = true;
      try {
        content = await guardedCall(candidate.provider, keys[candidate.provider], messages, input.mode, timeout, candidate.model);
        usedProvider = candidate.provider;
        usedModel = candidate.model;
        fallbackAttempts.push({ ...candidate, status: 200, success: true });
        break;
      } catch (candidateError) {
        fallbackAttempts.push({
          ...candidate,
          status: Number(candidateError?.status) || 0,
          code: String(candidateError?.providerCode || (candidateError?.name === "TimeoutError" || candidateError?.name === "AbortError" ? "TIMEOUT" : candidateError instanceof TypeError ? "NETWORK_ERROR" : candidateError?.message === "AI_PROVIDER_EMPTY_RESPONSE" ? "EMPTY_RESPONSE" : "")),
          message: String(candidateError?.providerMessage || candidateError?.name || "Erreur").slice(0, 240),
          success: false,
        });
        if (candidate.provider === "openrouter" && ([401, 402, 403].includes(Number(candidateError?.status)) || candidateError?.providerWide)) openrouterDenied = true;
      }
    }
    console.info("[AI_HUB_ANGUS_AI] fallback model attempts", {
      primaryProvider: primaryId,
      primaryStatus: Number(error?.status) || 0,
      attempts: fallbackAttempts,
      selectedModel: content ? usedModel : null,
    });
    if (!content) {
      const primaryDiagnostic = { provider: primaryId, model: PROVIDERS[primaryId].model, status: Number(error?.status) || 0, code: String(error?.providerCode || ""), message: String(error?.providerMessage || "") };
      const fallbackDiagnostic = { provider: fallbackId || (openrouterOnlyFallback ? "openrouter" : "groq"), attempts: fallbackAttempts };
      // ANGUS limite les détails affichés : placer les statuts des secours AVANT le message Groq.
      const summary = fallbackAttempts.map(a => a.model.replace(/:free$/, "") + " : " + (a.status ? "HTTP " + a.status : a.code || "erreur non classée")).join(" ; ");
      console.error("[AI_HUB_ANGUS_AI] provider chain failed", { primary: primaryDiagnostic, fallback: fallbackDiagnostic });
      return new Response(JSON.stringify({ error: "Échec IA — " + (summary || "aucun secours disponible") + ".", code: "AI_PROVIDER_FALLBACK_FAILED", provider: primaryId, fallback: fallbackId, primaryDiagnostic, fallbackDiagnostic }), {
        status: 502,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
  }
  if (input.mode === "mission_plan") {
    let diagnostic = { jsonValid: false, expectedKeys: false, contentLength: content.length };
    try {
      const parsed = JSON.parse(content);
      const expected = ["title", "objective", "clarificationQuestions", "steps"];
      diagnostic = {
        jsonValid: true,
        expectedKeys: !!parsed && typeof parsed === "object" && !Array.isArray(parsed) &&
          expected.every((key) => Object.prototype.hasOwnProperty.call(parsed, key)) &&
          Object.keys(parsed).length === expected.length,
        contentLength: content.length,
      };
    } catch {
      // Ne jamais journaliser le contenu du prompt ou la réponse du modèle.
    }
    console.info("[AI_HUB_ANGUS_AI] mission plan output", {
      provider: usedProvider,
      model: usedModel,
      ...diagnostic,
    });
  }
  return new Response(JSON.stringify({
    status: "success",
    content,
    provider: usedProvider,
    model: usedModel,
    fallbackUsed: usedProvider !== primaryId || usedModel !== (imageMode ? PROVIDERS.openrouter.visionModel : PROVIDERS[primaryId].model),
  }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}
