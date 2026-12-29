import test from "node:test";
import assert from "node:assert/strict";
import { routeAI, chatPolicy, angusPolicy, modelAllowed, supportsImages } from "../ai-router.js";
import { completeProvider } from "../ai-provider-adapters.js";
import { classifyProviderError } from "../ai-provider-errors.js";
import { providerFailure } from "../ai-provider-health.js";

test("router and adapter reject paid OpenRouter models and unknown callers before fetch",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>assert.fail("no upstream call"));
  const model="openai/gpt-premium";
  const policy=chatPolicy({provider:"openrouter",model,maxTokens:2048});
  const result=await routeAI({policy,credentials:{openrouter:"test",groq:"test"},execute:()=>assert.fail("no execution")});
  assert.equal(result.ok,false);
  assert.equal(result.actualAttempts,0);
  assert.equal(result.attempts[0].code,"MODEL_NOT_ALLOWED");
  await assert.rejects(completeProvider({profile:"chat",provider:"openrouter",model,key:"test",messages:[]}),e=>e.status===402);
  assert.equal(modelAllowed("untrusted","groq","openai/gpt-oss-120b"),false);
  assert.equal(mock.mock.callCount(),0);
});

test("Gemini requires an authorized credential and only its tested text model is allowed",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>assert.fail("no upstream call"));
  const primary={provider:"gemini",model:"gemini-helium"};
  const result=await routeAI({policy:angusPolicy({primary}),credentials:{},execute:()=>assert.fail("Gemini denied")});
  assert.equal(result.ok,false);
  assert.equal(result.actualAttempts,0);
  assert.equal(modelAllowed("angus","gemini","gemini-4-hydrogen"),false);
  assert.equal(supportsImages("angus","gemini","gemini-helium"),false);
  await assert.rejects(completeProvider({...primary,model:"gemini-4-hydrogen",profile:"angus",key:"test",messages:[]}),e=>e.status===402);
  assert.equal(mock.mock.callCount(),0);
});

test("Gemini is tried before further models when Groq and OpenRouter fail",async()=>{
  const models=[];
  const primary={provider:"groq",model:"openai/gpt-oss-120b"};
  const policy=angusPolicy({primary,hasOpenRouter:true,hasGemini:true,complex:true});
  assert.equal(policy.reserveMs({provider:"openrouter"},[{provider:"gemini"}]),25000);
  const result=await routeAI({policy,credentials:{groq:"g",openrouter:"o",gemini:"gmi"},execute:async c=>{
    models.push(c.model);
    if(c.provider!=="gemini") throw providerFailure(429,"HTTP_429");
    assert.equal(c.key,"gmi");
    assert.equal(c.timeoutMs,45000);
    return "OK";
  }});
  assert.equal(result.ok,true);
  assert.equal(result.selected.provider,"gemini");
  assert.deepEqual(models,[primary.model,"openrouter/free","gemini-helium"]);
});

test("secondary auth error blocks that provider but a separately authorized Groq 20b may run",async()=>{
  const models=[];
  const primary={provider:"groq",model:"openai/gpt-oss-120b"};
  const result=await routeAI({policy:angusPolicy({primary,hasOpenRouter:true}),credentials:{groq:"g",openrouter:"o"},execute:async c=>{
    models.push(c.model);
    if(c.model===primary.model) throw classifyProviderError("groq",429,null,{error:{message:"TPD"}});
    if(c.provider==="openrouter") throw providerFailure(403,"HTTP_403");
    return "OK";
  }});
  assert.equal(result.ok,true);
  assert.equal(result.actualAttempts,3);
  assert.deepEqual(models,[primary.model,"openrouter/free","openai/gpt-oss-20b"]);
});

test("missing credentials never trigger attempts and primary auth errors never force failover",async()=>{
  const policy=chatPolicy({provider:"openrouter",model:"openrouter/free",maxTokens:2048});
  let calls=0;
  const missing=await routeAI({policy,credentials:{},execute:()=>assert.fail("missing credential")});
  assert.equal(missing.actualAttempts,0);
  const denied=await routeAI({policy,credentials:{groq:"g",openrouter:"o"},execute:()=>{calls++;throw providerFailure(401,"HTTP_401");}});
  assert.equal(denied.ok,false);
  assert.equal(calls,1);
});

test("Gemini native adapter preserves system and image content and normalizes complete response",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.match(String(url),/generativelanguage.googleapis.com\/v1beta\/models\/gemini-helium:generateContent$/);
    assert.equal(options.headers["x-goog-api-key"],"test-key");
    const payload=JSON.parse(options.body);
    assert.equal(payload.systemInstruction.parts[0].text,"system");
    assert.equal(payload.contents[0].parts[1].inlineData.data,"AAAA");
    assert.equal(payload.generationConfig.maxOutputTokens,2048);
    return Response.json({candidates:[{content:{parts:[{text:"ok"}]},finishReason:"STOP"}]});
  });
  const result=await completeProvider({profile:"chat",provider:"gemini",model:"gemini-helium",key:"test-key",timeoutMs:1000,maxTokens:2048,messages:[
    {role:"system",content:"system"},
    {role:"user",content:[{type:"text",text:"hello"},{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]},
  ]});
  assert.equal(result.content,"ok");
  assert.equal((await result.response.json()).choices[0].message.content,"ok");
  assert.equal(mock.mock.callCount(),1);
  assert.equal(supportsImages("angus","openrouter","openrouter/free"),false);
});

test("slow Groq and OpenRouter still leave time for Gemini without expanding the 58s budget",async t=>{
  let now=100000;
  t.mock.method(Date,"now",()=>now);
  const primary={provider:"groq",model:"openai/gpt-oss-120b"};
  const policy=angusPolicy({primary,hasOpenRouter:true,hasGemini:true,complex:true});
  const timeouts=[];
  const result=await routeAI({policy,credentials:{groq:"g",openrouter:"o",gemini:"gmi"},execute:async c=>{
    timeouts.push([c.provider,c.timeoutMs]);
    now+=c.timeoutMs;
    if(c.provider!=="gemini") throw new DOMException("timeout","TimeoutError");
    return "OK";
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(timeouts,[["groq",24000],["openrouter",9000],["gemini",25000]]);
  assert.equal(now-100000,58000);
});

test("Gemini can use up to 45s as sole authorized provider for complex text",async()=>{
  const primary={provider:"gemini",model:"gemini-helium"};
  const result=await routeAI({policy:angusPolicy({primary,hasGemini:true,complex:true}),credentials:{gemini:"gmi"},execute:async c=>{
    assert.equal(c.timeoutMs,45000);return "OK";
  }});
  assert.equal(result.ok,true);
});

test("short requests and legacy routes keep their original timeouts",()=>{
  const primary={provider:"groq",model:"openai/gpt-oss-120b"};
  const short=angusPolicy({primary,hasOpenRouter:true,hasGemini:true});
  const long=angusPolicy({primary,hasOpenRouter:true,complex:true});
  assert.equal(short.attemptTimeoutMs(primary,true),18000);
  assert.equal(short.attemptTimeoutMs({provider:"gemini"},false),15000);
  assert.equal(long.attemptTimeoutMs(primary,true),28000);
  assert.equal(long.attemptTimeoutMs({provider:"openrouter"},false),22000);
});

test("automatic chat reserves time for four independent providers, with a fixed deadline",async t=>{
  const {autoChatPolicy}=await import("../ai-router.js");
  let now=100000;
  t.mock.method(Date,"now",()=>now);
  const policy=autoChatPolicy({provider:"groq",model:"openai/gpt-oss-120b",maxTokens:2048,workersCompatible:true});
  const calls=[];
  const result=await routeAI({policy,credentials:{groq:"g",openrouter:"o",gemini:"gem",cloudflare:"cf"},execute:async c=>{
    calls.push([c.provider,c.timeoutMs]);
    now+=c.timeoutMs;
    if(c.provider!=="cloudflare") throw new DOMException("timeout","TimeoutError");
    return "OK";
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(calls,[["groq",15000],["openrouter",14000],["gemini",8000],["cloudflare",8000]]);
  assert.equal(now-100000,45000);
});

test("automatic chat bypasses missing initial credentials, excludes native text binding for images and long output",async()=>{
  const {autoChatPolicy}=await import("../ai-router.js");
  const credentials={gemini:"gem",cloudflare:"cf"};
  const result=await routeAI({policy:autoChatPolicy({provider:"groq",model:"openai/gpt-oss-120b",maxTokens:2048,workersCompatible:true}),credentials,execute:async c=>{
    assert.equal(c.provider,"gemini");return "OK";
  }});
  assert.equal(result.ok,true);
  assert.equal(result.actualAttempts,1);
  assert.equal(result.attempts[0].code,"CREDENTIAL_UNAVAILABLE");
  for(const options of [{hasImages:true,maxTokens:2048},{hasImages:false,maxTokens:4096}]){
    const policy=autoChatPolicy({provider:"openrouter",model:"nvidia/nemotron-3.5-super-vl:free",workersCompatible:true,...options});
    assert.ok(policy.fallbacks({status:429}).every(c=>c.provider!=="cloudflare"));
  }
});

test("ANGUS reserves a fourth distinct provider some execution time within 58s",async t=>{
  let now=100000;
  t.mock.method(Date,"now",()=>now);
  const policy=angusPolicy({primary:{provider:"groq",model:"openai/gpt-oss-120b"},hasOpenRouter:true,hasGemini:true,hasWorkersAI:true,complex:true});
  const calls=[];
  const result=await routeAI({policy,credentials:{groq:"g",openrouter:"o",gemini:"gem",cloudflare:"cf"},execute:async c=>{
    calls.push([c.provider,c.timeoutMs]);
    now+=c.timeoutMs;
    if(c.provider!=="cloudflare") throw new DOMException("timeout","TimeoutError");
    return "OK";
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(calls,[["groq",18000],["openrouter",12000],["gemini",14000],["cloudflare",14000]]);
  assert.equal(now-100000,58000);
});

test("after Groq and OpenRouter cooldowns Gemini and Cloudflare get comparable useful windows",async t=>{
  let now=100000;
  t.mock.method(Date,"now",()=>now);
  const credentials={groq:"g",openrouter:"o",gemini:"gem",cloudflare:"cf"};
  const db={prepare(sql){return {bind(provider){return {
    first:async()=>({until_ms:["groq","openrouter"].includes(provider)?now+60000:0}),
    run:async()=>({success:true}),
  };}};}};
  const policy=angusPolicy({primary:{provider:"groq",model:"openai/gpt-oss-120b"},hasOpenRouter:true,hasGemini:true,hasWorkersAI:true,complex:true});
  const calls=[];
  const result=await routeAI({policy,credentials,db,execute:async c=>{
    calls.push([c.provider,c.timeoutMs]);
    if(c.provider==="gemini"){now+=c.timeoutMs;throw new DOMException("timeout","TimeoutError");}
    assert.ok(c.timeoutMs>=27000);return "OK";
  }});
  assert.equal(result.ok,true);
  assert.deepEqual(result.attempts.slice(0,2).map(a=>[a.provider,a.code,a.skipped]),[["groq","COOLDOWN",true],["openrouter","COOLDOWN",true]]);
  assert.equal(result.actualAttempts,2);
  assert.deepEqual(calls.map(c=>c[0]),["gemini","cloudflare"]);
  assert.ok(calls[0][1]>=28000&&calls[0][1]<=30000);
});
