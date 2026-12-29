import test from "node:test";
import assert from "node:assert/strict";
import {createHmac} from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import {readFileSync} from "node:fs";
import worker from "../worker.js";

const origin="https://gregory-bot-dot.github.io";
const env={FIREBASE_API_KEY:"hub-project",MENU_FIREBASE_API_KEY:"menu-project",GROQ_API_KEY:"groq-test","Ai-Hub":"or-test",OPENROUTER_API_KEY:"or-test",FAMILY_HUB_SERVICE_TOKEN:"family-test",ANGUS_SERVICE_TOKEN:"angus-test",ALLOWED_ORIGINS:origin};
const completion=text=>Response.json({choices:[{message:{content:text},finish_reason:"stop"}]});
const post=(path,body,token)=>new Request("https://hub.example"+path,{method:"POST",headers:{Origin:origin,Authorization:"Bearer "+token,"Content-Type":"application/json"},body:JSON.stringify(body)});
function angusRequest(input){
  const body=JSON.stringify(input),timestamp=String(Date.now()),uid="angus-user";
  return new Request("https://hub.example/api/v1/apps/angus/ai/complete",{method:"POST",headers:{
    Authorization:"Bearer angus-test","X-Angus-User-Id":uid,"X-Angus-Timestamp":timestamp,
    "X-Angus-Signature":createHmac("sha256","angus-test").update(uid+"\n"+timestamp+"\n"+body).digest("base64url"),"Content-Type":"application/json",
  },body});
}
const grantDB={prepare(sql){return {bind(){return {first:async()=>sql.includes("ai_runtime_application_grants")?{enabled:1}:null,run:async()=>({}),all:async()=>({results:[]})};}};}};

test("Repas2 legacy Firebase and provider-less SSE payload retains OpenRouter default and fallback",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    if(String(url).includes("identitytoolkit")) {
      return String(url).includes("menu-project")?Response.json({users:[{localId:"menu-user"}]}):new Response("",{status:401});
    }
    const p=JSON.parse(options.body);calls.push(p.model);
    assert.equal(p.stream,true);
    if(p.model==="openrouter/free")return new Response("",{status:429});
    return new Response("data: "+JSON.stringify({choices:[{delta:{content:JSON.stringify([{titre:"Recette"}])}}]})+"\n\ndata: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}});
  });
  const result=await worker.fetch(post("/",{mode:"auto",messages:[{role:"user",content:"Recette"}],stream:true},"menu-token"),env);
  assert.equal(result.status,200);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"),origin);
  assert.equal(result.headers.get("X-AI-HUB-Provider"),"groq");
  assert.match(await result.text(),/Recette/);
  assert.deepEqual(calls,["openrouter/free","openai/gpt-oss-120b"]);
});

test("Family Hub service binding accepts its existing payload and returns OpenAI JSON",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls++;
    assert.match(String(url),/openrouter.ai/);
    const p=JSON.parse(options.body);
    assert.equal(p.stream,false);
    assert.match(p.messages.at(-1).content,/QUESTION :/);
    assert.match(p.messages.at(-1).content,/assistantView/);
    assert.ok(p.messages.some(m=>m.role==="system"&&m.content.includes("Family Hub")));
    return completion("Aucune échéance.");
  });
  const body={question:"Tâches à venir ?",familyContext:{assistantView:{today:"2026-12-29",upcomingTasks:[]}}};
  const result=await worker.fetch(post("/family-hub/assistant",body,"family-test"),env);
  assert.equal(result.status,200);
  assert.equal((await result.json()).choices[0].message.content,"Aucune échéance.");
  assert.equal(calls,1);
  assert.equal((await worker.fetch(post("/family-hub/assistant",body,"wrong"),env)).status,401);
  assert.equal(calls,1);
});

const good={title:"Mission",objective:"Rechercher un sujet",clarificationQuestions:[],steps:[{title:"Recherche",description:"Rechercher les sources",skillIds:["web"],dependsOn:[]}]};
test("ANGUS rejects plans its current parser would reject, then returns a compatible fallback",async t=>{
  const cases=[
    {...good,title:"   "},
    {...good,steps:[{...good.steps[0],unexpected:true}]},
    {...good,steps:[{...good.steps[0],skillIds:["not-authorized"]}]},
    {...good,steps:[{...good.steps[0],skillIds:["web","web"]}]},
    {...good,steps:[good.steps[0],{...good.steps[0],dependsOn:[0,0]}]},
    {...good,steps:[],clarificationQuestions:[""]},
    {...good,steps:[],clarificationQuestions:["1","2","3","4","5","6"]},
  ];
  let bad=cases[0];let calls=[];
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    const p=JSON.parse(options.body);calls.push(p.model);
    return completion(JSON.stringify(p.model==="openai/gpt-oss-120b"?bad:good));
  });
  for(bad of cases){
    calls=[];
    const result=await worker.fetch(angusRequest({message:"Prépare une mission",mode:"mission_plan",skills:[{id:"web",name:"Recherche"}]}),{...env,DB:grantDB});
    assert.equal(result.status,200);
    const data=await result.json();
    assert.equal(data.provider,"openrouter");
    assert.deepEqual(JSON.parse(data.content),good);
    assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free"]);
  }
});
test("ANGUS exact clarification contract remains compatible",async t=>{
  const plan={title:"Mission",objective:"Produire",clarificationQuestions:["Quel est le sujet ?"],steps:[]};
  t.mock.method(globalThis,"fetch",async()=>completion(JSON.stringify(plan)));
  const result=await worker.fetch(angusRequest({message:"Prépare une mission",mode:"mission_plan",skills:[]}),{...env,DB:grantDB});
  assert.equal(result.status,200);
  assert.deepEqual(JSON.parse((await result.json()).content),plan);
});
test("migrations 0005 and 0006 are additive with historical schema and do not alter sentinel records",()=>{
  const sqlite=new DatabaseSync(":memory:");
  try{
    for(const path of ["0001_ai_provider_management.sql","0002_ai_application_service_grants.sql","0003_ai_service_credentials.sql","0004_ai_runtime_application_grants.sql"])
      sqlite.exec(readFileSync(new URL("../migrations/"+path,import.meta.url),"utf8"));
    sqlite.exec("INSERT INTO ai_providers(provider_id,display_name,endpoint) VALUES ('test','test','https://example.test'); INSERT INTO ai_runtime_application_grants(id,app_id,provider_id,enabled) VALUES ('test','angus','test',1);");
    const previous=sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE type='table' ORDER BY name").all();
    for(let i=0;i<2;i++) for(const path of ["0005_ai_provider_health.sql","0006_ai_provider_usage.sql"])
      sqlite.exec(readFileSync(new URL("../migrations/"+path,import.meta.url),"utf8"));
    for(const row of previous) assert.deepEqual(sqlite.prepare("SELECT name,sql FROM sqlite_master WHERE name=?").get(row.name),row);
    assert.equal(sqlite.prepare("SELECT enabled FROM ai_runtime_application_grants WHERE id='test'").get().enabled,1);
    assert.equal(sqlite.prepare("SELECT display_name FROM ai_providers WHERE provider_id='test'").get().display_name,"test");
    assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='ai_provider_health'").get());
    assert.ok(sqlite.prepare("SELECT name FROM sqlite_master WHERE name='ai_provider_usage_daily'").get());
  }finally{sqlite.close();}
});
test("static site deliberately excludes server-side modules",()=>{
  const ignore=readFileSync(new URL("../.assetsignore",import.meta.url),"utf8").split(/\r?\n/);
  for(const name of ["worker.js","site-worker.js","provider-management.js","angus-ai-completion.js","ai-router.js","workers-ai-provider.js","free-provider-discovery.js","ai-provider-health.js","ai-provider-supervision.js","service-credentials.js","migrations/","tests/","docs/"]) assert.ok(ignore.includes(name),name);
  assert.ok(!ignore.includes("provider-management-ui.js"));
});
