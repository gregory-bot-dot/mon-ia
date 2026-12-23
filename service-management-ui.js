// AI HUB — interface Services API (découverte uniquement, aucune activation).
(function(){
  const sidebar=document.getElementById("sidebar"),main=document.querySelector(".main");
  if(!sidebar||!main||document.getElementById("externalServicesPanel"))return;
  const nav=document.createElement("button");nav.type="button";nav.className="link-btn";nav.textContent="🌐 Services API";sidebar.insertBefore(nav,document.getElementById("sessionList"));
  const panel=document.createElement("section");panel.id="externalServicesPanel";panel.className="provider-manager";panel.hidden=true;
  panel.innerHTML='<div class="provider-head"><div><h2>Services API</h2><p>Catalogue externe · découverte et validation manuelle</p></div><button type="button" class="provider-close">Retour à la discussion</button></div><div id="externalServicesStatus" class="provider-status"></div><button type="button" id="discoverExternalServices" class="provider-add">↻ Découvrir les API gratuites</button><div id="externalServicesList"></div>';
  main.insertBefore(panel,document.getElementById("chat"));
  const status=panel.querySelector("#externalServicesStatus"),list=panel.querySelector("#externalServicesList");
  function esc(v){return String(v??"").replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
  function safeUrl(v){try{const u=new URL(String(v||""));return u.protocol==="https:"?u.href:"";}catch{return "";}}
  const SERVICES_API_PROXY_URL="https://feature-services-api-manager-ai-hub-proxy.pasquet-gregory.workers.dev";
  async function call(path,options={}){const headers=await getAuthHeaders();const r=await fetch(SERVICES_API_PROXY_URL+path,{...options,headers:{...headers,...options.headers}});const d=await r.json();if(!r.ok)throw new Error(d.error||"Erreur Services API");return d;}
  function openPanel(){
    ["welcome","chat","providerManager","projectsView","githubView"].forEach(id=>{const el=document.getElementById(id);if(el){if(id==="welcome"||id==="chat")el.style.display="none";else el.hidden=true;}});
    const composer=document.querySelector(".composer");if(composer)composer.style.display="none";
    panel.hidden=false;if(window.innerWidth<768){sidebar.classList.remove("open");document.getElementById("overlay")?.classList.remove("active");}load();
  }
  function closePanel(){
    panel.hidden=true;const chat=document.getElementById("chat"),welcome=document.getElementById("welcome");
    if(chat)chat.style.display="";if(welcome)welcome.style.display=chat&&chat.children.length?"none":"";
    const composer=document.querySelector(".composer");if(composer)composer.style.display="";
  }
  async function load(){
    status.textContent="Chargement…";list.innerHTML="";
    try{
      const d=await call("/api/v1/services"),items=d.services||[];
      status.textContent=items.length+" service(s) découvert(s)";
      list.innerHTML=items.map(x=>{
        const link=safeUrl(x.documentation_url)||safeUrl(x.website_url);
        return '<article class="provider-card"><div class="provider-card-title"><strong>'+esc(x.name)+'</strong><span>'+esc(x.review_status)+'</span></div><p>'+esc(x.category||"Catégorie non précisée")+' · Santé catalogue : '+(x.listed_health??"—")+'</p><p>'+esc(x.description||"Aucune description.")+'</p>'+(link?'<p><a href="'+esc(link)+'" target="_blank" rel="noopener noreferrer">Documentation / source</a></p>':'')+(x.review_status==="discovered"?'<button type="button" data-id="'+esc(x.id)+'" data-status="verified">Marquer vérifiée</button> <button type="button" data-id="'+esc(x.id)+'" data-status="rejected">Écarter</button>':"")+'</article>';
      }).join("")||'<p>Aucune API découverte. Lance une recherche.</p>';
      list.querySelectorAll("button[data-id]").forEach(b=>b.addEventListener("click",async()=>{b.disabled=true;try{await call("/api/v1/services/"+encodeURIComponent(b.dataset.id)+"/review",{method:"POST",body:JSON.stringify({status:b.dataset.status})});await load();}catch(e){status.textContent=e.message;b.disabled=false;}}));
    }catch(e){status.textContent=e.message;}
  }
  nav.addEventListener("click",openPanel);
  panel.querySelector(".provider-close").addEventListener("click",closePanel);
  panel.querySelector("#discoverExternalServices").addEventListener("click",async e=>{const b=e.currentTarget;b.disabled=true;b.textContent="Découverte…";try{const d=await call("/api/v1/services/discover",{method:"POST",body:"{}"});status.textContent=d.message;await load();}catch(err){status.textContent=err.message;}finally{b.disabled=false;b.textContent="↻ Découvrir les API gratuites";}});
})();