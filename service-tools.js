import {decryptServiceCredential} from "./service-credentials.js";
// Fixed, narrowly scoped adapters. No arbitrary outbound fetch, storage or LLM generation.
const MAX_FILE = 2 * 1024 * 1024;
const MAX_BODY = Math.ceil(MAX_FILE / 3) * 4 + 8192;
const MAX_TEXT = 100000;
const DOCUMENT_ID = "cloudflare-document";
const PUBLIC_URL = /^[a-z0-9](?:[a-z0-9.-]*[a-z0-9])?\.[a-z][a-z0-9-]{1,62}$/i;
export function toolReply(data,status=200,cors={}) {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
}
class ToolError extends Error {
  constructor(status,code,message){super(message);this.status=status;this.code=code;}
}
function fail(status,code,message){throw new ToolError(status,code,message);}
export function toolError(error,cors){
  return error instanceof ToolError?toolReply({error:error.message,code:error.code},error.status,cors)
    :toolReply({error:"Outil momentanément indisponible.",code:"TOOL_UNAVAILABLE"},502,cors);
}
// Bound the actual streamed bytes even if Content-Length is absent.
export async function readToolBody(request,max=MAX_BODY){
  if(Number(request.headers.get("Content-Length"))>max)fail(413,"INPUT_TOO_LARGE","Fichier ou requête trop volumineux.");
  if(!request.body)fail(400,"INVALID_INPUT","Requête vide.");
  const reader=request.body.getReader(),decoder=new TextDecoder();let size=0,text="";
  try{
    while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();fail(413,"INPUT_TOO_LARGE","Fichier ou requête trop volumineux.");}text+=decoder.decode(value,{stream:true});}
    text+=decoder.decode();
    const data=JSON.parse(text);if(!data||typeof data!=="object"||Array.isArray(data))throw new Error();
    return data;
  }catch(error){if(error instanceof ToolError)throw error;fail(400,"INVALID_INPUT","JSON invalide.");}
  finally{reader.releaseLock();}
}
function publicUrl(input){
  if(typeof input!=="string"||input.length>2048)return null;
  try{
    const u=new URL(input);
    if(u.protocol!=="https:"||u.username||u.password||u.port||!PUBLIC_URL.test(u.hostname)||/(?:^|\.)(?:localhost|local|internal|test|invalid|onion|example)$/.test(u.hostname))return null;
    u.hash="";return u.href;
  }catch{return null;}
}
function clip(text,max=MAX_TEXT){return {content:text.slice(0,max),truncated:text.length>max};}
export async function extractPublicPages(body,apiKey=null) {
  if(!Array.isArray(body.urls)||body.urls.length<1||body.urls.length>5)fail(400,"INVALID_URL","Fournis entre 1 et 5 URL HTTPS publiques.");
  const urls=[...new Set(body.urls.map(publicUrl))];
  if(urls.includes(null))fail(400,"INVALID_URL","Seules les URL HTTPS publiques sans identifiants sont acceptées.");
  // The chosen mode is explicit; never automatically retry with another account.
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),22000);
  try{
    let upstream;
    try{
      upstream=await fetch("https://api.tavily.com/extract",{method:"POST",redirect:"manual",headers:{"Content-Type":"application/json",Accept:"application/json",...(apiKey?{Authorization:"Bearer "+apiKey}:{"X-Tavily-Access-Mode":"keyless"})},body:JSON.stringify({urls,extract_depth:"basic",format:"markdown",include_images:false}),signal:controller.signal});
    }catch(error){
      if(controller.signal.aborted)fail(504,"TIMEOUT","Délai Tavily Extract dépassé.");
      fail(502,"TAVILY_NETWORK","Impossible de joindre Tavily Extract depuis AI HUB (réseau).");
    }
    if(upstream.status>=300&&upstream.status<400)fail(502,"TAVILY_REDIRECT","Tavily a retourné une redirection HTTP "+upstream.status+" non suivie.");
    if([401,403].includes(upstream.status))fail(502,"TAVILY_AUTH",apiKey?"Tavily a refusé la clé enregistrée.":"Tavily a refusé l’accès sans clé (HTTP "+upstream.status+").");
    if([402,429,432,433].includes(upstream.status))fail(429,"FREE_LIMIT","Limite gratuite Tavily Extract atteinte. Aucun autre compte ne sera appelé.");
    if(!upstream.ok)fail(502,"EXTRACT_UNAVAILABLE","Tavily Extract indisponible (HTTP "+upstream.status+").");
    let data;try{data=await upstream.json();}catch{fail(502,"INVALID_RESULT","Tavily a répondu, mais le contenu n’est pas du JSON valide.");}
    if(!Array.isArray(data?.results))fail(502,"INVALID_RESULT","Réponse Tavily invalide.");
    const results=data.results.filter(item=>urls.includes(publicUrl(item?.url))&&typeof item.raw_content==="string"&&item.raw_content.trim()).slice(0,5).map(item=>({url:publicUrl(item.url),title:String(item.title||"").slice(0,300),...clip(item.raw_content,20000)}));
    const failed=urls.filter(url=>!results.some(item=>item.url===url));
    return {success:results.length>0,service:"tavily",action:"extract",mode:apiKey?"registered-free":"keyless",results,failed_urls:failed};
  }catch(error){if(error instanceof ToolError)throw error;if(controller.signal.aborted)fail(504,"TIMEOUT","Délai Tavily Extract dépassé.");throw error;}
  finally{clearTimeout(timer);}
}
export function documentAvailable(env){return env?.AI_HUB_WORKERS_AI_FREE_CONFIRMED==="true"&&typeof env?.AI?.toMarkdown==="function";}
export async function convertDocument(env,body){
  if(!documentAvailable(env))fail(403,"FREE_PLAN_REQUIRED","Conversion Cloudflare indisponible : forfait gratuit confirmé et liaison AI requis.");
  const name=typeof body.name==="string"?body.name:"",match=name.match(/\.([a-z0-9]+)$/i),ext=match?.[1].toLowerCase();
  if(!name||name.length>150||/[\\/\x00-\x1f]/.test(name)||!["pdf","docx","txt","md"].includes(ext))fail(400,"INVALID_FILE","Formats acceptés : PDF, DOCX, TXT, MD.");
  const encoded=body.base64;
  if(typeof encoded!=="string"||!encoded.length||encoded.length>Math.ceil(MAX_FILE/3)*4||!/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)||encoded.length%4!==0)fail(400,"INVALID_FILE","Fichier invalide ou supérieur à 2 Mo.");
  let bytes;try{bytes=Uint8Array.from(atob(encoded),c=>c.charCodeAt(0));}catch{fail(400,"INVALID_FILE","Encodage du fichier invalide.");}
  if(!bytes.length||bytes.length>MAX_FILE)fail(413,"INPUT_TOO_LARGE","Le fichier dépasse 2 Mo.");
  let content;
  if(ext==="txt"||ext==="md"){
    try{content=new TextDecoder("utf-8",{fatal:true}).decode(bytes);}catch{fail(400,"INVALID_FILE","Le texte doit être encodé en UTF-8.");}
  }else{
    if(ext==="pdf"&&new TextDecoder().decode(bytes.slice(0,5))!=="%PDF-")fail(400,"INVALID_FILE","Signature PDF invalide.");
    if(ext==="docx"&&!(bytes[0]===80&&bytes[1]===75&&bytes[2]===3&&bytes[3]===4))fail(400,"INVALID_FILE","Signature DOCX invalide.");
    let timer,result;
    try{
      result=await Promise.race([env.AI.toMarkdown({name:"document."+ext,blob:new Blob([bytes])}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(new ToolError(504,"TIMEOUT","Conversion trop longue.")),25000);})]);
    }finally{clearTimeout(timer);}
    if(Array.isArray(result))result=result[0];
    if(result?.format!=="markdown"||typeof result.data!=="string")fail(502,"CONVERSION_FAILED","Cloudflare n’a pas retourné de texte exploitable.");
    content=result.data;
  }
  if(!content.trim())fail(422,"EMPTY_DOCUMENT","Aucun texte extrait. Les PDF scannés ne sont pas pris en charge.");
  return {success:true,service:DOCUMENT_ID,name,format:"markdown",...clip(content)};
}
export async function handleOwnerTools(request,env,auth,cors){
  const path=new URL(request.url).pathname;
  if(!path.startsWith("/api/v1/services/tools/"))return null;
  if(auth?.aiHubSession!==true||!auth?.user?.localId)return toolReply({error:"Session AI HUB requise."},403,cors);
  if(request.method!=="POST")return toolReply({error:"Méthode non autorisée."},405,cors);
  const owner=auth.user.localId;
  try{
    if(path==="/api/v1/services/tools/extract"){
      const body=await readToolBody(request,16384);
      if(body.mode===undefined||body.mode==="keyless")return toolReply(await extractPublicPages(body),200,cors);
      if(body.mode!=="registered-free"||body.free_confirmed!==true)fail(403,"FREE_PLAN_REQUIRED","Confirme que ta connexion Tavily est gratuite et sans facturation au-delà du quota.");
      const row=await env.DB?.prepare("SELECT encrypted_api_key,encryption_version FROM ai_service_credentials WHERE owner_user_id=? AND service_id='tavily' AND status='active' AND last_test_status='success' LIMIT 1").bind(owner).first();
      if(!row||row.encryption_version!==1)fail(403,"TAVILY_KEY_NOT_VERIFIED","Aucune clé Tavily active et testée dans AI HUB. La recherche d’ANGUS peut avoir sa propre clé.");
      let key;try{key=await decryptServiceCredential(row.encrypted_api_key,env.AI_HUB_CREDENTIAL_ENCRYPTION_KEY);}catch{fail(503,"TAVILY_KEY_UNAVAILABLE","Impossible de lire la clé Tavily chiffrée.");
      }
      return toolReply(await extractPublicPages(body,key),200,cors);
    }
    if(path==="/api/v1/services/tools/document")return toolReply(await convertDocument(env,await readToolBody(request)),200,cors);
    if(path==="/api/v1/services/tools/register-document"){
      if(!documentAvailable(env))fail(403,"FREE_PLAN_REQUIRED","Conversion Cloudflare indisponible sur ce compte.");
      if(!env.DB)fail(503,"TOOL_UNAVAILABLE","Registre indisponible.");
      const id=owner+":builtin:"+DOCUMENT_ID;
      await env.DB.prepare("INSERT OR IGNORE INTO ai_external_services (id,owner_user_id,source,external_id,name,category,description,documentation_url,auth_type,review_status,raw_json) VALUES (?,?,'builtin',?,'Lecture de documents Cloudflare','Documents','Conversion PDF/DOCX et texte, sans conservation.','https://developers.cloudflare.com/workers-ai/features/markdown-conversion/','none','verified',?)").bind(id,owner,DOCUMENT_ID,JSON.stringify({cost_tier:"free-tier"})).run();
      return toolReply({success:true,id},200,cors);
    }
    return toolReply({error:"Outil introuvable."},404,cors);
  }catch(error){return toolError(error,cors);}
}
