// Point d'entrée serveur-à-serveur pour les missions ANGUS.
// ANGUS est authentifié par un jeton de service et signe l'identité utilisateur
// déjà vérifiée par son API. Les clés des fournisseurs restent dans AI HUB.
import { getActiveProviderCredential } from "./provider-management.js";

const PROVIDERS = {
  groq: {
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    model: "openai/gpt-oss-120b",
  },
  openrouter: {
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    model: "openrouter/free",
    visionModel: "nvidia/nemotron-3.5-super-vl",
  },
};

function eligibleForFallback(error) {
  if (error instanceof TypeError || error?.name === "TimeoutError" || error?.name === "AbortError") return true;
  const status = Number(error?.status);
  return status === 408 || status === 429 || status >= 500;
}

async function activeKey(env, userId, providerId) {
  try {
    const stored = await getActiveProviderCredential(env, userId, providerId);
    if (stored) return stored;
  } catch (error) {
    console.error("[AI_HUB_ANGUS_AI] stored credential unavailable", {
      providerId,
      reason: error instanceof Error ? error.message : "unknown",
    });
  }
  if (providerId === "groq") return env.GROQ_API_KEY || null;
  return env.OPENROUTER_API_KEY || env["Ai-Hub"] || null;
}

function buildMessages(input) {
  const sections = [
    "Tu es le moteur IA d'ANGUS. Réponds en français sauf demande contraire.",
    "Mode de mission : " + String(input.mode || "conversation"),
  ];
  if (Array.isArray(input.skills)) {
    for (const skill of input.skills.slice(0, 30)) {
      if (!skill || typeof skill !== "object") continue;
      sections.push("COMPÉTENCE — " + String(skill.name || skill.id || "Compétence") + "\n" + String(skill.instructions || skill.description || "").slice(0, 6000));
    }
  }
  if (Array.isArray(input.tools)) {
    for (const tool of input.tools.slice(0, 20)) {
      if (!tool || typeof tool !== "object") continue;
      sections.push("OUTIL DISPONIBLE — " + String(tool.name || tool.id || "Outil") + "\n" + String(tool.description || "").slice(0, 2000));
    }
  }
  if (typeof input.webSearchContext === "string" && input.webSearchContext.trim()) {
    sections.push("CONTEXTE DOCUMENTAIRE ET RÉSULTATS DE RECHERCHE :\n" + input.webSearchContext.slice(0, 100000));
  }
  const messages = [{ role: "system", content: sections.join("\n\n") }];
  if (Array.isArray(input.history)) {
    for (const item of input.history.slice(-20)) {
      if (item && (item.role === "user" || item.role === "assistant") && typeof item.content === "string") {
        messages.push({ role: item.role, content: item.content.slice(0, 30000) });
      }
    }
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
    messages.push({ role: "user", content: input.message });
  }
  return messages;
}

async function callProvider(providerId, apiKey, messages, mode) {
  const provider = PROVIDERS[providerId];
  const model = mode === "image_analysis" && provider.visionModel
    ? provider.visionModel
    : provider.model;
  const response = await fetch(provider.endpoint, {
    method: "POST",
    headers: {
      Authorization: "Bearer " + apiKey,
      "Content-Type": "application/json",
      ...(providerId === "openrouter" ? { "X-Title": "AI HUB · ANGUS" } : {}),
    },
    body: JSON.stringify({
      model,
      messages,
      stream: false,
      temperature: 0.2,
    }),
    signal: AbortSignal.timeout(60000),
  });
  if (!response.ok) {
    const error = new Error("AI_PROVIDER_HTTP_" + response.status);
    error.status = response.status;
    throw error;
  }
  const data = await response.json();
  const content = data?.choices?.[0]?.message?.content;
  if (typeof content !== "string" || !content.trim()) {
    throw new Error("AI_PROVIDER_EMPTY_RESPONSE");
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
  try {
    content = await callProvider(primaryId, keys[primaryId], messages, input.mode);
    usedModel = input.mode === "image_analysis" && PROVIDERS[primaryId].visionModel
      ? PROVIDERS[primaryId].visionModel
      : PROVIDERS[primaryId].model;
  } catch (error) {
    if (!fallbackId || !eligibleForFallback(error)) {
      const status = Number(error?.status) || 502;
      console.error("[AI_HUB_ANGUS_AI] primary provider failed", { provider: primaryId, status });
      return new Response(JSON.stringify({ error: "Le fournisseur IA principal a échoué.", code: "AI_PROVIDER_FAILED", provider: primaryId, retryable: eligibleForFallback(error) }), {
        status: status >= 400 && status <= 599 ? status : 502,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
    usedProvider = fallbackId;
    try {
      content = await callProvider(fallbackId, keys[fallbackId], messages, input.mode);
      usedModel = input.mode === "image_analysis" && PROVIDERS[fallbackId].visionModel
        ? PROVIDERS[fallbackId].visionModel
        : PROVIDERS[fallbackId].model;
    } catch (fallbackError) {
      console.error("[AI_HUB_ANGUS_AI] fallback provider failed", {
        primary: primaryId,
        fallback: fallbackId,
        status: Number(fallbackError?.status) || 0,
      });
      return new Response(JSON.stringify({ error: "Le fournisseur principal et le fournisseur de secours ont échoué.", code: "AI_PROVIDER_FALLBACK_FAILED", provider: primaryId, fallback: fallbackId }), {
        status: 502,
        headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
      });
    }
  }
  return new Response(JSON.stringify({
    status: "success",
    content,
    provider: usedProvider,
    model: usedModel,
    fallbackUsed: usedProvider !== primaryId,
  }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}
