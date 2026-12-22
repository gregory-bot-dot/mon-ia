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
      const rows=await env.DB.prepare("SELECT id,source,external_id,name,category,description,website_url,documentation_url,auth_type,listed_health,review_status,discovered_at,reviewed_at FROM ai_external_services WHERE owner_user_id=? ORDER BY discovered_at DESC LIMIT 300").bind(userId).all();
      return out({services:rows.results||[]},200,cors);
    } catch { return out({error:"Registre API indisponible. Applique d'abord la migration D1 0002."},503,cors); }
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
  return out({error:"Route ou méthode non autorisée."},405,cors);
}
