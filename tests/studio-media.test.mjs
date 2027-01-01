import {test} from "node:test";
import assert from "node:assert/strict";
import {handleStudioMedia,normalizeStock,stockVideoURL} from "../studio-media.js";
const auth={aiHubSession:true,user:{localId:"u1"}},key="abcdefghijklmno",job="a".repeat(32);
const req=(path,body={})=>new Request("https://example.test/api/v1/studio/"+path,{method:"POST",body:JSON.stringify(body)});
const json=(data,status=200,headers={})=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json",...headers}});
const pexelsURL="https://videos.pexels.com/video-files/123/123-hd_720_1280_25fps.mp4",pixabayURL="https://cdn.pixabay.com/video/2015/08/08/125-135736646_small.mp4";
const pexels={videos:[{id:123,url:"https://www.pexels.com/video/ocean-123/",user:{name:"Auteur"},duration:5,image:"https://images.pexels.com/videos/123/preview.jpg",video_files:[{file_type:"video/mp4",width:720,height:1280,link:pexelsURL},{file_type:"video/mp4",width:1920,height:3840,link:pexelsURL},{file_type:"video/mp4",width:720,height:1280,link:"https://example.test/evil.mp4"}]}]};
const pixabay={hits:[{id:125,pageURL:"https://pixabay.com/videos/id-125/",tags:"mer",user:"Auteur",duration:12,videos:{small:{url:pixabayURL,width:640,height:360,size:1030736}}}]};
function store(){const m=new Map();return {async match(k){return m.get(k)?.clone()},async put(k,r){m.set(k,r.clone())}};}
test("normalizes only compatible CDN files and keeps author/source/licence",()=>{
 assert.equal(normalizeStock("pexels",pexels)[0].video,pexelsURL);assert.equal(normalizeStock("pexels",pexels)[0].author,"Auteur");
 assert.equal(normalizeStock("pixabay",pixabay)[0].video,pixabayURL);assert.match(normalizeStock("pixabay",pixabay)[0].license,/pixabay/);
 for(const u of ["http://videos.pexels.com/video-files/test.mp4","https://videos.pexels.com.evil.test/video-files/test.mp4","https://user@videos.pexels.com/video-files/test.mp4","https://videos.pexels.com/video-files/test.mp4?token=bad","https://videos.pexels.com/video-files/../secret.mp4"])assert.equal(stockVideoURL("pexels",u),null);
});
test("stock search sends Pexels credentials only to the API, exposes quota, caches for 24 hours",async()=>{
 let calls=0;const cache=store();const fetcher=async(url,opt)=>{calls++;assert.ok(url.startsWith("https://api.pexels.com/v1/videos/search?"));assert.equal(opt.headers.Authorization,key);assert.equal(opt.redirect,"manual");return json(pexels,200,{"X-RateLimit-Remaining":"100"});};
 const b={provider:"pexels",key,query:"océan",orientation:"portrait"};
 const r=await handleStudioMedia(req("stock/search",b),{},auth,{},fetcher,cache);const result=await r.json();assert.equal(r.status,200);assert.equal(result.quota.remaining,100);assert.equal(result.items.length,1);assert.doesNotMatch(JSON.stringify(result),new RegExp(key));
 assert.equal((await (await handleStudioMedia(req("stock/search",b),{},auth,{},fetcher,cache)).json()).cached,true);assert.equal(calls,1);
});
test("Pixabay portrait toggle uses the same cached query, no batch or paid fallback",async()=>{
 const cache=store();let calls=0;const fetcher=async(url,opt)=>{calls++;assert.equal(new URL(url).hostname,"pixabay.com");assert.equal(new URL(url).searchParams.get("key"),key);assert.equal(new URL(url).searchParams.get("safesearch"),"true");assert.deepEqual(opt.headers,{});return json(pixabay);};
 const b={provider:"pixabay",key,query:"mer"};
 assert.equal((await (await handleStudioMedia(req("stock/search",{...b,orientation:"portrait"}),{},auth,{},fetcher,cache)).json()).items.length,0);
 assert.equal((await (await handleStudioMedia(req("stock/search",b),{},auth,{},fetcher,cache)).json()).items.length,1);
 assert.equal(calls,1);
});
test("no key or no authenticated session never calls provider",async()=>{
 const no=async()=>{throw Error("unexpected fetch");};
 assert.equal((await handleStudioMedia(req("stock/search",{provider:"pexels",query:"mer"}),{},auth,{},no,store())).status,409);
 assert.equal((await handleStudioMedia(req("stock/search",{provider:"pexels",key,query:"mer"}),{}, {},{},no,store())).status,403);
 assert.equal((await handleStudioMedia(req("stock/download",{provider:"pexels",url:pixabayURL}),{},auth,{},no,store())).status,400);
});
test("stock download uses fixed CDN, never passes keys or follows redirects",async()=>{
 const r=await handleStudioMedia(req("stock/download",{provider:"pixabay",url:pixabayURL,key}),{},auth,{},async(url,opts)=>{
  assert.equal(url,pixabayURL);assert.equal(opts.redirect,"manual");assert.equal(opts.headers,undefined);
  return new Response(Uint8Array.of(0,0,0,24),{headers:{"Content-Type":"video/mp4"}});
 });assert.equal(r.status,200);assert.equal((await r.arrayBuffer()).byteLength,4);
});
const vh="https://ayousanz-piper-plus-demo.hf.space",wav=vh+"/gradio_api/file=/tmp/gradio/"+"b".repeat(64)+"/audio.wav";
test("voice uses only the French public CPU endpoint and recovers WAV without resubmitting",async()=>{
 let calls=0;
 const fetcher=async(url,options)=>{
  calls++;assert.equal(options.redirect,"manual");
  if(url.endsWith("/call/synthesize_speech")){assert.deepEqual(JSON.parse(options.body),{data:["Bonjour","Multilingual (French)",0,1.0,0.4,0.5]});return json({event_id:job});}
  if(url.endsWith("/synthesize_speech/"+job))return new Response('event: complete\ndata: '+JSON.stringify([{url:wav}])+'\n\n',{headers:{"Content-Type":"text/event-stream"}});
  assert.equal(url,wav);return new Response(Uint8Array.of(1,2,3),{headers:{"Content-Type":"audio/wav"}});
 };
 assert.equal((await handleStudioMedia(req("voice/start",{text:"Bonjour"}),{},auth,{},fetcher)).status,202);
 const p=await (await handleStudioMedia(req("voice/result",{event_id:job}),{},auth,{},fetcher)).json();assert.equal(p.url,wav);
 const a=await handleStudioMedia(req("voice/download",p),{},auth,{},fetcher);assert.equal(a.headers.get("content-type"),"audio/wav");assert.equal((await a.arrayBuffer()).byteLength,3);assert.equal(calls,3);
});
test("rejects long/SSML narration, unknown voice file and invalid event",async()=>{
 let count=0;const fetcher=async()=>{count++;throw Error("unexpected");};
 for(const text of ["", "x".repeat(601),"<speak>bonjour</speak>"])assert.equal((await handleStudioMedia(req("voice/start",{text}),{},auth,{},fetcher)).status,400);
 assert.equal((await handleStudioMedia(req("voice/result",{event_id:"../other"}),{},auth,{},fetcher)).status,400);
 assert.equal((await handleStudioMedia(req("voice/download",{url:wav.replace("ayousanz-piper-plus-demo","other")}),{},auth,{},fetcher)).status,400);
 assert.equal(count,0);
});
test("profil français : débit borné pour le sujet, absence de profil préserve le payload historique",async()=>{
 let calls=0;
 const fetcher=async(url,opt)=>{calls++;assert.ok(url.endsWith("/call/synthesize_speech"));const {data}=JSON.parse(opt.body);assert.equal(data[1],"Multilingual (French)");assert.equal(data[2],0);assert.equal(data[3],calls===1?1.12:.92);assert.deepEqual(data.slice(4),[.4,.5]);return json({event_id:job});};
 for(const profile of ["calm","dynamic"])assert.equal((await handleStudioMedia(req("voice/start",{text:"Bonjour",profile}),{},auth,{},fetcher)).status,202);
 assert.equal((await handleStudioMedia(req("voice/start",{text:"Bonjour",profile:"freeform"}),{},auth,{},fetcher)).status,400);assert.equal(calls,2);
});
