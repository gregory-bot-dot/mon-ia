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

test("Gemini credential cannot expand ANGUS provider permissions",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>assert.fail("no upstream call"));
  const primary={provider:"gemini",model:"gemini-helium"};
  const result=await routeAI({policy:angusPolicy({primary}),credentials:{gemini:"test"},execute:()=>assert.fail("Gemini denied")});
  assert.equal(result.ok,false);
  assert.equal(result.actualAttempts,0);
  await assert.rejects(completeProvider({...primary,profile:"angus",key:"test",messages:[]}),e=>e.status===402);
  assert.equal(mock.mock.callCount(),0);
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
