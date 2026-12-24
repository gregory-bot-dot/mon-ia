// AI HUB — découverte et registre des services API non-IA.
const BASE = "https://www.freepublicapis.com/api/apis";
function out(data,status=200,cors={}) {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
}
function safeText(value,max=500) { return String(value??"").trim().slice(0,max); }
function normalize(item,userId) {
  const id = safeText(item.id,80);
  const name = safeText(item.title || item.name,160);
  if (!id || !name) return null;
  return {
    id:userId+":fpa:"+id, owner_user_id:userId, source:"freepublicapis", external_id:id,
    name, category:safeText(item.category || item.tags,100),
    description:safeText(item.description,1200),
    website_url:safeText(item.source || item.url,500),
    documentation_url:safeText(item.documentation || item.documentationUrl,500),
    auth_type:safeText(item.auth || item.authentication,80),
    listed_health:item.health !== null && item.health !== undefined && Number.isFinite(Number(item.health))?Number(item.health):null,
    raw_json:JSON.stringify(item)
  };
}
export async function handleServiceManagement(request,env,auth,cors) {
  const url=new URL(request.url);
  if (!url.pathname.startsWith("/api/v1/services")) return null;
  const userId=auth?.user?.localId;
  if (!userId) return out({error:"Session utilisateur invalide."},401,cors);
  if (!env.DB) return out({error:"Base D1 indisponible."},503,cors);
  if (request.method==="GET" && url.pathname==="/api/v1/services") {
    try {
      const rows=await env.DB.prepare("SELECT s.id,s.source,s.external_id,s.name,s.category,s.description,s.website_url,s.documentation_url,s.auth_type,s.listed_health,s.review_status,s.discovered_at,s.reviewed_at,s.raw_json,COALESCE(g.enabled,0) AS angus_enabled FROM ai_external_services s LEFT JOIN ai_application_service_grants g ON g.service_id=s.id AND g.app_id='angus' WHERE s.owner_user_id=? ORDER BY s.discovered_at DESC LIMIT 300").bind(userId).all();
      return out({services:rows.results||[]},200,cors);
    } catch { return out({error:"Registre API indisponible. Applique d'abord la migration D1 0002."},503,cors); }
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
  if (request.method==="POST" && url.pathname==="/api/v1/services/discover") {
    try {
      const response=await fetch(BASE+"?sort=best&limit=50",{headers:{"Accept":"application/json","User-Agent":"AI-HUB"}});
      if (!response.ok) return out({error:"Catalogue FreePublicAPIs indisponible.",upstream_status:response.status},502,cors);
      const payload=await response.json();
      const items=Array.isArray(payload)?payload:(payload.apis||payload.items||payload.results||payload.data||[]);
      if (!Array.isArray(items)) return out({error:"Format du catalogue non reconnu."},502,cors);
      let added=0;
      for (const raw of items) {
        const item=normalize(raw,userId); if (!item) continue;
        const result=await env.DB.prepare("INSERT OR IGNORE INTO ai_external_services (id,owner_user_id,source,external_id,name,category,description,website_url,documentation_url,auth_type,listed_health,raw_json) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)")
          .bind(item.id,item.owner_user_id,item.source,item.external_id,item.name,item.category,item.description,item.website_url,item.documentation_url,item.auth_type,item.listed_health,item.raw_json).run();
        if (result.meta?.changes) added++;
      }
      return out({success:true,received:items.length,added,message:added+" nouvelle(s) API ajoutée(s) au statut Découverte. Aucune n'est activée."},200,cors);
    } catch { return out({error:"Échec de la découverte FreePublicAPIs ou du stockage D1."},502,cors); }
  }
  const match=url.pathname.match(/^\/api\/v1\/services\/([^/]+)\/review$/);
  if (request.method==="POST" && match) {
    let body; try { body=await request.json(); } catch { return out({error:"JSON invalide."},400,cors); }
    const status=body.status;
    if (!["verified","rejected"].includes(status)) return out({error:"Statut de validation invalide."},400,cors);
    const result=await env.DB.prepare("UPDATE ai_external_services SET review_status=?,reviewed_at=CURRENT_TIMESTAMP WHERE id=? AND owner_user_id=?").bind(status,decodeURIComponent(match[1]),userId).run();
    if (!result.meta?.changes) return out({error:"Service introuvable."},404,cors);
    return out({success:true,review_status:status},200,cors);
  }
  const grantMatch=url.pathname.match(/^\/api\/v1\/services\/([^/]+)\/angus-access$/);
  if (grantMatch && ["POST","DELETE"].includes(request.method)) {
    const serviceId=decodeURIComponent(grantMatch[1]);
    const owned=await env.DB.prepare("SELECT id FROM ai_external_services WHERE id=? AND owner_user_id=? AND review_status='verified'").bind(serviceId,userId).first();
    if (!owned) return out({error:"Seuls tes services vérifiés peuvent être autorisés pour ANGUS."},403,cors);
    if (request.method==="POST") {
      await env.DB.prepare("INSERT INTO ai_application_service_grants (id,app_id,service_id,enabled) VALUES (?,'angus',?,1) ON CONFLICT(app_id,service_id) DO UPDATE SET enabled=1,updated_at=CURRENT_TIMESTAMP").bind("angus:"+serviceId,serviceId).run();
      return out({success:true,angus_enabled:true},200,cors);
    }
    await env.DB.prepare("UPDATE ai_application_service_grants SET enabled=0,updated_at=CURRENT_TIMESTAMP WHERE app_id='angus' AND service_id=?").bind(serviceId).run();
    return out({success:true,angus_enabled:false},200,cors);
  }
  return out({error:"Route ou méthode non autorisée."},405,cors);
}
