// Gestionnaire central AI HUB : catalogue autorisé et clés chiffrées côté Worker.
function reply(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors
  }});
}
const CATALOG = {
  groq: { name: "Groq", endpoint: "https://api.groq.com/openai/v1/chat/completions",
    models: ["openai/gpt-oss-120b", "openai/gpt-oss-20b"] },
  openrouter: { name: "OpenRouter", endpoint: "https://openrouter.ai/api/v1/chat/completions",
    models: ["openrouter/free", "nvidia/nemotron-3-ultra-550b-a55b:free",
      "google/gemma-4-26b-a4b-it:free", "baidu/ernie-5.5-flash-preview:free",
      "particle-ai/particle-1:free", "nvidia/nemotron-3.5-super-vl:free"] },
  xai: { name: "Grok (xAI)", endpoint: "https://api.x.ai/v1/chat/completions",
    models: ["grok-4.7", "grok-4.6", "grok-4.5"], costTier: "paid", vision: true, tools: true }
};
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
async function seedProvider(db, providerId, provider) {
  await db.prepare("INSERT OR IGNORE INTO ai_providers (id,name,status,endpoint,protocol,created_at,updated_at) VALUES (?,?, 'active', ?, 'openai-chat-completions', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)")
    .bind(providerId, provider.name, provider.endpoint).run();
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
  if (!env.DB) return reply({ error: "Base fournisseurs indisponible." }, 503, cors);
  if (request.method === "GET" && url.pathname === "/api/v1/providers") {
    try {
      await Promise.all(Object.entries(CATALOG).map(([id, provider]) => seedProvider(env.DB, id, provider)));
      const [providers, models, credentials] = await Promise.all([
        env.DB.prepare("SELECT id,name,status,endpoint,protocol FROM ai_providers ORDER BY name").all(),
        env.DB.prepare("SELECT id,provider_id,model_id,name,capabilities_json,supports_generation,supports_vision,supports_tools,cost_tier,status FROM ai_provider_models ORDER BY name").all(),
        env.DB.prepare("SELECT id,provider_id,display_name,key_last4,status,last_tested_at,last_test_status FROM ai_provider_credentials WHERE owner_user_id=? ORDER BY created_at DESC").bind(userId).all()
      ]);
      return reply({ providers: providers.results || [], models: models.results || [], credentials: credentials.results || [] }, 200, cors);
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
  if (!env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY) return reply({ error: "Secret de chiffrement non configuré dans Cloudflare." }, 503, cors);
  try {
    await seedProvider(env.DB, providerId, provider);
    const encrypted = await encryptCredential(apiKey, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
    const id = crypto.randomUUID();
    await env.DB.prepare("INSERT INTO ai_provider_credentials (id,provider_id,owner_user_id,encrypted_api_key,encryption_version,key_last4,status,created_at,updated_at,display_name) VALUES (?,?,?,?,1,?,'active',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,?)")
      .bind(id, providerId, userId, encrypted, apiKey.slice(-4), displayName || provider.name).run();
    return reply({ success: true, credential: { id, providerId, displayName: displayName || provider.name, keyLast4: apiKey.slice(-4), status: "active" } }, 201, cors);
  } catch (error) {
    return reply({ error: error.message === "Le secret de chiffrement doit contenir au moins 32 caractères aléatoires." ? error.message : "Enregistrement sécurisé impossible." }, 500, cors);
  }
}
