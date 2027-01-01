// Dedicated, authenticated Video Studio endpoints. No paid APIs, no automatic inference retries.
import {decryptServiceCredential} from "./service-credentials.js";
const STOCK=Object.freeze({
 pexels:{name:"Pexels",host:"api.pexels.com",page:"www.pexels.com",license:"https://www.pexels.com/license/"},
 pixabay:{name:"Pixabay",host:"pixabay.com",page:"pixabay.com",license:"https://pixabay.com/service/license-summary/"}
});
const VOICE_PROFILES=Object.freeze({neutral:1.0,calm:1.12,dynamic:.92});
const VOICE_HOST="https://ayousanz-piper-plus-demo.hf.space";
const MAX_CLIP=25*1024*1024,MAX_VOICE=8*1024*1024;
const text=(v,max=200)=>typeof v==="string"?v.trim().slice(0,max):"";
const number=v=>Number.isFinite(Number(v))&&Number(v)>0?Number(v):null;
const eventId=/^[a-f0-9]{32}$/i;
function urlOf(value){try{const u=new URL(value);return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&!u.hash?u:null;}catch{return null;}}
export function stockVideoURL(provider,value){
 const u=urlOf(value);if(!u)return null;
 if(provider==="pexels"&&["videos.pexels.com","static-videos.pexels.com"].includes(u.hostname)&&/^\/(?:video-files|videos)\/[a-zA-Z0-9_./-]+\.mp4$/.test(u.pathname)&&!u.search)return u.href;
 if(provider==="pixabay"&&u.hostname==="cdn.pixabay.com"&&/^\/video\/\d{4}\/\d{2}\/\d{2}\/[a-zA-Z0-9_.-]+\.mp4$/.test(u.pathname)&&!u.search)return u.href;
 return null;
}
function pageURL(provider,value){
 const u=urlOf(value);return u&&u.hostname===STOCK[provider]?.page&&/^\/(?:[a-z]{2}(?:-[a-z]{2})?\/)?videos?\//i.test(u.pathname)?u.href:null;
}
function imageURL(provider,value){
 const u=urlOf(value);if(!u)return null;
 return (provider==="pexels"&&["images.pexels.com","static-videos.pexels.com"].includes(u.hostname)||provider==="pixabay"&&u.hostname==="cdn.pixabay.com")?u.href:null;
}
function chooseFiles(files){
 return files.filter(x=>x.url&&x.width&&x.height&&Math.max(x.width,x.height)<=1920&&(!x.size||x.size<=MAX_CLIP))
 .sort((a,b)=>Math.abs(Math.max(a.width,a.height)-1280)-Math.abs(Math.max(b.width,b.height)-1280)||((a.size||0)-(b.size||0)))[0];
}
export function normalizeStock(provider,data){
 const rows=provider==="pexels"?data?.videos:data?.hits;
 if(!Array.isArray(rows))throw Error("Résultat de recherche invalide.");
 return rows.slice(0,12).flatMap(row=>{
  if(!row||!Number.isSafeInteger(row.id))return [];
  const page=pageURL(provider,provider==="pexels"?row.url:row.pageURL);
  const files=provider==="pexels"?(Array.isArray(row.video_files)?row.video_files:[]).filter(f=>f?.file_type==="video/mp4").map(f=>({url:stockVideoURL(provider,f.link),width:number(f.width),height:number(f.height),size:number(f.size)})):Object.values(row.videos||{}).filter(Boolean).map(f=>({url:stockVideoURL(provider,f.url),width:number(f.width),height:number(f.height),size:number(f.size),thumb:imageURL(provider,f.thumbnail)}));
  const file=chooseFiles(files);if(!page||!file)return [];
  return [{id:row.id,provider,author:text(provider==="pexels"?row.user?.name:row.user,120)||"Auteur non renseigné",title:text(provider==="pixabay"?row.tags:new URL(page).pathname.split("/").filter(Boolean).at(-1).replace(/-\d+$/,"").replace(/-/g," "),150)||"Vidéo "+row.id,page,license:STOCK[provider].license,thumbnail:provider==="pexels"?imageURL(provider,row.image):file.thumb||null,video:file.url,width:file.width,height:file.height,duration:number(row.duration),size:file.size}];
 });
}
async function credential(env,owner,provider,provided){
 if(provided!==undefined&&provided!==""){
  if(typeof provided!=="string"||! /^[A-Za-z0-9_-]{10,200}$/.test(provided))throw Object.assign(Error("Clé API invalide."),{status:400});
  return provided;
 }
 if(!env.DB||!env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY)return null;
 // Match only the current owner's enabled catalog credentials for the named service.
 const row=await env.DB.prepare("SELECT c.encrypted_api_key FROM ai_service_credentials c JOIN ai_external_services s ON s.id=c.service_id AND s.owner_user_id=c.owner_user_id WHERE c.owner_user_id=? AND lower(trim(s.name))=? AND c.status IN ('active','pending','error') ORDER BY c.updated_at DESC LIMIT 1").bind(owner,provider).first();
 if(!row?.encrypted_api_key)return null;
 return decryptServiceCredential(row.encrypted_api_key,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);
}
function quotaOf(r){
 const get=n=>{const v=r.headers.get(n);return v!==null&&/^\d+$/.test(v)?Number(v):null;};
 return {limit:get("X-RateLimit-Limit"),remaining:get("X-RateLimit-Remaining"),reset:get("X-RateLimit-Reset")};
}
async function searchKey(provider,key,q,orientation){
 const hash=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(JSON.stringify([provider,key,q.toLowerCase(),orientation])));
 return "https://ai-hub-proxy.pasquet-gregory.workers.dev/_studio_cache/"+Array.from(new Uint8Array(hash),x=>x.toString(16).padStart(2,"0")).join("");
}
async function streamMedia(r,max,allowedType,type,cors){
 if(!r.ok||!r.body){await r.body?.cancel().catch(()=>{});throw Object.assign(Error("Fichier indisponible chez le fournisseur."),{status:r.status===403||r.status===404?410:502});}
 const ct=(r.headers.get("content-type")||"").split(";")[0].toLowerCase(),size=Number(r.headers.get("content-length"));
 if(!allowedType.includes(ct)||size>max){await r.body.cancel().catch(()=>{});throw Object.assign(Error("Fichier incompatible ou trop volumineux."),{status:413});}
 let received=0;const limiter=new TransformStream({transform(chunk,controller){received+=chunk.byteLength;if(received>max)throw Error("Fichier trop volumineux.");controller.enqueue(chunk);}});
 return new Response(r.body.pipeThrough(limiter),{headers:{...cors,"Content-Type":type,"Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
}
const voiceURL=value=>{const u=urlOf(value);return u&&u.origin===VOICE_HOST&&!u.search&&/^\/gradio_api\/file=\/tmp\/gradio\/[a-f0-9]{64}\/[A-Za-z0-9_.-]+\.wav$/.test(u.pathname)?u.href:null;};
async function voiceResult(r){
 if(!r.ok||!r.body||!(r.headers.get("content-type")||"").includes("text/event-stream"))throw Error("Résultat voix indisponible. Reprends le suivi sans regénérer.");
 const reader=r.body.getReader(),decoder=new TextDecoder();let buffer="";
 function block(s){
  const ev=s.match(/^event:\s*(\w+)/m)?.[1];const data=s.split(/\r?\n/).filter(x=>x.startsWith("data:")).map(x=>x.slice(5).trim()).join("\n");
  if(ev==="error")throw Object.assign(Error("Le moteur de voix a refusé cette narration."),{status:422});
  if(ev==="complete"){let output;try{output=JSON.parse(data);}catch{}const url=voiceURL(output?.[0]?.url);if(!url)throw Error("Fichier WAV non reconnu.");return url;}
  return null;
 }
 try{
  while(true){const {value,done}=await reader.read();buffer+=done?decoder.decode():decoder.decode(value,{stream:true});if(buffer.length>200000)throw Error("Réponse voix trop grande.");
   let sep;while((sep=/\r?\n\r?\n/.exec(buffer))){const b=buffer.slice(0,sep.index);buffer=buffer.slice(sep.index+sep[0].length);const u=block(b);if(u)return u;}
   if(done){const u=block(buffer);if(u)return u;break;}
  }
  throw Error("Suivi interrompu. Réessaie la récupération, pas la génération.");
 }finally{await reader.cancel().catch(()=>{});}
}
export async function handleStudioMedia(request,env,auth,cors,fetcher=fetch,cache=globalThis.caches?.default){
 const reply=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
 if(auth.aiHubSession!==true||!auth.user?.localId)return reply({error:"Session AI Hub requise."},403);
 if(request.method!=="POST")return reply({error:"Méthode non autorisée."},405);
 const path=new URL(request.url).pathname;
 let b;try{const raw=await request.text();if(raw.length>12000)return reply({error:"Requête trop grande."},413);b=JSON.parse(raw);if(!b||typeof b!=="object")throw Error();}catch{return reply({error:"Requête invalide."},400);}
 const safe=(u,options={})=>fetcher(u,{...options,redirect:"manual",cache:"no-store"});
 try{
  if(path==="/api/v1/studio/stock/search"){
   if(!Object.hasOwn(STOCK,b.provider))return reply({error:"Banque inconnue."},400);
   const p=b.provider, q=text(b.query,100),orientation=b.orientation==="portrait"?"portrait":"all";
   if(!q)return reply({error:"Indique des mots-clés."},400);
   const key=await credential(env,auth.user.localId,p,b.key);
   if(!key)return reply({error:"Aucune clé "+STOCK[p].name+" enregistrée. Ajoute une clé gratuite ou saisis-la pour cette session.",code:"KEY_REQUIRED"},409);
   const cacheKey=await searchKey(p,key,q,p==="pixabay"?"all":orientation);
   let cached;try{cached=await cache?.match(cacheKey);}catch{}
   if(cached){const d=await cached.json();return reply({...d,items:p==="pixabay"&&orientation==="portrait"?d.items.filter(x=>x.height>x.width):d.items,cached:true});}
   // Pixabay requires a 24h cache. Do not query automatically if caching is unavailable.
   if(p==="pixabay"&&!cache)return reply({error:"Cache de recherche indisponible. Aucun appel Pixabay lancé."},503);
   const search=p==="pexels"?new URL("https://api.pexels.com/v1/videos/search"):new URL("https://pixabay.com/api/videos/");
   if(p==="pexels"){search.search=new URLSearchParams({query:q,per_page:"12",locale:"fr-FR",...(orientation==="portrait"?{orientation:"portrait"}:{})});}
   else search.search=new URLSearchParams({key,q,lang:"fr",per_page:"12",safesearch:"true"});
   const r=await safe(search.href,{headers:p==="pexels"?{Authorization:key}:{},signal:AbortSignal.timeout?.(12000)});
   if(!r.ok){await r.body?.cancel().catch(()=>{});return reply({error:r.status===429?"Quota de recherche atteint. Réessaie après renouvellement.":r.status===400||r.status===401||r.status===403?"Clé refusée par la banque vidéo.":"Banque vidéo indisponible.",provider_status:r.status},r.status===429?429:r.status===400||r.status===401||r.status===403?403:502);}
   const normalized=normalizeStock(p,await r.json());
   const result={provider:p,items:normalized,quota:quotaOf(r),cached:false};
   if(cache)try{await cache.put(cacheKey,new Response(JSON.stringify(result),{headers:{"Content-Type":"application/json","Cache-Control":"public,max-age=86400"}}));}catch{/* client also retains successful search results for 24 hours */}
   return reply({...result,items:p==="pixabay"&&orientation==="portrait"?result.items.filter(x=>x.height>x.width):result.items});
  }
  if(path==="/api/v1/studio/stock/download"){
   const u=stockVideoURL(b.provider,b.url);if(!u)return reply({error:"Lien vidéo non autorisé."},400);
   const r=await safe(u,{signal:AbortSignal.timeout?.(25000)});
   return streamMedia(r,MAX_CLIP,["video/mp4","application/octet-stream"],"video/mp4",cors);
  }
  if(path==="/api/v1/studio/voice/start"){
   // Fixed public CPU demo, only the standard voice endpoint (no cloning/reference files).
   const narration=typeof b.text==="string"?b.text.trim():"";
   if(!narration||narration.length>600||/[<>]/.test(narration))return reply({error:"Narration de 1 à 600 caractères, en texte simple."},400);
   const profile=b.profile===undefined?"neutral":b.profile;
   if(typeof profile!=="string"||!Object.hasOwn(VOICE_PROFILES,profile))return reply({error:"Profil vocal inconnu."},400);
   const r=await safe(VOICE_HOST+"/gradio_api/call/synthesize_speech",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({data:[narration,"Multilingual (French)",0,VOICE_PROFILES[profile],0.4,0.5]}),signal:AbortSignal.timeout?.(15000)});
   if(!r.ok)return reply({error:"Moteur de voix gratuit indisponible. Aucun nouvel essai automatique.",provider_status:r.status},r.status===429?429:502);
   const d=await r.json();if(!eventId.test(d.event_id||""))return reply({error:"Identifiant voix absent. Ne relance pas immédiatement."},502);
   return reply({event_id:d.event_id},202);
  }
  if(path==="/api/v1/studio/voice/result"){
   if(!eventId.test(b.event_id||""))return reply({error:"Identifiant voix invalide."},400);
   const r=await safe(VOICE_HOST+"/gradio_api/call/synthesize_speech/"+b.event_id,{signal:AbortSignal.timeout?.(90000)});
   return reply({url:await voiceResult(r)});
  }
  if(path==="/api/v1/studio/voice/download"){
   const u=voiceURL(b.url);if(!u)return reply({error:"Lien WAV non autorisé."},400);
   return streamMedia(await safe(u,{signal:AbortSignal.timeout?.(15000)}),MAX_VOICE,["audio/wav","audio/x-wav","audio/wave","application/octet-stream"],"audio/wav",cors);
  }
  return reply({error:"Route Studio inconnue."},404);
 }catch(e){return reply({error:e.status?e.message:"Connexion ou résultat indisponible. Aucun nouvel essai automatique."},e.status||502);}
}
