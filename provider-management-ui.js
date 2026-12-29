(function () {
  const sidebar=document.getElementById("sidebar"), main=document.querySelector(".main");
  if(!sidebar||!main||document.getElementById("providerManager")) return;
  const panel=document.createElement("section"); panel.id="providerManager";
  panel.className="provider-manager"; panel.hidden=true;
  panel.innerHTML='<div class="provider-head"><div><h2>Fournisseurs IA</h2><p>Connexions et modèles déjà enregistrés dans AI HUB</p></div></div><div id="providerStatus" class="provider-status"></div><section class="provider-supervision" aria-labelledby="providerSupervisionTitle"><div class="provider-supervision-head"><h3 id="providerSupervisionTitle">Supervision IA</h3><button type="button" id="refreshProviderSupervision">Actualiser</button></div><p class="provider-hint">Observations AI HUB et ANGUS, sans appel aux modèles. Les quotas restants chez les fournisseurs ne sont pas connus.</p><div id="providerSupervisionStatus" class="provider-status" role="status" aria-live="polite"></div><div id="providerSupervisionContent"></div></section><section class="provider-supervision" aria-labelledby="providerDiscoveryTitle"><div class="provider-supervision-head"><h3 id="providerDiscoveryTitle">Catalogue gratuit vérifié</h3><button type="button" id="refreshProviderDiscovery">Actualiser</button></div><p class="provider-hint">Sélection revue manuellement. Aucun fournisseur du catalogue n’est activé automatiquement.</p><div id="providerDiscoveryStatus" class="provider-status" role="status" aria-live="polite"></div><div id="providerDiscoveryContent"></div></section><button type="button" id="toggleAddProvider" class="provider-add">＋ Ajouter un fournisseur</button><form id="providerCatalogForm" class="provider-form" hidden><h3>Nouveau fournisseur compatible OpenAI</h3><label>Nom du fournisseur<input name="name" maxlength="80" required placeholder="Ex. Mistral AI"></label><label>URL API complète<input name="endpoint" type="url" required placeholder="https://api.exemple.com/v1/chat/completions"></label><label>Identifiants des modèles (séparés par des virgules)<input name="models" maxlength="2000" required placeholder="model-large, model-small"></label><button type="submit">Ajouter le fournisseur</button><p class="provider-hint">Utilisez uniquement une API HTTPS publique compatible avec le format OpenAI Chat Completions. Les modèles seront enregistrés dans AI HUB.</p></form><form id="providerCredentialForm" class="provider-form"><h3>Ajouter une connexion</h3><label>Fournisseur<select name="providerId"><option value="groq">Groq</option><option value="openrouter">OpenRouter</option><option value="gemini">Google Gemini</option></select></label><label>Nom de la connexion<input name="displayName" maxlength="80" placeholder="Ex. Groq principal"></label><label>Clé API<input name="apiKey" type="password" autocomplete="off" required maxlength="4096" placeholder="Collez votre clé API"></label><label class="provider-free-confirm" hidden><input name="freeTierConfirmed" type="checkbox"> Je confirme que mon projet Google AI Studio est sur le niveau gratuit, sans compte de facturation Cloud actif.</label><button type="submit">Enregistrer la clé de façon chiffrée</button><p class="provider-hint">La clé est transmise directement au Worker, chiffrée avant stockage et jamais réaffichée. Le niveau gratuit Gemini peut utiliser les contenus pour améliorer les produits Google : ne pas y envoyer de données sensibles.</p></form><div id="providerContent"></div>';
  main.insertBefore(panel,document.getElementById("chat"));
  const form=panel.querySelector("#providerCredentialForm");
  const catalogForm=panel.querySelector("#providerCatalogForm");
  const tabBar=document.createElement("div");tabBar.className="registry-tabs";
  tabBar.setAttribute("role","group");tabBar.setAttribute("aria-label","Rubriques des fournisseurs");
  panel.querySelector(".provider-head").after(tabBar);
  const connections=document.createElement("section");connections.id="providerConnections";
  const addCredential=document.createElement("button");
  addCredential.type="button";addCredential.className="provider-add";addCredential.textContent="+ Ajouter une connexion";
  addCredential.setAttribute("aria-expanded","false");addCredential.setAttribute("aria-controls",form.id);
  form.hidden=true;
  addCredential.addEventListener("click",()=>{form.hidden=!form.hidden;addCredential.setAttribute("aria-expanded",String(!form.hidden));});
  const addProvider=panel.querySelector("#toggleAddProvider");
  addProvider.setAttribute("aria-expanded","false");addProvider.setAttribute("aria-controls",catalogForm.id);
  const actions=document.createElement("div");actions.className="registry-actions";actions.append(addCredential,addProvider);
  connections.append(actions,form,catalogForm,panel.querySelector("#providerContent"));panel.append(connections);
  const pages={
    connections:{label:"Connexions",element:connections},
    supervision:{label:"Supervision",element:panel.querySelector('[aria-labelledby="providerSupervisionTitle"]')},
    catalog:{label:"Catalogue",element:panel.querySelector('[aria-labelledby="providerDiscoveryTitle"]')}
  };
  function showProviderPage(page){
    if(!pages[page])page="connections";
    for(const [key,item] of Object.entries(pages)){
      item.element.hidden=key!==page;
      item.button.setAttribute("aria-pressed",String(key===page));
    }
  }
  for(const [key,item] of Object.entries(pages)){
    const button=document.createElement("button");button.type="button";button.textContent=item.label;
    item.button=button;button.addEventListener("click",()=>showProviderPage(key));tabBar.append(button);
  }
  window.showProviderPage=showProviderPage;showProviderPage("connections");
  const freeConfirm=form.querySelector(".provider-free-confirm");
  form.elements.providerId.addEventListener("change",()=>{freeConfirm.hidden=form.elements.providerId.value!=="gemini";});
  panel.querySelector("#toggleAddProvider").addEventListener("click",()=>{catalogForm.hidden=!catalogForm.hidden;addProvider.setAttribute("aria-expanded",String(!catalogForm.hidden));});
  catalogForm.addEventListener("submit",async event=>{
    event.preventDefault(); const button=catalogForm.querySelector('button[type="submit"]');
    const payload={name:catalogForm.elements.name.value.trim(),endpoint:catalogForm.elements.endpoint.value.trim(),models:catalogForm.elements.models.value.split(",").map(x=>x.trim()).filter(Boolean)};
    button.disabled=true; button.textContent="Ajout…";
    try{const headers=await getAuthHeaders();const response=await fetch(PROXY_URL+"/api/v1/providers",{method:"POST",headers:{"Content-Type":"application/json",Authorization:headers.Authorization},body:JSON.stringify(payload)});const result=await response.json();if(!response.ok)throw new Error(result.error||"Ajout impossible.");catalogForm.reset();catalogForm.hidden=true;addProvider.setAttribute("aria-expanded","false");document.getElementById("providerStatus").textContent="Fournisseur ajouté. Ajoutez maintenant sa clé API.";await loadProviders();}
    catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Ajouter le fournisseur";}
  });
  function escapeText(v){return String(v==null?"":v).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  const supervisionButton=panel.querySelector("#refreshProviderSupervision");
  const supervisionStatus=panel.querySelector("#providerSupervisionStatus");
  const supervisionContent=panel.querySelector("#providerSupervisionContent");
  let supervisionRequest=0;
  const formatDate=value=>Number.isFinite(value)?new Date(value).toLocaleString("fr-FR",{dateStyle:"short",timeStyle:"short"}):"—";
  const formatNumber=value=>Number.isSafeInteger(value)?value.toLocaleString("fr-FR"):"—";
  const states={cooldown:"En pause",observed_success:"Dernier appel OK",unconfirmed_after_error:"À revalider",unknown:"Non observé",unavailable:"Non disponible"};
  function renderSupervision(data) {
    return (data.connections||[]).map(connection=>{
      const models=connection.models||[];
      const totals=models.reduce((sum,m)=>{
        if(m.usage) for(const key of Object.keys(sum)) sum[key]+=Number(m.usage[key])||0;
        return sum;
      },{attempts:0,successes:0,rateLimits:0,streamStarts:0,reportedTokens:0,usageSamples:0});
      const usage=connection.usageAvailable
        ? '<div class="provider-supervision-metrics"><span><strong>'+formatNumber(totals.attempts)+'</strong> tentatives</span><span><strong>'+formatNumber(totals.successes)+'</strong> acceptées / démarrées</span><span><strong>'+formatNumber(totals.rateLimits)+'</strong> limites 429</span><span><strong>'+(totals.usageSamples?formatNumber(totals.reportedTokens):'—')+'</strong> tokens déclarés ('+formatNumber(totals.usageSamples)+' réponses)</span></div>'
        : '<p>Compteurs indisponibles : migration 0006 ou stockage D1 à vérifier.</p>';
      return '<article class="provider-supervision-card"><h4>'+escapeText(connection.name)+'</h4><p>'+escapeText((connection.labels||[]).join(" · "))+'</p>'+usage+
        (!connection.healthAvailable?'<p>État indisponible : migration 0005 ou stockage D1 à vérifier.</p>':'')+
        '<details><summary>État des modèles ('+models.length+')</summary>'+models.map(model=>{
          const state=Object.hasOwn(states,model.state)?model.state:"unknown";
          return '<div class="provider-supervision-model"><strong>'+escapeText(model.model)+'</strong><span class="provider-health-state" data-state="'+state+'">'+states[state]+'</span>'+
            (model.retryAtMs?'<p>Reprise possible après '+escapeText(formatDate(model.retryAtMs))+'</p>':'')+
            (model.lastObservedAtMs?'<p>Dernière observation : '+escapeText(formatDate(model.lastObservedAtMs))+(model.lastStatus?' · HTTP '+escapeText(model.lastStatus):'')+(model.lastError?' · '+escapeText(model.lastError):'')+(Number.isFinite(model.lastLatencyMs)?' · '+formatNumber(model.lastLatencyMs)+' ms':'')+'</p>':'')+
            (model.usage?'<p>Aujourd’hui : '+formatNumber(model.usage.attempts)+' tentatives · '+formatNumber(model.usage.rateLimits)+' limites 429</p>':'')+'</div>';
        }).join("")+'</details></article>';
    }).join("")||'<p>Aucune connexion actuelle à superviser.</p>';
  }
  async function loadSupervision(preserve=false){
    const generation=++supervisionRequest;
    supervisionButton.disabled=true;
    supervisionStatus.textContent="Lecture des dernières observations…";
    if(!preserve)supervisionContent.innerHTML="";
    const controller=new AbortController();
    const timeout=setTimeout(()=>controller.abort(),8000);
    try {
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers/supervision",{headers:{Authorization:headers.Authorization},cache:"no-store",signal:controller.signal});
      const data=await response.json();
      if(!response.ok||!data.available) throw new Error(data.error||"Supervision indisponible.");
      if(generation!==supervisionRequest) return;
      supervisionStatus.textContent="Journée UTC : "+data.dayUtc+" · état à "+formatDate(data.generatedAtMs)+(data.credentialLookupAvailable===false?" · certaines connexions n’ont pas pu être vérifiées.":"")+". Les flux sont comptés au démarrage ; les tokens non déclarés ne sont pas estimés.";
      supervisionContent.innerHTML=renderSupervision(data);
    }catch(error){
      if(generation===supervisionRequest) supervisionStatus.textContent="Actualisation impossible. Les données affichées, s’il y en a, sont anciennes.";
    }finally{
      clearTimeout(timeout);
      if(generation===supervisionRequest) supervisionButton.disabled=false;
    }
  }
  supervisionButton.addEventListener("click",()=>loadSupervision(true));
  const discoveryButton=panel.querySelector("#refreshProviderDiscovery");
  const discoveryStatus=panel.querySelector("#providerDiscoveryStatus");
  const discoveryContent=panel.querySelector("#providerDiscoveryContent");
  const discoveryLabels={prepared:"Intégration préparée",excluded:"Écarté",evaluation_only:"Évaluation uniquement",unverified:"À vérifier"};
  let discoveryGeneration=0;
  function setWorkersAIOption(enabled) {
    const option=document.getElementById("workersAIOption");
    if(!option) return;
    option.disabled=!enabled;
    option.textContent=enabled?"Workers AI — expérimental":"Workers AI — désactivé";
    // If disabled while selected, keep that selection; the server rejects it
    // explicitly until the user chooses a different provider.
  }
  function officialLink(url) {
    try {const link=new URL(url);return link.protocol==="https:"?'<a href="'+escapeText(link.href)+'" target="_blank" rel="noopener noreferrer">Source</a>':"";}catch{return "";}
  }
  let workersSnapshot=null, baseCounts=null;
  function refreshProviderCount(force=false) {
    if(!baseCounts) return;
    const status=panel.querySelector("#providerStatus");
    if(!force&&!/^\d+ fournisseur\(s\)/.test(status.textContent)) return;
    const extra=workersSnapshot&&(workersSnapshot.workersAIEnabled===true||workersSnapshot.workersAIAngusGranted===true)?1:0;
    status.textContent=(baseCounts.providers+extra)+" fournisseur(s) · "+(baseCounts.models+extra)+" modèle(s) · "+(baseCounts.credentials+extra)+" connexion(s)";
  }
  function renderWorkersConnection() {
    const content=panel.querySelector("#providerContent");
    content.querySelector("#workersAIConnection")?.remove();
    const data=workersSnapshot;
    if(!data||(!data.workersAIEnabled&&!data.workersAIAngusGranted)){refreshProviderCount();return;}
    const bound=data.workersAIEnabled===true, granted=data.workersAIAngusGranted===true, available=data.workersAIAngusGrantAvailable===true;
    const cloudflareControls='<article class="provider-card" id="workersAIConnection"><div class="provider-card-title"><strong>Cloudflare Workers AI</strong><span>'+(bound?"Actif":"Désactivé")+'</span></div><p>Workers AI natif · sans clé API</p><p>1 modèle · Llama 3.3 70B</p><div class="provider-credential"><p>ANGUS : '+(granted?(bound?"Autorisé · secours automatique":"Autorisé · service désactivé"):"Non autorisé")+'</p><p>Quota partagé avec le chat · texte uniquement.</p>'+
      (available&&(bound||granted)?(granted?"":'<label class="provider-free-confirm"><input type="checkbox" class="workers-angus-free"> Je confirme que le compte Workers est Free, sans facturation AI Gateway.</label>')+
      '<button type="button" class="workers-angus-grant">'+(granted?"Retirer l’accès ANGUS":"Autoriser ANGUS")+'</button><small class="provider-grant-feedback" role="status" aria-live="polite"></small>':(!available?'<p>Autorisation indisponible.</p>':""))+'</div></article>';
    content.querySelector(".provider-empty")?.remove();
    content.insertAdjacentHTML("beforeend",cloudflareControls);
    const card=content.querySelector("#workersAIConnection");
    refreshProviderCount();
    const grantButton=card.querySelector(".workers-angus-grant");
    grantButton?.addEventListener("click",async()=>{
      const feedback=card.querySelector(".provider-grant-feedback");
      if(!granted&&!card.querySelector(".workers-angus-free")?.checked){feedback.textContent="Confirmez le forfait gratuit.";return;}
      grantButton.disabled=true;
      feedback.textContent="Enregistrement…";
      try {
        const headers=await getAuthHeaders();
        const response=await fetch(PROXY_URL+"/api/v1/providers/runtime/cloudflare/apps/angus",{method:granted?"DELETE":"POST",headers:{Authorization:headers.Authorization,"Content-Type":"application/json"},...(granted?{}:{body:JSON.stringify({freeTierConfirmed:true})})});
        const result=await response.json();
        if(!response.ok||result.verified!==true||result.granted!==!granted) throw Error(result.error||"Autorisation non confirmée.");
        await loadDiscovery();
      }catch(error){feedback.textContent=error.message||"Impossible de modifier l’autorisation.";grantButton.disabled=false;}
    });
  }
  async function loadDiscovery(){
    const generation=++discoveryGeneration;
    discoveryButton.disabled=true;
    discoveryStatus.textContent="Lecture du catalogue…";
    discoveryContent.innerHTML="";
    const controller=new AbortController();const timeout=setTimeout(()=>controller.abort(),8000);
    try {
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers/discovery",{headers:{Authorization:headers.Authorization},cache:"no-store",signal:controller.signal});
      const data=await response.json();if(!response.ok) throw Error("Catalogue indisponible");
      if(generation!==discoveryGeneration) return;
      setWorkersAIOption(data.workersAIEnabled===true);
      discoveryStatus.textContent="Revue du "+data.reviewedOn+" · "+(data.workersAIEnabled?"Cloudflare actif · gestion dans Connexions.":"Cloudflare désactivé : forfait gratuit à confirmer.");
      workersSnapshot=data;
      renderWorkersConnection();
      discoveryContent.innerHTML='<details><summary>Voir les offres examinées</summary>' +(data.providers||[]).map(row=>
        '<article class="provider-supervision-card"><h4>'+escapeText(row.name)+'</h4><p><strong>'+escapeText(discoveryLabels[row.decision]||"À vérifier")+'</strong></p><p>'+escapeText(row.offer)+'</p><p>'+escapeText(row.condition)+'</p><p>'+officialLink(row.source)+'</p></article>'
      ).join("")+'</details>';
    }catch(error){
      if(generation===discoveryGeneration){workersSnapshot=null;renderWorkersConnection();setWorkersAIOption(false);discoveryStatus.textContent="Catalogue indisponible. Réessayez plus tard.";}
    }finally{clearTimeout(timeout);if(generation===discoveryGeneration) discoveryButton.disabled=false;}
  }
  discoveryButton.addEventListener("click",loadDiscovery);
  window.refreshFreeProviderDiscovery=loadDiscovery;
  async function loadProviders(){
    const status=document.getElementById("providerStatus"), content=document.getElementById("providerContent");
    baseCounts=null;status.textContent="Chargement…"; content.innerHTML="";
    void loadSupervision();
    void loadDiscovery();
    try{
      const headers=await getAuthHeaders();
      const response=await fetch(PROXY_URL+"/api/v1/providers",{headers:{Authorization:headers.Authorization}});
      const data=await response.json(); if(!response.ok) throw new Error(data.error||"Lecture impossible.");
      const providers=data.providers||[], models=data.models||[], credentials=[...(data.credentials||[]),...(data.runtimeCredentials||[])];
      const selector=form.elements.providerId, selected=selector.value;
      selector.innerHTML=providers.map(p=>'<option value="'+escapeText(p.id)+'">'+escapeText(p.name)+'</option>').join("");
      if(providers.some(p=>p.id===selected)) selector.value=selected;
      freeConfirm.hidden=selector.value!=="gemini";
      baseCounts={providers:providers.length,models:models.length,credentials:credentials.length};
      refreshProviderCount(true);
      content.innerHTML=providers.map(p=>{
        const related=models.filter(m=>m.provider_id===p.id), keys=credentials.filter(k=>k.provider_id===p.id);
        return '<article class="provider-card"><div class="provider-card-title"><strong>'+escapeText(p.name)+'</strong><span>'+escapeText(p.status==="active"?"Actif":p.status)+'</span></div><p>'+escapeText(p.protocol||"Protocole non défini")+'</p><p>'+related.length+' modèle(s)</p>'+keys.map(k=>'<div class="provider-credential"><p>🔑 '+escapeText(k.display_name)+' · •••• '+escapeText(k.key_last4)+' · '+escapeText(k.status)+' · '+escapeText(k.last_test_status||"jamais")+'</p>'+(k.runtime?'<button type="button" class="provider-runtime-test" data-provider-id="'+escapeText(k.provider_id)+'">Tester la connexion</button>':'<button type="button" class="provider-test" data-credential-id="'+escapeText(k.id)+'">Tester la connexion</button>')+(!["groq","openrouter","gemini"].includes(k.provider_id)||(!k.angus_granted&&(k.status!=="active"||(!k.runtime&&k.last_test_status!=="success")))?'':(k.provider_id==="gemini"?'<label class="provider-free-confirm"'+(k.angus_granted?' hidden':'')+'><input type="checkbox" class="provider-angus-free"> Je confirme que le projet Google est gratuit, sans facturation Cloud active. Les contenus envoyés peuvent servir à améliorer les produits Google.</label>':'')+'<button type="button" class="provider-angus-grant" data-credential-id="'+escapeText(k.id||"")+'" data-provider-id="'+escapeText(k.provider_id)+'" data-runtime="'+(k.runtime?'1':'0')+'" data-granted="'+(k.angus_granted?'1':'0')+'">'+(k.angus_granted?'Retirer l’accès ANGUS':'Autoriser ANGUS')+'</button><small class="provider-grant-feedback" role="status" aria-live="polite"></small>')+'<small class="provider-test-feedback" role="status" aria-live="polite"></small></div>').join("")+'</article>';
      }).join("")||'<div class="provider-empty">Aucun fournisseur enregistré. Ajoutez une connexion ci-dessus.</div>';
      renderWorkersConnection();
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
        const feedback=button.parentElement.querySelector(".provider-grant-feedback");
        const confirmFree=button.parentElement.querySelector(".provider-angus-free");
        const needsConfirm=providerId==="gemini"&&!granted;
        if(needsConfirm&&!confirmFree?.checked){
          if(feedback) feedback.textContent="Confirme le niveau gratuit Google avant d’autoriser ANGUS.";
          return;
        }
        button.disabled=true; button.textContent="Mise à jour…";
        if(feedback) feedback.textContent="Contact du Worker AI HUB…";
        try{
          const headers=await getAuthHeaders();
          const grantUrl=runtime
            ? PROXY_URL+"/api/v1/providers/runtime/"+encodeURIComponent(providerId)+"/apps/angus"
            : PROXY_URL+"/api/v1/providers/credentials/"+encodeURIComponent(credentialId)+"/apps/angus";
          const response=await fetch(grantUrl,{
            method:granted?"DELETE":"POST",
            headers:{Authorization:headers.Authorization,...(needsConfirm?{"Content-Type":"application/json"}:{})},
            ...(needsConfirm?{body:JSON.stringify({freeTierConfirmed:true})}:{})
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
          if(confirmFree){confirmFree.checked=false;confirmFree.closest("label").hidden=isGranted;}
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
      form.reset(); form.hidden=true; addCredential.setAttribute("aria-expanded","false"); freeConfirm.hidden=form.elements.providerId.value!=="gemini"; document.getElementById("providerStatus").textContent=result.credential.message||"Connexion enregistrée en attente de test.";
      await loadProviders();
    }catch(error){document.getElementById("providerStatus").textContent="Erreur : "+error.message;}
    finally{button.disabled=false;button.textContent="Enregistrer la clé de façon chiffrée";}
  });
  window.refreshProviderManager = loadProviders;
  window.providerManagerPanel = panel;
})();
