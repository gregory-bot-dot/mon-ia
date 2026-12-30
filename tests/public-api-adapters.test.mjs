import test from "node:test";
import assert from "node:assert/strict";
import {DatabaseSync} from "node:sqlite";
import {readFileSync} from "node:fs";
import {PUBLIC_APIS,executePublicApi,findPublicApi,acquirePublicApi} from "../public-api-adapters.js";
import {handleServiceManagement} from "../service-management.js";
import {handleApplicationServiceAccess} from "../application-service-access.js";
function fixture(t,withMigration=true){
  const sqlite=new DatabaseSync(":memory:");t.after(()=>sqlite.close());
  sqlite.exec(readFileSync(new URL("../docs/sql/ai_external_services.sql",import.meta.url),"utf8"));
  sqlite.exec(readFileSync(new URL("../migrations/0002_ai_application_service_grants.sql",import.meta.url),"utf8"));
  if(withMigration)sqlite.exec(readFileSync(new URL("../migrations/0007_ai_public_api_limits.sql",import.meta.url),"utf8"));
  const db={prepare(sql){return {bind(...args){return {
    first:async()=>sqlite.prepare(sql).get(...args),
    all:async()=>({results:sqlite.prepare(sql).all(...args)}),
    run:async()=>({meta:{changes:Number(sqlite.prepare(sql).run(...args).changes)}})
  }},all:async()=>({results:sqlite.prepare(sql).all()})}},async batch(stmts){sqlite.exec("BEGIN");try{const results=[];for(const st of stmts)results.push(await st.run());sqlite.exec("COMMIT");return results;}catch(e){sqlite.exec("ROLLBACK");throw e;}}};
  return {sqlite,db};
}
const data={
  wikipedia:{query:{search:[{title:"Lune",snippet:"<span>Lune</span> &amp; Terre"}]}},
  wikidata:{search:[{id:"Q405",label:"Lune",description:"Satellite"}]},
  crossref:{message:{items:[{DOI:"10.1234/abc",title:["Lunar tides"],author:[{given:"A",family:"B"}]}]}},
  arxiv:'<feed xmlns="http://www.w3.org/2005/Atom"><entry><id>http://arxiv.org/abs/1234.56789v1</id><title>Moon &amp; Earth</title><published>2026-01-01</published><author><name>Test</name></author><summary>Test text</summary></entry></feed>',
  "europe-pmc":{resultList:{result:[{source:"MED",id:"1234",title:"Test"}]}},
  usgs:{features:[{id:"us1",properties:{title:"Earthquake",mag:5},geometry:{coordinates:[1,2,3]}}]},
  "nager-date":[{date:"2027-01-01",name:"New Year",nationalHoliday:true}],
  education:{results:[{description:"Vacances",start_date:"2027-02-01",end_date:"2027-02-16"},{description:"Vacances",start_date:"2027-02-01",end_date:"2027-02-16"}]},
  "api-geo":[{nom:"Ergué-Gabéric",code:"29051",centre:{coordinates:[-4,48]}}],
  frankfurter:[{base:"EUR",quote:"USD",date:"2026-12-29",rate:1.17}]
};
for(const api of PUBLIC_APIS)test(api.name+" fixed endpoint and parsed results",async t=>{
  const {db}=fixture(t);let calls=0;
  const result=await executePublicApi(db,api.id,{...api.example,url:"https://attacker.example",api_key:"never-send-this"},async (url,options)=>{
    calls++;assert.equal(new URL(url).hostname,new URL(api.endpoint).hostname);
    assert.equal(options.method,"GET");assert.equal(options.redirect,"manual");
    assert.equal(options.headers.Authorization,undefined);assert.ok(!url.includes("attacker"));assert.ok(!url.includes("never-send"));
    if(api.id==="arxiv")return new Response(data.arxiv);
    return Response.json(data[api.id]);
  });
  assert.equal(calls,1);assert.equal(result.success,true);assert.equal(result.service,api.id);assert.equal(result.results.length,1);assert.match(result.results[0].url,/^https:\/\//);
});
test("Invalid inputs fail before network and missing D1 migration fails closed",async t=>{
  const {db}=fixture(t,false);let calls=0;const fetcher=async()=>{calls++;return Response.json({})};
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"x",language:"evil.com"},fetcher),{status:400});
  await assert.rejects(executePublicApi(db,"api-geo",{postal_code:"../test"},fetcher),{status:400});
  await assert.rejects(executePublicApi(db,"education",{zone:'B" OR 1=1'},fetcher),{status:400});
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"x"},fetcher),{code:"PUBLIC_API_MIGRATION_REQUIRED"});
  assert.equal(calls,0);
});
test("One global provider lease, Wikimedia shared, arXiv cooldown and 429 no retries",async t=>{
  const {db,sqlite}=fixture(t);const release=await acquirePublicApi(db,findPublicApi("wikipedia"));
  await assert.rejects(acquirePublicApi(db,findPublicApi("wikidata")),{status:429});await release(1000);
  await assert.rejects(acquirePublicApi(db,findPublicApi("wikidata")),{status:429});
  const now=Date.now();
  await executePublicApi(db,"arxiv",{query:"moon"},async()=>new Response(data.arxiv));
  assert.ok(sqlite.prepare("SELECT available_at FROM ai_public_api_limits WHERE provider='arxiv'").get().available_at>=now+3000);
  let calls=0;await assert.rejects(executePublicApi(db,"crossref",{query:"moon"},async()=>{calls++;return new Response("",{status:429,headers:{"retry-after":"120"}})}),{status:429});
  assert.equal(calls,1);assert.ok(sqlite.prepare("SELECT available_at FROM ai_public_api_limits WHERE provider='crossref'").get().available_at>=now+120000);
});
test("Malformed or oversized responses are rejected",async t=>{
  const {db,sqlite}=fixture(t);
  await assert.rejects(executePublicApi(db,"arxiv",{query:"x"},async()=>new Response("<html>error</html>")),{status:502});
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"x"},async()=>new Response("a".repeat(513*1024))),{status:502});
  sqlite.exec("DELETE FROM ai_public_api_limits");
  await assert.rejects(executePublicApi(db,"crossref",{query:"x"},async()=>Response.json({error:"wrong"})),{status:502});
});
test("Explicit import, no duplicates, owner test and review before ANGUS grant",async t=>{
  const {db,sqlite}=fixture(t);const env={DB:db},owner="u1",auth={aiHubSession:true,user:{localId:owner}};
  const post=(path,body={},who=auth,method="POST")=>handleServiceManagement(new Request("https://hub.example/api/v1/services"+path,{method,body:JSON.stringify(body)}),env,who,{});
  const execute=body=>handleApplicationServiceAccess(new Request("https://hub.example/api/v1/apps/angus/services/execute",{method:"POST",body:JSON.stringify(body)}),env,{});
  sqlite.exec("INSERT INTO ai_external_services(id,owner_user_id,source,name,review_status) VALUES('old','u1','manual','Wikipedia','verified')");
  const importPath="/public-apis/import";
  assert.equal((await post(importPath,{}, {user:{localId:owner}})).status,403);
  const added=await (await post(importPath)).json();assert.equal(added.added,9);
  assert.equal((await (await post(importPath)).json()).added,0);
  assert.equal(sqlite.prepare("SELECT count(*) n FROM ai_application_service_grants").get().n,0);
  assert.equal(sqlite.prepare("SELECT source,review_status FROM ai_external_services WHERE id='old'").get().source,"manual");
  const id=owner+":builtin:public-api-crossref",p="/"+encodeURIComponent(id);
  assert.equal((await post(p+"/review",{status:"verified"})).status,409);
  assert.equal((await post(p+"/angus-access")).status,403);
  assert.equal((await execute({service_id:id,query:"moon"})).status,403);
  assert.equal((await post("/public-apis/test",{service_id:id},{aiHubSession:true,user:{localId:"u2"}})).status,404);
  t.mock.method(globalThis,"fetch",async()=>Response.json(data.crossref));
  assert.equal((await post("/public-apis/test",{service_id:id})).status,200);
  assert.equal((await post(p+"/review",{status:"verified"})).status,200);
  assert.equal((await post(p+"/angus-access")).status,200);
  sqlite.exec("DELETE FROM ai_public_api_limits");
  assert.equal((await execute({service_id:id,query:"moon"})).status,200);
  assert.equal((await post(p+"/angus-access",{},auth,"DELETE")).status,200);
  assert.equal((await execute({service_id:id,query:"moon"})).status,403);
});

test("Workers legacy redirect mode stays compatible and never follows upstream redirects",async t=>{
  const {db,sqlite}=fixture(t);let calls=0;
  const legacyFetch=async(_url,options)=>{
    calls++;
    if(options.redirect==="error")throw new TypeError("Invalid redirect value");
    assert.equal(options.redirect,"manual");
    return Response.json(data.wikipedia);
  };
  assert.equal((await executePublicApi(db,"wikipedia",{query:"Lune"},legacyFetch)).results[0].title,"Lune");
  sqlite.exec("DELETE FROM ai_public_api_limits");
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"Lune"},async(_url,options)=>{
    calls++;assert.equal(options.redirect,"manual");
    return new Response(null,{status:302,headers:{Location:"https://attacker.example"}});
  }),{status:502,code:"UPSTREAM_REDIRECT"});
  assert.equal(calls,2);
});
test("Network failure and upstream HTTP errors stay distinct",async t=>{
  const {db,sqlite}=fixture(t);
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"Lune"},async()=>{throw new TypeError("private debug details");}),{status:502,code:"UPSTREAM_NETWORK"});
  sqlite.exec("DELETE FROM ai_public_api_limits");
  await assert.rejects(executePublicApi(db,"wikipedia",{query:"Lune"},async()=>new Response(null,{status:403})),{status:502,code:"UPSTREAM_ERROR"});
});
