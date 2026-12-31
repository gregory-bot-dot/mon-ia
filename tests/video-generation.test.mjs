import {test} from "node:test";
import assert from "node:assert/strict";
import {handleVideoGeneration} from "../video-generation.js";
const token="hf_abcdefghijklmnop";
const auth={aiHubSession:true};
const req=(path,body={})=>new Request("https://example.test/api/v1/video/"+path,{method:"POST",body:JSON.stringify(body)});
const json=(data,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const user={type:"user",isPro:false};
const q={base:300,current:125,resetsAt:"2027-01-01T10:00:00Z",overquotaUsed:0};
const job="0123456789abcdef0123456789abcdef";
function mock({identity=user,quota=q,spaceStatus=200}={}){
 const calls=[];
 return {calls,fetcher:async(url,options)=>{
 calls.push({url,options});
 if(url.endsWith("/whoami-v2"))return json(identity);
 if(url.endsWith("/zero-gpu/quota"))return json(quota);
 if(url.endsWith("/call/v2/run"))return json({event_id:job},spaceStatus);
 if(url.endsWith("/call/run/"+job))return new Response('event: complete\ndata: []\n\n',{headers:{"content-type":"text/event-stream"}});
 throw Error("Unexpected request");
 }};
}
test("anonymous quota never invents remaining",async()=>{const m=mock();const r=await handleVideoGeneration(req("quota"),auth,{},m.fetcher);assert.deepEqual(await r.json(),{mode:"anonymous",base:120,remaining:null,resets_at:null});assert.equal(m.calls.length,0);});
test("authenticated quota maps official fields",async()=>{const m=mock();const r=await handleVideoGeneration(req("quota",{token}),auth,{},m.fetcher);assert.deepEqual(await r.json(),{mode:"free-account",base:300,remaining:125,resets_at:q.resetsAt});assert.equal(m.calls.length,2);});
test("free launch passes exact LTX schema and token only to allowlisted host",async()=>{const m=mock();const r=await handleVideoGeneration(req("start",{token,freeConfirmed:true,prompt:"Moon",duration:5,format:"portrait"}),auth,{},m.fetcher);assert.equal(r.status,202);assert.equal((await r.json()).event_id,job);const call=m.calls[2];assert.equal(call.url,"https://lightricks-ltx-2-5.hf.space/gradio_api/call/v2/run");assert.equal(call.options.headers["X-HF-Authorization"],"Bearer "+token);const params=JSON.parse(call.options.body);assert.equal(params.height,896);assert.equal(params.width,512);assert.equal(params.duration_s,5);assert.match(params.prompt,/no music/);});
test("paid, exhausted, unauthenticated and invalid requests never start GPU",async()=>{for(const opts of [{identity:{...user,isPro:true}},{quota:{...q,current:0}},{quota:{...q,base:2400}}]){const m=mock(opts);const r=await handleVideoGeneration(req("start",{token,freeConfirmed:true,prompt:"Moon",duration:5}),auth,{},m.fetcher);assert.ok(r.status>=400);assert.equal(m.calls.length,2);}const m=mock();assert.equal((await handleVideoGeneration(req("start"),{}, {},m.fetcher)).status,403);assert.equal((await handleVideoGeneration(req("result",{event_id:"../other"}),auth,{},m.fetcher)).status,400);assert.equal(m.calls.length,0);});
test("429 no retry and result is streamed",async()=>{const m=mock({spaceStatus:429});assert.equal((await handleVideoGeneration(req("start",{prompt:"Moon",duration:5}),auth,{},m.fetcher)).status,429);assert.equal(m.calls.length,1);const r=await handleVideoGeneration(req("result",{event_id:job}),auth,{},m.fetcher);assert.match(await r.text(),/event: complete/);assert.equal(m.calls.length,2);});
