// Gestionnaire central AI HUB : catalogue autorisé et clés chiffrées côté Worker.
import { PROVIDER_CATALOG as CATALOG, ANGUS_PROVIDERS } from "./provider-catalog.js";
import { discoverySnapshot, workersAIEnabled, workersAIAngusGrant, WORKERS_AI_POOL, workersAIConfigured } from "./free-provider-discovery.js";
const GEMINI_GRANT_MODEL = "gemini:" + ANGUS_PROVIDERS.gemini.model;
function reply(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors
  }});
}
function toBase64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
async function encryptCredential(value, secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Le secret de chiffrement doit contenir au moins 32 caractères aléatoires.");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return toBase64(iv) + ":" + toBase64(new Uint8Array(encrypted));
}

function fromBase64(value) {
  return Uint8Array.from(atob(value), character => character.charCodeAt(0));
}
async function decryptCredential(value, secret) {
  const [ivText, encryptedText] = String(value || "").split(":");
  if (!ivText || !encryptedText || !secret || secret.length < 32) throw new Error("credential_unavailable");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromBase64(ivText) }, key, fromBase64(encryptedText));
  return new TextDecoder().decode(clear);
}

async function seedProvider(db, providerId, provider) {
  const protocol = provider.apiType === "gemini" ? "gemini-generate-content" : "openai-chat-completions";
  await db.prepare("INSERT OR IGNORE INTO ai_providers (id,name,status,endpoint,protocol,created_at,updated_at) VALUES (?,?, 'active', ?, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
    .bind(providerId, provider.name, provider.endpoint, protocol).run();
  for (const modelId of provider.models) {
    const id = providerId + ":" + modelId;
    const vision = provider.vision === true || modelId.includes("super-vl") || modelId.includes("gemma");
    const tools = provider.tools === true;
    const costTier = provider.costTier || "free-tier";
    const caps = JSON.stringify({ generation: true, vision, tools });
    await db.prepare("INSERT OR IGNORE INTO ai_provider_models (id,provider_id,model_id,name,capabilities_json,status,created_at,supports_generation,supports_vision,cost_tier,supports_tools,updated_at) VALUES (?,?,?,?,?,'active',CURRENT_TIMESTAMP,1,?,?,?,CURRENT_TIMESTAMP)")
      .bind(id, providerId, modelId, modelId, caps, vision ? 1 : 0, costTier, tools ? 1 : 0).run();
  }
}
export async function handleProviderManagement(request, env, auth, cors) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/v1/providers")) return null;
  const userId = auth && auth.user && auth.user.localId;
  if (!userId) return reply({ error: "Session utilisateur invalide." }, 401, cors);
  if (url.pathname === "/api/v1/providers/discovery") {
    if (request.method !== "GET") return reply({error:"Méthode non autorisée."},405,cors);
    if (!auth.aiHubSession) return reply({error:"Session AI HUB requise pour le catalogue."},403,cors);
    const grant=await workersAIAngusGrant(env);
    return reply({...discoverySnapshot(env,auth),workersAIAngusGranted:grant.granted,workersAIAngusGrantAvailable:grant.available},200,cors);
  }
  if (url.pathname === "/api/v1/providers/supervision") {
    if (request.method !== "GET") return reply({error:"Méthode non autorisée."},405,cors);
    if (!auth.aiHubSession) return reply({error:"Session AI HUB requise pour la supervision."},403,cors);
    const {readProviderSupervision}=await import("./ai-provider-supervision.js");
    const snapshot=await readProviderSupervision({db:env.DB,env,auth,userId,getOwnCredential:getActiveProviderCredential});
    return reply(snapshot,snapshot.available?200:503,cors);
  }
  if (!env.DB) return reply({ error: "Base fournisseurs indisponible." }, 503, cors);
  if (request.method === "GET" && url.pathname === "/api/v1/providers") {
    try {
      await Promise.all(Object.entries(CATALOG).map(([id, provider]) => seedProvider(env.DB, id, provider)));
      const [providers, models, credentials] = await Promise.all([
        env.DB.prepare("SELECT id,name,status,endpoint,protocol FROM ai_providers ORDER BY name").all(),
        env.DB.prepare("SELECT id,provider_id,model_id,name,capabilities_json,supports_generation,supports_vision,supports_tools,cost_tier,status FROM ai_provider_models ORDER BY name").all(),
        env.DB.prepare("SELECT c.id,c.provider_id,c.display_name,c.key_last4,c.status,c.last_tested_at,c.last_test_status,EXISTS(SELECT 1 FROM ai_application_grants g WHERE g.app_id='angus' AND g.credential_id=c.id AND g.owner_user_id=c.owner_user_id AND g.allow_generation=1 AND g.allow_paid=0 AND (c.provider_id<>'gemini' OR g.model_id=?) ) AS angus_granted FROM ai_provider_credentials c WHERE c.owner_user_id=? ORDER BY c.created_at DESC").bind(GEMINI_GRANT_MODEL,userId).all()
      ]);
      let runtimeGranted = new Set();
      try {
        const runtimeGrants = await env.DB.prepare("SELECT provider_id FROM ai_runtime_application_grants WHERE app_id='angus' AND enabled=1").all();
        runtimeGranted = new Set((runtimeGrants.results || []).map(row => row.provider_id));
      } catch (error) {
        console.warn("[AI_HUB_PROVIDERS] runtime grants table unavailable; showing providers without runtime grants", error?.message || "unknown");
      }
      const runtimeCredentials = [];
      if (env.GROQ_API_KEY) runtimeCredentials.push({ provider_id: "groq", display_name: "Clé Worker (secret)", key_last4: String(env.GROQ_API_KEY).slice(-4), status: "active", last_test_status: "gérée côté Worker", runtime: true, angus_granted: runtimeGranted.has("groq") });
      if (env.OPENROUTER_API_KEY) runtimeCredentials.push({ provider_id: "openrouter", display_name: "Clé Worker (secret)", key_last4: String(env.OPENROUTER_API_KEY).slice(-4), status: "active", last_test_status: "gérée côté Worker", runtime: true, angus_granted: runtimeGranted.has("openrouter") });
      return reply({ providers: providers.results || [], models: models.results || [], credentials: credentials.results || [], runtimeCredentials }, 200, cors);
    } catch {
      return reply({ error: "Impossible de lire le gestionnaire de fournisseurs.", code: "PROVIDER_STORAGE_READ_FAILED" }, 500, cors);
    }
  }
  if (request.method === "POST" && url.pathname === "/api/v1/providers") {
    let input; try { input = await request.json(); } catch { return reply({ error: "Données JSON invalides." }, 400, cors); }
    const name = String(input.name || "").trim().slice(0, 80);
    const endpoint = String(input.endpoint || "").trim();
    const models = Array.isArray(input.models) ? input.models.map(x => String(x).trim()).filter(Boolean).slice(0, 30) : [];
    let parsed; try { parsed = new URL(endpoint); } catch { return reply({ error: "Adresse API invalide." }, 400, cors); }
    const host = parsed.hostname.toLowerCase();
    const blockedHost = !host.includes(".") || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || /^(127\.|10\.|192\.168\.|169\.254\.|0\.|172\.(1[6-9]|2[0-9]|3[01])\.)/.test(host) || host === "::1" || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("fe80:");
    if (!name || parsed.protocol !== "https:" || parsed.username || parsed.password || (parsed.port && parsed.port !== "443") || blockedHost || !models.length || models.some(x => x.length > 160 || /[\r\n]/.test(x))) return reply({ error: "Fournisseur invalide. Utilisez une URL HTTPS publique et au moins un identifiant de modèle." }, 400, cors);
    const id = "custom_" + crypto.randomUUID().replace(/-/g, "");
    try {
      await env.DB.prepare("INSERT INTO ai_providers (id,name,status,endpoint,protocol,created_at,updated_at) VALUES (?, ?, 'active', ?, 'openai-chat-completions', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)").bind(id, name, endpoint).run();
      for (const modelId of models) {
        const modelKey = id + ":" + modelId;
        await env.DB.prepare("INSERT INTO ai_provider_models (id,provider_id,model_id,name,capabilities_json,status,created_at,supports_generation,supports_vision,cost_tier,supports_tools,updated_at) VALUES (?,?,?,?,?,'active',CURRENT_TIMESTAMP,1,0,'unknown',0,CURRENT_TIMESTAMP)").bind(modelKey, id, modelId, modelId, JSON.stringify({generation:true,vision:false,tools:false})).run();
      }
      return reply({success:true,provider:{id,name,endpoint,models}},201,cors);
    } catch { return reply({error:"Création du fournisseur impossible."},500,cors); }
  }
  const runtimeTestMatch = url.pathname.match(/^\/api\/v1\/providers\/runtime\/(groq|openrouter)\/test$/);
  if (request.method === "POST" && runtimeTestMatch) {
    const providerId = runtimeTestMatch[1], provider = CATALOG[providerId], apiKey = env[providerId.toUpperCase() + "_API_KEY"];
    if (!apiKey) return reply({ error: "Clé Worker absente dans Cloudflare." }, 503, cors);
    try {
      const upstream = await fetch(provider.endpoint, { method: "POST", headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json" }, body: JSON.stringify({ model: provider.testModel, messages: [{ role: "user", content: "Reply with OK." }], max_tokens: 1, temperature: 0 }) });
      if (upstream.status === 401 || upstream.status === 403) return reply({ success: false, message: "Clé Worker refusée par le fournisseur." }, 401, cors);
      if (upstream.status === 429) return reply({ success: false, message: "Clé reconnue, mais quota ou limite temporaire atteint." }, 429, cors);
      if (!upstream.ok) return reply({ success: false, message: "Test refusé (HTTP " + upstream.status + ")." }, 502, cors);
      return reply({ success: true, status: "success", model: provider.testModel, message: "Connexion Worker valide." }, 200, cors);
    } catch { return reply({ success: false, message: "Fournisseur injoignable." }, 502, cors); }
  }
  if (url.pathname === "/api/v1/providers/runtime/cloudflare/apps/angus") {
    if (auth.aiHubSession!==true) return reply({error:"Session AI HUB requise."},403,cors);
    if (!["POST","DELETE"].includes(request.method)) return reply({error:"Méthode non autorisée."},405,cors);
    const enabled=request.method==="POST";
    if (enabled) {
      if (!workersAIEnabled(env,auth)) return reply({error:"Workers AI gratuit non activé."},403,cors);
      const input=await request.json().catch(()=>null);
      if (input?.freeTierConfirmed!==true) return reply({error:"Confirmez le forfait Workers Free."},400,cors);
    }
    try {
      if (enabled) await env.DB.prepare("INSERT INTO ai_runtime_application_grants (id,app_id,provider_id,enabled,created_at,updated_at) VALUES (?,'angus',?,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(app_id,provider_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind(crypto.randomUUID(),"cloudflare").run();
      else await env.DB.prepare("UPDATE ai_runtime_application_grants SET enabled=0,updated_at=CURRENT_TIMESTAMP WHERE app_id='angus' AND provider_id=?").bind("cloudflare").run();
      const saved=await workersAIAngusGrant(env);
      if(!saved.available||saved.granted!==enabled) throw Error("grant not saved");
      return reply({success:true,provider_id:"cloudflare",app_id:"angus",granted:saved.granted,verified:true},200,cors);
    } catch {return reply({error:"Autorisation Cloudflare non enregistrée."},500,cors);}
  }
  const runtimeGrantMatch = url.pathname.match(/^\/api\/v1\/providers\/runtime\/(groq|openrouter)\/apps\/angus$/);
  if (runtimeGrantMatch && (request.method === "POST" || request.method === "DELETE")) {
    const providerId = runtimeGrantMatch[1], apiKey = env[providerId.toUpperCase() + "_API_KEY"];
    if (!apiKey) return reply({ error: "Clé Worker absente dans Cloudflare." }, 503, cors);
    try {
      if (request.method === "POST") {
        await env.DB.prepare("INSERT INTO ai_runtime_application_grants (id,app_id,provider_id,enabled,created_at,updated_at) VALUES (?,'angus',?,1,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(app_id,provider_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind(crypto.randomUUID(), providerId).run();
      } else {
        await env.DB.prepare("UPDATE ai_runtime_application_grants SET enabled=0,updated_at=CURRENT_TIMESTAMP WHERE app_id='angus' AND provider_id=?").bind(providerId).run();
      }
      const saved = await env.DB.prepare("SELECT enabled FROM ai_runtime_application_grants WHERE app_id='angus' AND provider_id=?").bind(providerId).first();
      const granted = Number(saved?.enabled) === 1;
      if (granted !== (request.method === "POST")) return reply({ error: "L’autorisation ANGUS n’a pas été conservée." }, 500, cors);
      return reply({ success: true, app_id: "angus", provider_id: providerId, granted, verified: true }, 200, cors);
    } catch (error) {
      return reply({ error: "Modification de l’autorisation ANGUS impossible : " + String(error?.message || "erreur D1").slice(0, 180) }, 500, cors);
    }
  }

  const testMatch = url.pathname.match(/^\/api\/v1\/providers\/credentials\/([^/]+)\/test$/);
  if (request.method === "POST" && testMatch) {
    const credentialId = testMatch[1];
    try {
      const credential = await env.DB.prepare("SELECT id,provider_id,encrypted_api_key,encryption_version FROM ai_provider_credentials WHERE id=? AND owner_user_id=?").bind(credentialId,userId).first();
      if (!credential) return reply({ error: "Connexion introuvable." },404,cors);
      const provider = CATALOG[credential.provider_id];
      if (!provider || !provider.testModel || Number(credential.encryption_version) !== 1) {
        return reply({ error: "Gratuité non vérifiée : cette connexion personnalisée ne peut pas être activée." , code:"FREE_STATUS_UNVERIFIED"},409,cors);
      }
      let apiKey;
      try { apiKey = await decryptCredential(credential.encrypted_api_key,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY); }
      catch { return reply({ error: "Déchiffrement impossible. Vérifiez le secret de chiffrement Cloudflare." },503,cors); }
      let upstream;
      try {
        if (provider.apiType === "gemini") {
          upstream = await fetch(provider.endpoint + "/" + provider.testModel + ":generateContent", {
            method: "POST",
            headers: { "x-goog-api-key": apiKey, "Content-Type": "application/json" },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with OK." }] }], generationConfig: { maxOutputTokens: 1 } })
          });
        } else {
          upstream = await fetch(provider.endpoint,{method:"POST",headers:{"Authorization":"Bearer "+apiKey,"Content-Type":"application/json"},body:JSON.stringify({model:provider.testModel,messages:[{role:"user",content:"Reply with OK."}],max_tokens:1,temperature:0})});
        }
      } catch {
        await env.DB.prepare("UPDATE ai_provider_credentials SET last_tested_at=CURRENT_TIMESTAMP,last_test_status='failure',status='disabled',updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=?").bind(credentialId,userId).run();
        return reply({success:false,status:"provider_error",message:"Fournisseur injoignable."},502,cors);
      }
      let testStatus = "success", publicMessage = "Connexion valide. Modèle de test gratuit accepté.", httpStatus = 200;
      if (upstream.status === 401 || upstream.status === 403) { testStatus="invalid_key"; publicMessage="Clé API refusée."; httpStatus=401; }
      else if (upstream.status === 429) { testStatus="quota_limited"; publicMessage="Clé reconnue, mais quota ou limite temporaire atteint."; httpStatus=429; }
      else if (!upstream.ok) { testStatus="provider_error"; publicMessage="Le fournisseur a refusé le test (HTTP "+upstream.status+")."; httpStatus=502; }
      await env.DB.prepare("UPDATE ai_provider_credentials SET last_tested_at=CURRENT_TIMESTAMP,last_test_status=?,status=?,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=?")
        .bind(testStatus==="success"?"success":"failure",testStatus==="success"?"active":"disabled",credentialId,userId).run();
      return reply({success:testStatus==="success",status:testStatus,model:provider.testModel,message:publicMessage},httpStatus,cors);
    } catch {
      return reply({error:"Test de connexion impossible.",code:"PROVIDER_TEST_FAILED"},500,cors);
    }
  }
  const angusGrantMatch = url.pathname.match(/^\/api\/v1\/providers\/credentials\/([^/]+)\/apps\/angus$/);
  if (angusGrantMatch && (request.method === "POST" || request.method === "DELETE")) {
    const credentialId = angusGrantMatch[1];
    try {
      const credential = await env.DB.prepare(
        "SELECT id,provider_id,status,last_test_status FROM ai_provider_credentials WHERE id=? AND owner_user_id=?"
      ).bind(credentialId, userId).first();
      if (!credential) return reply({ error: "Connexion introuvable." }, 404, cors);
      if (request.method === "POST") {
        if (credential.status !== "active" || credential.last_test_status !== "success") {
          return reply({ error: "Testez et activez d'abord cette connexion." }, 409, cors);
        }
        if (!Object.hasOwn(ANGUS_PROVIDERS,credential.provider_id)) return reply({error:"Fournisseur non autorisé pour ANGUS."},400,cors);
        const gemini = credential.provider_id === "gemini";
        if (gemini) {
          const body = await request.json().catch(()=>null);
          if (body?.freeTierConfirmed !== true) return reply({error:"Confirmez le niveau gratuit Google, sans facturation Cloud active, avant d'autoriser ANGUS."},400,cors);
        }
        const modelId = gemini ? GEMINI_GRANT_MODEL : null;
        const existing = await env.DB.prepare(
          "SELECT id FROM ai_application_grants WHERE app_id='angus' AND credential_id=? AND owner_user_id=? AND allow_generation=1 AND allow_paid=0 AND (model_id IS ? OR ? IS NULL) LIMIT 1"
        ).bind(credentialId, userId, modelId, modelId).first();
        if (!existing) {
          await env.DB.prepare(
            "INSERT INTO ai_application_grants (id,app_id,credential_id,owner_user_id,model_id,allow_generation,allow_paid,created_at,updated_at) VALUES (?, 'angus', ?, ?, ?, 1, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)"
          ).bind(crypto.randomUUID(), credentialId, userId, modelId).run();
        }
        const savedGrant = await env.DB.prepare(
          "SELECT id FROM ai_application_grants WHERE app_id='angus' AND credential_id=? AND owner_user_id=? AND allow_generation=1 AND allow_paid=0 AND (model_id IS ? OR ? IS NULL) LIMIT 1"
        ).bind(credentialId, userId, modelId, modelId).first();
        if (!savedGrant) {
          return reply({ error: "L’autorisation ANGUS n’a pas été conservée dans la base.", code: "APPLICATION_GRANT_NOT_PERSISTED" }, 500, cors);
        }
        return reply({ success: true, app_id: "angus", credential_id: credentialId, granted: true, verified: true }, 200, cors);
      }
      await env.DB.prepare(
        "DELETE FROM ai_application_grants WHERE app_id='angus' AND credential_id=? AND owner_user_id=?"
      ).bind(credentialId, userId).run();
      return reply({ success: true, app_id: "angus", credential_id: credentialId, granted: false }, 200, cors);
    } catch (error) {
      const diagnostic = String(error && error.message ? error.message : "Erreur D1 inconnue").slice(0, 220);
      return reply({ error: "Modification de l'autorisation ANGUS impossible : " + diagnostic, code: "APPLICATION_GRANT_FAILED" }, 500, cors);
    }
  }

  if (request.method !== "POST" || url.pathname !== "/api/v1/providers/credentials") {
    return reply({ error: "Route ou méthode non autorisée." }, 405, cors);
  }
  let body;
  try { body = await request.json(); } catch { return reply({ error: "Données JSON invalides." }, 400, cors); }
  const providerId = String(body.providerId || "");
  let provider = CATALOG[providerId];
  if (!provider && /^[a-z0-9_-]{8,80}$/.test(providerId)) {
    const stored = await env.DB.prepare("SELECT name,endpoint,protocol FROM ai_providers WHERE id=? AND status='active'").bind(providerId).first();
    if (stored) provider = { name: stored.name, endpoint: stored.endpoint, models: [] };
  }
  const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
  const displayName = String(body.displayName || "").trim().slice(0, 80);
  if (!provider || !apiKey || apiKey.length > 4096) return reply({ error: "Fournisseur ou clé API invalide." }, 400, cors);
  if (providerId === "gemini" && body.freeTierConfirmed !== true) {
    return reply({ error: "Confirmez que le projet Google AI Studio est sur le niveau gratuit et qu’aucune facturation Cloud n’est activée. Sinon, ne renseignez pas cette clé." }, 400, cors);
  }
  if (!env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY) return reply({ error: "Secret de chiffrement non configuré dans Cloudflare." }, 503, cors);
  try {
    await seedProvider(env.DB, providerId, provider);
    const encrypted = await encryptCredential(apiKey, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO ai_provider_credentials (id,provider_id,owner_user_id,encrypted_api_key,encryption_version,key_last4,status,created_at,updated_at,display_name) VALUES (?,?,?,?,1,?,'disabled',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,?)")
      .bind(id, providerId, userId, encrypted, apiKey.slice(-4), displayName || provider.name).run();
    return reply({ success: true, credential: { id, providerId, displayName: displayName || provider.name, keyLast4: apiKey.slice(-4), status: "disabled", message: CATALOG[providerId] ? "Clé enregistrée. Testez la connexion avant activation." : "Clé enregistrée. Fournisseur personnalisé : gratuité à vérifier avant toute activation." } }, 201, cors);
  } catch (error) {
    return reply({ error: error.message === "Le secret de chiffrement doit contenir au moins 32 caractères aléatoires." ? error.message : "Enregistrement sécurisé impossible." }, 500, cors);
  }
}

export async function getActiveProviderCredential(env, userId, providerId) {
  if (!env.DB || !userId || !providerId) return null;
  const row = await env.DB.prepare(
    "SELECT encrypted_api_key,encryption_version FROM ai_provider_credentials WHERE owner_user_id=? AND provider_id=? AND status='active' AND last_test_status='success' ORDER BY updated_at DESC LIMIT 1"
  ).bind(userId, providerId).first();
  if (!row || Number(row.encryption_version) !== 1) return null;
  return decryptCredential(row.encrypted_api_key, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
}

// ANGUS n'utilise que les connexions explicitement autorisées à l'application.
// Le lien app/credential évite de dépendre d'un UID Firebase partagé entre projets.
export async function getActiveApplicationProviderCredential(env, appId, providerId) {
  if (!env.DB || appId !== "angus" || !Object.hasOwn(ANGUS_PROVIDERS,providerId)) return null;
  if (providerId === "cloudflare") return workersAIConfigured(env)&&(await workersAIAngusGrant(env)).granted?WORKERS_AI_POOL:null;
  if (providerId !== "gemini") {
  const runtimeGrant = await env.DB.prepare(
    "SELECT enabled FROM ai_runtime_application_grants WHERE app_id=? AND provider_id=?"
  ).bind(appId, providerId).first();
  const runtimeKey = env[providerId.toUpperCase() + "_API_KEY"];
  if (Number(runtimeGrant?.enabled) === 1 && runtimeKey) return runtimeKey;
  }
  const row = await env.DB.prepare(
    "SELECT c.encrypted_api_key,c.encryption_version FROM ai_application_grants g JOIN ai_provider_credentials c ON c.id=g.credential_id WHERE g.app_id=? AND g.owner_user_id=c.owner_user_id AND g.allow_generation=1 AND g.allow_paid=0 AND c.provider_id=? AND (c.provider_id<>'gemini' OR g.model_id=?) AND c.status='active' AND c.last_test_status='success' ORDER BY c.updated_at DESC LIMIT 1"
  ).bind(appId, providerId, GEMINI_GRANT_MODEL).first();
  if (!row || Number(row.encryption_version) !== 1) return null;
  return decryptCredential(row.encrypted_api_key, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
}
