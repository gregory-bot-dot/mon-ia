// Fixed public ZeroGPU Spaces: no paid provider or automatic retries.
const MODELS = Object.freeze({
  ltx: {host:"https://lightricks-ltx-2-5.hf.space",submit:"/gradio_api/call/v2/run",result:"/gradio_api/call/run/",endpoint:"/run"},
  wan: {host:"https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space",submit:"/gradio_api/call/generate_video",result:"/gradio_api/call/generate_video/",endpoint:"/generate_video"},
  "wan-preview": {host:"https://r3gm-wan2-2-fp8da-aoti-preview.hf.space",submit:"/gradio_api/call/generate_video",result:"/gradio_api/call/generate_video/",endpoint:"/generate_video"},
  "ltx-distilled": {host:"https://lightricks-ltx-video-distilled.hf.space",submit:"/gradio_api/call/text_to_video",result:"/gradio_api/call/text_to_video/",endpoint:"/text_to_video"},
  "ltx-optimized": {host:"https://deeprat-ltx-video-zerogpu-optimized.hf.space",submit:"/gradio_api/call/text_to_video",result:"/gradio_api/call/text_to_video/",endpoint:"/text_to_video"},
  "wan-fast": {host:"https://multimodalart-wan2-1-fast.hf.space",submit:"/gradio_api/call/generate_video",result:"/gradio_api/call/generate_video/",endpoint:"/generate_video"}
});
const MAX_IMAGE_BYTES=600000;
function imageBytes(value){
  if(typeof value!=="string"||value.length>800000||!value.length||! /^[A-Za-z0-9+/]+={0,2}$/.test(value))return null;
  try{
    const raw=atob(value);
    if(raw.length>MAX_IMAGE_BYTES||raw.length<4||raw.charCodeAt(0)!==255||raw.charCodeAt(1)!==216||raw.charCodeAt(raw.length-2)!==255||raw.charCodeAt(raw.length-1)!==217)return null;
    const bytes=new Uint8Array(raw.length);for(let i=0;i<raw.length;i++)bytes[i]=raw.charCodeAt(i);return bytes;
  }catch{return null;}
}
const HUB = "https://huggingface.co";
const FREE_SECONDS = 300;
const tokenPattern = /^hf_[A-Za-z0-9]{10,250}$/;
const eventPattern = /^[a-f0-9]{32}$/i;
export async function handleVideoGeneration(request, auth, cors, fetcher = fetch) {
  const reply = (data,status=200) => new Response(JSON.stringify(data), {status,headers:{...cors,"Content-Type":"application/json","Cache-Control":"no-store"}});
  if (auth.aiHubSession !== true) return reply({error:"Session AI HUB requise."},403);
  const path = new URL(request.url).pathname;
  if (request.method !== "POST") return reply({error:"Méthode non autorisée."},405);
  let body;
  try { const raw=await request.text(); if(raw.length>820000) return reply({error:"Requête trop grande."},413); body=JSON.parse(raw); } catch { return reply({error:"Requête invalide."},400); }
  if (!body || typeof body !== "object") return reply({error:"Requête invalide."},400);
  const token=body.token || "";
  if (typeof token !== "string" || (token && !tokenPattern.test(token))) return reply({error:"Jeton Hugging Face invalide."},400);
  const modelId=body.model===undefined?"ltx":body.model;
  if(typeof modelId!=="string" || !Object.hasOwn(MODELS,modelId))return reply({error:"Moteur non autorisé."},400);
  const model=MODELS[modelId];
  const hfHeaders=token ? {"X-HF-Authorization":"Bearer "+token} : {};
  const safeFetch=(url,options={})=>fetcher(url,{...options,redirect:"manual",cache:"no-store"});
  async function quota() {
    if (!token) return {mode:"anonymous",base:120,remaining:null,resets_at:null};
    const headers={Authorization:"Bearer "+token};
    const [identity, q]=await Promise.all([
      safeFetch(HUB+"/api/whoami-v2",{headers}),
      safeFetch(HUB+"/api/spaces/zero-gpu/quota",{headers})
    ]);
    if(!identity.ok || !q.ok) throw new Error("Impossible de lire le quota. Vérifie le jeton et sa permission Billing > Read billing usage and payment method status.");
    const user=await identity.json(), data=await q.json();
    if(user.type!=="user" || user.isPro!==false || data.base!==FREE_SECONDS || (data.overquotaUsed!=null && data.overquotaUsed!==0))
      throw new Error("Ce compte n'est pas confirmé gratuit. Génération refusée.");
    if(typeof data.current!=="number" || !Number.isFinite(data.current) || data.current<0 || data.current>data.base)
      throw new Error("Quota fournisseur invalide.");
    return {mode:"free-account",base:data.base,remaining:data.current,resets_at:typeof data.resetsAt==="string"?data.resetsAt:null};
  }
  try {
    if(path==="/api/v1/video/quota") return reply(await quota());
    if(path==="/api/v1/video/diagnostic") {
      // Read only API metadata. Do not call /run, upload images or submit a GPU job.
      let r;
      try{r=await safeFetch(model.host+"/gradio_api/info",{headers:hfHeaders,signal:AbortSignal.timeout?.(8000)});}
      catch{return reply({model:modelId,reachable:false,provider_status:null,endpoint_present:null,checked_at:new Date().toISOString(),gpu_checked:false});}
      let available=null;
      if(r.ok&&(r.headers.get("content-type")||"").includes("json")){
        try{const data=await r.json();available=Object.hasOwn(data.named_endpoints||{},model.endpoint);}catch{available=null;}
      }else await r.body?.cancel().catch(()=>{});
      return reply({model:modelId,reachable:r.ok,provider_status:r.status,endpoint_present:available,checked_at:new Date().toISOString(),gpu_checked:false});
    }
    if(path==="/api/v1/video/start") {
      const prompt=typeof body.prompt==="string"?body.prompt.trim():"";
      if(!prompt || prompt.length>2000) return reply({error:"Décris la vidéo (1 à 2000 caractères)."},400);
      if(token && body.freeConfirmed!==true) return reply({error:"Confirme le compte personnel gratuit."},400);
      const q=await quota();
      if(q.remaining===0) return reply({error:"Quota GPU épuisé.",quota:q},429);
      const duration=Number(body.duration),maxDuration=modelId==="wan-fast"?3:5;
      if(!Number.isInteger(duration)||duration<1||duration>maxDuration) return reply({error:"Durée autorisée : 1 à "+maxDuration+" secondes."},400);
      // DeepRat's public duration function estimates 30–120 GPU seconds at 30 fps.
      // Use a modest 384×672 single-pass resolution and round reservation up.
      const optimizedReserve=Math.max(30,Math.min(120,Math.ceil((duration*30*.4*(1+384*672/1e6*.3)+10)*1.15)));
      const reserve=modelId==="ltx-optimized"?optimizedReserve:modelId==="ltx-distilled"?60:modelId==="wan-fast"?(duration>2?75:60):0;
      if(reserve&&q.remaining!==null&&q.remaining<reserve)return reply({error:"Quota GPU insuffisant pour la réservation estimée de ce moteur ("+reserve+" s). Aucun calcul lancé.",quota:q},429);
      const landscape=body.format==="landscape";
      const fullPrompt=prompt+" . Original visuals only, no music, no soundtrack, silent.";
      let payload;
      if(modelId==="wan"||modelId==="wan-preview"||modelId==="wan-fast"){
        const bytes=imageBytes(body.image);
        if(!bytes)return reply({error:"Une image JPEG valide de 600 Ko maximum est requise."},400);
        let dims;
        if(modelId==="wan-fast"){
          const w=Number(body.imageWidth),h=Number(body.imageHeight);
          if(!Number.isInteger(w)||!Number.isInteger(h)||w<1||h<1||w>960||h>960)return reply({error:"Dimensions de l’image invalides."},400);
          // Keep the source aspect ratio, bounded to 896px and multiples of 32.
          const scale=Math.min(896/Math.max(w,h),Math.sqrt(512*896/(w*h)));
          dims=[h,w].map(n=>Math.max(128,Math.min(896,Math.round(n*scale/32)*32)));
        }
        const upload=new FormData();
        upload.append("files",new Blob([bytes],{type:"image/jpeg"}),"image.jpg");
        const uploaded=await safeFetch(model.host+"/gradio_api/upload",{method:"POST",headers:hfHeaders,body:upload});
        if(!uploaded.ok)return reply({error:"Import de l’image refusé par le moteur.",provider_status:uploaded.status},uploaded.status===429?429:502);
        const files=await uploaded.json();
        if(!Array.isArray(files)||files.length!==1||typeof files[0]!=="string"||! /^\/tmp\/gradio\/[a-f0-9]{64}\/image\.jpg$/.test(files[0]))
          return reply({error:"Chemin de l’image non reconnu. Génération non lancée."},502);
        const file={path:files[0],meta:{_type:"gradio.FileData"}};
        if(modelId==="wan") payload={data:[file,fullPrompt,6,"blurry, distorted, text, logo",duration,1,1,42,false]};
        else if(modelId==="wan-fast") payload={data:[file,fullPrompt,dims[0],dims[1],"blurry, distorted, text, logo",duration,1,4,42,false]};
        else payload={data:[file,null,fullPrompt,4,"blurry, distorted, text, logo",duration,1,1,42,false,6,"UniPCMultistep",3,16,true,true,true]};
      } else if(modelId==="ltx-optimized"){
        payload={data:[fullPrompt,"blurry, distorted, text, logo",null,null,landscape?384:672,landscape?672:384,"text-to-video",duration,9,42,false,1,false,false]};
      } else if(modelId==="ltx-distilled"){
        payload={data:[fullPrompt,"blurry, distorted, text, logo",null,null,landscape?512:896,landscape?896:512,"text-to-video",duration,9,42,false,1,false]};
      } else {
        payload={prompt:fullPrompt,image_path:null,height:landscape?512:896,width:landscape?896:512,duration_s:duration,seed:42,decoder:"conv",auto_len:false,randomize_seed:false,do_enhance:false};
      }
      const r=await safeFetch(model.host+model.submit,{method:"POST",headers:{...hfHeaders,"Content-Type":"application/json"},body:JSON.stringify(payload)});
      if(!r.ok) return reply({error:r.status===429?"Quota ou file d’attente saturée. Aucun nouvel essai automatique.":"Le générateur est indisponible.",provider_status:r.status},r.status===429?429:502);
      const result=await r.json();
      if(!eventPattern.test(result.event_id||"")) return reply({error:"Identifiant de génération absent. Ne relance pas immédiatement."},502);
      return reply({event_id:result.event_id,model:modelId,quota:q},202);
    }
    if(path==="/api/v1/video/download") {
      // Only a provider-returned MP4 URL on the selected, fixed Space may be
      // retrieved. Forward the same caller-supplied HF authorization, never
      // service credentials; do not follow redirects or try another file path.
      let url;
      try{url=new URL(body.url);}catch{return reply({error:"Lien vidéo invalide."},400);}
      if(url.origin!==model.host||url.username||url.password||url.search||url.hash||!/^\/gradio_api\/file=\/tmp\/gradio\/[a-f0-9]{64}\/[a-zA-Z0-9_.-]+\.mp4$/.test(url.pathname))
        return reply({error:"Lien vidéo non autorisé."},400);
      const r=await safeFetch(url.href,{headers:hfHeaders});
      if(!r.ok||!r.body){
        await r.body?.cancel().catch(()=>{});
        const detail=r.status===403?"Le générateur refuse l’accès au fichier (HTTP 403). Il peut avoir retiré le fichier ou son autorisation.":r.status===404||r.status===410?"Le fichier n’est plus disponible chez le générateur.":"Téléchargement indisponible chez le générateur (HTTP "+r.status+").";
        return reply({error:detail+" Aucun nouveau calcul lancé.",provider_status:r.status},r.status===403?403:r.status===404||r.status===410?410:502);
      }
      const type=(r.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();
      const size=Number(r.headers.get("content-length")),max=25*1024*1024;
      if(!["video/mp4","application/octet-stream"].includes(type)||size>max){
        await r.body.cancel().catch(()=>{});return reply({error:"Fichier MP4 incompatible ou trop volumineux."},502);
      }
      // Stream without buffering a full clip on the free worker.
      let received=0;const limiter=new TransformStream({transform(chunk,controller){received+=chunk.byteLength;if(received>max)throw Error("Fichier trop volumineux.");controller.enqueue(chunk);}});
      return new Response(r.body.pipeThrough(limiter),{headers:{...cors,"Content-Type":"video/mp4","Cache-Control":"no-store","X-Content-Type-Options":"nosniff"}});
    }
    if(path==="/api/v1/video/result") {
      if(!eventPattern.test(body.event_id||"")) return reply({error:"Identifiant invalide."},400);
      const r=await safeFetch(model.host+model.result+body.event_id,{headers:hfHeaders});
      if(!r.ok || !r.body) return reply({error:"Résultat indisponible. Aucun nouvel essai automatique.",provider_status:r.status},r.status===429?429:502);
      if(!(r.headers.get("content-type")||"").includes("text/event-stream")) return reply({error:"Format du résultat inattendu."},502);
      return new Response(r.body,{headers:{...cors,"Content-Type":"text/event-stream","Cache-Control":"no-store"}});
    }
    return reply({error:"Route vidéo inconnue."},404);
  } catch(e) { return reply({error:path.endsWith("/quota")||String(e.message).startsWith("Ce compte")||String(e.message).startsWith("Impossible de lire le quota")||String(e.message).startsWith("Quota fournisseur")?(/^((Impossible de lire le quota)|(Ce compte)|(Quota fournisseur))/.test(e.message)?e.message:"Quota indisponible."):"Connexion interrompue. Vérifie le statut avant de relancer."},502); }
}
