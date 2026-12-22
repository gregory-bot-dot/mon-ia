(function () {
  const sidebar=document.getElementById("sidebar"), main=document.querySelector(".main");
  if(!sidebar||!main||document.getElementById("providerManager")) return;
  const nav=document.createElement("button"); nav.className="link-btn"; nav.type="button";
  nav.textContent="⚙️ Fournisseurs IA"; nav.addEventListener("click",openProviderManager);
  sidebar.insertBefore(nav,document.getElementById("sessionList"));
  const panel=document.createElement("section"); panel.id="providerManager";
  panel.className="provider-manager"; panel.hidden=true;
  panel.innerHTML='<div class="provider-head"><div><h2>Fournisseurs IA</h2><p>Catalogue centralisé AI HUB</p></div><button type="button" class="provider-close">Retour à la discussion</button></div><div id="providerStatus" class="provider-status"></div><form id="providerCredentialForm" class="provider-form"><h3>Ajouter une connexion</h3><label>Fournisseur<select name="providerId"><option value="groq">Groq</option><option value="openrouter">OpenRouter</option></select></label><label>Nom de la connexion<input name="displayName" maxlength="80" placeholder="Ex. Groq principal"></label><label>Clé API<input name="apiKey" type="password" autocomplete="off" required maxlength="4096" placeholder="Collez votre clé API"></label><button type="submit">Enregistrer la clé de façon chiffrée</button><p class="provider-hint">La clé est transmise directement au Worker, chiffrée avant stockage et jamais réaffichée.</p></form><div id="providerContent"></div>';
  main.insertBefore(panel,document.getElementById("chat"));
  panel.querySelector(".provider-close").addEventListener("click",closeProviderManager);
  const form=panel.querySelector("#providerCredentialForm");
  function escapeText(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  async function loadProviders(){
    const status=document.getElementById("providerStatus"), content=document.getElementById("providerContent");
    status.textContent="Chargement…"; content.innerHTML="";
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers",{headers:{Authorization:headers.Authorization}});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||"Lecture impossible.");
      const providers=data.providers||[], models=data.models||[], credentials=data.credentials||[];
      status.textContent=providers.length+" fournisseur(s) · "+models.length+" modèle(s) · "+credentials.length+" connexion(s)";
      content.innerHTML=providers.map(p=>{
        const related=models.filter(m=>m.provider_id===p.id), keys=credentials.filter(k=>k.provider_id===p.id);
        return '<article class="provider-card"><div class="provider-card-title"><strong>'+escapeText(p.name)+'</strong><span>'+escapeText(p.status)+'</span></div><p>'+escapeText(p.protocol||"Protocole non défini")+'</p><p>'+related.length+' modèle(s)</p>'+keys.map(k=>'<p>🔑 '+escapeText(k.display_name)+' · •••• '+escapeText(k.key_last4)+' · '+escapeText(k.status)+'</p>').join("")+'</article>';
      }).join("")||'<div class="provider-empty">Aucun fournisseur enregistré. Ajoutez une connexion ci-dessus.</div>';
    }catch(error){status.textContent="Impossible de charger : "+error.message;}
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault(); const button=form.querySelector('button[type="submit"]');
    const apiKey=form.elements.apiKey.value, providerId=form.elements.providerId.value, displayName=form.elements.displayName.value;
    if(!apiKey.trim()) return;
    form.elements.apiKey.value=""; button.disabled=true; button.textContent="Enregistrement…";
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers/credentials",{method:"POST",headers:{"Content-Type":"application/json",Authorization:headers.Authorization},body:JSON.stringify({providerId,displayName,apiKey})});
      const result=await response.json(); if(!response.ok) throw new Error(result.error||"Enregistrement impossible.");
      form.reset(); document.getElementById("providerStatus").textContent="Connexion enregistrée. La clé n’est plus conservée dans le formulaire.";
      await loadProviders();
    }catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Enregistrer la clé de façon chiffrée";}
  });
  function openProviderManager(){
    document.getElementById("welcome").style.display="none"; document.getElementById("chat").style.display="none";
    document.querySelector(".composer").style.display="none"; panel.hidden=false; loadProviders();
    if(window.innerWidth<768){sidebar.classList.remove("open");document.getElementById("overlay").classList.remove("active");}
  }
  function closeProviderManager(){
    panel.hidden=true; document.getElementById("chat").style.display=""; document.querySelector(".composer").style.display="";
    document.getElementById("welcome").style.display=document.getElementById("chat").children.length?"none":"";
  }
})();
