import test from "node:test";
import assert from "node:assert/strict";
import {studioFreeText,validStudioInput} from "../studio-free-text.js";
import {WORKERS_AI_POOL,WORKERS_AI_MODEL} from "../free-provider-discovery.js";
const messages=[{role:"user",content:"Une histoire"}];
const env={AI_HUB_WORKERS_AI_FREE_CONFIRMED:"true",AI:{run(){}},BUSINESS_HUB_OPENROUTER_FREE_CONFIRMED:"true"};
const complete=async()=>({content:"texte"});
test("no call when pricing confirmations or grants are missing",async()=>{
 const result=await studioFreeText({env:{},messages,getKey:async id=>{assert.equal(id,"openrouter");return null},route:async()=>{throw Error("no inference")}});
 assert.equal(result.ok,false);assert.match(result.error,/GRATUITE_NON_CONFIRMEE/);
 const absent=await studioFreeText({env,messages,getKey:async()=>null,route:async()=>{throw Error("no inference")}});
 assert.match(absent.error,/ACCES_ANGUS_NON_AUTORISE/);
});
test("OpenRouter uses existing ANGUS grant even without the Business Hub flag; Cloudflare is the only fallback",async()=>{
 const result=await studioFreeText({env:{...env,BUSINESS_HUB_OPENROUTER_FREE_CONFIRMED:"false"},messages,getKey:async id=>id==="cloudflare"?WORKERS_AI_POOL:"test-key",completeOpenRouter:complete,completeCloudflare:complete,route:async({policy,credentials,execute})=>{
  assert.equal(policy.primary.provider,"openrouter");assert.deepEqual(policy.fallbacks(),[{provider:"cloudflare",model:WORKERS_AI_MODEL}]);assert.equal(policy.maxAttempts,2);assert.equal(credentials.cloudflare,WORKERS_AI_POOL);
  const c=policy.fallbacks()[0];const value=await execute({...c,key:WORKERS_AI_POOL,timeoutMs:1000});return {ok:true,value,selected:c,fallbackUsed:true,attempts:[]};
 }});
 assert.equal(result.billingPolicy,"free-only");assert.equal(result.provider,"cloudflare");assert.equal(result.fallbackUsed,true);
});
test("Cloudflare alone is usable if the OpenRouter grant is missing; exact model and binding",async()=>{
 const result=await studioFreeText({env:{...env,BUSINESS_HUB_OPENROUTER_FREE_CONFIRMED:"false"},messages,getKey:async id=>id==="cloudflare"?WORKERS_AI_POOL:null,completeCloudflare:complete,route:async({policy,execute})=>{
  assert.equal(policy.primary.model,WORKERS_AI_MODEL);assert.deepEqual(policy.fallbacks(),[]);return {ok:true,selected:policy.primary,value:await execute({...policy.primary,key:WORKERS_AI_POOL}),attempts:[]};
 }});
 assert.equal(result.provider,"cloudflare");assert.equal(result.model,WORKERS_AI_MODEL);
});
test("only text-only creative requests and sanitized diagnostics",async()=>{
 const input={message:"Idée",mode:"conversation",images:[],tools:[],skills:[],history:[],webSearchContext:""};
 assert.ok(validStudioInput(input));assert.equal(validStudioInput({...input,tools:["execute"]}),false);
 const r=await studioFreeText({env,messages,getKey:async id=>id==="cloudflare"?WORKERS_AI_POOL:"key",route:async()=>({ok:false,primaryError:{status:429},attempts:[{provider:"cloudflare",code:"HTTP_429"},{provider:"openrouter",code:"secret:123"}]})});
 assert.equal(r.status,429);assert.match(r.error,/Cloudflare HTTP_429/);assert.doesNotMatch(r.error,/secret:123/);
});
