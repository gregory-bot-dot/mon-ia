import { ANGUS_PROVIDERS } from "./provider-catalog.js";

// Keep the newest request and system instructions intact. Only trim optional
// conversation history, dropping oldest complete messages instead of slicing text.
export function recentHistory(history, maxChars = 24000) {
  const selected = [];
  let remaining = maxChars;
  for (let i = history.length - 1; i >= 0; i--) {
    const message = history[i];
    const size = JSON.stringify(message.content).length;
    if (size > remaining) break;
    selected.unshift(message);
    remaining -= size;
  }
  // Do not start a conversation history with a detached assistant response.
  while (selected[0]?.role === "assistant") selected.shift();
  return selected;
}

export function chatOutputBudget(mode, messages) {
  const last = messages.at(-1)?.content;
  const text = typeof last === "string" ? last : Array.isArray(last) ? last.filter(p => p.type === "text").map(p => p.text).join(" ") : "";
  if (mode === "code" || /\b(code|script|complet|complète|rapport|dossier|storyboard|detailed|complete)\b/i.test(text) || text.length > 2000) return 4096;
  return 2048;
}

export function angusOutputBudget(mode, prompt, candidate) {
  if (mode === "mission_plan") return 2500;
  if (typeof prompt === "string" && prompt.startsWith("RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS")) {
    // These two models have returned OUTPUT_TRUNCATED in production at 1200.
    // Allocate headroom for their internal generation, not a longer verdict.
    // Keep the other models' budgets and the actual verdict contract intact.
    if ((mode === "conversation" || !mode) &&
        ((candidate?.provider === "gemini" && candidate.model === ANGUS_PROVIDERS.gemini.model) ||
         (candidate?.provider === "groq" && candidate.model === ANGUS_PROVIDERS.groq.quotaFallbackModel))) return 4096;
    return 1200;
  }
  if (typeof prompt === "string" && /RÉVISION FINALE AUTONOME|RÉPARATION CIBLÉE DU DOSSIER FINAL/i.test(prompt)) return 4096;
  // Only for ANGUS' compact short-video creation contract. Gemini and the
  // reasoning-heavy Groq models keep headroom; native generation is bounded.
  if (mode==="conversation" && typeof prompt==="string" && prompt.includes("PRODUCTION VIDÉO COURTE — LIVRABLE COMPACT")) {
    if(candidate?.provider==="gemini"||candidate?.provider==="groq") return 4096;
    return 2500;
  }
  if (typeof prompt === "string" && prompt.length <= 280 && !/code|script|rapport|dossier|complet|rédige|analyse|explique/i.test(prompt)) return 1024;
  return typeof prompt === "string" && (prompt.length > 2000 || /code|script|rapport|dossier|complet|storyboard/i.test(prompt)) ? 4096 : 2048;
}
