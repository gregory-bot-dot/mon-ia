(function () {
  const sidebar=document.getElementById("sidebar"), main=document.querySelector(".main");
  if(!sidebar||!main||document.getElementById("providerManager")) return;
  const panel=document.createElement("section"); panel.id="providerManager";
  panel.className="provider-manager"; panel.hidden=true;
  panel.innerHTML='<div class="provider-head"><div><h2>Fournisseurs IA</h2><p>Connexions et modèles déjà enregistrés dans AI HUB</p></div></div><div id="providerStatus" class="provider-status"></div><button type="button" id="toggleAddProvider" class="provider-add">＋ Ajouter un fournisseur</button><form id="providerCatalogForm" class="provider-form" hidden><h3>Nouveau fournisseur compatible OpenAI</h3><label>Nom du fournisseur<input name="name" maxlength="80" required placeholder="Ex. Mistral AI"></label><label>URL API complète<input name="endpoint" type="url" required placeholder="https://api.exemple.com/v1/chat/completions"></label><label>Identifiants des modèles (séparés par des virgules)<input name="models" maxlength="2000" required placeholder="model-large, model-small"></label><button type="submit">Ajouter le fournisseur</button><p class="provider-hint">Utilisez uniquement une API HTTPS publique compatible avec le format OpenAI Chat Completions. Les modèles seront enregistrés dans AI HUB.</p></form><form id="providerCredentialForm" class="provider-form"><h3>Ajouter une connexion</h3><label>Fournisseur<select name="providerId"><option value="groq">Groq</option><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option></select></label><label>Nom de la connexion<input name="displayName" maxlength="80" placeholder="Ex. Groq principal"></label><label>Clé API<input name="apiKey" type="password" autocomplete="off" required maxlength="4096" placeholder="Collez votre clé API"></label><label class="provider-free-confirm" hidden><input name="freeTierConfirmed" type="checkbox"> Je confirme que mon projet Google AI Studio est sur le niveau gratuit, sans compte de facturation Cloud actif.</label><button type="submit">Enregistrer la clé de façon chiffrée</button><p class="provider-hint">La clé est transmise directement au Worker, chiffrée avant stockage et jamais réaffichée. Le niveau gratuit Gemini peut utiliser les contenus pour améliorer les produits Google : ne pas y envoyer de données sensibles.</p></form><div id="providerContent"></div>';
  main.insertBefore(panel,document.getElementById("chat"));
  const form=panel.querySelector("#providerCredentialForm");
  const catalogForm=panel.querySelector("#providerCatalogForm");
  const freeConfirm=form.querySelector(".provider-free-confirm");
  form.elements.providerId.addEventListener("change",()=>{freeConfirm.hidden=form.elements.providerId.value!=="gemini";});
  panel.querySelector("#toggleAddProvider").addEventListener("click",()=>{catalogForm.hidden=!catalogForm.hidden;});
  catalogForm.addEventListener("submit",async event=>{
    event.preventDefault(); const button=catalogForm.querySelector('button[type="submit"]');
    const payload={name:catalogForm.elements.name.value.trim(),endpoint:catalogForm.elements.endpoint.value.trim(),models:catalogForm.elements.models.value.split(",").map(x=>x.trim()).filter(Boolean)};
    button.disabled=true; button.textContent="Ajout…";
    try{const headers=await getAuthHeaders();const response=await fetch(PROXY_URL+"/api/v1/providers",{method:"POST",headers:{"Content-Type":"application/json",Authorization:headers.Authorization},body:JSON.stringify(payload)});const result=await response.json();if(!response.ok)throw new Error(result.error||"Ajout impossible.");catalogForm.reset();catalogForm.hidden=true;document.getElementById("providerStatus").textContent="Fournisseur ajouté. Ajoutez maintenant sa clé API.";await loadProviders();}
    catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Ajouter le fournisseur";}
  });
  function escapeText(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  async function loadProviders(){
    const status=document.getElementById("providerStatus"), content=document.getElementById("providerContent");
    status.textContent="Chargement…"; content.innerHTML="";
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers",{headers:{Authorization:headers.Authorization}});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||"Lecture impossible.");
      const providers=data.providers||[], models=data.models||[], credentials=[...(data.credentials||[]),...(data.runtimeCredentials||[])];
      const selector=form.elements.providerId, selected=selector.value;
      selector.innerHTML=providers.map(p=>'<option value="'+escapeText(p.id)+'">'+escapeText(p.name)+'</option>').join("");
      if(providers.some(p=>p.id===selected)) selector.value=selected;
      freeConfirm.hidden=selector.value!=="gemini";
      status.textContent=providers.length+" fournisseur(s) · "+models.length+" modèle(s) · "+credentials.length+" connexion(s)";
      content.innerHTML=providers.map(p=>{
        const related=models.filter(m=>m.provider_id===p.id), keys=credentials.filter(k=>k.provider_id===p.id);
        return '<article class="provider-card"><div class="provider-card-title"><strong>'+escapeText(p.name)+'</strong><span>'+escapeText(p.status)+'</span></div><p>'+escapeText(p.protocol||"Protocole non défini")+'</p><p>'+related.length+' modèle(s)</p>'+keys.map(k=>'<div class="provider-credential"><p>🔑 '+escapeText(k.display_name)+' · •••• '+escapeText(k.key_last4)+' · '+escapeText(k.status)+' · '+escapeText(k.last_test_status||"jamais")+'</p>'+(k.runtime?'<button type="button" class="provider-runtime-test" data-provider-id="'+escapeText(k.provider_id)+'">Tester la connexion</button>':'<button type="button" class="provider-test" data-credential-id="'+escapeText(k.id)+'">Tester la connexion</button>')+(!["groq","openrouter"].includes(k.provider_id)||k.status!=="active"||(!k.runtime&&k.last_test_status!=="success")?'':'<button type="button" class="provider-angus-grant" data-credential-id="'+escapeText(k.id||"")+'" data-provider-id="'+escapeText(k.provider_id)+'" data-runtime="'+(k.runtime?'1':'0')+'" data-granted="'+(k.angus_granted?'1':'0')+'">'+(k.angus_granted?'Retirer l’accès ANGUS':'Autoriser ANGUS')+'</button><small class="provider-grant-feedback" role="status" aria-live="polite"></small>')+'<small class="provider-test-feedback" role="status" aria-live="polite"></small></div>').join("")+'</article>';
      }).join("")||'<div class="provider-empty">Aucun fournisseur enregistré. Ajoutez une connexion ci-dessus.</div>';
      content.querySelectorAll(".provider-test").forEach(button=>button.addEventListener("click",async()=>{
        const credentialId=button.dataset.credentialId; button.disabled=true; button.textContent="Test en cours…";
        let message="";
        try{
          const headers=await getAuthHeaders();
          const response=await fetch(PROXY_URL+"/api/v1/providers/credentials/"+encodeURIComponent(credentialId)+"/test",{method:"POST",headers:{Authorization:headers.Authorization}});
          const result=await response.json();
          if(!response.ok||!result.success) throw new Error(result.message||result.error||"Test échoué (HTTP "+response.status+").");
          message="Succès : "+(result.message||"Connexion valide.")+" · "+(result.model||"");
        }catch(error){
          message="Échec du test : "+(error&&error.message?error.message:String(error));
        }
        await loadProviders();
        status.textContent=message;
        const refreshedButton=[...content.querySelectorAll(".provider-test")].find(item=>item.dataset.credentialId===credentialId);
        const feedback=refreshedButton&&refreshedButton.parentElement.querySelector(".provider-test-feedback");
        if(feedback) feedback.textContent=message;
      }));
      content.querySelectorAll(".provider-runtime-test").forEach(button=>button.addEventListener("click",async()=>{
        const providerId=button.dataset.providerId, feedback=button.parentElement.querySelector(".provider-test-feedback");
        button.disabled=true; button.textContent="Test en cours…";
        if(feedback) feedback.textContent="Test de connexion en cours…";
        try{
          const headers=await getAuthHeaders();
          const response=await fetch(PROXY_URL+"/api/v1/providers/runtime/"+encodeURIComponent(providerId)+"/test",{method:"POST",headers:{Authorization:headers.Authorization}});
          const result=await response.json();
          if(!response.ok||!result.success) throw new Error(result.message||result.error||"Test échoué (HTTP "+response.status+").");
          const message="Succès : "+(result.message||"Connexion valide.")+" · "+(result.model||providerId);
          status.textContent=message;
          if(feedback) feedback.textContent=message;
        }catch(error){
          const message="Échec du test : "+(error&&error.message?error.message:String(error));
          status.textContent=message;
          if(feedback) feedback.textContent=message;
        }finally{button.disabled=false;button.textContent="Tester la connexion";}
      }));
      content.querySelectorAll(".provider-angus-grant").forEach(button=>button.addEventListener("click",async(event)=>{
        event.preventDefault(); event.stopPropagation();
        const credentialId=button.dataset.credentialId, providerId=button.dataset.providerId, runtime=button.dataset.runtime==="1", granted=button.dataset.granted==="1";
        button.disabled=true; button.textContent="Mise à jour…";
        const feedback=button.parentElement.querySelector(".provider-grant-feedback");
        if(feedback) feedback.textContent="Contact du Worker AI HUB…";
        try{
          const headers=await getAuthHeaders();
          const grantUrl=runtime
            ? PROXY_URL+"/api/v1/providers/runtime/"+encodeURIComponent(providerId)+"/apps/angus"
            : PROXY_URL+"/api/v1/providers/credentials/"+encodeURIComponent(credentialId)+"/apps/angus";
          const response=await fetch(grantUrl,{
            method:granted?"DELETE":"POST",
            headers:{Authorization:headers.Authorization}
          });
          const result=await response.json();
          if(!response.ok) throw new Error(result.error||"Modification impossible.");
          const check=await fetch(PROXY_URL+"/api/v1/providers",{headers:{Authorization:headers.Authorization}});
          const data=await check.json();
          if(!check.ok) throw new Error(data.error||"Vérification impossible.");
          const saved=runtime
            ? (data.runtimeCredentials||[]).find(item=>item.provider_id===providerId)
            : (data.credentials||[]).find(item=>item.id===credentialId);
          const isGranted=!!(saved&&saved.angus_granted);
          if(isGranted===granted) throw new Error("Le Worker a répondu, mais la liste ne confirme pas le nouvel état de l’autorisation.");
          button.dataset.granted=isGranted?"1":"0";
          button.textContent=isGranted?"Retirer l’accès ANGUS":"Autoriser ANGUS";
          const message=isGranted?"Accès ANGUS autorisé et vérifié.":"Accès ANGUS retiré et vérifié.";
          status.textContent=message;
          if(feedback) feedback.textContent=message;
        }catch(error){
          const message="ÉCHEC ANGUS : "+(error&&error.message?error.message:String(error));
          status.textContent=message;
          if(feedback) feedback.textContent=message;
          button.textContent=granted?"Retirer l’accès ANGUS":"Autoriser ANGUS";
        }finally{button.disabled=false;}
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
  window.refreshProviderManager = loadProviders;
  window.providerManagerPanel = panel;
})();
