/* Studio-only zero-cost routing. Business Hub and regular ANGUS stay unchanged. */
import { BUSINESS_HUB_FREE_MODEL } from "./business-hub-free-policy.js";
import { workersAIConfigured, workersAITextCompatible, WORKERS_AI_MODEL, WORKERS_AI_POOL } from "./free-provider-discovery.js";
const names={openrouter:"OpenRouter",cloudflare:"Cloudflare"};
export function validStudioInput(input){
 return input?.mode==="conversation"&&typeof input.message==="string"&&input.message.trim()&&input.message.length<=6000&&
  ["images","tools","skills","history"].every(k=>Array.isArray(input[k])&&input[k].length===0)&&input.webSearchContext==="";
}
export async function studioFreeText({env,messages,getKey,route,completeOpenRouter,completeCloudflare}){
 // OpenRouter uses ANGUS’s existing authorized key with request-level zero pricing and disabled plugins.
 // The Business Hub account confirmation is unrelated to Studio; Cloudflare still requires Workers Free confirmation.
 const confirmed={openrouter:true,cloudflare:workersAIConfigured(env)&&workersAITextCompatible(messages)};
 const credentials={openrouter:null,cloudflare:null};
 const details={openrouter:"GRATUITE_NON_CONFIRMEE",cloudflare:"GRATUITE_NON_CONFIRMEE"};
 for(const id of ["openrouter","cloudflare"]){
  if(!confirmed[id])continue;
  const key=await getKey(id);
  if(id==="cloudflare"?key===WORKERS_AI_POOL:typeof key==="string"&&!!key){
   credentials[id]=key;details[id]="NON_TENTE";
  }else details[id]="ACCES_ANGUS_NON_AUTORISE";
 }
 const candidates=[
  ...(credentials.openrouter?[{provider:"openrouter",model:BUSINESS_HUB_FREE_MODEL}]:[]),
  ...(credentials.cloudflare?[{provider:"cloudflare",model:WORKERS_AI_MODEL}]:[])
 ];
 const formatError=()=> "Studio 0 € : "+Object.keys(names).map(id=>names[id]+" "+details[id]).join(" ; ")+". Aucun secours facturable.";
 if(!candidates.length)return {ok:false,status:503,error:formatError(),code:"STUDIO_FREE_NOT_CONFIGURED"};
 const [primary,...secondary]=candidates;
 const routed=await route({
  policy:{profile:"angus",primary,hasImages:false,budgetMs:55000,maxAttempts:candidates.length,primaryTimeoutMs:27000,fallbackTimeoutMs:24000,plannedFallbacks:secondary,fallbacks:()=>secondary,reserveMs:(_current,pending)=>pending.length?20000:0},
  credentials,db:env.DB,
  execute:candidate=>{
   if(candidate.provider==="cloudflare"&&candidate.model===WORKERS_AI_MODEL&&confirmed.cloudflare&&candidate.key===WORKERS_AI_POOL)
    return completeCloudflare(candidate);
   if(candidate.provider==="openrouter"&&candidate.model===BUSINESS_HUB_FREE_MODEL&&confirmed.openrouter&&candidate.key===credentials.openrouter)
    return completeOpenRouter(candidate);
   throw Error("Fournisseur Studio non autorisé.");
  }
 });
 for(const attempt of routed.attempts||[]){
  if(!Object.hasOwn(details,attempt.provider))continue;
  const code=typeof attempt.code==="string"&&/^[A-Za-z0-9_]{1,60}$/.test(attempt.code)?attempt.code.toUpperCase():"ECHEC";
  details[attempt.provider]=attempt.success?"OK":code;
 }
 if(!routed.ok)return {ok:false,status:routed.primaryError?.status===429?429:503,error:formatError(),code:"STUDIO_FREE_UNAVAILABLE"};
 const chosen=routed.selected;
 if(!candidates.some(c=>c.provider===chosen?.provider&&c.model===chosen?.model)||typeof routed.value?.content!=="string"||!routed.value.content.trim())return {ok:false,status:502,error:formatError(),code:"STUDIO_FREE_INVALID_RESPONSE"};
 return {ok:true,content:routed.value.content,provider:chosen.provider,model:chosen.model,billingPolicy:"free-only",fallbackUsed:routed.fallbackUsed===true};
}
