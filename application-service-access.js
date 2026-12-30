import {publicServiceId,executePublicApi,PublicApiError} from "./public-api-adapters.js";
import {findTavilyCredential} from "./service-credentials.js";
import {readToolBody,toolError,extractPublicPages,convertDocument} from "./service-tools.js";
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

async function fetchServiceJson(url,options={},timeout=10000) {
  const controller=new AbortController();
  const timer=setTimeout(()=>controller.abort(),timeout);
  try {
    const response=await fetch(url,{...options,signal:controller.signal});
    if(!response.ok) throw new Error("upstream_"+response.status);
    return await response.json();
  } finally { clearTimeout(timer); }
}
async function executeManualService(service,body) {
  const name=String(service.name||"").toLowerCase();
  if(name.includes("open-meteo")||name.includes("open meteo")) {
    const latitude=Number(body.latitude),longitude=Number(body.longitude);
    if(!Number.isFinite(latitude)||latitude < -90||latitude > 90||!Number.isFinite(longitude)||longitude < -180||longitude > 180) return {error:"Coordonnées latitude/longitude invalides.",status:400};
    const params=new URLSearchParams({latitude:String(latitude),longitude:String(longitude),current:"temperature_2m,relative_humidity_2m,apparent_temperature,is_day,precipitation,weather_code,wind_speed_10m",daily:"weather_code,temperature_2m_max,temperature_2m_min,precipitation_probability_max",forecast_days:String(Math.min(7,Math.max(1,Number(body.forecast_days)||3))),timezone:"auto"});
    const data=await fetchServiceJson("https://api.open-meteo.com/v1/forecast?"+params.toString());
    return {success:true,service:"open-meteo",data};
  }
  if(name.includes("géoplateforme")||name.includes("geoplateforme")||name.includes("ign")) {
    const query=typeof body.query==="string"?body.query.trim().slice(0,200):"";
    if(!query) return {error:"Adresse ou lieu manquant.",status:400};
    const index=body.index==="poi"?"poi":"address";
    const category=index==="poi"&&typeof body.category==="string"&&/^[a-z_]{2,40}$/.test(body.category)?body.category:"";
    const params=new URLSearchParams({q:query,limit:"5",index});
    if(category) params.set("category",category);
    const data=await fetchServiceJson("https://data.geopf.fr/geocodage/search?"+params.toString());
    return {success:true,service:"geoplateforme-ign",index,category:category||null,results:(data.features||[]).slice(0,5).map(feature=>({label:(Array.isArray(feature.properties?.name)?feature.properties.name[0]:feature.properties?.name)||feature.properties?.toponym||feature.properties?.label||"",score:feature.properties?.score||0,postcode:feature.properties?.postcode||"",city:feature.properties?.city||"",latitude:feature.geometry?.coordinates?.[1]??null,longitude:feature.geometry?.coordinates?.[0]??null}))};
  }
  if(name.includes("open food facts")||name.includes("openfoodfacts")) {
    const barcode=typeof body.barcode==="string"?body.barcode.trim():"";
    const query=typeof body.query==="string"?body.query.trim().slice(0,120):"";
    if(barcode) {
      if(!/^\d{8,14}$/.test(barcode)) return {error:"Code-barres invalide.",status:400};
      const data=await fetchServiceJson("https://world.openfoodfacts.org/api/v3/product/"+encodeURIComponent(barcode)+".json",{headers:{"User-Agent":"ANGUS/1.0 (AI assistant)","Accept":"application/json"}});
      const p=data.product||{};
      return {success:true,service:"open-food-facts",product:{code:p.code||barcode,name:p.product_name||"",brands:p.brands||"",quantity:p.quantity||"",nutriscore:p.nutriscore_grade||null,ingredients:p.ingredients_text||"",allergens:p.allergens||"",image:p.image_url||""},status:data.status};
    }
    if(!query) return {error:"Nom de produit ou code-barres manquant.",status:400};
    const params=new URLSearchParams({search_terms:query,page_size:"5",fields:"code,product_name,brands,quantity,nutriscore_grade,ingredients_text,image_url"});
    const data=await fetchServiceJson("https://world.openfoodfacts.org/api/v2/search?"+params.toString(),{headers:{"User-Agent":"ANGUS/1.0 (AI assistant)","Accept":"application/json"}});
    return {success:true,service:"open-food-facts",products:(data.products||[]).slice(0,5).map(p=>({code:p.code||"",name:p.product_name||"",brands:p.brands||"",quantity:p.quantity||"",nutriscore:p.nutriscore_grade||null,ingredients:p.ingredients_text||"",image:p.image_url||""}))};
  }
  return null;
}

export async function handleApplicationServiceAccess(request,env,cors) {
  const url=new URL(request.url);
  const base="/api/v1/apps/angus/services";
  if(url.pathname!==base && url.pathname!==base+"/execute") return null;
  if(!env.DB) return out({error:"Base D1 indisponible."},503,cors);
  if(request.method==="GET" && url.pathname===base) {
    try {
      const rows=await env.DB.prepare("SELECT s.id,s.name,s.category,s.description,s.website_url,s.documentation_url,s.auth_type FROM ai_application_service_grants g JOIN ai_external_services s ON s.id=g.service_id WHERE g.app_id='angus' AND g.enabled=1 AND s.review_status='verified' ORDER BY s.name").all();
      // A prior explicit opt-in remains visible when revoked: never bypass it
      // by silently switching the mission back to its legacy local key.
      const configured=await env.DB.prepare("SELECT s.id,COALESCE(g.enabled,0) AS enabled,s.review_status FROM ai_external_services s LEFT JOIN ai_application_service_grants g ON g.service_id=s.id AND g.app_id='angus' WHERE s.source='builtin' AND s.external_id='tavily' AND CASE WHEN json_valid(s.raw_json) THEN json_extract(s.raw_json,'$.angus_research_enabled') ELSE 0 END=1").all();
      const research=configured.results||[];
      const managed_tavily=research.length===0?{state:"not_configured"}:research.length===1&&Number(research[0].enabled)===1&&research[0].review_status==="verified"?{state:"enabled",service_id:research[0].id}:{state:"disabled"};
      return out({app_id:"angus",services:rows.results||[],managed_tavily},200,cors);
    } catch { return out({error:"Registre des autorisations indisponible."},503,cors); }
  }
  if(request.method!=="POST" || url.pathname!==base+"/execute") return out({error:"Méthode non autorisée."},405,cors);
  let body;
  try { body=await readToolBody(request); } catch(error) { return toolError(error,cors); }
  const serviceId=typeof body.service_id==="string"?body.service_id.slice(0,200):"";
  if(!serviceId) return out({error:"Identifiant du service manquant."},400,cors);
  let service;
  try {
    service=await env.DB.prepare("SELECT s.id,s.name,s.source,s.external_id,s.owner_user_id,s.raw_json FROM ai_application_service_grants g JOIN ai_external_services s ON s.id=g.service_id WHERE s.id=? AND g.app_id='angus' AND g.enabled=1 AND s.review_status='verified' LIMIT 1").bind(serviceId).first();
  } catch { return out({error:"Vérification des autorisations impossible."},503,cors); }
  if(!service) return out({error:"Service non autorisé pour ANGUS."},403,cors);
  const publicId=publicServiceId(service);
  if(publicId){
    try{return out(await executePublicApi(env.DB,publicId,body),200,cors);}
    catch(error){return error instanceof PublicApiError?out({error:error.message,code:error.code},error.status,cors):out({error:"Service public indisponible."},502,cors);}
  }
  if(service.source==="manual") {
    try {
      const result=await executeManualService(service,body);
      if(result?.error) return out({error:result.error},result.status||400,cors);
      if(result) return out(result,200,cors);
    } catch { return out({error:"Le service externe est momentanément indisponible ou a dépassé le délai."},502,cors); }
  }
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
  if(service.source==="builtin" && service.external_id==="cloudflare-document") {
    if(body.action!=="convert")return out({error:"Action non prise en charge."},400,cors);
    try{return out(await convertDocument(env,body),200,cors);}catch(error){return toolError(error,cors);}
  }
  if(service.source==="builtin" && service.external_id==="tavily") {
    const managed=body.action==="research-search"||body.action==="research-extract";
    let consentCredentialId=null;
    if(managed){
      let enabled=false;try{const raw=JSON.parse(service.raw_json||"{}");enabled=raw.angus_research_enabled===1;consentCredentialId=raw.angus_research_credential_id;}catch{}
      if(!enabled)return out({error:"Recherche centralisée Tavily non autorisée ou forfait gratuit non confirmé."},403,cors);
    }
    if(body.action==="extract"){try{return out(await extractPublicPages(body),200,cors);}catch(error){return toolError(error,cors);}}
    if(!managed&&body.action!==undefined&&body.action!=="search")return out({error:"Action non prise en charge."},400,cors);
    const query=typeof body.query==="string"?body.query.trim().slice(0,1000):"";
    if(body.action!=="research-extract"&&!query) return out({error:"Requête de recherche manquante."},400,cors);
    try {
      const credential=await findTavilyCredential(env.DB,service.owner_user_id);
      if(managed&&(!credential||credential.id!==consentCredentialId))return out({error:"Nouvelle clé Tavily : confirme à nouveau le forfait gratuit dans AI HUB."},403,cors);
      if(!credential||credential.encryption_version!==1||credential.status!=="active"||credential.last_test_status!=="success") return out({error:"Clé Tavily absente ou non testée dans AI HUB."},503,cors);
      const key=await decrypt(credential.encrypted_api_key,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
      if(body.action==="research-extract"){
        // Explicit managed authorization, never change account on quota failure.
        if(!Array.isArray(body.urls)||body.urls.length>3)return out({error:"3 sources maximum par extraction de mission."},400,cors);
        try{return out(await extractPublicPages(body,key),200,cors);}catch(error){return toolError(error,cors);}
      }
      const domains=Array.isArray(body.include_domains)?[...new Set(body.include_domains.filter(x=>typeof x==="string"&&/^[a-z0-9.-]{1,253}$/i.test(x)))].slice(0,10):[];
      const controller=new AbortController(); const timer=setTimeout(()=>controller.abort(),15000);
      let upstream;
      try { upstream=await fetch("https://api.tavily.com/search",{method:"POST",headers:{"Content-Type":"application/json",...(managed?{Authorization:"Bearer "+key}:{})},body:JSON.stringify({...(managed?{}:{api_key:key}),query,...(managed&&domains.length?{include_domains:domains}:{}),search_depth:"basic",max_results:managed?3:5,include_answer:false}),redirect:"manual",signal:controller.signal}); }
      finally { clearTimeout(timer); }
      if(!upstream.ok) return out({error:"Recherche Tavily indisponible (HTTP "+upstream.status+")."},managed&&[402,429,432,433].includes(upstream.status)?429:502,cors);
      const data=await upstream.json();
      return out({success:true,service:"tavily",results:(Array.isArray(data?.results)?data.results:[]).slice(0,managed?3:5).map(item=>({title:String(item.title||"").slice(0,300),url:String(item.url||"").slice(0,1000),content:String(item.content||"").slice(0,1500),score:Number(item.score)||0,published_date:item.published_date||null}))},200,cors);
    } catch { return out({error:"Appel Tavily impossible. Vérifie la clé et son test dans AI HUB."},502,cors); }
  }
  return out({error:"Ce service est autorisé mais son exécution n'est pas encore prise en charge."},501,cors);
}
