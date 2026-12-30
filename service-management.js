import {findTavilyCredential} from "./service-credentials.js";
import {handleOwnerTools,readToolBody,toolError} from "./service-tools.js";
import {PUBLIC_APIS,publicId,publicServiceId,findPublicApi,executePublicApi,PublicApiError} from "./public-api-adapters.js";
// AI HUB — découverte et registre des services API non-IA.
function out(data,status=200,cors={}) {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
}
function safeText(value,max=500) { return String(value??"").trim().slice(0,max); }
export async function handleServiceManagement(request,env,auth,cors) {
  const url=new URL(request.url);
  if (!url.pathname.startsWith("/api/v1/services")) return null;
  const toolResponse=await handleOwnerTools(request,env,auth,cors);
  if(toolResponse)return toolResponse;
  const userId=auth?.user?.localId;
  if (!userId) return out({error:"Session utilisateur invalide."},401,cors);
  if (!env.DB) return out({error:"Base D1 indisponible."},503,cors);
  if (request.method==="GET" && url.pathname==="/api/v1/services") {
    try {
      const rows=await env.DB.prepare("SELECT s.id,s.source,s.external_id,s.name,s.category,s.description,s.website_url,s.documentation_url,s.auth_type,s.listed_health,s.review_status,s.discovered_at,s.reviewed_at,s.raw_json,COALESCE(g.enabled,0) AS angus_enabled FROM ai_external_services s LEFT JOIN ai_application_service_grants g ON g.service_id=s.id AND g.app_id='angus' WHERE s.owner_user_id=? AND s.source IN ('manual','builtin') ORDER BY s.discovered_at DESC LIMIT 300").bind(userId).all();
      return out({services:rows.results||[]},200,cors);
    } catch { return out({error:"Registre API indisponible. Applique d'abord la migration D1 0002."},503,cors); }
  }

  // Explicit import of the selected starter pack; no automatic discovery or grants.
  if(request.method==="POST" && url.pathname==="/api/v1/services/public-apis/import"){
    if(auth?.aiHubSession!==true)return out({error:"Session AI HUB requise."},403,cors);
    try{
      const inserts=PUBLIC_APIS.map(api=>env.DB.prepare(
        "INSERT OR IGNORE INTO ai_external_services (id,owner_user_id,source,external_id,name,category,description,documentation_url,auth_type,review_status,raw_json) SELECT ?,?,'builtin',?,?,?, ?,?,'none','discovered',? WHERE NOT EXISTS (SELECT 1 FROM ai_external_services WHERE owner_user_id=? AND (lower(trim(name))=lower(?) OR (source='builtin' AND external_id=?)))"
      ).bind(userId+":builtin:"+publicId(api.id),userId,publicId(api.id),api.name,api.category,api.description,api.docs,JSON.stringify({endpoint:api.endpoint,cost_tier:"free-tier",public_api:true,example:api.example}),userId,api.name,publicId(api.id)));
      const results=await env.DB.batch(inserts);
      return out({success:true,added:results.reduce((n,r)=>n+Number(r.meta?.changes||0),0),total:PUBLIC_APIS.length},200,cors);
    }catch{return out({error:"Import du catalogue impossible."},503,cors);}
  }
  if(request.method==="POST" && url.pathname==="/api/v1/services/public-apis/test"){
    if(auth?.aiHubSession!==true)return out({error:"Session AI HUB requise."},403,cors);
    let body;try{body=await readToolBody(request,4096);}catch(error){return toolError(error,cors);}
    const serviceId=typeof body.service_id==="string"?body.service_id.slice(0,200):"";
    try{
      const service=await env.DB.prepare("SELECT id,source,external_id FROM ai_external_services WHERE id=? AND owner_user_id=? AND review_status<>'rejected'").bind(serviceId,userId).first();
      const id=publicServiceId(service);
      if(!id)return out({error:"Service public introuvable."},404,cors);
      const data=await executePublicApi(env.DB,id,findPublicApi(id).example);
      if(!data.results.length)return out({error:"Le test n’a retourné aucun résultat. Réessaie plus tard."},502,cors);
      await env.DB.prepare("UPDATE ai_external_services SET listed_health=1 WHERE id=? AND owner_user_id=?").bind(serviceId,userId).run();
      return out({success:true,result_count:data.results.length,sample:data.results.slice(0,1)},200,cors);
    }catch(error){return error instanceof PublicApiError?out({error:error.message,code:error.code},error.status,cors):out({error:"Test du service impossible."},503,cors);}
  }

  if (request.method==="POST" && url.pathname==="/api/v1/services/manual") {
    let body; try { body=await request.json(); } catch { return out({error:"JSON invalide."},400,cors); }
    const name=safeText(body.name,160),category=safeText(body.category,100),description=safeText(body.description,1200);
    const endpoint=safeText(body.endpoint,500),website=safeText(body.website_url,500),docs=safeText(body.documentation_url,500);
    const authType=safeText(body.auth_type,40)||"none",costTier=safeText(body.cost_tier,20)||"unknown";
    const validUrl=value=>{if(!value)return true;try{const u=new URL(value);return u.protocol==="https:"&&!u.username&&!u.password;}catch{return false;}};
    if(!name||!validUrl(endpoint)||!validUrl(website)||!validUrl(docs)||!["none","api_key","bearer","oauth","other"].includes(authType)||!["free","free-tier","paid","unknown"].includes(costTier))return out({error:"Informations invalides. Utilise des adresses HTTPS publiques."},400,cors);
    const token=crypto.randomUUID(),id=userId+":manual:"+token,raw=JSON.stringify({endpoint,cost_tier:costTier});
    try{await env.DB.prepare("INSERT INTO ai_external_services (id,owner_user_id,source,external_id,name,category,description,website_url,documentation_url,auth_type,review_status,raw_json) VALUES (?,?,'manual',?,?,?,?,?,?,?,'discovered',?)").bind(id,userId,token,name,category,description,website,docs,authType,raw).run();return out({success:true,service:{id,name}},201,cors);}
    catch{return out({error:"Enregistrement du service impossible."},500,cors);}
  }
  const match=url.pathname.match(/^\/api\/v1\/services\/([^/]+)\/review$/);
  if (request.method==="POST" && match) {
    let body; try { body=await request.json(); } catch { return out({error:"JSON invalide."},400,cors); }
    const status=body.status;
    if (!["verified","rejected"].includes(status)) return out({error:"Statut de validation invalide."},400,cors);
    const serviceId=decodeURIComponent(match[1]);
    // Fixed public APIs require a successful connection test AND explicit review.
    if(status==="verified"&&serviceId.startsWith(userId+":builtin:public-api-")){
      if(auth?.aiHubSession!==true)return out({error:"Session AI HUB requise."},403,cors);
      const tested=await env.DB.prepare("SELECT listed_health FROM ai_external_services WHERE id=? AND owner_user_id=?").bind(serviceId,userId).first();
      if(Number(tested?.listed_health)!==1)return out({error:"Teste d’abord cette API publique et vérifie ses conditions d’utilisation."},409,cors);
    }
    const result=await env.DB.prepare("UPDATE ai_external_services SET review_status=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=?").bind(status,serviceId,userId).run();
    if (!result.meta?.changes) return out({error:"Service introuvable."},404,cors);
    return out({success:true,review_status:status},200,cors);
  }
  const grantMatch=url.pathname.match(/^\/api\/v1\/services\/([^/]+)\/angus-access$/);
  if (grantMatch && ["POST","DELETE"].includes(request.method)) {
    const serviceId=decodeURIComponent(grantMatch[1]);
    const owned=await env.DB.prepare("SELECT id,source,external_id FROM ai_external_services WHERE id=? AND owner_user_id=? AND review_status='verified'").bind(serviceId,userId).first();
    if (!owned) return out({error:"Seuls tes services vérifiés peuvent être autorisés pour ANGUS."},403,cors);
    if (request.method==="POST") {
      if(owned.source==="builtin"&&owned.external_id==="tavily"){
        let body;try{body=await request.json();}catch{return out({error:"Confirme le forfait Tavily gratuit sans dépassements payants."},400,cors);}
        if(body?.freeTierConfirmed!==true)return out({error:"Confirme le forfait Tavily gratuit sans dépassements payants."},400,cors);
        const credential=await findTavilyCredential(env.DB,userId);
        if(!credential||credential.status!=="active"||credential.last_test_status!=="success"||credential.encryption_version!==1)return out({error:"Teste d’abord la connexion Tavily dans AI HUB."},409,cors);
        await env.DB.batch([
          env.DB.prepare("UPDATE ai_external_services SET raw_json=json_set(CASE WHEN json_valid(raw_json) THEN raw_json ELSE '{}' END,'$.angus_research_enabled',1,'$.angus_research_credential_id',?) WHERE id=? AND owner_user_id=?").bind(credential.id,serviceId,userId),
          env.DB.prepare("INSERT INTO ai_application_service_grants (id,app_id,service_id,enabled) VALUES (?,'angus',?,1) ON CONFLICT(app_id,service_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind("angus:"+serviceId,serviceId)
        ]);
        return out({success:true,angus_enabled:true,managed_research:true},200,cors);
      }
      await env.DB.prepare("INSERT INTO ai_application_service_grants (id,app_id,service_id,enabled) VALUES (?,'angus',?,1) ON CONFLICT(app_id,service_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind("angus:"+serviceId,serviceId).run();
      return out({success:true,angus_enabled:true},200,cors);
    }
    await env.DB.prepare("UPDATE ai_application_service_grants SET enabled=0,updated_at=CURRENT_TIMESTAMP WHERE app_id='angus' AND service_id=?").bind(serviceId).run();
    return out({success:true,angus_enabled:false},200,cors);
  }
  return out({error:"Route ou méthode non autorisée."},405,cors);
}
