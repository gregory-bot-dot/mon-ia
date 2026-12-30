// AI HUB — registre manuel unifié des fournisseurs et services API.
(()=>{"use strict";
const sidebar=document.getElementById("sidebar"),main=document.querySelector(".main");
if(!sidebar||!main||document.getElementById("externalServicesPanel"))return;
const API_BASE="https://ai-hub-proxy.pasquet-gregory.workers.dev";
const nav=document.createElement("button");nav.type="button";nav.className="link-btn";nav.textContent="🌐 Services API";sidebar.insertBefore(nav,document.getElementById("sessionList"));
const panel=document.createElement("section");panel.id="externalServicesPanel";panel.className="external-services";panel.hidden=true;
panel.innerHTML=`
<section class="service-section" id="tiktokVideoTest" style="border:1px solid #36506f;">
<h3>🧪 Test temporaire — transcription vidéo TikTok</h3>
<p>Colle ici le lien de la publication TikTok. AI HUB récupérera la vidéo en 720p via DrummerDuck, puis l’enverra à Groq Whisper. Limite : 25 Mo.</p>
<form class="tiktok-video-test-form">
<label>Lien de la publication TikTok<textarea name="video_url" rows="3" required placeholder="https://www.tiktok.com/@compte/video/..."></textarea></label>
<button type="submit">Transcrire la vidéo</button>
<p class="tiktok-video-test-status" role="status" aria-live="polite">Prêt.</p>
<div class="tiktok-video-test-result" hidden>
<h4>Transcription complète</h4><pre class="tiktok-video-test-text" style="white-space:pre-wrap;overflow-wrap:anywhere;"></pre>
<h4>Segments horodatés</h4><div class="tiktok-video-test-segments"></div>
</div>
</form>
</section>
<section class="service-section" id="registryContentTools">
<h3>Lecture de pages et documents</h3>
<details class="tavily-setup">
<summary>Configurer ma connexion Tavily</summary>
<form class="tavily-setup-form manual-service-form">
<p class="tavily-setup-status" role="status" aria-live="polite">Vérification de la connexion…</p>
<label>Clé API Tavily<input type="password" name="apiKey" autocomplete="new-password" maxlength="4096" placeholder="Clé de ton compte gratuit"></label>
<label><input name="free_confirmed" type="checkbox"> Mon compte Tavily est gratuit et les dépassements payants sont désactivés.</label>
<button type="submit">Enregistrer la clé</button>
<button type="button" class="tavily-setup-test">Tester la connexion</button>
<a href="https://app.tavily.com/" target="_blank" rel="noopener noreferrer">Ouvrir mon compte Tavily</a>
</form>
</details>
<form class="content-extract-form manual-service-form">
<label>Page web publique<input type="url" name="url" required placeholder="https://…"></label>
<p class="service-form-hint">Tavily Extract · accès gratuit sans clé, limité. Ne colle pas de lien privé.</p>
<label>Mode<select name="mode"><option value="keyless">Sans clé (gratuit, limité)</option><option value="registered-free">Ma connexion Tavily gratuite</option></select></label>
<label class="extract-free-confirm" hidden><input type="checkbox" name="free_confirmed"> Je confirme que mon compte Tavily est gratuit et que les dépassements payants sont désactivés.</label>
<button type="submit">Extraire le contenu</button>
<p class="content-tool-status" role="status" aria-live="polite"></p>
<pre class="content-tool-result" hidden style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto"></pre>
<button type="button" class="content-tool-copy" hidden>Copier le texte</button>
</form>
<form class="content-document-form manual-service-form">
<label>Document PDF, DOCX, TXT ou MD (2 Mo max)<input name="file" type="file" accept=".pdf,.docx,.txt,.md" required></label>
<p class="service-form-hint">Le fichier est envoyé à AI HUB pour conversion. Les PDF et DOCX sont traités par Cloudflare ; pas de stockage dans AI HUB. Les scans ne sont pas pris en charge.</p>
<button type="submit">Lire le document</button>
<button type="button" class="content-register">Ajouter la lecture de documents aux services ANGUS</button>
<p class="content-tool-status" role="status" aria-live="polite"></p>
<pre class="content-tool-result" hidden style="white-space:pre-wrap;overflow-wrap:anywhere;max-height:24rem;overflow:auto"></pre>
<button type="button" class="content-tool-copy" hidden>Copier le texte</button>
</form>
</section>
<header class="external-services-head"><div><h2>Services API</h2><p>Ajoute et gère ici tes fournisseurs IA et tes outils externes.</p></div><button type="button" class="external-services-back">Retour à la discussion</button></header>
<section class="service-section" id="registryProviders"><div id="providerManagerMount"></div></section>
<section class="service-section" id="registryAddService">
<details><summary>Catalogue public — 10 premières API</summary>
<p>Importe les connecteurs sans clé. Chaque API doit être testée, ses conditions vérifiées, puis autorisée pour ANGUS individuellement.</p>
<button type="button" class="public-api-import">Importer les 10 API</button>
<p class="public-api-import-status" role="status" aria-live="polite"></p>
</details><details><summary>+ Ajouter un outil ou une API</summary><form class="manual-service-form">
<label>Nom du service<input name="name" maxlength="160" required placeholder="Ex. Open-Meteo"></label>
<label>Catégorie<input name="category" maxlength="100" placeholder="Ex. Météo, recherche, géolocalisation"></label>
<label>Adresse de l'API<input name="endpoint" type="url" placeholder="https://api.exemple.com/..."></label>
<label>Site officiel<input name="website_url" type="url" placeholder="https://exemple.com"></label>
<label>Documentation<input name="documentation_url" type="url" placeholder="https://exemple.com/docs"></label>
<label>Description<textarea name="description" rows="2" maxlength="1200" placeholder="À quoi sert cette API ?"></textarea></label>
<label>Authentification<select name="auth_type"><option value="none">Aucune clé</option><option value="api_key">Clé API</option><option value="bearer">Bearer token</option><option value="oauth">OAuth</option><option value="other">Autre / à préciser</option></select></label>
<label>Coût<select name="cost_tier"><option value="free">Gratuit</option><option value="free-tier">Gratuit avec limites</option><option value="paid">Payant</option><option value="unknown">À vérifier</option></select></label>
<label class="service-key-label" hidden>Clé ou jeton API<input name="apiKey" type="password" maxlength="4096" autocomplete="new-password" placeholder="La clé sera chiffrée dans AI HUB"></label>
<button type="submit">Enregistrer le service</button><p class="service-form-hint">Les clés ne sont jamais réaffichées. Chaque nouveau service passe par une validation avant de pouvoir être autorisé pour ANGUS.</p>
</form></details></section>
<section class="service-section" id="registryServices"><div class="external-services-list-head"><div><h3>Services enregistrés</h3><p>Outils déjà ajoutés et connexions disponibles.</p></div><button type="button" class="external-services-refresh">Actualiser</button></div><input class="external-services-search" type="search" placeholder="Rechercher un service…" aria-label="Rechercher un service"><p class="external-services-status" role="status" aria-live="polite">Prêt.</p><div class="external-services-list"></div></section>`;
main.insertBefore(panel,document.getElementById("chat"));
const providerPanel=document.getElementById("providerManager");if(providerPanel){providerPanel.hidden=false;panel.querySelector("#providerManagerMount").appendChild(providerPanel);}
const registryNav=document.createElement("div");registryNav.className="registry-tabs";registryNav.setAttribute("role","group");registryNav.setAttribute("aria-label","Rubriques des services API");
const registryHead=panel.querySelector(".external-services-head");
panel.prepend(registryHead);registryHead.after(registryNav);
const registryPages={
  providers:{label:"Fournisseurs IA",elements:[panel.querySelector("#registryProviders")]},
  services:{label:"Services externes",elements:[panel.querySelector("#registryServices"),panel.querySelector("#registryAddService")]},
  tools:{label:"Outils",elements:[panel.querySelector("#registryContentTools"),panel.querySelector("#tiktokVideoTest")]}
};
function showRegistryPage(page){
  for(const [key,item] of Object.entries(registryPages)){
    item.elements.forEach(element=>element.hidden=key!==page);
    item.button.setAttribute("aria-pressed",String(key===page));
  }
  panel.scrollTop=0;
}
for(const [key,item] of Object.entries(registryPages)){
  const button=document.createElement("button");button.type="button";button.textContent=item.label;item.button=button;
  button.addEventListener("click",()=>showRegistryPage(key));registryNav.append(button);
}
panel.append(panel.querySelector("#registryServices"),panel.querySelector("#registryAddService"),panel.querySelector("#registryContentTools"),panel.querySelector("#tiktokVideoTest"));
showRegistryPage("providers");
const status=panel.querySelector(".external-services-status"),list=panel.querySelector(".external-services-list"),form=panel.querySelector("#registryAddService .manual-service-form"),keyLabel=form.querySelector(".service-key-label"),authSelect=form.elements.auth_type,searchInput=panel.querySelector(".external-services-search");let services=[];
const esc=v=>String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));
const safeUrl=v=>{try{const u=new URL(String(v||""));return u.protocol==="https:"?u.href:"";}catch{return "";}};
async function request(path,options={}){if(typeof getAuthHeaders!=="function")throw new Error("Authentification AI HUB indisponible.");const auth=await getAuthHeaders(),response=await fetch(API_BASE+path,{...options,headers:{...auth,...(options.headers||{})}});const raw=await response.text();let data;try{data=raw?JSON.parse(raw):{};}catch{throw new Error("Réponse invalide du Worker (HTTP "+response.status+").");}if(!response.ok)throw new Error(data.error||("Erreur HTTP "+response.status+"."));return data;}
const tavilySetup=panel.querySelector(".tavily-setup"),tavilyForm=tavilySetup.querySelector("form"),tavilyStatus=tavilyForm.querySelector(".tavily-setup-status"),tavilySave=tavilyForm.querySelector('button[type="submit"]'),tavilyTest=tavilyForm.querySelector(".tavily-setup-test");
const publicImport=panel.querySelector(".public-api-import"),publicImportStatus=panel.querySelector(".public-api-import-status");
publicImport.addEventListener("click",async()=>{
  publicImport.disabled=true;publicImportStatus.textContent="Import en cours…";
  try{const data=await request("/api/v1/services/public-apis/import",{method:"POST"});publicImportStatus.textContent=data.added+" API ajoutée(s). Les entrées existantes sont conservées.";await loadServices();}
  catch(error){publicImportStatus.textContent=error.message;}finally{publicImport.disabled=false;}
});
async function testPublicApi(button){
  button.disabled=true;const output=button.closest(".external-services-card").querySelector(".public-api-test-status");
  output.textContent="Test en cours…";
  try{const data=await request("/api/v1/services/public-apis/test",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({service_id:button.dataset.publicTest})});await loadServices();status.textContent="Test réussi : "+data.result_count+" résultat(s).";}
  catch(error){output.textContent=error.message;button.disabled=false;}
}
async function refreshTavilySetup(){
  try{const data=await request("/api/v1/service-credentials/tavily"),c=data.credential;
    tavilyStatus.textContent=!c?"Aucune clé enregistrée dans AI HUB.":c.status==="active"&&c.last_test_status==="success"?"Connexion active et testée · •••• "+c.key_last4:"Clé enregistrée · test nécessaire.";
  }catch(error){tavilyStatus.textContent=error.message;}
}
tavilySetup.addEventListener("toggle",()=>{if(tavilySetup.open)refreshTavilySetup();});
async function withTavilySetup(action){
  if(!tavilyForm.elements.free_confirmed.checked){tavilyStatus.textContent="Confirme le compte gratuit sans dépassements payants.";return;}
  tavilySave.disabled=tavilyTest.disabled=true;
  try{await action();}catch(error){tavilyStatus.textContent=error.message;}finally{tavilySave.disabled=tavilyTest.disabled=false;}
}
tavilyForm.addEventListener("submit",event=>{event.preventDefault();withTavilySetup(async()=>{
  const apiKey=tavilyForm.elements.apiKey.value.trim();if(!apiKey)throw new Error("Saisis ta clé Tavily.");
  const data=await request("/api/v1/service-credentials/tavily",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apiKey})});
  tavilyForm.elements.apiKey.value="";tavilyStatus.textContent=data.message;await loadServices();
});});
tavilyTest.addEventListener("click",()=>withTavilySetup(async()=>{
  tavilyStatus.textContent="Test en cours…";
  const data=await request("/api/v1/service-credentials/tavily/test",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});
  tavilyStatus.textContent=data.message;await loadServices();
}));
const extractForm=panel.querySelector(".content-extract-form"),documentForm=panel.querySelector(".content-document-form");
function connectContentTool(form,run){
  const button=form.querySelector('button[type="submit"]'),status=form.querySelector(".content-tool-status"),result=form.querySelector(".content-tool-result"),copy=form.querySelector(".content-tool-copy");
  copy.addEventListener("click",async()=>{try{await navigator.clipboard.writeText(result.textContent);status.textContent="Texte copié.";}catch{status.textContent="Copie automatique indisponible : sélectionne le texte.";}});
  form.addEventListener("submit",async event=>{
    event.preventDefault();button.disabled=true;result.hidden=copy.hidden=true;result.textContent="";status.textContent="Lecture en cours…";
    try{const data=await run();result.textContent=data.text;result.hidden=copy.hidden=!data.text;status.textContent=data.message;}
    catch(error){status.textContent=error.message;}finally{button.disabled=false;}
  });
}
extractForm.elements.mode.addEventListener("change",()=>{
  const selected=extractForm.elements.mode.value==="registered-free";
  extractForm.querySelector(".extract-free-confirm").hidden=!selected;
  extractForm.elements.free_confirmed.required=selected;
  extractForm.elements.free_confirmed.checked=false;
});
connectContentTool(extractForm,async()=>{
  const data=await request("/api/v1/services/tools/extract",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({urls:[extractForm.elements.url.value.trim()],mode:extractForm.elements.mode.value,free_confirmed:extractForm.elements.free_confirmed.checked})});
  const rows=data.results||[];
  return {text:rows.map(row=>[row.title,row.url,row.content,row.truncated?"[Extrait limité]":""].filter(Boolean).join("\n")).join("\n\n"),message:rows.length?"Lecture terminée.":"Aucun contenu accessible ; aucun nouvel essai automatique."};
});
connectContentTool(documentForm,async()=>{
  const file=documentForm.elements.file.files[0];if(!file||file.size>2*1024*1024)throw new Error("Choisis un fichier de 2 Mo maximum.");
  const base64=await new Promise((resolve,reject)=>{const reader=new FileReader();reader.onload=()=>resolve(String(reader.result).split(",")[1]);reader.onerror=()=>reject(new Error("Lecture du fichier impossible."));reader.readAsDataURL(file);});
  const data=await request("/api/v1/services/tools/document",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:file.name,base64})});
  return {text:data.content,message:data.truncated?"Texte extrait (limité à 100 000 caractères).":"Lecture terminée."};
});
documentForm.querySelector(".content-register").addEventListener("click",async event=>{
  const button=event.currentTarget,status=documentForm.querySelector(".content-tool-status");button.disabled=true;
  try{await request("/api/v1/services/tools/register-document",{method:"POST"});status.textContent="Service ajouté. Ouvre Services externes puis Autoriser ANGUS si souhaité.";await loadServices();}
  catch(error){status.textContent=error.message;}finally{button.disabled=false;}
});
const videoTestForm=panel.querySelector(".tiktok-video-test-form"),videoTestStatus=panel.querySelector(".tiktok-video-test-status"),videoTestResult=panel.querySelector(".tiktok-video-test-result"),videoTestText=panel.querySelector(".tiktok-video-test-text"),videoTestSegments=panel.querySelector(".tiktok-video-test-segments");
const formatVideoTime=value=>{const seconds=Math.max(0,Math.floor(Number(value)||0));return String(Math.floor(seconds/60)).padStart(2,"0")+":"+String(seconds%60).padStart(2,"0");};
videoTestForm.addEventListener("submit",async event=>{event.preventDefault();const button=videoTestForm.querySelector('button[type="submit"]'),videoUrl=videoTestForm.elements.video_url.value.trim();if(!videoUrl)return;button.disabled=true;button.textContent="Transcription en cours…";videoTestStatus.textContent="Téléchargement de la vidéo puis transcription par Groq Whisper…";videoTestResult.hidden=true;videoTestSegments.replaceChildren();videoTestText.textContent="";try{const result=await request("/tiktok/transcribe-video-test",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({video_url:videoUrl})});videoTestText.textContent=result.text||"Aucun texte reconnu.";const segments=Array.isArray(result.segments)?result.segments:[];if(segments.length){segments.forEach(segment=>{const line=document.createElement("p");line.textContent=formatVideoTime(segment.start)+"–"+formatVideoTime(segment.end)+"  "+segment.text;videoTestSegments.appendChild(line);});}else{videoTestSegments.textContent="Aucun segment horodaté renvoyé.";}videoTestResult.hidden=false;videoTestStatus.textContent="Transcription terminée · "+(result.model||"Groq Whisper")+" · "+(Number(result.video_size||0)/1024/1024).toFixed(1)+" Mo reçus.";}catch(error){videoTestStatus.textContent="Échec du test : "+error.message;}finally{button.disabled=false;button.textContent="Transcrire la vidéo";}});

function render(){const term=searchInput.value.trim().toLocaleLowerCase("fr"),visible=services.filter(x=>[x.name,x.category,x.description].some(v=>String(v||"").toLocaleLowerCase("fr").includes(term)));if(!visible.length){list.innerHTML='<p class="external-services-empty">'+(services.length?"Aucun résultat.":"Aucun service enregistré pour le moment.")+"</p>";return;}
list.innerHTML=visible.map(item=>{let raw={};try{raw=JSON.parse(item.raw_json||"{}");}catch{}const tavily=item.source==="builtin"&&item.external_id==="tavily",managed=raw.angus_research_enabled===1&&raw.angus_research_credential_id===item.credential?.id;const endpoint=safeUrl(raw.endpoint)||safeUrl(raw.api_url)||"",docs=safeUrl(item.documentation_url)||safeUrl(item.website_url),review=item.review_status||"verified",label=review==="verified"?"Vérifié":review==="rejected"?"Écarté":"À vérifier",cred=item.credential,credText=cred?"Clé enregistrée · fin "+esc(cred.key_last4)+" · "+esc(cred.status)+" · test : "+esc(cred.last_test_status):((item.auth_type&&item.auth_type!=="none")?"Clé non renseignée":"Sans clé API"),reviewActions=review==="discovered"?'<button type="button" data-review="verified" data-id="'+esc(item.id)+'">Valider</button><button type="button" data-review="rejected" data-id="'+esc(item.id)+'">Écarter</button>':"",accessActions=review==="verified"?'<button type="button" data-access="'+(Number(item.angus_enabled)===1?"revoke":"grant")+'" data-id="'+esc(item.id)+'">'+(Number(item.angus_enabled)===1?"Retirer l’accès ANGUS":"Autoriser ANGUS")+"</button>":"",keyForm=item.auth_type&&item.auth_type!=="none"?'<div class="service-card-key"><input type="password" autocomplete="new-password" maxlength="4096" placeholder="Nouvelle clé API" aria-label="Nouvelle clé API pour '+esc(item.name)+'"><button type="button" data-save-key="'+esc(item.credential_service_id||item.id)+'">Enregistrer la clé</button></div>':"",testAction=item.credential_service_id==="tavily"?'<button type="button" data-test-key="1">Tester la clé Tavily</button>':"";const publicApi=item.source==="builtin"&&String(item.external_id||"").startsWith("public-api-"),publicTest=publicApi?'<p class="public-api-test-status" role="status">'+(Number(item.listed_health)===1?"Connexion testée avec succès":"Connexion à tester")+'</p><button type="button" data-public-test="'+esc(item.id)+'">Tester la connexion</button>':"";const tavilyConfirm=tavily&&review==="verified"&&(!managed||Number(item.angus_enabled)!==1)?'<label><input type="checkbox" class="tavily-grant-free"> Compte Tavily gratuit, dépassements payants désactivés</label>'+(Number(item.angus_enabled)===1&&!managed?'<button type="button" data-access="grant" data-id="'+esc(item.id)+'">Activer la recherche centralisée ANGUS</button>':""):"";return '<article class="external-services-card"><div class="external-services-card-head"><h3>'+esc(item.name)+'</h3><span class="external-services-state">'+label+'</span></div><p class="external-services-meta">'+esc(item.category||"Catégorie non précisée")+' · '+esc(item.cost_tier||"Coût à vérifier")+'</p><p>'+esc(item.description||"Aucune description fournie.")+"</p>"+(endpoint?'<p class="external-services-meta">API : '+esc(endpoint)+"</p>":"")+'<p class="external-services-meta">'+credText+"</p>"+(docs?'<a href="'+esc(docs)+'" target="_blank" rel="noopener noreferrer">Site officiel / documentation</a>':"")+tavilyConfirm+'<div class="external-services-actions">'+(publicApi&&review==="discovered"&&Number(item.listed_health)!==1?'<button type="button" data-review="rejected" data-id="'+esc(item.id)+'">Écarter</button>':reviewActions)+accessActions+testAction+publicTest+"</div>"+keyForm+"</article>";}).join("");
list.querySelectorAll("button[data-public-test]").forEach(b=>b.addEventListener("click",()=>testPublicApi(b)));list.querySelectorAll("button[data-review]").forEach(b=>b.addEventListener("click",()=>reviewService(b)));list.querySelectorAll("button[data-access]").forEach(b=>b.addEventListener("click",()=>setAngusAccess(b)));list.querySelectorAll("button[data-save-key]").forEach(b=>b.addEventListener("click",()=>saveServiceKey(b)));list.querySelectorAll("button[data-test-key]").forEach(b=>b.addEventListener("click",()=>testTavily(b)));}
async function loadServices(){status.textContent="Chargement des services…";list.innerHTML="";try{const data=await request("/api/v1/services");services=Array.isArray(data.services)?data.services:[];await Promise.all(services.map(async item=>{const credentialId=item.source==="builtin"&&item.external_id==="tavily"?"tavily":item.id;try{if(item.auth_type==="none")throw new Error("no credential");const key=await request("/api/v1/service-credentials/"+encodeURIComponent(credentialId));item.credential_service_id=credentialId;item.credential=key.credential||null;}catch{item.credential=null;}try{const raw=JSON.parse(item.raw_json||"{}");item.cost_tier=raw.cost_tier||"unknown";}catch{item.cost_tier="unknown";}}));status.textContent=services.length+" service(s) enregistré(s).";render();}catch(error){status.textContent=error.message;list.innerHTML='<p class="external-services-empty">Impossible de charger les services enregistrés.</p>';}}
async function reviewService(b){b.disabled=true;try{await request("/api/v1/services/"+encodeURIComponent(b.dataset.id)+"/review",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({status:b.dataset.review})});await loadServices();}catch(e){status.textContent=e.message;b.disabled=false;}}
async function setAngusAccess(b){b.disabled=true;try{const grant=b.dataset.access==="grant";const confirmed=b.closest(".external-services-card").querySelector(".tavily-grant-free");if(grant&&confirmed&&!confirmed.checked)throw new Error("Confirme le compte Tavily gratuit.");await request("/api/v1/services/"+encodeURIComponent(b.dataset.id)+"/angus-access",{method:grant?"POST":"DELETE",...(grant?{headers:{"Content-Type":"application/json"},body:JSON.stringify({freeTierConfirmed:Boolean(confirmed?.checked)})}:{})});status.textContent=grant?"Service autorisé pour ANGUS.":"Accès ANGUS retiré.";await loadServices();}catch(e){status.textContent=e.message;b.disabled=false;}}
async function saveServiceKey(b){const card=b.closest(".external-services-card"),input=card.querySelector('input[type="password"]'),apiKey=input.value.trim();if(!apiKey){status.textContent="Saisis d’abord la clé API.";return;}b.disabled=true;try{await request("/api/v1/service-credentials/"+encodeURIComponent(b.dataset.saveKey),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apiKey})});input.value="";status.textContent="Clé enregistrée et chiffrée.";await loadServices();}catch(e){status.textContent="Enregistrement de la clé impossible : "+e.message;b.disabled=false;}}
async function testTavily(b){b.disabled=true;try{const result=await request("/api/v1/service-credentials/tavily/test",{method:"POST",headers:{"Content-Type":"application/json"},body:"{}"});status.textContent=result.message||"Test Tavily terminé.";await loadServices();}catch(e){status.textContent=e.message;b.disabled=false;}}
authSelect.addEventListener("change",()=>{keyLabel.hidden=!["api_key","bearer","other"].includes(authSelect.value);});
form.addEventListener("submit",async e=>{e.preventDefault();const b=form.querySelector('button[type="submit"]'),payload={name:form.elements.name.value.trim(),category:form.elements.category.value.trim(),endpoint:form.elements.endpoint.value.trim(),website_url:form.elements.website_url.value.trim(),documentation_url:form.elements.documentation_url.value.trim(),description:form.elements.description.value.trim(),auth_type:authSelect.value,cost_tier:form.elements.cost_tier.value},apiKey=form.elements.apiKey.value.trim();if(["api_key","bearer","other"].includes(payload.auth_type)&&!apiKey){status.textContent="Cette API nécessite une clé ou un jeton. Renseigne-le avant l’enregistrement.";return;}b.disabled=true;b.textContent="Enregistrement…";try{const created=await request("/api/v1/services/manual",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(payload)});if(apiKey)await request("/api/v1/service-credentials/"+encodeURIComponent(created.service.id),{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apiKey})});form.reset();keyLabel.hidden=true;status.textContent=apiKey?"Service enregistré et clé chiffrée. À vérifier avant activation.":"Service enregistré. À vérifier avant activation.";await loadServices();}catch(error){status.textContent="Enregistrement impossible : "+error.message;await loadServices();}finally{b.disabled=false;b.textContent="Enregistrer le service";}});
function openPanel(providerPage="connections"){
  ["welcome","chat","projectsView","githubView"].forEach(id=>{const el=document.getElementById(id);if(el)el.style.display="none";});
  const composer=document.querySelector(".composer");if(composer)composer.style.display="none";
  panel.hidden=false;showRegistryPage("providers");window.showProviderPage?.(providerPage);
  if(window.innerWidth<768){sidebar.classList.remove("open");document.getElementById("overlay")?.classList.remove("active");}
  if(typeof window.refreshProviderManager==="function")window.refreshProviderManager();loadServices();
}
function closePanel(){if(panel.hidden)return;panel.hidden=true;const chat=document.getElementById("chat"),welcome=document.getElementById("welcome");if(chat)chat.style.display="";if(welcome)welcome.style.display=chat&&chat.children.length?"none":"";const composer=document.querySelector(".composer");if(composer)composer.style.display="";const modes=document.querySelector(".modes");if(modes)modes.style.display="";}
window.openServiceRegistry=openPanel;window.closeServiceRegistry=closePanel;
nav.addEventListener("click",()=>openPanel());panel.querySelector(".external-services-back").addEventListener("click",closePanel);panel.querySelector(".external-services-refresh").addEventListener("click",loadServices);searchInput.addEventListener("input",render);
})();
