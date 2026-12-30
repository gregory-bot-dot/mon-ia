// Encrypted credentials for non-LLM services (for example Tavily).
function reply(data, status, cors) {
  return new Response(JSON.stringify(data), { status, headers: {
    "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store", ...cors
  }});
}
function b64(bytes) {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}
function unb64(value) {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
async function encrypt(value, secret) {
  if (typeof secret !== "string" || secret.length < 32) throw new Error("Secret de chiffrement absent ou trop court.");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const data = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(value));
  return b64(iv) + ":" + b64(new Uint8Array(data));
}
async function ensureCredentialSchema(env) {
  await env.DB.prepare(`CREATE TABLE IF NOT EXISTS ai_service_credentials (
    id TEXT PRIMARY KEY, service_id TEXT NOT NULL, owner_user_id TEXT NOT NULL,
    encrypted_api_key TEXT NOT NULL, encryption_version INTEGER NOT NULL DEFAULT 1,
    key_last4 TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'pending'
      CHECK (status IN ('pending', 'active', 'error', 'disabled')),
    last_tested_at TEXT,
    last_test_status TEXT NOT NULL DEFAULT 'untested'
      CHECK (last_test_status IN ('untested', 'success', 'invalid_key', 'provider_error')),
    created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
    UNIQUE (service_id, owner_user_id)
  )`).run();
  await env.DB.prepare(`CREATE INDEX IF NOT EXISTS idx_ai_service_credentials_owner
    ON ai_service_credentials(owner_user_id, service_id, status)`).run();
}
export async function decryptServiceCredential(value, secret) {
  const [iv, data] = String(value || "").split(":");
  if (!iv || !data || !secret || secret.length < 32) throw new Error("credential_unavailable");
  const raw = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(secret));
  const key = await crypto.subtle.importKey("raw", raw, "AES-GCM", false, ["decrypt"]);
  const clear = await crypto.subtle.decrypt({ name: "AES-GCM", iv: unb64(iv) }, key, unb64(data));
  return new TextDecoder().decode(clear);
}
// Production D1 has a foreign key to ai_external_services. Use the actual
// owner's catalog ID, while accepting historic credentials keyed by "tavily".
export async function findTavilyCredential(db,owner){
  if(!db)return null;
  return await db.prepare("SELECT id,service_id,key_last4,status,last_tested_at,last_test_status,encrypted_api_key,encryption_version FROM ai_service_credentials WHERE owner_user_id=? AND (service_id='tavily' OR service_id IN (SELECT id FROM ai_external_services WHERE owner_user_id=? AND source='builtin' AND external_id='tavily')) ORDER BY CASE WHEN service_id='tavily' THEN 1 ELSE 0 END,updated_at DESC LIMIT 1").bind(owner,owner).first();
}
async function ensureTavilyCatalog(db,owner){
  const id=owner+":builtin:tavily";
  await db.prepare("INSERT OR IGNORE INTO ai_external_services (id,owner_user_id,source,external_id,name,category,description,website_url,documentation_url,auth_type,review_status,raw_json) VALUES (?,?,'builtin','tavily','Tavily','Recherche Internet','Recherche web et extraction de pages via Tavily.','https://tavily.com/','https://docs.tavily.com/','api_key','verified',?)").bind(id,owner,JSON.stringify({cost_tier:"free-tier"})).run();
  const row=await db.prepare("SELECT id FROM ai_external_services WHERE owner_user_id=? AND source='builtin' AND external_id='tavily'").bind(owner).first();
  if(!row?.id)throw new Error("tavily_catalog_unavailable");
  return row.id;
}
export async function handleServiceCredentialManagement(request, env, auth, cors) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith("/api/v1/service-credentials/")) return null;
  const userId = auth?.user?.localId;
  if (!userId) return reply({ error: "Session utilisateur invalide." }, 401, cors);
  if (!env.DB) return reply({ error: "Base D1 indisponible." }, 503, cors);
  try {
    await ensureCredentialSchema(env);
  } catch {
    return reply({ error: "Initialisation automatique de la table Tavily impossible dans la base de production AI HUB." }, 503, cors);
  }
  const credentialMatch=new RegExp("^/api/v1/service-credentials/([^/]+)(/test)?$").exec(url.pathname);
  if(!credentialMatch)return reply({error:"Service non pris en charge."},404,cors);
  const serviceId=decodeURIComponent(credentialMatch[1]),isTest=Boolean(credentialMatch[2]);
  if(serviceId!=="tavily"){
    const owned=await env.DB.prepare("SELECT id FROM ai_external_services WHERE id=? AND owner_user_id=?").bind(serviceId,userId).first();
    if(!owned)return reply({error:"Service introuvable ou non autorisé."},404,cors);
    if(request.method==="GET"&&!isTest){
      const row=await env.DB.prepare("SELECT id,key_last4,status,last_tested_at,last_test_status FROM ai_service_credentials WHERE service_id=? AND owner_user_id=?").bind(serviceId,userId).first();
      return reply({credential:row||null},200,cors);
    }
    if(request.method==="POST"&&isTest)return reply({error:"Le test automatique n’est pas encore configuré pour ce service. La clé reste enregistrée et chiffrée."},409,cors);
    if(request.method==="POST"&&!isTest){
      let body;try{body=await request.json();}catch{return reply({error:"JSON invalide."},400,cors);}
      const apiKey=typeof body.apiKey==="string"?body.apiKey.trim():"";
      if(!apiKey||apiKey.length>4096)return reply({error:"Clé API invalide."},400,cors);
      try{
        const encrypted=await encrypt(apiKey,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY),id=crypto.randomUUID();
        await env.DB.prepare("INSERT INTO ai_service_credentials (id,service_id,owner_user_id,encrypted_api_key,encryption_version,key_last4,status,last_test_status,created_at,updated_at) VALUES (?,?,?, ?,1,?,'pending','untested',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(service_id,owner_user_id) DO UPDATE SET id=excluded.id,encrypted_api_key=excluded.encrypted_api_key,key_last4=excluded.key_last4,status='pending',last_test_status='untested',last_tested_at=NULL,updated_at=CURRENT_TIMESTAMP").bind(id,serviceId,userId,encrypted,apiKey.slice(-4)).run();
        return reply({success:true,keyLast4:apiKey.slice(-4),status:"pending",message:"Clé enregistrée et chiffrée dans AI HUB."},201,cors);
      }catch(error){return reply({error:error.message==="Secret de chiffrement absent ou trop court."?error.message:"Enregistrement chiffré impossible."},503,cors);}
    }
    return reply({error:"Méthode non autorisée."},405,cors);
  }
  if (request.method === "GET" && url.pathname.endsWith("/tavily")) {
    try {
      const row=await findTavilyCredential(env.DB,userId);
      return reply({credential:row?{id:row.id,key_last4:row.key_last4,status:row.status,last_tested_at:row.last_tested_at,last_test_status:row.last_test_status}:null},200,cors);
    } catch { return reply({ error: "Applique d'abord la migration D1 0003." }, 503, cors); }
  }
  if (request.method === "POST" && url.pathname.endsWith("/tavily/test")) {
    try {
      const row=await findTavilyCredential(env.DB,userId);
      if (!row) return reply({ error: "Ajoute d'abord ta clé Tavily." }, 404, cors);
      if(row.encryption_version!==1)return reply({error:"Version de chiffrement non prise en charge."},503,cors);
      const key = await decryptServiceCredential(row.encrypted_api_key, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 12000);
      let upstream;
      try {
        upstream = await fetch("https://api.tavily.com/search", {
          method: "POST", redirect:"manual",headers: { "Content-Type": "application/json",Authorization:"Bearer "+key },
          body: JSON.stringify({ query: "test connexion AI HUB", search_depth: "basic", max_results: 1 }),
          signal: controller.signal
        });
      } finally { clearTimeout(timer); }
      const status = upstream.ok ? "success" : (upstream.status === 401 || upstream.status === 403 ? "invalid_key" : "provider_error");
      await env.DB.prepare("UPDATE ai_service_credentials SET status=?,last_test_status=?,last_tested_at=CURRENT_TIMESTAMP,updated_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=?")
        .bind(status === "success" ? "active" : "error", status, row.id, userId).run();
      return reply({ success: status === "success", status, message: status === "success" ? "Connexion Tavily valide." : status === "invalid_key" ? "Clé Tavily refusée." : "Tavily indisponible (HTTP " + upstream.status + ")." }, status === "success" ? 200 : 502, cors);
    } catch { return reply({ error: "Test Tavily impossible. Vérifie le secret de chiffrement et la migration D1." }, 503, cors); }
  }
  if (request.method === "POST" && url.pathname.endsWith("/tavily")) {
    let body;
    try { body = await request.json(); } catch { return reply({ error: "JSON invalide." }, 400, cors); }
    const apiKey = typeof body.apiKey === "string" ? body.apiKey.trim() : "";
    if (!apiKey || apiKey.length > 4096) return reply({ error: "Clé Tavily invalide." }, 400, cors);
    try {
      const encrypted = await encrypt(apiKey, env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
      const id = crypto.randomUUID();
      const catalogId=await ensureTavilyCatalog(env.DB,userId);
      await env.DB.prepare("INSERT INTO ai_service_credentials (id,service_id,owner_user_id,encrypted_api_key,encryption_version,key_last4,status,last_test_status,created_at,updated_at) VALUES (?,?,?,?,1,?,'pending','untested',CURRENT_TIMESTAMP,CURRENT_TIMESTAMP) ON CONFLICT(service_id,owner_user_id) DO UPDATE SET id=excluded.id,encrypted_api_key=excluded.encrypted_api_key,key_last4=excluded.key_last4,encryption_version=1,status='pending',last_test_status='untested',last_tested_at=NULL,updated_at=CURRENT_TIMESTAMP")
        .bind(id,catalogId,userId,encrypted,apiKey.slice(-4)).run();
      return reply({success:true,keyLast4:apiKey.slice(-4),status:"pending",message:"Clé chiffrée enregistrée. Lance le test avant utilisation."},201,cors);
    } catch (error) {
      return reply({ error: error.message === "Secret de chiffrement absent ou trop court." ? error.message : "Enregistrement chiffré impossible. Vérifie la migration D1 0003." }, 503, cors);
    }
  }
  return reply({ error: "Méthode non autorisée." }, 405, cors);
}
