import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { spawnSync } from "node:child_process";
import assert from "node:assert/strict";

const root=resolve(import.meta.dirname,"..");
const temp=mkdtempSync(join(tmpdir(),"aihub-ui-"));
try {
  const mock=`<script>
  const mockAuth={currentUser:{getIdToken:async()=>"fixture"},onAuthStateChanged(){}};
  window.firebase={apps:[{}],initializeApp(){},auth(){return mockAuth}};
  let cloudflareGranted=true,publicImported=false,publicTested=false;
  const chatRequests=[];
  window.fetch=async (url,options={})=>{
    const path=new URL(url).pathname;
    if(path==="/"&&options.method==="POST"){
      chatRequests.push(JSON.parse(options.body));
      return Response.json({choices:[{message:{content:"OK"}}]},{headers:{"X-AI-HUB-Provider":"cloudflare","X-AI-HUB-Model":"llama-fixture","X-AI-HUB-Fallback":"true"}});
    }
    if(path.endsWith("/runtime/cloudflare/apps/angus")){
      if(options.method==="POST"){if(JSON.parse(options.body).freeTierConfirmed!==true)throw Error("missing confirmation");cloudflareGranted=true;}
      else if(options.method==="DELETE")cloudflareGranted=false;
      else throw Error("unexpected grant method");
      return Response.json({success:true,verified:true,granted:cloudflareGranted});
    }
    if(path.endsWith("/public-apis/import")){publicImported=true;return Response.json({success:true,added:10});}
    if(path.endsWith("/public-apis/test")){publicTested=true;return Response.json({success:true,result_count:5});}
    if(path==="/api/v1/services"&&publicImported)return Response.json({services:[{id:"fixture:builtin:public-api-wikipedia",source:"builtin",external_id:"public-api-wikipedia",name:"Wikipedia",category:"Recherche",auth_type:"none",review_status:"discovered",listed_health:publicTested?1:null,raw_json:'{"cost_tier":"free-tier"}'}]});
    const models=[{model:"openai/gpt-oss-120b",state:"observed_success",usage:{attempts:2,successes:2,rateLimits:0,usageSamples:0}}];
    const mock=path.endsWith("supervision")?{available:true,dayUtc:"2026-12-29",generatedAtMs:Date.now(),connections:[{name:"Groq",labels:["Clé Worker Groq"],models,usageAvailable:true,healthAvailable:true},{name:"OpenRouter",labels:["Clé Worker chat"],models,usageAvailable:true,healthAvailable:true}]}:path.endsWith("discovery")?{workersAIEnabled:true,workersAIAngusGrantAvailable:true,workersAIAngusGranted:cloudflareGranted,reviewedOn:"2026-12-29",providers:[]}:path.endsWith("providers")?{providers:[{id:"groq",name:"Groq",status:"active"},{id:"openrouter",name:"OpenRouter",status:"active"}],models:[],credentials:[],runtimeCredentials:[]}: {services:[]};
    return new Response(JSON.stringify(mock),{headers:{"Content-Type":"application/json"}});
  };
  </script>`;
  const checks=`<script>
  (async()=>{
    document.body.classList.add("authenticated");
    initializeApp();
    useWelcomeAction("auto","",false);changeProvider("auto");
    addMessageToUI("Réponds uniquement OK.","user");
    const entry=addMessageToUI("OK","assistant");entry._done=true;entry._model="groq · openai/gpt-oss-120b";refreshActions();
    const check=(ok,message)=>{if(!ok)throw Error(message);};
    const visible=el=>!!el.getClientRects().length;
    check(visible(document.getElementById("modeSelect")),"mode picker hidden");
    check(!visible(document.querySelector(".model-picker")),"auto model picker visible");
    const mode=document.getElementById("modeSelect");mode.value="vision";mode.dispatchEvent(new Event("change"));
    check(currentMode==="vision","mode picker not synchronized");
    changeProvider("openrouter");check(visible(document.querySelector(".model-picker")),"manual model hidden");changeProvider("auto");
    window.openServiceRegistry("supervision");
    await new Promise(r=>setTimeout(r,150));
    check(visible(document.querySelector("#providerSupervisionContent")),"supervision hidden");
    check(!visible(document.querySelector("#providerConnections")),"connections visible");
    check(document.querySelectorAll("#providerSupervisionContent .provider-supervision-card").length===2,"supervision mock missing");
    check(document.documentElement.scrollWidth<=innerWidth,"horizontal overflow");
    document.querySelector('#externalServicesPanel > .registry-tabs button:nth-child(2)').click();
    check(visible(document.querySelector("#registryServices")),"services hidden");
    document.querySelector("#registryAddService details").open=true;
    document.querySelector(".public-api-import").click();
    await new Promise(r=>setTimeout(r,150));
    check(publicImported,"public API import not called");
    check(!!document.querySelector("[data-public-test]"),"public API test missing");
    check(!document.querySelector("[data-review=verified]"),"unverified public API review enabled");
    document.querySelector("[data-public-test]").click();
    await new Promise(r=>setTimeout(r,150));
    check(publicTested,"public API test not called");
    check(!!document.querySelector("[data-review=verified]"),"tested public API cannot be validated");

    document.querySelector('#externalServicesPanel > .registry-tabs button:first-child').click();
    window.showProviderPage("catalog");
    check(!document.querySelector("#providerDiscoveryContent .workers-angus-grant"),"grant controls in discovery catalogue");
    window.showProviderPage("connections");
    check(visible(document.querySelector("#providerContent .workers-angus-grant")),"Cloudflare connection card missing");
    check(document.querySelector("#providerStatus").textContent.startsWith("3 fournisseur(s)"),"native provider not counted");
    check(document.querySelector(".workers-angus-grant").textContent.includes("Retirer"),"existing grant not preserved");
    document.querySelector(".workers-angus-grant").click();
    await new Promise(r=>setTimeout(r,150));
    check(!cloudflareGranted&&document.querySelector(".workers-angus-grant").textContent==="Autoriser ANGUS","Cloudflare revocation failed");
    document.querySelector(".workers-angus-grant").click();
    check(!cloudflareGranted,"grant without confirmation");
    document.querySelector(".workers-angus-free").checked=true;
    document.querySelector(".workers-angus-grant").click();
    await new Promise(r=>setTimeout(r,150));
    check(cloudflareGranted&&document.querySelector(".workers-angus-grant").textContent.includes("Retirer"),"Cloudflare grant failed");
    check(document.querySelectorAll("#workersAIConnection").length===1,"duplicate Cloudflare connection");
    check(document.documentElement.scrollWidth<=innerWidth,"connection card horizontal overflow");
    check(!visible(document.querySelector("#providerCredentialForm")),"connection form open");
    document.querySelector(".registry-actions button").click();
    check(visible(document.querySelector("#providerCredentialForm")),"connection form hidden after open");
    window.showProviderPage("supervision");
    window.closeServiceRegistry();
    check(visible(document.querySelector(".composer")),"composer not restored");
    check(!visible(document.querySelector("#externalServicesPanel")),"registry not closed");
    useWelcomeAction("auto","",false);changeProvider("auto");
    document.getElementById("prompt").value="Réponds OK.";
    await sendMessage();
    check(chatRequests.length===1&&chatRequests[0].routing==="auto"&&chatRequests[0].provider==="groq","automatic chat not opted in");
    await regenerate();
    check(chatRequests.length===2&&chatRequests[1].routing==="auto","automatic regeneration lost routing");
    lastRequest=null;
    await regenerate();
    check(chatRequests.length===3&&chatRequests[2].routing==="auto","automatic regeneration after reload lost routing");
    changeProvider("groq");
    document.getElementById("prompt").value="OK";
    await sendMessage();
    check(chatRequests.length===4&&!chatRequests[3].routing,"manual chat changed");
    document.body.dataset.testResult="PASS";
  })().catch(err=>document.body.dataset.testResult="FAIL "+err.message);
  </script>`;
  const html=readFileSync(join(root,"index.html"),"utf8")
    .replace(/<script src="https:\/\/[^"]+"><\/script>/g,"")
    .replace("<head>",`<head><base href="${pathToFileURL(root+"/").href}">`)
    .replace("<body>","<body>"+mock)
    .replace("</body>",checks+"</body>");
  const fixture=join(temp,"fixture.html");writeFileSync(fixture,html);
  const chrome=process.env.CHROME_BIN||"google-chrome";
  for(const [width,height] of [[390,844],[1280,800]]){
    const result=spawnSync(chrome,["--headless","--no-sandbox","--disable-gpu","--disable-dev-shm-usage","--disable-background-networking","--allow-file-access-from-files",`--user-data-dir=${join(temp,"profile-"+width)}`,`--window-size=${width},${height}`,"--virtual-time-budget=3000","--dump-dom",pathToFileURL(fixture).href],{encoding:"utf8",timeout:30000,maxBuffer:4*1024*1024});
    assert.equal(result.status,0,result.error?.message||result.stderr);
    assert.match(result.stdout,/data-test-result="PASS"/,result.stdout.match(/data-test-result="[^"]*"/)?.[0]||"fixture failed before checks");
    console.log(`UI smoke passed at ${width}×${height}`);
  }
}finally{rmSync(temp,{recursive:true,force:true});}
