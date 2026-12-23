// Server-to-server access for services explicitly granted to ANGUS.
function out(data,status=200,cors={}) {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
}
function b64decode(value) {
  return Uint8Array.from(atob(value), c => c.charCodeAt(0));
}
async function decrypt(value,secret) {
  const [iv,data]=String(value||"").split(":");
  if(!iv||!data||!secret||secret.length<32) throw new Error("credential_unavailable");
  const raw=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret));
  const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["decrypt"]);
  const clear=await crypto.subtle.decrypt({name:"AES-GCM",iv:b64decode(iv)},key,b64decode(data));
  return new TextDecoder().decode(clear);
}
export async function handleApplicationServiceAccess(request,env,cors) {
  const url=new URL(request.url);
  const base="/api/v1/apps/angus/services";
  if(url.pathname!==base && url.pathname!==base+"/execute") return null;
  if(!env.DB) return out({error:"Base D1 indisponible."},503,cors);
  if(request.method==="GET" && url.pathname===base) {
    try {
      const rows=await env.DB.prepare("SELECT s.id,s.name,s.category,s.description,s.website_url,s.documentation_url,s.auth_type FROM ai_application_service_grants g JOIN ai_external_services s ON s.id=g.service_id WHERE g.app_id='angus' AND g.enabled=1 AND s.review_status='verified' ORDER BY s.name").all();
      return out({app_id:"angus",services:rows.results||[]},200,cors);
    } catch { return out({error:"Registre des autorisations indisponible."},503,cors); }
  }
  if(request.method!=="POST" || url.pathname!==base+"/execute") return out({error:"Méthode non autorisée."},405,cors);
  let body;
  try { body=await request.json(); } catch { return out({error:"JSON invalide."},400,cors); }
  const serviceId=typeof body.service_id==="string"?body.service_id.slice(0,200):"";
  if(!serviceId) return out({error:"Identifiant du service manquant."},400,cors);
  let service;
  try {
    service=await env.DB.prepare("SELECT s.id,s.name,s.source,s.external_id,s.owner_user_id FROM ai_application_service_grants g JOIN ai_external_services s ON s.id=g.service_id WHERE s.id=? AND g.app_id='angus' AND g.enabled=1 AND s.review_status='verified' LIMIT 1").bind(serviceId).first();
  } catch { return out({error:"Vérification des autorisations impossible."},503,cors); }
  if(!service) return out({error:"Service non autorisé pour ANGUS."},403,cors);
  if(service.source==="freepublicapis" && service.name==="Zippopotamus Zip Code API") {
    const country=String(body.country_code||"").trim().toLowerCase();
    const postal=String(body.postal_code||"").trim();
    if(!/^[a-z]{2}$/.test(country)||! /^[a-zA-Z0-9 -]{1,20}$/.test(postal)) return out({error:"Code pays ou code postal invalide."},400,cors);
    try {
      const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),10000);
      let upstream;
      try { upstream=await fetch("https://api.zippopotam.us/"+encodeURIComponent(country)+"/"+encodeURIComponent(postal),{headers:{Accept:"application/json"},signal:controller.signal}); }
      finally { clearTimeout(timer); }
      if(upstream.status===404) return out({error:"Code postal introuvable."},404,cors);
      if(!upstream.ok) return out({error:"Zippopotamus indisponible."},502,cors);
      const data=await upstream.json();
      return out({success:true,service:"zippopotamus",country:data.country||null,places:Array.isArray(data.places)?data.places.slice(0,10).map(p=>({place_name:p["place name"],state:p.state,state_abbreviation:p["state abbreviation"],latitude:p.latitude,longitude:p.longitude})):[]},200,cors);
    } catch { return out({error:"Appel Zippopotamus impossible."},502,cors); }
  }
  if(service.source==="builtin" && service.external_id==="tavily") {
    const query=typeof body.query==="string"?body.query.trim().slice(0,500):"";
    if(!query) return out({error:"Requête de recherche manquante."},400,cors);
    try {
      const credential=await env.DB.prepare("SELECT encrypted_api_key,encryption_version FROM ai_service_credentials WHERE service_id='tavily' AND owner_user_id=? AND status='active' ORDER BY updated_at DESC LIMIT 1").bind(service.owner_user_id).first();
      if(!credential||credential.encryption_version!==1) return out({error:"Clé Tavily absente ou non testée dans AI HUB."},503,cors);
      const key=await decrypt(credential.encrypted_api_key,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
      const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),15000);
      let upstream;
      try { upstream=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({api_key:key,query,search_depth:"basic",max_results:5,include_answer:false}),signal:controller.signal}); }
      finally { clearTimeout(timer); }
      if(!upstream.ok) return out({error:"Recherche Tavily indisponible (HTTP "+upstream.status+")."},502,cors);
      const data=await upstream.json();
      return out({success:true,service:"tavily",results:(Array.isArray(data.results)?data.results:[]).slice(0,5).map(item=>({title:String(item.title||"").slice(0,300),url:String(item.url||"").slice(0,1000),content:String(item.content||"").slice(0,1500),score:Number(item.score)||0,published_date:item.published_date||null}))},200,cors);
    } catch { return out({error:"Appel Tavily impossible. Vérifie la clé et son test dans AI HUB."},502,cors); }
  }
  return out({error:"Ce service est autorisé mais son exécution n'est pas encore prise en charge."},501,cors);
}
