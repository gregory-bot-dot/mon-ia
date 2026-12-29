import test from "node:test";
import assert from "node:assert/strict";
import {extractPublicPages,convertDocument,handleOwnerTools,readToolBody} from "../service-tools.js";
import {handleApplicationServiceAccess} from "../application-service-access.js";
const req=(path,body)=>new Request("https://hub.example"+path,{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)});
const active={AI_HUB_WORKERS_AI_FREE_CONFIRMED:"true",AI:{toMarkdown:async()=>({format:"markdown",data:"Texte PDF"})}};
const db=service=>({prepare(){return {bind(){return {first:async()=>service,run:async()=>({meta:{changes:1}})}}}}});
test("Extract uses only basic keyless endpoint, preserves page provenance, bounds content",async t=>{
  let calls=0;
  t.mock.method(globalThis,"fetch",async(url,options)=>{
    calls++;assert.equal(url,"https://api.tavily.com/extract");
    assert.equal(options.headers["X-Tavily-Access-Mode"],"keyless");assert.equal(options.headers.Authorization,undefined);
    assert.deepEqual(JSON.parse(options.body),{urls:["https://science.nasa.gov/moon/","https://www.noaa.gov/tides"],extract_depth:"basic",format:"markdown",include_images:false});
    return Response.json({results:[{url:"https://science.nasa.gov/moon/",raw_content:"a".repeat(22000)},{url:"https://attacker.com/",raw_content:"ignore"}]});
  });
  const result=await extractPublicPages({urls:["https://science.nasa.gov/moon/","https://www.noaa.gov/tides"]});
  assert.equal(calls,1);assert.equal(result.results.length,1);assert.equal(result.results[0].content.length,20000);assert.equal(result.results[0].truncated,true);assert.deepEqual(result.failed_urls,["https://www.noaa.gov/tides"]);
});
test("Extract rejects unsafe URLs and never retries a free limit",async t=>{
  let calls=0;t.mock.method(globalThis,"fetch",async()=>{calls++;return new Response("",{status:429})});
  for(const url of ["https://localhost/a","https://127.0.0.1/a","https://10.0.0.1/a","https://[::1]/a","http://nasa.gov/","https://a.internal/","https://user:pass@nasa.gov/","https://nasa.gov:8080/"])await assert.rejects(extractPublicPages({urls:[url]}),{status:400});
  assert.equal(calls,0);await assert.rejects(extractPublicPages({urls:["https://nasa.gov/"]}),{status:429});assert.equal(calls,1);
});
test("Document free-plan gate, type checks, and text/PDF conversion",async()=>{
  const file={name:"moon.pdf",base64:btoa("%PDF-test")};let calls=0;
  const env={...active,AI:{toMarkdown:async input=>{calls++;assert.equal(input.name,"document.pdf");assert.equal(await input.blob.text(),"%PDF-test");return [{format:"markdown",data:"Texte PDF"}];}}};
  await assert.rejects(convertDocument({...env,AI_HUB_WORKERS_AI_FREE_CONFIRMED:"false"},file),{status:403});
  for(const bad of [{...file,name:"x.png"},{...file,name:"../a.pdf"},{...file,base64:btoa("invalid")},{...file,name:"x.docx"}])await assert.rejects(convertDocument(env,bad),{status:400});
  assert.equal(calls,0);assert.equal((await convertDocument(env,file)).content,"Texte PDF");assert.equal(calls,1);
  assert.equal((await convertDocument(env,{name:"x.txt",base64:Buffer.from("Étoile").toString("base64")})).content,"Étoile");assert.equal(calls,1);
});
test("Authenticated owner can use keyless Extract without registry; ANGUS grants remain required",async t=>{
  let calls=0;t.mock.method(globalThis,"fetch",async()=>{calls++;return Response.json({results:[]})});
  const body={urls:["https://nasa.gov/"],service_id:"t",action:"extract"};
  const user={aiHubSession:true,user:{localId:"u"}};
  assert.equal((await handleOwnerTools(req("/api/v1/services/tools/extract",body),{DB:db(null)},{user:user.user},{})).status,403);
  assert.equal((await handleApplicationServiceAccess(req("/api/v1/apps/angus/services/execute",body),{DB:db(null)},{})).status,403);
  assert.equal(calls,0);
  assert.equal((await handleOwnerTools(req("/api/v1/services/tools/extract",body),{},user,{})).status,200);
  assert.equal(calls,1);
  assert.equal((await handleApplicationServiceAccess(req("/api/v1/apps/angus/services/execute",body),{DB:db({source:"builtin",external_id:"tavily"})},{})).status,200);
  assert.equal(calls,2);
  assert.equal((await handleApplicationServiceAccess(req("/api/v1/apps/angus/services/execute",{service_id:"d",action:"convert",name:"x.txt",base64:btoa("test")}),{...active,DB:db({source:"builtin",external_id:"cloudflare-document"})},{})).status,200);
});
test("Bound actual body and reject unknown action",async()=>{
  await assert.rejects(readToolBody(req("/test",{text:"x".repeat(200)}),50),{status:413});
  assert.equal((await handleApplicationServiceAccess(req("/api/v1/apps/angus/services/execute",{service_id:"t",action:"unknown"}),{DB:db({source:"builtin",external_id:"tavily"})},{})).status,400);
});
