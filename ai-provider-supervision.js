import { WORKERS_AI_MODEL,WORKERS_AI_POOL,WORKERS_AI_LABEL,workersAIEnabled } from "./free-provider-discovery.js";
import { PROVIDER_CATALOG } from "./provider-catalog.js";
import { credentialScope } from "./ai-provider-health.js";

// Only fixed, currently configured Worker pools and caller-owned active
// credentials can be listed. Never list or return fingerprints, keys or other owners.
const publicCodes=new Set(["EMPTY_RESPONSE","EMPTY_STREAM","INVALID_STREAM","INCOMPLETE_STREAM","INVALID_RESPONSE","INVALID_PLAN_JSON","INVALID_PLAN_SCHEMA","OUTPUT_TRUNCATED","PAID_MODEL_BLOCKED","TIMEOUT","PROVIDER_ERROR"]);
const safeCode=code=>typeof code==="string" && (/^HTTP_[45]\d\d$/.test(code)||publicCodes.has(code)) ? code : null;
const number=value=>Number.isSafeInteger(value)&&value>=0?value:0;
const dayUTC=now=>new Date(now).toISOString().slice(0,10);
async function bounded(operation, fallback) {
  let timer;
  try {return await Promise.race([operation(),new Promise(resolve=>{timer=setTimeout(()=>resolve(fallback),1500);})]);}
  catch{return fallback;} finally{clearTimeout(timer);}
}
function healthState(row,until,now) {
  if(until>now) return "cooldown";
  if(!row) return "unknown";
  if(row.last_http_status===200) return "observed_success";
  return "unconfirmed_after_error";
}

export async function readProviderSupervision({db,env,auth,userId,getOwnCredential,now=Date.now()}) {
  const day=dayUTC(now);
  if(!db) return {available:false,dayUtc:day,generatedAtMs:now,connections:[],quotaRemaining:null};
  const pools=new Map();
  const catalog={...PROVIDER_CATALOG,cloudflare:{name:WORKERS_AI_LABEL,models:[WORKERS_AI_MODEL]}};
  async function add(provider,key,label){
    if(typeof key!=="string"||!key) return;
    const scope=await credentialScope(key);
    const id=provider+":"+scope;
    if(pools.has(id)){pools.get(id).labels.push(label);return;}
    pools.set(id,{provider,scope,labels:[label]});
  }
  await add("groq",env.GROQ_API_KEY,"Clé Worker Groq");
  await add("openrouter",env["Ai-Hub"],"Clé Worker chat");
  await add("openrouter",env.OPENROUTER_API_KEY,"Clé Worker ANGUS");
  if(workersAIEnabled(env,auth)) await add("cloudflare",WORKERS_AI_POOL,"Binding Workers AI · compte partagé");
  // No application-grant credential resolver: it may select another user's key.
  let credentialLookupAvailable=true;
  await Promise.all(Object.keys(PROVIDER_CATALOG).map(async provider=>{
    const checked=await bounded(async()=>({key:await getOwnCredential(env,userId,provider)}),null);
    if(!checked){credentialLookupAvailable=false;return;}
    await add(provider,checked.key,"Votre connexion active");
  }));
  const connections=await Promise.all([...pools.values()].map(async ({provider,scope,labels})=>{
    const [health,usage]=await Promise.all([
      bounded(async()=> (await db.prepare("SELECT model_id,consecutive_failures,cooldown_until_ms,last_http_status,last_error_code,last_latency_ms,updated_at_ms FROM ai_provider_health WHERE provider_id=? AND quota_scope=?").bind(provider,scope).all()).results||[],null),
      bounded(async()=> (await db.prepare("SELECT model_id,attempts,successes,rate_limits,stream_starts,usage_samples,reported_tokens FROM ai_provider_usage_daily WHERE provider_id=? AND quota_scope=? AND day_utc=?").bind(provider,scope,day).all()).results||[],null),
    ]);
    const global=health?.find(r=>r.model_id==="");
    const models=catalog[provider].models.map(model=>{
      const row=health?.find(r=>r.model_id===model);
      const daily=usage?.find(r=>r.model_id===model);
      const until=Math.max(number(row?.cooldown_until_ms),number(global?.cooldown_until_ms));
      const last=global && (number(global.cooldown_until_ms)>now || number(global.updated_at_ms)>number(row?.updated_at_ms)) ? global : row;
      return {model,state:health===null?"unavailable":healthState(last,until,now),
        retryAtMs:until>now?until:null,
        lastStatus:last?.last_http_status??null,lastError:safeCode(last?.last_error_code),
        lastLatencyMs:last?.last_latency_ms??null,lastObservedAtMs:last?.updated_at_ms??null,
        consecutiveFailures:number(last?.consecutive_failures),
        usage:usage===null?null:{attempts:number(daily?.attempts),successes:number(daily?.successes),rateLimits:number(daily?.rate_limits),streamStarts:number(daily?.stream_starts),usageSamples:number(daily?.usage_samples),reportedTokens:number(daily?.reported_tokens)}};
    });
    return {provider,name:catalog[provider].name,labels,healthAvailable:health!==null,usageAvailable:usage!==null,models};
  }));
  return {available:true,credentialLookupAvailable,dayUtc:day,generatedAtMs:now,quotaRemaining:null,connections};
}
