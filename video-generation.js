// Fixed public ZeroGPU Space: no paid provider or automatic retries.
const SPACE = "https://lightricks-ltx-2-5.hf.space";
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
  try { const raw=await request.text(); if(raw.length>12000) return reply({error:"Requête trop grande."},413); body=JSON.parse(raw); } catch { return reply({error:"Requête invalide."},400); }
  if (!body || typeof body !== "object") return reply({error:"Requête invalide."},400);
  const token=body.token || "";
  if (typeof token !== "string" || (token && !tokenPattern.test(token))) return reply({error:"Jeton Hugging Face invalide."},400);
  const hfHeaders=token ? {"X-HF-Authorization":"Bearer "+token} : {};
  const safeFetch=(url,options={})=>fetcher(url,{...options,redirect:"error",cache:"no-store"});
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
    if(path==="/api/v1/video/start") {
      const prompt=typeof body.prompt==="string"?body.prompt.trim():"";
      if(!prompt || prompt.length>2000) return reply({error:"Décris la vidéo (1 à 2000 caractères)."},400);
      if(token && body.freeConfirmed!==true) return reply({error:"Confirme le compte personnel gratuit."},400);
      const q=await quota();
      if(q.remaining===0) return reply({error:"Quota GPU épuisé.",quota:q},429);
      const duration=Number(body.duration);
      if(![1,2,3,4,5].includes(duration)) return reply({error:"Durée autorisée : 1 à 5 secondes."},400);
      const landscape=body.format==="landscape";
      const r=await safeFetch(SPACE+"/gradio_api/call/v2/run",{method:"POST",headers:{...hfHeaders,"Content-Type":"application/json"},body:JSON.stringify({
        prompt:prompt+" . Original visuals only, no music, no soundtrack, silent.", image_path:null,
        height:landscape?512:896,width:landscape?896:512,duration_s:duration,seed:42,decoder:"conv",auto_len:false,randomize_seed:false,do_enhance:false
      })});
      if(!r.ok) return reply({error:r.status===429?"Quota ou file d’attente saturée. Aucun nouvel essai automatique.":"Le Space LTX est indisponible.",provider_status:r.status},r.status===429?429:502);
      const result=await r.json();
      if(!eventPattern.test(result.event_id||"")) return reply({error:"Identifiant de génération absent. Ne relance pas immédiatement."},502);
      return reply({event_id:result.event_id,quota:q},202);
    }
    if(path==="/api/v1/video/result") {
      if(!eventPattern.test(body.event_id||"")) return reply({error:"Identifiant invalide."},400);
      const r=await safeFetch(SPACE+"/gradio_api/call/run/"+body.event_id,{headers:hfHeaders});
      if(!r.ok || !r.body) return reply({error:"Résultat indisponible. Aucun nouvel essai automatique.",provider_status:r.status},r.status===429?429:502);
      if(!(r.headers.get("content-type")||"").includes("text/event-stream")) return reply({error:"Format du résultat inattendu."},502);
      return new Response(r.body,{headers:{...cors,"Content-Type":"text/event-stream","Cache-Control":"no-store"}});
    }
    return reply({error:"Route vidéo inconnue."},404);
  } catch(e) { return reply({error:path.endsWith("/quota")||String(e.message).startsWith("Ce compte")||String(e.message).startsWith("Impossible de lire le quota")||String(e.message).startsWith("Quota fournisseur")?(/^((Impossible de lire le quota)|(Ce compte)|(Quota fournisseur))/.test(e.message)?e.message:"Quota indisponible."):"Connexion interrompue. Vérifie le statut avant de relancer."},502); }
}
