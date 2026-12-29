import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import worker from "../worker.js";
import { credentialScope, withProviderHealth, recordProviderOutcome } from "../ai-provider-health.js";
import { recordDailyUsage, reportedTokens } from "../ai-provider-usage.js";
import { readProviderSupervision } from "../ai-provider-supervision.js";
import { classifyProviderError } from "../ai-provider-errors.js";

function database(t,{usage=true}={}) {
  const sqlite=new DatabaseSync(":memory:"); t.after(()=>sqlite.close());
  sqlite.exec(readFileSync(new URL("../migrations/0005_ai_provider_health.sql",import.meta.url),"utf8"));
  if(usage) sqlite.exec(readFileSync(new URL("../migrations/0006_ai_provider_usage.sql",import.meta.url),"utf8"));
  return {sqlite,db:{prepare(sql){return {bind(...args){return {
    first:async()=>sqlite.prepare(sql).get(...args),
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:async()=>sqlite.prepare(sql).run(...args),
  };}};}}};
}
const now=Date.parse("2026-12-29T12:00:00Z");
const groq="openai/gpt-oss-120b";
const env={GROQ_API_KEY:"shared-groq","Ai-Hub":"shared-or",OPENROUTER_API_KEY:"shared-or"};
const noOwn=async()=>null;
test("daily observation counts real attempts, reported tokens and rate limits; skips do not count",async t=>{
  const {db,sqlite}=database(t);
  const scope=await credentialScope("test-key");
  const opts={db,providerId:"groq",key:"test-key",modelId:groq,deadline:Date.now()+10000,attemptMs:5000};
  await withProviderHealth(opts,async()=>({reportedTokens:12}));
  await withProviderHealth(opts,async()=>({streamStarted:true}));
  await assert.rejects(withProviderHealth(opts,async()=>{throw classifyProviderError("groq",429,"50",{});}));
  await assert.rejects(withProviderHealth(opts,()=>assert.fail("no upstream")),e=>e.providerCode==="COOLDOWN");
  const row=sqlite.prepare("SELECT * FROM ai_provider_usage_daily WHERE quota_scope=?").get(scope);
  assert.equal(row.attempts,3);assert.equal(row.successes,2);assert.equal(row.rate_limits,1);
  assert.equal(row.stream_starts,1);assert.equal(row.usage_samples,1);assert.equal(row.reported_tokens,12);
});
test("daily usage is UTC, atomic aggregate by model and scoped to current connection",async t=>{
  const {db}=database(t);
  const scope=await credentialScope(env.GROQ_API_KEY);
  const other=await credentialScope("another-users-key");
  for(const [quotaScope,time,tokens] of [[scope,now,10],[scope,now,20],[scope,now-86400000,40],[other,now,99]]) {
    await recordDailyUsage(db,{providerId:"groq",quotaScope,modelId:groq,success:true,tokens},time);
  }
  const snap=await readProviderSupervision({db,env,userId:"u",getOwnCredential:noOwn,now});
  const m=snap.connections.find(x=>x.provider==="groq").models.find(x=>x.model===groq);
  assert.equal(m.usage.attempts,2);assert.equal(m.usage.reportedTokens,30);
  assert.equal(snap.quotaRemaining,null);
  assert.ok(!JSON.stringify(snap).includes(scope));
  assert.ok(!JSON.stringify(snap).includes(other));
  assert.ok(!JSON.stringify(snap).includes("shared-groq"));
  assert.equal(snap.connections.filter(c=>c.provider==="openrouter").length,1);
  assert.equal(snap.connections.find(c=>c.provider==="openrouter").labels.length,2);
});
test("explicit account cooldown appears on each OpenRouter model, without inventing success after expiration",async t=>{
  const {db}=database(t);
  const scope=await credentialScope(env["Ai-Hub"]);
  await recordProviderOutcome(db,{providerId:"openrouter",quotaScope:scope,modelId:"",status:429,retryAfter:"60",errorCode:"HTTP_429",latencyMs:551},now);
  const opts={db,env,userId:"u",getOwnCredential:noOwn};
  const snap=await readProviderSupervision({...opts,now:now+1000});
  assert.ok(snap.connections.find(c=>c.provider==="openrouter").models.every(m=>m.state==="cooldown"&&m.retryAtMs===now+60000));
  const expired=await readProviderSupervision({...opts,now:now+61000});
  assert.ok(expired.connections.find(c=>c.provider==="openrouter").models.every(m=>m.state==="unconfirmed_after_error"&&m.retryAtMs===null));
});
test("missing migration degrades monitoring and not inference",async t=>{
  const {db}=database(t,{usage:false});
  const snapshot=await readProviderSupervision({db,env,userId:"u",getOwnCredential:noOwn,now});
  assert.ok(snapshot.connections.every(c=>c.healthAvailable&&!c.usageAvailable&&c.models.every(m=>m.usage===null)));
  assert.equal(await withProviderHealth({db,providerId:"groq",key:"key",modelId:groq,deadline:Date.now()+5000,attemptMs:3000},async()=>"OK"),"OK");
});
test("only caller-owned active credentials are resolved, lookup problems are signaled",async t=>{
  const {db}=database(t);const seen=[];
  const snap=await readProviderSupervision({db,env:{},userId:"owner",getOwnCredential:async(_env,user,provider)=>{
    seen.push([user,provider]);if(provider==="gemini") return "owned-key";if(provider==="openrouter") throw Error("storage");return null;
  },now});
  assert.ok(seen.every(([user])=>user==="owner"));
  assert.equal(snap.credentialLookupAvailable,false);
  assert.deepEqual(snap.connections.map(x=>x.provider),["gemini"]);
  assert.ok(!JSON.stringify(snap).includes("owned-key"));
});
test("supervision route needs AI HUB Firebase session; no provider calls and read-only method",async t=>{
  const {db}=database(t);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url)=>{
    calls.push(String(url));
    assert.match(String(url),/identitytoolkit.googleapis.com/);
    if(String(url).includes("key=ai-hub") && calls.length===1) return new Response("",{status:401});
    return Response.json({users:[{localId:"u"}]});
  });
  const base={DB:db,FIREBASE_API_KEY:"ai-hub",MENU_FIREBASE_API_KEY:"menu",...env};
  const request=(method="GET")=>new Request("https://example.test/api/v1/providers/supervision",{method,headers:{Authorization:"Bearer firebase"}});
  assert.equal((await worker.fetch(request(),base)).status,403);
  const res=await worker.fetch(request(),base);
  assert.equal(res.status,200);
  assert.equal(res.headers.get("Cache-Control"),"no-store");
  assert.equal((await res.json()).quotaRemaining,null);
  assert.equal((await worker.fetch(request("POST"),base)).status,405);
  const noAuth=await worker.fetch(new Request("https://example.test/api/v1/providers/supervision"),base);
  assert.equal(noAuth.status,401);
  assert.equal(calls.length,4);
});
test("token count accepts only nonnegative safe integers declared in provider response",()=>{
  assert.equal(reportedTokens({usage:{total_tokens:42}}),42);
  assert.equal(reportedTokens({usageMetadata:{totalTokenCount:15}},true),15);
  for(const count of [undefined,null,-1,"42",NaN,1.2,Infinity]) assert.equal(reportedTokens({usage:{total_tokens:count}}),null);
});
