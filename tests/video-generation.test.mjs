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
const wanHost="https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space";
const image="/9j/2Q=="; // structural JPEG marker test, not a real image
const imagePath="/tmp/gradio/"+"a".repeat(64)+"/image.jpg";
test("Wan uploads only local JPEG data and submits positional API schema",async()=>{
 const calls=[];const router=async(url,options)=>{
 calls.push({url,options});
 if(url===wanHost+"/gradio_api/upload"){assert.equal(options.body.get("files").type,"image/jpeg");return json([imagePath]);}
 if(url===wanHost+"/gradio_api/call/generate_video")return json({event_id:job});
 throw Error("Unexpected request");
 };
 const r=await handleVideoGeneration(req("start",{model:"wan",prompt:"Moon",duration:2,image}),auth,{},router);
 assert.equal(r.status,202);assert.equal((await r.json()).model,"wan");
 assert.equal(calls.length,2);
 const p=JSON.parse(calls[1].options.body);
 assert.deepEqual(p.data[0],{path:imagePath,meta:{_type:"gradio.FileData"}});
 assert.equal(p.data[2],6);assert.equal(p.data[4],2);assert.equal(calls[0].options.redirect,"manual");
});
test("Wan rejects missing or remote images, unknown engines and unsafe upstream paths",async()=>{
 let count=0;const router=async()=>{count++;return json(["/etc/passwd"]);};
 for(const body of [{model:"wan"},{model:"wan",image:"https://example.com/image.jpg"},{model:"wan",image:"YWJjZA=="},{model:"__proto__"}]){
 const r=await handleVideoGeneration(req("start",{prompt:"Moon",duration:2,...body}),auth,{},router);assert.equal(r.status,400);
 }
 assert.equal(count,0);
 const r=await handleVideoGeneration(req("start",{model:"wan",image,prompt:"Moon",duration:2}),auth,{},router);
 assert.equal(r.status,502);assert.equal(count,1);
});
test("Wan result uses correct Space and no second job",async()=>{
 const r=await handleVideoGeneration(req("result",{model:"wan",event_id:job}),auth,{},async(url,options)=>{
 assert.equal(url,wanHost+"/gradio_api/call/generate_video/"+job);
 assert.equal(options.redirect,"manual");
 return new Response("event: complete\ndata: []\n\n",{headers:{"Content-Type":"text/event-stream"}});
 });
 assert.equal(r.status,200);assert.match(await r.text(),/complete/);
});

const clipUrl=wanHost+"/gradio_api/file=/tmp/gradio/"+"b".repeat(64)+"/tmp.mp4";
test("Download forwards the caller’s HF token only to the selected Space and never starts GPU",async()=>{
 const calls=[];const bytes=Uint8Array.of(0,0,0,24,102,116,121,112);
 const r=await handleVideoGeneration(req("download",{model:"wan",url:clipUrl,token}),auth,{},async(url,options)=>{
  calls.push(url);assert.equal(url,clipUrl);assert.equal(options.redirect,"manual");assert.equal(options.headers["X-HF-Authorization"],"Bearer "+token);
  return new Response(bytes,{headers:{"Content-Type":"video/mp4"}});
 });
 assert.equal(r.status,200);assert.deepEqual(new Uint8Array(await r.arrayBuffer()),bytes);assert.equal(calls.length,1);
});
test("Download rejects arbitrary hosts, wrong model, query, traversal and unauthorized sessions",async()=>{
 let count=0;const fetcher=async()=>{count++;throw Error("Unexpected");};
 for(const url of ["https://example.com/a.mp4",clipUrl+"?x=1",clipUrl.replace("tmp.mp4","%2e%2e%2fother.mp4"),clipUrl.replace("https://","https://user@")]){
  assert.equal((await handleVideoGeneration(req("download",{model:"wan",url}),auth,{},fetcher)).status,400);
 }
 assert.equal((await handleVideoGeneration(req("download",{model:"ltx",url:clipUrl}),auth,{},fetcher)).status,400);
 assert.equal((await handleVideoGeneration(req("download",{model:"wan",url:clipUrl}),{}, {},fetcher)).status,403);
 assert.equal(count,0);
});
test("403 from provider is reported without retry or new GPU job",async()=>{
 let count=0;const r=await handleVideoGeneration(req("download",{model:"wan",url:clipUrl}),auth,{},async()=>{count++;return json({detail:"File not allowed"},403);});
 assert.equal(r.status,403);assert.equal((await r.json()).provider_status,403);assert.equal(count,1);
});

test("Diagnostic reads fixed metadata without a GPU job or upload",async()=>{
 const calls=[];const r=await handleVideoGeneration(req("diagnostic",{model:"wan",token}),auth,{},async(url,options)=>{
   calls.push(url);assert.equal(url,wanHost+"/gradio_api/info");assert.equal(options.method,undefined);assert.equal(options.redirect,"manual");
   assert.equal(options.headers["X-HF-Authorization"],"Bearer "+token);
   return json({named_endpoints:{"/generate_video":{}}});
 });
 const data=await r.json();assert.equal(data.reachable,true);assert.equal(data.endpoint_present,true);assert.equal(data.gpu_checked,false);assert.equal(calls.length,1);
});
test("Diagnostic differentiates connection refusal from interface availability",async()=>{
 for(const [status,reachable] of [[429,false],[503,false],[403,false],[200,true]]){
   let count=0;const r=await handleVideoGeneration(req("diagnostic",{model:"ltx"}),auth,{},async()=>{count++;return json({named_endpoints:{}},status);});
   const data=await r.json();assert.equal(data.provider_status,status);assert.equal(data.reachable,reachable);assert.equal(data.gpu_checked,false);assert.equal(count,1);
 }
});

const previewHost="https://r3gm-wan2-2-fp8da-aoti-preview.hf.space";
test("Wan Preview is opt-in and uses its own exact 17-argument schema with safety enabled",async()=>{
 const calls=[];const router=async(url,options)=>{
  calls.push(url);
  if(url===previewHost+"/gradio_api/upload")return json([imagePath]);
  if(url===previewHost+"/gradio_api/call/generate_video"){
   const {data}=JSON.parse(options.body);assert.equal(data.length,17);
   assert.deepEqual(data[0],{path:imagePath,meta:{_type:"gradio.FileData"}});assert.equal(data[1],null);
   assert.equal(data[3],4);assert.equal(data[5],3);assert.equal(data[13],16);assert.equal(data[15],true);assert.equal(data[16],true);return json({event_id:job});
  }
  throw Error("Unexpected request");
 };
 const r=await handleVideoGeneration(req("start",{model:"wan-preview",prompt:"Une ruelle sous la pluie",duration:3,image}),auth,{},router);
 assert.equal(r.status,202);assert.equal((await r.json()).model,"wan-preview");assert.equal(calls.length,2);
});
test("Wan Preview uses its own job and downloads only files from its fixed host",async()=>{
 const path="/gradio_api/file=/tmp/gradio/"+"a".repeat(64)+"/clip.mp4";
 let count=0;const fetcher=async(url)=>{
  ++count;assert.ok(url.startsWith(previewHost+"/gradio_api/"));
  return url.endsWith(".mp4")?new Response(Uint8Array.of(0,0,0,24),{headers:{"Content-Type":"video/mp4"}}):new Response("event: complete\ndata: []\n\n",{headers:{"Content-Type":"text/event-stream"}});
 };
 assert.equal((await handleVideoGeneration(req("result",{model:"wan-preview",event_id:job}),auth,{},fetcher)).status,200);
 assert.equal((await handleVideoGeneration(req("download",{model:"wan-preview",url:previewHost+path}),auth,{},fetcher)).status,200);
 assert.equal((await handleVideoGeneration(req("download",{model:"wan-preview",url:wanHost+path}),auth,{},fetcher)).status,400);
 assert.equal((await handleVideoGeneration(req("start",{model:"wan-preview",prompt:"test",duration:7,image}),auth,{},fetcher)).status,400);
 assert.equal(count,2);
});

test("LTX Distilled remains a distinct opt-in text model with explicit mode and silent MP4",async()=>{
 const host="https://lightricks-ltx-video-distilled.hf.space";let calls=0;
 const r=await handleVideoGeneration(req("start",{model:"ltx-distilled",prompt:"La mer",duration:4}),auth,{},async(url,options)=>{
  calls++;assert.equal(url,host+"/gradio_api/call/text_to_video");const {data}=JSON.parse(options.body);assert.equal(data.length,13);assert.match(data[0],/no soundtrack/);assert.equal(data[2],null);assert.equal(data[3],null);assert.equal(data[4],896);assert.equal(data[5],512);assert.equal(data[6],"text-to-video");assert.equal(data[7],4);assert.equal(data[12],false);return json({event_id:job});
 });
 assert.equal(r.status,202);assert.equal(calls,1);
});
test("Wan Fast bounds durations and image dimensions before submitting",async()=>{
 const host="https://multimodalart-wan2-1-fast.hf.space";const calls=[];
 const router=async(url,options)=>{
  calls.push(url);assert.ok(url.startsWith(host));
  if(url.endsWith("/upload"))return json([imagePath]);
  const {data}=JSON.parse(options.body);assert.equal(data.length,10);assert.equal(data[2],896);assert.equal(data[3],512);assert.equal(data[5],3);assert.equal(data[7],4);return json({event_id:job});
 };
 const body={model:"wan-fast",prompt:"La mer",image,imageWidth:512,imageHeight:896,duration:3};
 assert.equal((await handleVideoGeneration(req("start",{...body,duration:4}),auth,{},router)).status,400);
 assert.equal((await handleVideoGeneration(req("start",{...body,imageWidth:0}),auth,{},router)).status,400);
 assert.equal(calls.length,0);
 assert.equal((await handleVideoGeneration(req("start",body),auth,{},router)).status,202);assert.equal(calls.length,2);
});
test("new experimental model refuses a known quota below its stated reservation without GPU submission",async()=>{
 const m=mock({quota:{...q,current:50}});
 const r=await handleVideoGeneration(req("start",{model:"ltx-distilled",token,freeConfirmed:true,prompt:"Océan",duration:2}),auth,{},m.fetcher);
 assert.equal(r.status,429);assert.equal(m.calls.length,2);
});
test("LTX optimisé : endpoint public séparé, résolution modeste et génération sans audio",async()=>{
 const host="https://deeprat-ltx-video-zerogpu-optimized.hf.space";let calls=0;
 const r=await handleVideoGeneration(req("start",{model:"ltx-optimized",prompt:"Une forêt",duration:5}),auth,{},async(url,options)=>{
  calls++;assert.equal(url,host+"/gradio_api/call/text_to_video");const {data}=JSON.parse(options.body);assert.equal(data.length,14);
  assert.match(data[0],/no soundtrack/);assert.deepEqual(data.slice(2,8),[null,null,672,384,"text-to-video",5]);assert.deepEqual(data.slice(10),[false,1,false,false]);return json({event_id:job});
 });
 assert.equal(r.status,202);assert.equal(calls,1);
});
test("LTX optimisé ne démarre pas si la réservation dépasse le quota confirmé",async()=>{
 const m=mock({quota:{...q,current:40}});
 const r=await handleVideoGeneration(req("start",{model:"ltx-optimized",token,freeConfirmed:true,prompt:"Océan",duration:5}),auth,{},m.fetcher);
 assert.equal(r.status,429);assert.equal(m.calls.length,2);
});
