// Point d'entrée serveur-à-serveur pour les missions ANGUS.
// ANGUS est authentifié par un jeton de service et signe l'identité utilisateur
// déjà vérifiée par son API. Les clés des fournisseurs restent dans AI HUB.
import { getActiveApplicationProviderCredential } from "./provider-management.js";

import { ANGUS_PROVIDERS as PROVIDERS } from "./provider-catalog.js";
import { providerFailure } from "./ai-provider-health.js";
import { eligibleForFallback, diagnosticFor, chainRetryDelayMs } from "./ai-provider-errors.js";
import { angusPolicy, routeAI } from "./ai-router.js";
import { completeProvider } from "./ai-provider-adapters.js";
import { completeWorkersAI } from "./workers-ai-provider.js";
import { workersAITextCompatible } from "./free-provider-discovery.js";
import { angusOutputBudget, recentHistory } from "./ai-token-budget.js";
import {businessHubFreeEnabled,BUSINESS_HUB_FREE_MODEL} from "./business-hub-free-policy.js";
import { studioFreeText, validStudioInput } from "./studio-free-text.js";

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

// Keep the gateway's acceptance contract in sync with ANGUS mission-plan-parser.
// Reject unusable responses before reporting success so the router can try a
// permitted fallback. ANGUS still owns the final semantic/permission checks.
function validateMissionPlan(content,skills) {
  if(typeof content!=="string"||content.length>32000) throw providerFailure(502,"INVALID_PLAN_SCHEMA");
  let plan;
  try {plan=JSON.parse(content);} catch {throw providerFailure(502,"INVALID_PLAN_JSON");}
  const exact=(value,keys)=>value!==null&&typeof value==="object"&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
  const validText=(value,max)=>typeof value==="string"&&value.trim().length>0&&value.trim().length<=max;
  const allowed=new Set(Array.isArray(skills)?skills.map(s=>s?.id).filter(id=>typeof id==="string"):[]);
  if(!exact(plan,["title","objective","clarificationQuestions","steps"])||
    !validText(plan.title,120)||!validText(plan.objective,1000)||
    !Array.isArray(plan.clarificationQuestions)||plan.clarificationQuestions.length>5||
    !plan.clarificationQuestions.every(q=>validText(q,300))||
    !Array.isArray(plan.steps)||plan.steps.length>20||
    (plan.clarificationQuestions.length?plan.steps.length!==0:plan.steps.length===0)||
    plan.steps.some((step,index)=>!exact(step,["title","description","skillIds","dependsOn"])||
      !validText(step.title,120)||!validText(step.description,1000)||
      !Array.isArray(step.skillIds)||step.skillIds.length>10||
      !step.skillIds.every(id=>typeof id==="string"&&id.trim()&&allowed.has(id))||
      new Set(step.skillIds).size!==step.skillIds.length||
      !Array.isArray(step.dependsOn)||!step.dependsOn.every(dep=>Number.isInteger(dep)&&dep>=0&&dep<index)||
      new Set(step.dependsOn).size!==step.dependsOn.length)) {
    throw providerFailure(502,"INVALID_PLAN_SCHEMA");
  }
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

export async function handleAngusAICompletion(request, env, cors, userId, freeOnly=false) {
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

  if(freeOnly==="studio"){
    const out=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
    if(!validStudioInput(input))return out({error:"Demande Studio textuelle non autorisée.",code:"STUDIO_INVALID_REQUEST"},400);
    const messages=buildMessages(input);
    const result=await studioFreeText({env,messages,getKey:id=>activeKey(env,userId,id),route:routeAI,
      completeOpenRouter:candidate=>completeProvider({...candidate,profile:"angus",messages,maxTokens:4096,freeOnly:true}),
      completeCloudflare:candidate=>completeWorkersAI({...candidate,env,profile:"angus",angusAuthorized:true,messages,maxTokens:4096})
    });
    if(!result.ok)return out({error:result.error,code:result.code},result.status);
    return out({status:"success",content:result.content,provider:result.provider,model:result.model,billingPolicy:result.billingPolicy,fallbackUsed:result.fallbackUsed});
  }

  if(freeOnly){
    const out=(value,status=200)=>new Response(JSON.stringify(value),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
    if(!businessHubFreeEnabled(env))return out({error:"Business Hub : gratuité OpenRouter et absence de plugins payants à confirmer."},503);
    if(input.mode!=="conversation"||input.message.length>6000||!!input.images?.length||!!input.tools?.length||!!input.skills?.length||!!input.history?.length||typeof input.webSearchContext!=="string"||input.webSearchContext.length>15000)return out({error:"Requête Business Hub non autorisée."},400);
    const key=await activeKey(env,userId,"openrouter");if(!key)return out({error:"OpenRouter gratuit non configuré."},503);
    const primary={provider:"openrouter",model:BUSINESS_HUB_FREE_MODEL},messages=buildMessages(input);
    const routed=await routeAI({policy:{...angusPolicy({primary}),maxAttempts:1,fallbacks:()=>[]},credentials:{openrouter:key},db:env.DB,
      execute:({timeoutMs})=>completeProvider({profile:"angus",...primary,key,messages,timeoutMs,maxTokens:Math.min(4096,angusOutputBudget("conversation",messages.at(-1)?.content,primary)),freeOnly:true})});
    if(!routed.ok)return out({error:"OpenRouter gratuit indisponible ou quota atteint ; aucun secours facturable.",code:"BUSINESS_HUB_FREE_UNAVAILABLE"},routed.primaryError?.status===429?429:503);
    return out({status:"success",content:routed.value.content,provider:primary.provider,model:primary.model,billingPolicy:"free-only",fallbackUsed:false});
  }
  const [groqKey, openrouterKey, geminiKey] = await Promise.all([
    activeKey(env, userId, "groq"),
    activeKey(env, userId, "openrouter"),
    activeKey(env, userId, "gemini"),
  ]);
  const messages = buildMessages(input);
  const imageMode = messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url"));
  if (input.mode === "image_analysis" && Array.isArray(input.images) && input.images.length > 0 && !imageMode) {
    return new Response(JSON.stringify({error:"Aucune image valide à analyser.",code:"INVALID_IMAGES"}),{
      status:400,headers:{"Content-Type":"application/json; charset=utf-8",...cors},
    });
  }
  const workersAIKey = !imageMode && input.mode !== "image_analysis" && workersAITextCompatible(messages) ? await activeKey(env,userId,"cloudflare") : null;
  const primaryId = imageMode
    ? (openrouterKey ? "openrouter" : null)
    : (groqKey ? "groq" : openrouterKey ? "openrouter" : geminiKey ? "gemini" : workersAIKey ? "cloudflare" : null);
  if (!primaryId) {
    return new Response(JSON.stringify({ error: "Aucun fournisseur IA actif et testé n'est disponible dans AI HUB pour cet utilisateur.", code: "AI_PROVIDER_NOT_CONFIGURED" }), {
      status: 503,
      headers: { "Content-Type": "application/json; charset=utf-8", ...cors },
    });
  }
  const fallbackId = imageMode ? null : primaryId === "groq" && openrouterKey ? "openrouter" : primaryId !== "gemini" && geminiKey ? "gemini" : primaryId !== "cloudflare" && workersAIKey ? "cloudflare" : null;
  const primary = {provider:primaryId,model:imageMode ? PROVIDERS.openrouter.visionModel : PROVIDERS[primaryId].model};
  const complex = input.mode === "mission_plan" || input.mode === "image_analysis" || input.message.length > 2000 ||
    /VÉRIFICATEUR INDÉPENDANT ANGUS|RÉVISION FINALE AUTONOME|RÉPARATION CIBLÉE DU DOSSIER FINAL/i.test(input.message);
  const lastPrompt = messages.at(-1)?.content;
  const routed = await routeAI({
    policy:angusPolicy({primary,hasImages:imageMode,complex,hasOpenRouter:!!openrouterKey,hasGemini:!!geminiKey,hasWorkersAI:!!workersAIKey}),
    credentials:{groq:groqKey,openrouter:openrouterKey,gemini:geminiKey,cloudflare:workersAIKey},db:env.DB,
    execute:candidate => {
      const options={...candidate,profile:"angus",messages,maxTokens:angusOutputBudget(input.mode,lastPrompt,candidate),
        validateContent:input.mode === "mission_plan" ? content=>validateMissionPlan(content,input.skills) : undefined};
      return candidate.provider==="cloudflare"
        ? completeWorkersAI({...options,env,angusAuthorized:!!workersAIKey})
        : completeProvider(options);
    },
  });
  const primaryDiagnostic = routed.attempts[0] || diagnosticFor(primary,routed.primaryError);
  const fallbackAttempts = routed.attempts.slice(1);
  if (!routed.ok) {
    const retryAfterMs = chainRetryDelayMs(routed.attempts);
    const retryHeaders = retryAfterMs === undefined ? {} : {"Retry-After":String(Math.ceil(retryAfterMs/1000))};
    if (!routed.fallbackAvailable || !eligibleForFallback(routed.primaryError)) {
      const status = primaryDiagnostic.status || 502;
      console.error("[AI_HUB_ANGUS_AI] primary provider failed",primaryDiagnostic);
      return new Response(JSON.stringify({error:"Le fournisseur IA principal a échoué.",code:"AI_PROVIDER_FAILED",provider:primaryId,diagnostic:primaryDiagnostic,retryable:eligibleForFallback(routed.primaryError),retryAfterMs}),{
        status:status >= 400 && status <= 599 ? status : 502,
        headers:{"Content-Type":"application/json; charset=utf-8",...retryHeaders,...cors},
      });
    }
    const fallbackDiagnostic = {provider:fallbackId || primaryId,attempts:fallbackAttempts};
    const summary = fallbackAttempts.map(a => {
      const status = a.status ? "HTTP " + a.status : "";
      const code = a.code && a.code !== "HTTP_" + a.status ? a.code : "";
      return a.model.replace(/:free$/, "") + " : " + ([status,code,a.skipped ? "non appelé" : ""].filter(Boolean).join(" — ") || "erreur non classée");
    }).join(" ; ");
    console.error("[AI_HUB_ANGUS_AI] provider chain failed",{primary:primaryDiagnostic,fallback:fallbackDiagnostic});
    return new Response(JSON.stringify({error:"Échec IA — " + (summary || "aucun secours disponible") + ".",code:"AI_PROVIDER_FALLBACK_FAILED",provider:primaryId,fallback:fallbackId,primaryDiagnostic,fallbackDiagnostic,retryAfterMs}),{
      status:502,headers:{"Content-Type":"application/json; charset=utf-8",...retryHeaders,...cors},
    });
  }
  const {content} = routed.value;
  const {provider:usedProvider,model:usedModel} = routed.selected;
  if (routed.fallbackUsed) console.info("[AI_HUB_ANGUS_AI] fallback model attempts",{
    primaryProvider:primaryId,primaryStatus:primaryDiagnostic.status,attempts:fallbackAttempts,selectedModel:usedModel,
  });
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
    fallbackUsed: routed.fallbackUsed,
  }), {
    status: 200,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors },
  });
}

