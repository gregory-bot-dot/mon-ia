import test from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { readFileSync } from "node:fs";
import { handleApplicationServiceAccess } from "../application-service-access.js";
import { recordProviderOutcome, credentialScope } from "../ai-provider-health.js";
import { recordDailyUsage } from "../ai-provider-usage.js";
import { readProviderSupervision } from "../ai-provider-supervision.js";

// DDL only, from the Cloudflare console structure provided on 2026-12-29.
// No rows, IDs, secrets, or encrypted production material are copied.
const legacyDDL=`
CREATE TABLE ai_providers (id TEXT PRIMARY KEY, name TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, endpoint TEXT, protocol TEXT, updated_at TEXT);
CREATE TABLE ai_provider_models (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, model_id TEXT NOT NULL, name TEXT NOT NULL, capabilities_json TEXT NOT NULL DEFAULT '[]', status TEXT NOT NULL DEFAULT 'active', created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, supports_generation INTEGER NOT NULL DEFAULT 1, supports_vision INTEGER NOT NULL DEFAULT 0, cost_tier TEXT NOT NULL DEFAULT 'free', supports_tools INTEGER NOT NULL DEFAULT 0, updated_at TEXT, FOREIGN KEY (provider_id) REFERENCES ai_providers(id));
CREATE TABLE ai_provider_credentials (id TEXT PRIMARY KEY, provider_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, encrypted_api_key TEXT NOT NULL, encryption_version INTEGER NOT NULL DEFAULT 1, key_last4 TEXT, status TEXT NOT NULL DEFAULT 'pending', last_tested_at TEXT, last_test_status TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, display_name TEXT, FOREIGN KEY (provider_id) REFERENCES ai_providers(id));
CREATE TABLE ai_application_grants (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, credential_id TEXT NOT NULL, model_id TEXT, allow_generation INTEGER NOT NULL DEFAULT 1, allow_paid INTEGER NOT NULL DEFAULT 0, max_requests_per_day INTEGER, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT, FOREIGN KEY (credential_id) REFERENCES ai_provider_credentials(id), FOREIGN KEY (model_id) REFERENCES ai_provider_models(id));
CREATE TABLE ai_runtime_application_grants (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, provider_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)), created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE (app_id, provider_id));
CREATE TABLE ai_external_services (id TEXT PRIMARY KEY, owner_user_id TEXT NOT NULL, source TEXT NOT NULL DEFAULT 'manual', external_id TEXT, name TEXT NOT NULL, category TEXT, description TEXT, website_url TEXT, documentation_url TEXT, auth_type TEXT, listed_health INTEGER, review_status TEXT NOT NULL DEFAULT 'discovered' CHECK (review_status IN ('discovered','verified','rejected')), raw_json TEXT NOT NULL DEFAULT '{}', discovered_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, reviewed_at TEXT, UNIQUE(owner_user_id, source, external_id));
CREATE TABLE ai_application_service_grants (id TEXT PRIMARY KEY, app_id TEXT NOT NULL, service_id TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(app_id, service_id), FOREIGN KEY(service_id) REFERENCES ai_external_services(id));
CREATE TABLE ai_service_credentials (id TEXT PRIMARY KEY, service_id TEXT NOT NULL, owner_user_id TEXT NOT NULL, encrypted_api_key TEXT NOT NULL, key_last4 TEXT, status TEXT NOT NULL DEFAULT 'active', last_test_status TEXT, last_tested_at TEXT, created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP, UNIQUE(service_id, owner_user_id), FOREIGN KEY(service_id) REFERENCES ai_external_services(id));
`;
const read=path=>readFileSync(new URL("../"+path,import.meta.url),"utf8");
function fixture(t) {
  const sqlite=new DatabaseSync(":memory:");t.after(()=>sqlite.close());
  sqlite.exec("PRAGMA foreign_keys=ON;"+legacyDDL);
  return {sqlite,db:{async batch(statements){sqlite.exec("BEGIN");try {const results=[];for(const statement of statements)results.push(await statement.run());sqlite.exec("COMMIT");return results;}catch(e){sqlite.exec("ROLLBACK");throw e;}},prepare(sql){return {all:async()=>({results:sqlite.prepare(sql).all()}),run:async()=>sqlite.prepare(sql).run(),bind(...args){return {
    first:async()=>sqlite.prepare(sql).get(...args),
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:async()=>sqlite.prepare(sql).run(...args),
  };}};}}};
}
test("0005 and 0006 apply repeatedly over observed D1 schema without altering existing tables or grants",async t=>{
  const {sqlite,db}=fixture(t);
  sqlite.exec("INSERT INTO ai_providers(id,name) VALUES ('groq','Groq'); INSERT INTO ai_provider_credentials(id,provider_id,owner_user_id,encrypted_api_key) VALUES ('fixture','groq','fixture-user','fake-ciphertext'); INSERT INTO ai_application_grants(id,app_id,owner_user_id,credential_id) VALUES ('fixture','angus','fixture-user','fixture'); INSERT INTO ai_runtime_application_grants(id,app_id,provider_id,enabled) VALUES ('fixture','angus','groq',1);");
  const schema=sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
  const saved=sqlite.prepare("SELECT * FROM ai_provider_credentials").get();
  const grant=sqlite.prepare("SELECT * FROM ai_application_grants").get();
  for(let i=0;i<2;i++) for(const path of ["migrations/0005_ai_provider_health.sql","migrations/0006_ai_provider_usage.sql"]) sqlite.exec(read(path));
  for(const entry of schema) assert.deepEqual(sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE name=?").get(entry.name),entry);
  assert.deepEqual(sqlite.prepare("SELECT * FROM ai_provider_credentials").get(),saved);
  assert.deepEqual(sqlite.prepare("SELECT * FROM ai_application_grants").get(),grant);
  const scope=await credentialScope("test-only-key"),now=Date.now();
  await recordProviderOutcome(db,{providerId:"groq",quotaScope:scope,modelId:"openai/gpt-oss-120b",status:429,retryAfter:"60"},now);
  await recordDailyUsage(db,{providerId:"groq",quotaScope:scope,modelId:"openai/gpt-oss-120b",status:429},now);
  const result=await readProviderSupervision({db,env:{GROQ_API_KEY:"test-only-key"},userId:"fixture-user",getOwnCredential:async()=>null,now});
  const model=result.connections[0].models[0];
  assert.equal(model.state,"cooldown");assert.equal(model.usage.rateLimits,1);
});
test("targeted legacy metadata repair preserves ciphertext and permits authenticated Tavily decryption",async t=>{
  const {sqlite,db}=fixture(t);
  // Foreign-key-safe fixture matches a legacy service row; a real service's
  // encrypted key is never accessed. This key is generated for the test only.
  const owner="fixture-user",secret="fixture-secret-for-testing-only-32-chars",fakeKey="test-tavily-key";
  const raw=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(secret));
  const key=await crypto.subtle.importKey("raw",raw,"AES-GCM",false,["encrypt"]);
  const iv=crypto.getRandomValues(new Uint8Array(12));
  const data=await crypto.subtle.encrypt({name:"AES-GCM",iv},key,new TextEncoder().encode(fakeKey));
  const encode=bytes=>btoa(String.fromCharCode(...new Uint8Array(bytes)));
  const cipher=encode(iv)+":"+encode(data);
  sqlite.exec("INSERT INTO ai_external_services(id,owner_user_id,source,external_id,name,review_status) VALUES ('tavily','fixture-user','builtin','tavily','Tavily','verified'); INSERT INTO ai_application_service_grants(id,app_id,service_id,enabled) VALUES ('fixture','angus','tavily',1);");
  sqlite.prepare("INSERT INTO ai_service_credentials(id,service_id,owner_user_id,encrypted_api_key,status,last_test_status) VALUES ('fixture','tavily',?,?,'active','success')").run(owner,cipher);
  const before=sqlite.prepare("SELECT * FROM ai_service_credentials").get();
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls++;assert.equal(url,"https://api.tavily.com/search");
    assert.equal(JSON.parse(options.body).api_key,fakeKey);
    return Response.json({results:[]});
  });
  const request=()=>new Request("https://example.test/api/v1/apps/angus/services/execute",{method:"POST",body:JSON.stringify({service_id:"tavily",query:"test"})});
  const env={DB:db,AI_HUB_CREDENTIAL_ENCRYPTION_KEY:secret};
  assert.equal((await handleApplicationServiceAccess(request(),env,{})).status,502);
  assert.equal(calls,0);
  assert.ok(!sqlite.prepare("PRAGMA table_info(ai_service_credentials)").all().some(c=>c.name==="encryption_version"));
  sqlite.exec(read("docs/sql/repair-legacy-service-credentials.sql"));
  const {encryption_version,...after}=sqlite.prepare("SELECT * FROM ai_service_credentials").get();
  assert.equal(encryption_version,1);assert.deepEqual(after,{...before});
  assert.equal((await handleApplicationServiceAccess(request(),env,{})).status,200);
  assert.equal(calls,1);
});

test("Gemini activation requires a new model-specific free grant, and revocation stops ANGUS",async t=>{
  const {handleProviderManagement,getActiveApplicationProviderCredential}=await import("../provider-management.js");
  const {handleAngusAICompletion}=await import("../angus-ai-completion.js");
  const {createHmac}=await import("node:crypto");
  const {sqlite,db}=fixture(t);
  for(const name of ["0005_ai_provider_health.sql","0006_ai_provider_usage.sql"]) sqlite.exec(read("migrations/"+name));
  const owner="fixture-user",env={DB:db,AI_HUB_CREDENTIAL_ENCRYPTION_KEY:"test-secret-only-at-least-32-characters",ANGUS_SERVICE_TOKEN:"test-service",GROQ_API_KEY:"fake-groq",OPENROUTER_API_KEY:"fake-openrouter",GEMINI_API_KEY:"must-not-be-used"};
  const auth={user:{localId:owner}};
  const manage=(route,method="GET",body,identity=auth)=>handleProviderManagement(new Request("https://example.test/api/v1/providers"+route,{method,...(body===undefined?{}:{body:JSON.stringify(body)})}),env,identity,{});
  const registered=await manage("/credentials","POST",{providerId:"gemini",apiKey:"fake-gemini",freeTierConfirmed:true});
  assert.equal(registered.status,201);
  const id=(await registered.json()).credential.id;
  const route="/credentials/"+id+"/apps/angus";
  assert.equal((await manage(route,"POST",{freeTierConfirmed:true})).status,409);
  sqlite.prepare("UPDATE ai_provider_credentials SET status='active',last_test_status='success' WHERE id=?").run(id);
  sqlite.prepare("INSERT INTO ai_application_grants(id,app_id,owner_user_id,credential_id) VALUES ('old','angus',?,?)").run(owner,id);
  sqlite.exec("INSERT INTO ai_runtime_application_grants(id,app_id,provider_id,enabled) VALUES ('fake','angus','gemini',1),('g','angus','groq',1),('o','angus','openrouter',1);");
  assert.equal(await getActiveApplicationProviderCredential(env,"angus","gemini"),null);
  assert.equal((await manage(route,"POST",{})).status,400);
  assert.equal((await manage(route,"POST",{freeTierConfirmed:true},{user:{localId:"other"}})).status,404);
  assert.equal((await manage(route,"POST",{freeTierConfirmed:true})).status,200);
  assert.equal(await getActiveApplicationProviderCredential(env,"angus","gemini"),"fake-gemini");
  const grant=sqlite.prepare("SELECT * FROM ai_application_grants WHERE model_id='gemini:gemini-helium'").get();
  assert.equal(grant.allow_paid,0);
  assert.equal(grant.owner_user_id,owner);
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls.push(String(url));
    if(!String(url).includes("generativelanguage.googleapis.com")) {
      assert.equal(JSON.parse(options.body).max_tokens,1200);
      return Response.json({error:{message:"quota exhausted"}},{status:429,headers:{"Retry-After":"60"}});
    }
    assert.equal(JSON.parse(options.body).generationConfig.maxOutputTokens,4096);
    assert.equal(options.headers["x-goog-api-key"],"fake-gemini");
    assert.match(url,/gemini-helium:generateContent$/);
    return Response.json({candidates:[{content:{parts:[{text:"OK"}]},finishReason:"STOP"}],usageMetadata:{promptTokenCount:10,candidatesTokenCount:2}});
  });
  const timestamp=String(Date.now()),body=JSON.stringify({message:"RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS\nVérification finale",mode:"conversation"});
  const signature=createHmac("sha256",env.ANGUS_SERVICE_TOKEN).update("angus-user\n"+timestamp+"\n"+body).digest("base64url");
  const result=await handleAngusAICompletion(new Request("https://example.test/api/v1/apps/angus/ai/complete",{method:"POST",headers:{"X-Angus-Timestamp":timestamp,"X-Angus-Signature":signature},body}),env,{},"angus-user");
  assert.equal(result.status,200);
  assert.deepEqual(await result.json(),{status:"success",content:"OK",provider:"gemini",model:"gemini-helium",fallbackUsed:true});
  assert.equal(calls.length,3);
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ai_provider_usage_daily WHERE provider_id='gemini'").get().n,1);
  sqlite.prepare("UPDATE ai_application_grants SET allow_paid=1 WHERE id=?").run(grant.id);
  assert.equal(await getActiveApplicationProviderCredential(env,"angus","gemini"),null);
  assert.equal((await manage(route,"DELETE")).status,200);
  assert.equal(await getActiveApplicationProviderCredential(env,"angus","gemini"),null);
});

test("Cloudflare native ANGUS grant is explicit, revocable and fails closed on incompatible input",async t=>{
  const {handleProviderManagement,getActiveApplicationProviderCredential}=await import("../provider-management.js");
  const {handleAngusAICompletion}=await import("../angus-ai-completion.js");
  const {WORKERS_AI_MODEL,WORKERS_AI_POOL}=await import("../free-provider-discovery.js");
  const {createHmac}=await import("node:crypto");
  const {sqlite,db}=fixture(t);
  for(const name of ["0005_ai_provider_health.sql","0006_ai_provider_usage.sql"]) sqlite.exec(read("migrations/"+name));
  let calls=0;
  const env={DB:db,ANGUS_SERVICE_TOKEN:"test-service",AI_HUB_WORKERS_AI_FREE_CONFIRMED:"true",AI:{async run(model,input){
    calls++;assert.equal(model,WORKERS_AI_MODEL);assert.equal(input.stream,false);assert.equal(input.max_tokens,4096);
    return {response:"Dossier complet",usage:{total_tokens:42,completion_tokens:5}};
  }}};
  const auth={user:{localId:"u"},aiHubSession:true};
  const manage=(method,body,identity=auth)=>handleProviderManagement(new Request("https://example.test/api/v1/providers/runtime/cloudflare/apps/angus",{method,...(body===undefined?{}:{body:JSON.stringify(body)})}),env,identity,{});
  const run=async (input={message:"RÉVISION FINALE AUTONOME",mode:"conversation"})=>{
    const timestamp=String(Date.now()),body=JSON.stringify(input);
    const signature=createHmac("sha256",env.ANGUS_SERVICE_TOKEN).update("angus-user\n"+timestamp+"\n"+body).digest("base64url");
    return handleAngusAICompletion(new Request("https://example.test/api/v1/apps/angus/ai/complete",{method:"POST",headers:{"X-Angus-Timestamp":timestamp,"X-Angus-Signature":signature},body}),env,{},"angus-user");
  };
  assert.equal((await run()).status,503);
  assert.equal((await manage("POST",{freeTierConfirmed:true},{user:{localId:"u"}})).status,403);
  assert.equal((await manage("POST",{})).status,400);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="false";
  assert.equal((await manage("POST",{freeTierConfirmed:true})).status,403);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="true";
  assert.equal((await manage("POST",{freeTierConfirmed:true})).status,200);
  assert.equal(await getActiveApplicationProviderCredential(env,"angus","cloudflare"),WORKERS_AI_POOL);
  assert.equal((await run({message:"a".repeat(25000),mode:"conversation"})).status,503);
  assert.equal((await run({message:"Analyse",mode:"image_analysis",images:[{mimeType:"image/jpeg",data:"abc"}]})).status,503);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="false";
  assert.equal((await run()).status,503);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="true";
  assert.equal(calls,0);
  const successful=await run();
  assert.equal(successful.status,200);
  assert.deepEqual(await successful.json(),{status:"success",content:"Dossier complet",provider:"cloudflare",model:WORKERS_AI_MODEL,fallbackUsed:false});
  assert.equal(sqlite.prepare("SELECT COUNT(*) AS n FROM ai_provider_usage_daily WHERE provider_id='cloudflare'").get().n,1);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="false";
  assert.equal((await manage("DELETE")).status,200);
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="true";
  assert.equal((await run()).status,503);
  assert.equal(calls,1);
});

test("AI HUB auto chat selects four free connections and respects stored cooldown and owner isolation",async t=>{
  const {default:worker}=await import("../worker.js");
  const {handleProviderManagement}=await import("../provider-management.js");
  const {WORKERS_AI_MODEL}=await import("../free-provider-discovery.js");
  const {sqlite,db}=fixture(t);
  for(const name of ["0005_ai_provider_health.sql","0006_ai_provider_usage.sql"]) sqlite.exec(read("migrations/"+name));
  const attempts=[];
  const env={DB:db,FIREBASE_API_KEY:"test",GROQ_API_KEY:"fake-groq","Ai-Hub":"fake-openrouter",AI_HUB_CREDENTIAL_ENCRYPTION_KEY:"test-secret-only-at-least-32-characters",AI_HUB_WORKERS_AI_FREE_CONFIRMED:"true",AI:{async run(model,input){
    attempts.push("cloudflare");assert.equal(model,WORKERS_AI_MODEL);assert.equal(input.max_tokens,1024);
    return {response:"OK",usage:{total_tokens:12,completion_tokens:1}};
  }}};
  const auth={user:{localId:"u"},aiHubSession:true};
  const registered=await handleProviderManagement(new Request("https://example.test/api/v1/providers/credentials",{method:"POST",body:JSON.stringify({providerId:"gemini",apiKey:"fake-gemini",freeTierConfirmed:true})}),env,auth,{});
  assert.equal(registered.status,201);
  const id=(await registered.json()).credential.id;
  sqlite.prepare("UPDATE ai_provider_credentials SET status='active',last_test_status='success' WHERE id=?").run(id);
  let owner="u";
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(String(url).includes("identitytoolkit.googleapis.com")) return Response.json({users:[{localId:owner}]});
    if(String(url).includes("api.groq.com")) attempts.push(JSON.parse(options.body).model==="openai/gpt-oss-20b"?"groq20":"groq");
    else if(String(url).includes("openrouter.ai")) attempts.push("openrouter");
    else if(String(url).includes("generativelanguage.googleapis.com")){assert.equal(options.headers["x-goog-api-key"],"fake-gemini");attempts.push("gemini");}
    else assert.fail("unknown upstream");
    return Response.json({error:{message:"quota",code:"rate_limit"}},{status:429,headers:{"Retry-After":"60"}});
  });
  const run=(routing="auto",stream=false,extra={})=>worker.fetch(new Request("https://example.test/",{method:"POST",headers:{Authorization:"Bearer firebase","Content-Type":"application/json"},body:JSON.stringify({provider:"groq",routing,stream,messages:[{role:"user",content:"Bonjour"}],...extra})}),env);
  const result=await run();
  assert.equal(result.status,200);assert.equal(result.headers.get("X-AI-HUB-Provider"),"cloudflare");assert.equal(result.headers.get("X-AI-HUB-Fallback"),"true");
  assert.deepEqual(attempts,["groq","openrouter","gemini","cloudflare"]);
  attempts.length=0;
  // All three provider/model cooldowns are now stored. No fresh calls to them.
  const second=await run("auto",true);
  assert.equal(second.status,200);assert.match(await second.text(),/data: \[DONE\]/);
  assert.deepEqual(attempts,["cloudflare"]);
  attempts.length=0;
  owner="other-user";
  const third=await run();
  assert.equal(third.status,200);assert.deepEqual(attempts,["cloudflare"]);
  attempts.length=0;
  env.AI_HUB_WORKERS_AI_FREE_CONFIRMED="false";
  const denied=await run();
  assert.equal(denied.status,502);assert.ok((await denied.json()).retryAfterMs>0);
  assert.deepEqual(attempts,["groq20"]); // a distinct, not-yet-cooled model remains eligible
});
test("New Tavily credential registers against actual owner catalog FK and tests with bearer",async t=>{
  const {handleServiceCredentialManagement,findTavilyCredential}=await import("../service-credentials.js");
  const {sqlite,db}=fixture(t);sqlite.exec(read("docs/sql/repair-legacy-service-credentials.sql"));
  const owner="new-user",env={DB:db,AI_HUB_CREDENTIAL_ENCRYPTION_KEY:"test-only-secret-at-least-32-characters"};
  const request=(suffix="",method="GET",body)=>handleServiceCredentialManagement(new Request("https://hub.example/api/v1/service-credentials/tavily"+suffix,{method,...(body===undefined?{}:{body:JSON.stringify(body)})}),env,{user:{localId:owner}},{});
  assert.equal((await request("","POST",{apiKey:"fake-free-key"})).status,201);
  const c=await findTavilyCredential(db,owner);assert.equal(c.service_id,owner+":builtin:tavily");assert.equal(c.status,"pending");assert.notEqual(c.encrypted_api_key,"fake-free-key");
  assert.equal(await findTavilyCredential(db,"other"),undefined);
  assert.equal((await (await request()).json()).credential.encrypted_api_key,undefined);
  t.mock.method(globalThis,"fetch",async(url,options)=>{assert.equal(url,"https://api.tavily.com/search");assert.equal(options.headers.Authorization,"Bearer fake-free-key");assert.equal(JSON.parse(options.body).api_key,undefined);return Response.json({results:[]});});
  assert.equal((await request("/test","POST",{})).status,200);
  assert.equal((await findTavilyCredential(db,owner)).last_test_status,"success");
  assert.equal(sqlite.prepare("SELECT count(*) AS n FROM ai_application_service_grants").get().n,0);
});

test("Managed Tavily research requires explicit free consent and honors revocation and quota",async t=>{
  const {handleServiceCredentialManagement}=await import("../service-credentials.js");
  const {handleServiceManagement}=await import("../service-management.js");
  const {sqlite,db}=fixture(t);sqlite.exec(read("docs/sql/repair-legacy-service-credentials.sql"));
  const owner="research-owner",id=owner+":builtin:tavily",env={DB:db,AI_HUB_CREDENTIAL_ENCRYPTION_KEY:"test-only-secret-at-least-32-characters"},auth={user:{localId:owner}};
  const cred=(suffix,body)=>handleServiceCredentialManagement(new Request("https://hub.example/api/v1/service-credentials/tavily"+suffix,{method:"POST",body:JSON.stringify(body)}),env,auth,{});
  const grant=(method,body)=>handleServiceManagement(new Request("https://hub.example/api/v1/services/"+encodeURIComponent(id)+"/angus-access",{method,...(body===undefined?{}:{body:JSON.stringify(body)})}),env,auth,{});
  const registry=async()=> (await (await handleApplicationServiceAccess(new Request("https://hub.example/api/v1/apps/angus/services"),env,{})).json()).managed_tavily;
  const execute=body=>handleApplicationServiceAccess(new Request("https://hub.example/api/v1/apps/angus/services/execute",{method:"POST",body:JSON.stringify({service_id:id,...body})}),env,{});
  const calls=[];let quota=false;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    assert.equal(options.headers.Authorization,"Bearer fake-free-key");
    const payload=JSON.parse(options.body);assert.equal(payload.api_key,undefined);
    calls.push({url,payload});
    if(quota)return new Response("",{status:429});
    return Response.json({results:[]});
  });
  assert.equal((await cred("",{apiKey:"fake-free-key"})).status,201);
  assert.deepEqual(await registry(),{state:"not_configured"});
  assert.equal((await grant("POST",{})).status,400);
  assert.equal((await grant("POST",{freeTierConfirmed:true})).status,409);
  assert.equal((await cred("/test",{})).status,200);
  assert.equal((await grant("POST",{freeTierConfirmed:true})).status,200);
  assert.deepEqual(await registry(),{state:"enabled",service_id:id});
  assert.equal((await execute({action:"research-search",query:"Lune",include_domains:["nasa.gov"]})).status,200);
  assert.equal(calls.at(-1).payload.max_results,3);
  assert.equal(calls.at(-1).payload.search_depth,"basic");
  assert.deepEqual(calls.at(-1).payload.include_domains,["nasa.gov"]);
  assert.equal((await execute({action:"research-extract",urls:["https://nasa.gov/moon"]})).status,200);
  assert.equal(calls.at(-1).url,"https://api.tavily.com/extract");
  assert.equal((await execute({action:"research-extract",urls:Array(4).fill("https://nasa.gov/moon")})).status,400);
  quota=true;
  assert.equal((await execute({action:"research-search",query:"Lune"})).status,429);
  quota=false;
  assert.equal((await cred("",{apiKey:"fake-free-key"})).status,201);
  assert.equal((await cred("/test",{})).status,200);
  assert.equal((await execute({action:"research-search",query:"Lune"})).status,403);
  assert.equal((await grant("POST",{freeTierConfirmed:true})).status,200);
  assert.equal((await execute({action:"research-search",query:"Lune"})).status,200);
  assert.equal((await grant("DELETE")).status,200);
  assert.deepEqual(await registry(),{state:"disabled"});
  const count=calls.length;
  assert.equal((await execute({action:"research-search",query:"Lune"})).status,403);
  assert.equal(calls.length,count);
});
