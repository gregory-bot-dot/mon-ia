import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";
import { WORKERS_AI_MODEL,WORKERS_AI_POOL,discoverySnapshot,workersAIEnabled } from "../free-provider-discovery.js";
import { completeWorkersAI } from "../workers-ai-provider.js";
import { modelAllowed,chatPolicy,angusPolicy,routeAI } from "../ai-router.js";
import { completeProvider } from "../ai-provider-adapters.js";

const auth={aiHubSession:true};
const messages=[{role:"user",content:"Bonjour"}];
const key=WORKERS_AI_POOL;
const config=AI=>({AI,AI_HUB_WORKERS_AI_FREE_CONFIRMED:"true"});
const mockAuth=t=>t.mock.method(globalThis,"fetch",async url=>{
  assert.match(String(url),/identitytoolkit.googleapis.com/);
  return Response.json({users:[{localId:"u"}]});
});
const request=(path="/",body={provider:"cloudflare",model:WORKERS_AI_MODEL,messages,stream:false})=>new Request("https://example.test"+path,{method:path==="/"?"POST":"GET",headers:{Authorization:"Bearer firebase","Content-Type":"application/json"},...(path==="/"?{body:JSON.stringify(body)}:{})});
test("catalogue review is read-only, strict free flag defaults off and does not change legacy routing",()=>{
  const AI={run(){assert.fail("no invocation");}};
  assert.equal(workersAIEnabled({AI},auth),false);
  assert.equal(workersAIEnabled({AI,AI_HUB_WORKERS_AI_FREE_CONFIRMED:true},auth),false);
  assert.equal(workersAIEnabled(config(AI),{aiHubSession:false}),false);
  const review=discoverySnapshot({AI},auth);
  assert.equal(review.workersAIEnabled,false);
  assert.equal(review.providers.find(p=>p.id==="cerebras").decision,"excluded");
  assert.equal(review.providers.find(p=>p.id==="cohere").decision,"evaluation_only");
  assert.throws(()=>review.providers.push({id:"untrusted"}),TypeError);
  const p=chatPolicy({provider:"groq",model:"openai/gpt-oss-120b",maxTokens:2048});
  assert.ok(p.fallbacks({status:429}).every(c=>c.provider!=="cloudflare"));
  const ap=angusPolicy({primary:{provider:"groq",model:"openai/gpt-oss-120b"},hasOpenRouter:true});
  assert.ok(ap.fallbacks({status:429}).every(c=>c.provider!=="cloudflare"));
  assert.equal(modelAllowed("angus","cloudflare",WORKERS_AI_MODEL),true);
});
test("discovery route only reads snapshot, no inference or database needed",async t=>{
  mockAuth(t);
  const res=await worker.fetch(request("/api/v1/providers/discovery"),{FIREBASE_API_KEY:"test",AI:{run(){assert.fail("no inference");}}});
  assert.equal(res.status,200);
  assert.equal(res.headers.get("Cache-Control"),"no-store");
  assert.equal((await res.json()).workersAIEnabled,false);
});
test("disabled Cloudflare is rejected even with binding present",async t=>{
  mockAuth(t);
  const res=await worker.fetch(request(),{FIREBASE_API_KEY:"test",AI:{run(){assert.fail("no inference");}}});
  assert.equal(res.status,403);
  assert.equal((await res.json()).code,"WORKERS_AI_NOT_ENABLED");
});
test("enabled explicit chat uses only fixed model, text cap, nonstream output token limit and no external API key",async t=>{
  mockAuth(t);
  let calls=0;
  const AI={async run(model,input){
    calls++;assert.equal(model,WORKERS_AI_MODEL);
    assert.equal(input.max_tokens,1024);assert.equal(input.stream,false);
    assert.ok(input.messages.some(m=>m.content==="Bonjour"));
    return {response:"Bonjour !",usage:{total_tokens:23,completion_tokens:3}};
  }};
  const res=await worker.fetch(request(),{FIREBASE_API_KEY:"test",...config(AI)});
  assert.equal(res.status,200);
  assert.equal(res.headers.get("X-AI-HUB-Provider"),"cloudflare");
  assert.equal((await res.json()).choices[0].message.content,"Bonjour !");
  assert.equal(calls,1);
});
test("native completion returned as existing SSE without pretending incremental streaming",async()=>{
  const result=await completeWorkersAI({env:config({run:async()=>({response:"ok",usage:{total_tokens:9}})}),auth,profile:"chat",model:WORKERS_AI_MODEL,key,messages,stream:true,timeoutMs:1000,maxTokens:20});
  assert.equal(result.reportedTokens,9);
  assert.equal(result.content,"ok");
  assert.match(await result.response.text(),/data: \[DONE\]/);
});
test("no paid or arbitrary model, no ANGUS access, no image or oversized request",async()=>{
  const common={env:config({run(){assert.fail("must not invoke binding");}}),auth,profile:"chat",model:WORKERS_AI_MODEL,key,messages,timeoutMs:1000};
  await assert.rejects(completeWorkersAI({...common,profile:"angus"}),e=>e.status===403);
  await assert.rejects(completeWorkersAI({...common,model:"@cf/zai-org/glm-5.3"}),e=>e.status===403);
  await assert.rejects(completeWorkersAI({...common,messages:[{role:"user",content:[{type:"image_url",image_url:{url:"x"}}]}]}),e=>e.providerCode==="MODEL_INCOMPATIBLE");
  await assert.rejects(completeWorkersAI({...common,messages:[{role:"user",content:"a".repeat(25000)}]}),e=>e.providerCode==="INPUT_TOO_LARGE");
  await assert.rejects(completeProvider({profile:"chat",provider:"cloudflare",model:WORKERS_AI_MODEL,key,messages}),e=>e.status===402);
});
test("exhausted Workers Free pool produces a provider-wide cooldown to UTC reset and no automatic fallback",async()=>{
  let calls=0;
  const policy=chatPolicy({provider:"cloudflare",model:WORKERS_AI_MODEL,maxTokens:1024});
  const result=await routeAI({policy,credentials:{cloudflare:key,groq:"test",openrouter:"test"},execute:c=>{
    calls++;
    return completeWorkersAI({...c,env:config({run:async()=>{throw {code:3036,message:"private data"};}}),auth,profile:"chat",messages,maxTokens:1024});
  }});
  assert.equal(result.ok,false);assert.equal(calls,1);
  assert.equal(result.primaryError.status,429);
  assert.equal(result.primaryError.providerWide,true);
  assert.ok(Number(result.primaryError.retryAfter)>0&&Number(result.primaryError.retryAfter)<=86400);
  assert.ok(!JSON.stringify(result.attempts).includes("private data"));
});
test("binding timeout is bounded, no automatic retry and truncated data not accepted",async()=>{
  const common={auth,profile:"chat",model:WORKERS_AI_MODEL,key,messages,timeoutMs:15,maxTokens:4};
  await assert.rejects(completeWorkersAI({...common,env:config({run:()=>new Promise(()=>{})})}),e=>e.name==="TimeoutError");
  await assert.rejects(completeWorkersAI({...common,env:config({run:async()=>({response:"partial",usage:{completion_tokens:4,total_tokens:10}})})}),e=>e.providerCode==="OUTPUT_TRUNCATED"&&e.reportedTokens===10);
});

test("paid-plan rejection or wrapped free-quota error is classified without leaking provider text",async()=>{
  const common={auth,profile:"chat",model:WORKERS_AI_MODEL,key,messages,timeoutMs:1000,maxTokens:20};
  await assert.rejects(completeWorkersAI({...common,env:config({run:async()=>{throw {code:5035,message:"upgrade private"};}})}),e=>e.status===403&&!e.message.includes("private"));
  await assert.rejects(completeWorkersAI({...common,env:config({run:async()=>{throw new Error("Error code: 3036 quota private");}})}),e=>e.status===429&&e.providerWide);
});

test("Cloudflare fourth independent provider, bounded chain, no replay after native timeout",async()=>{
  const primary={provider:"groq",model:"openai/gpt-oss-120b"};
  const policy=angusPolicy({primary,hasOpenRouter:true,hasGemini:true,hasWorkersAI:true,complex:true});
  const credentials={groq:"g",openrouter:"o",gemini:"gem",cloudflare:key};
  const calls=[];
  const result=await routeAI({policy,credentials,execute:async c=>{
    calls.push(c.provider);
    if(c.provider==="cloudflare") return {content:"OK"};
    throw Object.assign(new Error("quota"),{status:429});
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(calls,["groq","openrouter","gemini","cloudflare"]);
  assert.equal(result.actualAttempts,4);
  const second=await routeAI({policy:angusPolicy({primary,hasOpenRouter:true,hasWorkersAI:true}),credentials,execute:async c=>{
    if(c.provider==="cloudflare") throw new DOMException("timeout","TimeoutError");
    throw Object.assign(new Error("quota"),{status:429});
  }});
  assert.equal(second.ok,false);assert.equal(second.actualAttempts,3);
  assert.equal(second.attempts.at(-1).provider,"cloudflare");
});
test("ANGUS binding validates structured content and caps native generation",async()=>{
  const common={profile:"angus",angusAuthorized:true,model:WORKERS_AI_MODEL,key,messages,timeoutMs:1000,maxTokens:9000};
  const env=config({run:async(model,input)=>{assert.equal(input.max_tokens,4096);return {response:"bad plan",usage:{total_tokens:12}};}});
  await assert.rejects(completeWorkersAI({...common,env,validateContent(){throw Object.assign(new Error("invalid"),{providerCode:"INVALID_PLAN_JSON"});}}),e=>e.providerCode==="INVALID_PLAN_JSON"&&e.reportedTokens===12);
  await assert.rejects(completeWorkersAI({...common,env,stream:true}),e=>e.status===403);
});
