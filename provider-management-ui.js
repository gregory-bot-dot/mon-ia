(function () {
  const sidebar=document.getElementById("sidebar"), main=document.querySelector(".main");
  if(!sidebar||!main||document.getElementById("providerManager")) return;
  const nav=document.createElement("button"); nav.className="link-btn"; nav.type="button";
  nav.textContent="⚙️ Fournisseurs IA"; nav.addEventListener("click",openProviderManager);
  sidebar.insertBefore(nav,document.getElementById("sessionList"));
  const panel=document.createElement("section"); panel.id="providerManager";
  panel.className="provider-manager"; panel.hidden=true;
  panel.innerHTML='<div class="provider-head"><div><h2>Fournisseurs IA</h2><p>Catalogue centralisé AI HUB</p></div><button type="button" class="provider-close">Retour à la discussion</button></div><div id="providerStatus" class="provider-status"></div><button type="button" id="toggleAddProvider" class="provider-add">＋ Ajouter un fournisseur</button><form id="providerCatalogForm" class="provider-form" hidden><h3>Nouveau fournisseur compatible OpenAI</h3><label>Nom du fournisseur<input name="name" maxlength="80" required placeholder="Ex. Mistral AI"></label><label>URL API complète<input name="endpoint" type="url" required placeholder="https://api.exemple.com/v1/chat/completions"></label><label>Identifiants des modèles (séparés par des virgules)<input name="models" maxlength="2000" required placeholder="model-large, model-small"></label><button type="submit">Ajouter au catalogue</button><p class="provider-hint">Utilisez uniquement une API HTTPS publique compatible avec le format OpenAI Chat Completions. Les modèles seront ajoutés au catalogue.</p></form><form id="providerCredentialForm" class="provider-form"><h3>Ajouter une connexion</h3><label>Fournisseur<select name="providerId"><option value="groq">Groq</option><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option></select></label><label>Nom de la connexion<input name="displayName" maxlength="80" placeholder="Ex. Groq principal"></label><label>Clé API<input name="apiKey" type="password" autocomplete="off" required maxlength="4096" placeholder="Collez votre clé API"></label><label class="provider-free-confirm" hidden><input name="freeTierConfirmed" type="checkbox"> Je confirme que mon projet Google AI Studio est sur le niveau gratuit, sans compte de facturation Cloud actif.</label><button type="submit">Enregistrer la clé de façon chiffrée</button><p class="provider-hint">La clé est transmise directement au Worker, chiffrée avant stockage et jamais réaffichée. Le niveau gratuit Gemini peut utiliser les contenus pour améliorer les produits Google : ne pas y envoyer de données sensibles.</p></form><div id="providerContent"></div>';
  main.insertBefore(panel,document.getElementById("chat"));
  panel.querySelector(".provider-close").addEventListener("click",closeProviderManager);
  const form=panel.querySelector("#providerCredentialForm");
  const catalogForm=panel.querySelector("#providerCatalogForm");
  const freeConfirm=form.querySelector(".provider-free-confirm");
  form.elements.providerId.addEventListener("change",()=>{freeConfirm.hidden=form.elements.providerId.value!=="gemini";});
  panel.querySelector("#toggleAddProvider").addEventListener("click",()=>{catalogForm.hidden=!catalogForm.hidden;});
  catalogForm.addEventListener("submit",async event=>{
    event.preventDefault(); const button=catalogForm.querySelector('button[type="submit"]');
    const payload={name:catalogForm.elements.name.value.trim(),endpoint:catalogForm.elements.endpoint.value.trim(),models:catalogForm.elements.models.value.split(",").map(x=>x.trim()).filter(Boolean)};
    button.disabled=true; button.textContent="Ajout…";
    try{const headers=await getAuthHeaders();const response=await fetch(PROXY_URL+"/api/v1/providers",{method:"POST",headers:{"Content-Type":"application/json",Authorization:headers.Authorization},body:JSON.stringify(payload)});const result=await response.json();if(!response.ok)throw new Error(result.error||"Ajout impossible.");catalogForm.reset();catalogForm.hidden=true;document.getElementById("providerStatus").textContent="Fournisseur ajouté au catalogue. Ajoutez maintenant sa clé API.";await loadProviders();}
    catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Ajouter au catalogue";}
  });
  function escapeText(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  async function loadProviders(){
    const status=document.getElementById("providerStatus"), content=document.getElementById("providerContent");
    status.textContent="Chargement…"; content.innerHTML="";
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers",{headers:{Authorization:headers.Authorization}});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||"Lecture impossible.");
      const providers=data.providers||[], models=data.models||[], credentials=data.credentials||[];
      const selector=form.elements.providerId, selected=selector.value;
      selector.innerHTML=providers.map(p=>'<option value="'+escapeText(p.id)+'">'+escapeText(p.name)+'</option>').join("");
      if(providers.some(p=>p.id===selected)) selector.value=selected;
      freeConfirm.hidden=selector.value!=="gemini";
      status.textContent=providers.length+" fournisseur(s) · "+models.length+" modèle(s) · "+credentials.length+" connexion(s)";
      content.innerHTML=providers.map(p=>{
        const related=models.filter(m=>m.provider_id===p.id), keys=credentials.filter(k=>k.provider_id===p.id);
        return '<article class="provider-card"><div class="provider-card-title"><strong>'+escapeText(p.name)+'</strong><span>'+escapeText(p.status)+'</span></div><p>'+escapeText(p.protocol||"Protocole non défini")+'</p><p>'+related.length+' modèle(s)</p>'+keys.map(k=>'<div class="provider-credential"><p>🔑 '+escapeText(k.display_name)+' · •••• '+escapeText(k.key_last4)+' · '+escapeText(k.status)+' · test : '+escapeText(k.last_test_status||"jamais")+'</p><button type="button" class="provider-test" data-credential-id="'+escapeText(k.id)+'">Tester la connexion</button></div>').join("")+'</article>';
      }).join("")||'<div class="provider-empty">Aucun fournisseur enregistré. Ajoutez une connexion ci-dessus.</div>';
      content.querySelectorAll(".provider-test").forEach(button=>button.addEventListener("click",async()=>{
        const credentialId=button.dataset.credentialId; button.disabled=true; button.textContent="Test en cours…";
        try{const headers=await getAuthHeaders();const response=await fetch(PROXY_URL+"/api/v1/providers/credentials/"+encodeURIComponent(credentialId)+"/test",{method:"POST",headers:{Authorization:headers.Authorization}});const result=await response.json();if(!response.ok)throw new Error(result.message||result.error||"Test échoué.");status.textContent=result.message;await loadProviders();}
        catch(error){status.textContent="Test : "+error.message;await loadProviders();}
      }));
    }catch(error){status.textContent="Impossible de charger : "+error.message;}
  }
  form.addEventListener("submit",async event=>{
    event.preventDefault(); const button=form.querySelector('button[type="submit"]');
    const apiKey=form.elements.apiKey.value, providerId=form.elements.providerId.value, displayName=form.elements.displayName.value;
    if(!apiKey.trim()) return;
    form.elements.apiKey.value=""; button.disabled=true; button.textContent="Enregistrement…";
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers/credentials",{method:"POST",headers:{"Content-Type":"application/json",Authorization:headers.Authorization},body:JSON.stringify({providerId,displayName,apiKey,freeTierConfirmed:form.elements.freeTierConfirmed.checked})});
      const result=await response.json(); if(!response.ok) throw new Error(result.error||"Enregistrement impossible.");
      form.reset(); freeConfirm.hidden=form.elements.providerId.value!=="gemini"; document.getElementById("providerStatus").textContent=result.credential.message||"Connexion enregistrée en attente de test.";
      await loadProviders();
    }catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Enregistrer la clé de façon chiffrée";}
  });
  function openProviderManager(){
    const servicesPanel=document.getElementById("externalServicesPanel"); if(servicesPanel) servicesPanel.hidden=true;
    document.getElementById("welcome").style.display="none"; document.getElementById("chat").style.display="none";
    document.querySelector(".composer").style.display="none"; panel.hidden=false; loadProviders();
    if(window.innerWidth<768){sidebar.classList.remove("open");document.getElementById("overlay").classList.remove("active");}
  }
  function closeProviderManager(){
    panel.hidden=true; document.getElementById("chat").style.display=""; document.querySelector(".composer").style.display="";
    document.getElementById("welcome").style.display=document.getElementById("chat").children.length?"none":"";
  }
})();
