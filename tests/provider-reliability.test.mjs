import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { createHmac } from "node:crypto";
import worker from "../worker.js";
import { credentialScope, getProviderCooldown, recordProviderOutcome, retryDelayMs, withProviderHealth } from "../ai-provider-health.js";
import { recentHistory, chatOutputBudget, angusOutputBudget } from "../ai-token-budget.js";
import { fetchChatResponse } from "../ai-chat-transport.js";

function database(t) {
  const sqlite = new DatabaseSync(":memory:");
  sqlite.exec(readFileSync(new URL("../migrations/0005_ai_provider_health.sql", import.meta.url), "utf8"));
  sqlite.exec("CREATE TABLE ai_runtime_application_grants(app_id TEXT, provider_id TEXT, enabled INTEGER); INSERT INTO ai_runtime_application_grants VALUES ('angus','groq',1),('angus','openrouter',1);");
  t.after(() => sqlite.close());
  // D1-like adapter with actual SQLite storage and SQL execution.
  return { sqlite, db:{prepare(sql) { return {bind(...args) {
    return {first:async () => sqlite.prepare(sql).get(...args), run:async () => sqlite.prepare(sql).run(...args)};
  }}; } } };
}

function chatRequest(body = {}) {
  return new Request("https://example.test/", {
    method:"POST", headers:{Authorization:"Bearer firebase-test", "Content-Type":"application/json"},
    body:JSON.stringify({provider:"groq", stream:false, messages:[{role:"user", content:"Bonjour"}], ...body}),
  });
}

function angusRequest(input = {}) {
  const body = JSON.stringify({mode:"conversation", message:"Bonjour", ...input});
  const timestamp = String(Date.now());
  const signature = createHmac("sha256","service-test").update("user-test\n"+timestamp+"\n"+body).digest("base64url");
  return new Request("https://example.test/api/v1/apps/angus/ai/complete", {
    method:"POST", headers:{Authorization:"Bearer service-test","X-Angus-User-Id":"user-test","X-Angus-Timestamp":timestamp,"X-Angus-Signature":signature}, body,
  });
}
const envFor = db => ({DB:db, FIREBASE_API_KEY:"firebase-test-key", ANGUS_SERVICE_TOKEN:"service-test", GROQ_API_KEY:"groq-test-key", "Ai-Hub":"or-test-key", OPENROUTER_API_KEY:"or-test-key"});
const ok = (text="OK") => Response.json({choices:[{message:{content:text}}]});
const isFirebase = url => String(url).startsWith("https://identitytoolkit.googleapis.com/");
const firebase = () => Response.json({users:[{localId:"user-test"}]});

test("Retry-After seconds, date, minimum, missing header; 404 expires in five minutes", () => {
  const now=Date.parse("2026-01-01T00:00:00Z");
  assert.equal(retryDelayMs(429,"15",now),15000);
  assert.equal(retryDelayMs(429,"Thu, 01 Jan 2026 00:01:00 GMT",now),60000);
  assert.equal(retryDelayMs(429,"0",now),1000);
  assert.equal(retryDelayMs(429,"invalid",now),60000);
  assert.equal(retryDelayMs(404,null,now),300000);
  assert.equal(retryDelayMs(502,null,now),0);
});

test("SQLite cooldown is persistent, isolated by key/model, and not extended by a skip", async t => {
  const {db,sqlite}=database(t);
  const scope=await credentialScope("secret-test");
  const other=await credentialScope("other-test");
  const now=Date.now();
  await recordProviderOutcome(db,{providerId:"groq",quotaScope:scope,modelId:"120b",status:429,retryAfter:"15"},now);
  assert.equal(await getProviderCooldown(db,"groq",scope,"120b",now+5000),10000);
  assert.equal(await getProviderCooldown(db,"groq",scope,"20b",now),0);
  assert.equal(await getProviderCooldown(db,"groq",other,"120b",now),0);
  assert.equal(await getProviderCooldown(db,"groq",scope,"120b",now+15000),0);
  await assert.rejects(withProviderHealth({db,providerId:"groq",key:"secret-test",modelId:"120b",deadline:now+30000,attemptMs:15000},()=>assert.fail("no upstream call")),e=>e.providerCode==="COOLDOWN");
  const row=sqlite.prepare("SELECT * FROM ai_provider_health").get();
  assert.equal(row.consecutive_failures,1);
  assert.equal(row.cooldown_until_ms,now+15000);
  assert.notEqual(row.quota_scope,"secret-test");
});

test("provider-wide cooldown blocks other models only for that key", async t => {
  const {db}=database(t);
  const scope=await credentialScope("one-key");
  const now=Date.now();
  await recordProviderOutcome(db,{providerId:"openrouter",quotaScope:scope,modelId:"",status:429,retryAfter:"120"},now);
  assert.equal(await getProviderCooldown(db,"openrouter",scope,"openrouter/free",now),120000);
  assert.equal(await getProviderCooldown(db,"openrouter",scope,"other:free",now),120000);
});

test("chat 429 -> ANGUS skips same model and key without a new Groq request", async t => {
  const {db,sqlite}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const payload=JSON.parse(options.body); calls.push(payload.model);
    assert.ok(payload.max_tokens > 0);
    if(payload.model==="openai/gpt-oss-120b") return Response.json({error:{code:"quota"}},{status:429,headers:{"Retry-After":"60"}});
    return ok();
  });
  const env=envFor(db);
  assert.equal((await worker.fetch(chatRequest(),env)).headers.get("X-AI-HUB-Provider"),"openrouter");
  const mission=await worker.fetch(angusRequest(),env);
  assert.equal(mission.status,200);
  assert.equal((await mission.json()).model,"openrouter/free");
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free","openrouter/free"]);
  assert.equal(sqlite.prepare("SELECT consecutive_failures FROM ai_provider_health WHERE provider_id='groq'").get().consecutive_failures,1);
});

test("404 model is not repeatedly contacted by the chat", async t => {
  const {db}=database(t); const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const model=JSON.parse(options.body).model; calls.push(model);
    return model==="nvidia/nemotron-3-ultra-550b-a55b:free" ? new Response("",{status:404}) : ok();
  });
  const body={provider:"openrouter",model:"nvidia/nemotron-3-ultra-550b-a55b:free"};
  const env=envFor(db);
  assert.equal((await worker.fetch(chatRequest(body),env)).status,200);
  assert.equal((await worker.fetch(chatRequest(body),env)).status,200);
  assert.deepEqual(calls,[body.model,"openrouter/free","openrouter/free"]);
});

test("chat empty and truncated responses trigger fallback without fake success",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    calls.push(JSON.parse(options.body).model);
    return calls.length===1 ? ok("") : calls.length===2 ? Response.json({choices:[{finish_reason:"length",message:{content:"partial"}}]}) : ok("complete");
  });
  const result=await worker.fetch(chatRequest({provider:"openrouter",mode:"gemma"}),envFor(null));
  assert.equal(result.status,200);
  assert.equal((await result.json()).choices[0].message.content,"complete");
  assert.equal(calls.length,3);
});

test("ANGUS caps actual upstream attempts at four and still prioritizes 20b",async t=>{
  const {db}=database(t);const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const model=JSON.parse(options.body).model;calls.push(model);
    return Response.json({error:{message:"quota",code:"rate_limit"}},{status:model.includes("groq")||model.includes("gpt-oss")?429:404});
  });
  const result=await worker.fetch(angusRequest(),envFor(db));
  assert.equal(result.status,502);
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free","google/gemma-4-26b-a4b-it:free","openai/gpt-oss-20b"]);
});

test("ANGUS rejects malformed plan and tries a permitted free fallback",async t=>{
  const {db}=database(t);const calls=[];
  const valid={title:"Plan",objective:"Objectif",clarificationQuestions:[],steps:[{title:"Recherche",description:"Rechercher",skillIds:[],dependsOn:[]}]};
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls.push(JSON.parse(options.body).model); return ok(calls.length===1?"pas du JSON":JSON.stringify(valid));
  });
  const result=await worker.fetch(angusRequest({mode:"mission_plan"}),envFor(db));
  assert.equal(result.status,200);
  assert.deepEqual(JSON.parse((await result.json()).content),valid);
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free"]);
});

test("ANGUS never uses revoked Groq and can try authorized OpenRouter specialists",async t=>{
  const {db,sqlite}=database(t);
  sqlite.exec("UPDATE ai_runtime_application_grants SET enabled=0 WHERE provider_id='groq'");
  // No personal credential available.
  sqlite.exec("CREATE TABLE ai_application_grants(app_id TEXT,allow_generation INTEGER,allow_paid INTEGER,credential_id TEXT); CREATE TABLE ai_provider_credentials(id TEXT,encrypted_api_key TEXT,encryption_version INTEGER,provider_id TEXT,status TEXT,last_test_status TEXT,updated_at TEXT)");
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls.push(JSON.parse(options.body).model);
    return calls.length===1?new Response("",{status:404}):ok();
  });
  const result=await worker.fetch(angusRequest(),envFor(db));
  assert.equal(result.status,200);
  assert.deepEqual(calls,["openrouter/free","google/gemma-4-26b-a4b-it:free"]);
});

test("all free candidates fail quickly when deadline has already expired",async()=>{
  await assert.rejects(withProviderHealth({db:null,providerId:"groq",key:"x",modelId:"m",deadline:Date.now()-1,attemptMs:15000},()=>assert.fail("must not call")),e=>e.providerCode==="DEADLINE_EXCEEDED");
});

test("history budget discards older complete messages, output caps distinguish simple and final",()=>{
  const history=[{role:"user",content:"x".repeat(200)},{role:"assistant",content:"previous"},{role:"user",content:"recent"}];
  assert.deepEqual(recentHistory(history,30),[{role:"user",content:"recent"}]);
  assert.equal(chatOutputBudget("code",[{content:"code"}]),4096);
  assert.equal(angusOutputBudget("conversation","Bonjour"),1024);
  assert.equal(angusOutputBudget("conversation","RÉVISION FINALE AUTONOME"),4096);
});

test("stream transport preserves SSE, bounds missing first data and rejects non-SSE",async t=>{
  const encoder=new TextEncoder();
  const data='data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n';
  t.mock.method(globalThis,"fetch",async()=>new Response(new ReadableStream({start(c){c.enqueue(encoder.encode(data));c.close();}}),{headers:{"Content-Type":"text/event-stream"}}));
  const result=await fetchChatResponse("https://example.test",{},{stream:true,timeoutMs:1000});
  assert.equal(await result.text(),data);
});

test("stream initial timeout aborts provider fetch before fallback",async t=>{
  t.mock.method(globalThis,"fetch",async(_url,options)=>new Response(new ReadableStream({start(c){
    options.signal.addEventListener("abort",()=>c.error(options.signal.reason),{once:true});
  }}),{headers:{"Content-Type":"text/event-stream"}}));
  await assert.rejects(fetchChatResponse("https://example.test",{},{stream:true,timeoutMs:15}),e=>e.name==="TimeoutError");
});

test("a non-SSE 200 is not accepted as a streaming success",async t=>{
  t.mock.method(globalThis,"fetch",async()=>ok());
  await assert.rejects(fetchChatResponse("https://example.test",{},{stream:true,timeoutMs:1000}),e=>e.providerCode==="INVALID_STREAM");
});

test("SSE error before assistant content allows chat to fall back",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    calls.push(JSON.parse(options.body).model);
    const s=calls.length===1 ? 'data: {"error":{"code":429,"message":"quota"}}\n\n' : 'data: {"choices":[{"delta":{"content":"OK"}}]}\n\ndata: [DONE]\n\n';
    return new Response(s,{headers:{"Content-Type":"text/event-stream"}});
  });
  const result=await worker.fetch(chatRequest({stream:true,model:null}),envFor(null));
  assert.equal(result.headers.get("X-AI-HUB-Provider"),"openrouter");
  assert.match(await result.text(),/OK/);
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free"]);
});

test("heartbeats and role-only data do not prematurely accept an empty stream",async t=>{
  t.mock.method(globalThis,"fetch",async()=>new Response(': keep alive\n\ndata: {"choices":[{"delta":{"role":"assistant"}}]}\n\ndata: [DONE]\n\n',{headers:{"Content-Type":"text/event-stream"}}));
  await assert.rejects(fetchChatResponse("https://example.test",{},{stream:true,timeoutMs:1000}),e=>e.providerCode==="EMPTY_STREAM");
});

test("stream truncation is surfaced instead of silently saving partial output",async t=>{
  const encoder=new TextEncoder();
  t.mock.method(globalThis,"fetch",async()=>new Response(new ReadableStream({start(c){
    c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
    c.enqueue(encoder.encode('data: {"choices":[{"finish_reason":"length","delta":{}}]}\n\n'));
    c.close();
  }}),{headers:{"Content-Type":"text/event-stream"}}));
  const result=await fetchChatResponse("https://example.test",{},{stream:true,timeoutMs:1000});
  await assert.rejects(result.text(),e=>e.providerCode==="OUTPUT_TRUNCATED");
});

test("an explicit OpenRouter account quota skips other OpenRouter models and persists for chat",async t=>{
  const {db}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const model=JSON.parse(options.body).model;calls.push(model);
    if(model==="openai/gpt-oss-120b") return Response.json({error:{code:"rate_limit",message:"quota"}},{status:429});
    if(model==="openrouter/free") return Response.json({error:{code:429,message:"free-models-per-day account-wide quota"}},{status:429,headers:{"Retry-After":"120"}});
    if(model==="openai/gpt-oss-20b") return ok("OK");
    throw new Error("account cooldown must skip this model");
  });
  const result=await worker.fetch(angusRequest(),envFor(db));
  assert.equal(result.status,200);
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free","openai/gpt-oss-20b"]);
  assert.ok(await getProviderCooldown(db,"openrouter",await credentialScope("or-test-key"),"google/gemma-4-26b-a4b-it:free")>0);
});

test("chat 120b quota, OpenRouter fails, smaller Groq resumes on the third attempt",async t=>{
  const {db}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const model=JSON.parse(options.body).model;calls.push(model);
    if(model==="openai/gpt-oss-120b") return Response.json({error:{code:"rate_limit_exceeded",message:"tokens per day"}},{status:429});
    if(model==="openrouter/free") return new Response("",{status:404});
    return ok("small model");
  });
  const result=await worker.fetch(chatRequest(),envFor(db));
  assert.equal(result.status,200);
  assert.equal(result.headers.get("X-AI-HUB-Model"),"openai/gpt-oss-20b");
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free","openai/gpt-oss-20b"]);
});

test("chat account-wide OpenRouter error blocks all other OpenRouter models for ANGUS",async t=>{
  const {db,sqlite}=database(t);const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const model=JSON.parse(options.body).model;calls.push(model);
    if(model==="openrouter/free") return Response.json({error:{code:429,message:"free-models-per-day"}},{status:429});
    if(model.startsWith("openai/")) return ok();
    assert.fail("account limit must block specialist model");
  });
  const env=envFor(db);
  const result=await worker.fetch(chatRequest({provider:"openrouter"}),env);
  assert.equal(result.headers.get("X-AI-HUB-Provider"),"groq");
  const scope=await credentialScope("or-test-key");
  assert.ok(await getProviderCooldown(db,"openrouter",scope,"google/gemma-4-26b-a4b-it:free")>3500000);
  sqlite.exec("UPDATE ai_runtime_application_grants SET enabled=0 WHERE provider_id='groq'");
  const mission=await worker.fetch(angusRequest(),env);
  assert.equal(mission.status,502);
  assert.deepEqual(calls,["openrouter/free","openai/gpt-oss-120b"]);
});

test("chat fallback on tool_use_failed uses the same classifier as ANGUS",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    calls.push(JSON.parse(options.body).model);
    return calls.length===1 ? Response.json({error:{code:"tool_use_failed",message:"Tool choice none"}},{status:400}) : ok();
  });
  const result=await worker.fetch(chatRequest(),envFor(null));
  assert.equal(result.status,200);
  assert.equal(result.headers.get("X-AI-HUB-Provider"),"openrouter");
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free"]);
});

test("chat images never reach Groq or the selected text-only OpenRouter model",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    const payload=JSON.parse(options.body);calls.push(payload.model);
    assert.ok(payload.messages.at(-1).content.some(part=>part.type==="image_url"));
    return ok();
  });
  const messages=[{role:"user",content:[{type:"text",text:"Décris"},{type:"image_url",image_url:{url:"data:image/png;base64,AAAA"}}]}];
  for (const body of [{provider:"groq"},{provider:"openrouter",model:"particle-ai/particle-1:free"}]) {
    const response=await worker.fetch(chatRequest({...body,messages}),envFor(null));
    assert.equal(response.status,200);
    assert.equal(response.headers.get("X-AI-HUB-Model"),"nvidia/nemotron-3.5-super-vl:free");
  }
  assert.deepEqual(calls,["nvidia/nemotron-3.5-super-vl:free","nvidia/nemotron-3.5-super-vl:free"]);
});

test("error bodies and arbitrary credential-like content never appear in ANGUS diagnostics",async t=>{
  const privateText="PRIVATE-PROMPT-AND-SECRET";
  t.mock.method(globalThis,"fetch",async()=>Response.json({error:{code:privateText,message:privateText}},{status:401}));
  const {db}=database(t);
  const result=await worker.fetch(angusRequest(),envFor(db));
  assert.equal(result.status,401);
  const raw=await result.text();
  assert.ok(!raw.includes(privateText));
  assert.equal(JSON.parse(raw).diagnostic.code,"HTTP_401");
});

test("HTTP 200 with embedded rate limit is not accepted as a completed response",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    calls.push(JSON.parse(options.body).model);
    return calls.length===1 ? Response.json({error:{code:429,message:"quota"}}) : ok();
  });
  const result=await worker.fetch(chatRequest(),envFor(null));
  assert.equal(result.status,200);
  assert.equal(result.headers.get("X-AI-HUB-Provider"),"openrouter");
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free"]);
});

test("once chat streams content, a later provider error is not replayed to a fallback",async t=>{
  const calls=[];const encoder=new TextEncoder();
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(isFirebase(url)) return firebase();
    calls.push(JSON.parse(options.body).model);
    return new Response(new ReadableStream({start(c){
      c.enqueue(encoder.encode('data: {"choices":[{"delta":{"content":"partial"}}]}\n\n'));
      c.enqueue(encoder.encode('data: {"error":{"code":429,"message":"quota"}}\n\n'));
      c.close();
    }}),{headers:{"Content-Type":"text/event-stream"}});
  });
  const result=await worker.fetch(chatRequest({stream:true}),envFor(null));
  assert.equal(result.status,200);
  await assert.rejects(result.text(),e=>e.status===429);
  assert.deepEqual(calls,["openai/gpt-oss-120b"]);
});

test("ANGUS rejects entirely invalid supplied images rather than fabricating a text-only analysis",async t=>{
  const mock=t.mock.method(globalThis,"fetch",async()=>assert.fail("no upstream request"));
  const {db}=database(t);
  const response=await worker.fetch(angusRequest({mode:"image_analysis",images:[{mimeType:"bad",data:"AAAA"}]}),envFor(db));
  assert.equal(response.status,400);
  assert.equal((await response.json()).code,"INVALID_IMAGES");
  assert.equal(mock.mock.callCount(),0);
});

test("failed ANGUS provider chain reports bounded advisory retry delay and skips cooled models", async t => {
  const {db}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const model=JSON.parse(options.body).model; calls.push(model);
    return Response.json({error:{code:"rate_limit",message:"quota"}},{status:429,headers:{"Retry-After":"120"}});
  });
  const first=await worker.fetch(angusRequest(),envFor(db));
  assert.equal(first.status,502);
  const firstData=await first.json();
  assert.equal(firstData.retryAfterMs,120000);
  assert.equal(first.headers.get("Retry-After"),"120");
  const count=calls.length;
  assert.ok(count>0&&count<=4);
  const second=await worker.fetch(angusRequest(),envFor(db));
  const secondData=await second.json();
  assert.equal(second.status,502);
  assert.ok(secondData.retryAfterMs>0&&secondData.retryAfterMs<=120000);
  assert.equal(secondData.primaryDiagnostic.code,"COOLDOWN");
  // A candidate not previously attempted may be tried; cooled primary is never retried.
  assert.equal(calls.filter(model=>model==="openai/gpt-oss-120b").length,1);
});

test("verifier output budget is increased only for the two observed truncated models",()=>{
  const prompt="RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS\nVérifie les sources";
  const groq20={provider:"groq",model:"openai/gpt-oss-20b"};
  const gemini={provider:"gemini",model:"gemini-helium"};
  assert.equal(angusOutputBudget("conversation",prompt,groq20),4096);
  assert.equal(angusOutputBudget("conversation",prompt,gemini),4096);
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"groq",model:"openai/gpt-oss-120b"}),1200);
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"openrouter",model:"openrouter/free"}),1200);
  assert.equal(angusOutputBudget("mission_plan",prompt,gemini),2500);
  assert.equal(angusOutputBudget("conversation","Bonjour",gemini),1024);
});

test("Groq 20b receives the increased budget on a verification fallback, not an extra retry",async t=>{
  const {db}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const p=JSON.parse(options.body);calls.push([p.model,p.max_tokens]);
    if(p.model==="openai/gpt-oss-20b") return p.max_tokens>=4096 ? ok('{"verdict":"pass","feedback":"Conforme"}') :
      Response.json({choices:[{finish_reason:"length",message:{content:"partial"}}]});
    return Response.json({error:{message:p.model==="openrouter/free"?"free-models-per-day":"tokens per minute",code:"rate_limit_exceeded"}},{status:429});
  });
  const result=await worker.fetch(angusRequest({message:"RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS\nVérifie le dossier."}),envFor(db));
  assert.equal(result.status,200);
  assert.equal((await result.json()).model,"openai/gpt-oss-20b");
  assert.deepEqual(calls,[["openai/gpt-oss-120b",1200],["openrouter/free",1200],["openai/gpt-oss-20b",4096]]);
});

test("truncated fallback is still rejected and described explicitly in the error summary",async t=>{
  const {db}=database(t);
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const p=JSON.parse(options.body);
    if(p.model==="openai/gpt-oss-20b") return Response.json({choices:[{finish_reason:"length",message:{content:"partial"}}]});
    return Response.json({error:{message:p.model==="openrouter/free"?"free-models-per-day":"quota",code:"rate_limit_exceeded"}},{status:429});
  });
  const response=await worker.fetch(angusRequest({message:"RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS\nVérifie le dossier."}),envFor(db));
  assert.equal(response.status,502);
  const result=await response.json();
  assert.match(result.error,/openai\/gpt-oss-20b : HTTP 502 — OUTPUT_TRUNCATED/);
  assert.ok(!result.content);
});

test("compact video generation preserves reasoning headroom and caps the native output without changing final verification",()=>{
  const prompt="Tu exécutes une étape ANGUS.\nPRODUCTION VIDÉO COURTE — LIVRABLE COMPACT\nScript et storyboard.";
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"cloudflare"}),2500);
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"openrouter"}),2500);
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"gemini"}),4096);
  assert.equal(angusOutputBudget("conversation",prompt,{provider:"groq"}),4096);
  assert.equal(angusOutputBudget("conversation",prompt+"\nRÉVISION FINALE AUTONOME",{provider:"cloudflare"}),4096);
});
