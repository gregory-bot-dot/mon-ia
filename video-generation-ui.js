(()=>{"use strict";
const sidebar=document.getElementById("sidebar"),list=document.getElementById("sessionList");
if(!sidebar||!list)return;
const nav=document.createElement("button");nav.className="link-btn";nav.textContent="🎬 Vidéo IA & quotas";sidebar.insertBefore(nav,list);
const panel=document.createElement("dialog");panel.style.cssText="width:min(92vw,620px);max-height:88vh;overflow:auto;background:#182233;color:#f1f5f9;border:1px solid #495a73;border-radius:16px;padding:20px;box-sizing:border-box;";
panel.innerHTML=`
<header style="display:flex;justify-content:space-between;align-items:center;gap:12px"><h2>Vidéo IA & quotas</h2><button type="button" class="closeVideo">Fermer</button></header>
<p>Deux moteurs · Hugging Face ZeroGPU · 0 € · 1 à 5 secondes. Calcul distant, quota commun.</p>
<details><summary>Connecter mon compte gratuit (facultatif)</summary>
<p>Pour le quota exact, crée un <a href="https://huggingface.co/settings/tokens" target="_blank" rel="noopener noreferrer" style="color:#9edbff">jeton personnel Hugging Face</a> avec accès aux Spaces publics et lecture du quota (Billing &gt; Read billing usage and payment method status). Jeton gardé en mémoire de cette page, jamais enregistré.</p>
<label>Jeton <input type="password" class="hfToken" autocomplete="off" placeholder="hf_…" style="width:100%;box-sizing:border-box"></label>
<label><input type="checkbox" class="freeConfirmed"> Mon compte personnel est gratuit.</label>
</details>
<div style="padding:12px;border:1px solid #495a73;border-radius:12px;margin:12px 0">
<strong>Quota GPU</strong><p class="quota" aria-live="polite">Anonyme : jusqu’à 120 s GPU/jour, pool partagé. Restant inconnu.</p>
<button type="button" class="refreshQuota">Actualiser le quota</button>
<p class="usage"></p><small>Les secondes GPU ne correspondent pas aux secondes de vidéo. Le compteur local concerne uniquement cet appareil et ce compte AI HUB.</small></div>
<form class="videoForm" style="display:grid;gap:12px">
<label>Moteur <select name="model"><option value="ltx">LTX 2.5 — texte → vidéo</option><option value="wan">Wan 2.2 Fast — image → vidéo</option></select></label>
<div class="wanImage" hidden>
<label>Image à animer <input name="image" type="file" accept="image/jpeg,image/png,image/webp,image/heic,image/heif" style="max-width:100%"></label>
<p style="font-size:.85em">Wan conserve les proportions de l’image. Choisis une image originale non confidentielle : elle sera envoyée au Space public de Hugging Face.</p>
</div>
<label>Description<textarea name="prompt" rows="4" maxlength="2000" required placeholder="Une scène originale…" style="width:100%;box-sizing:border-box"></textarea></label>
<label>Durée <select name="duration"><option>1</option><option>2</option><option>3</option><option>4</option><option selected>5</option></select> secondes</label>
<label class="formatVideo">Format <select name="format"><option value="portrait">Vertical 9:16 environ</option><option value="landscape">Horizontal 16:9 environ</option></select></label>
<button class="submitVideo" type="submit">Générer gratuitement</button>
<button class="resumeVideo" type="button" hidden>Essayer de récupérer le résultat précédent</button>
<button class="forgetVideo" type="button" hidden>Abandonner le suivi local (n’annule pas le GPU)</button>
</form>
<p class="statusVideo" role="status" aria-live="polite">Prêt.</p>
<video class="previewVideo" controls playsinline muted hidden style="width:100%;max-height:45vh"></video>
<p><a class="downloadVideo" hidden target="_blank" rel="noopener noreferrer" style="color:#9edbff">Ouvrir / enregistrer le MP4</a></p>
<small>Résultat temporaire : enregistre-le rapidement. Laisse la page ouverte pendant la génération. Une interruption peut rendre le résultat irrécupérable. Aucune relance ni bascule payante. Le fournisseur reçoit la description et, pour Wan, l’image. LTX peut produire une piste audio malgré la consigne de silence.</small>`;
document.body.appendChild(panel);
const $=s=>panel.querySelector(s), status=$(".statusVideo"), quotaText=$(".quota"), form=$(".videoForm"), token=$(".hfToken");
let busy=false, owner=null;
const modelNames={ltx:"LTX 2.5",wan:"Wan 2.2 Fast"};
const modelHosts={ltx:"https://lightricks-ltx-2-5.hf.space",wan:"https://zerogpu-aoti-wan2-2-fp8da-aoti-faster.hf.space"};
function syncModel(){
 const wan=form.elements.model.value==="wan";
 $(".wanImage").hidden=!wan;
 $(".formatVideo").hidden=wan;
 form.elements.image.required=wan&&!busy&&!state().job;
}
async function encodeImage(file){
 if(!file||file.size>30*1024*1024)throw Error("Choisis une image de moins de 30 Mo.");
 const objectUrl=URL.createObjectURL(file);
 try{
 const img=new Image();img.src=objectUrl;await img.decode().catch(()=>{throw Error("Image illisible sur cet appareil. Essaie un JPEG ou PNG.");});
 if(!img.naturalWidth||!img.naturalHeight)throw Error("Image illisible.");
 const scale=Math.min(1,960/Math.max(img.naturalWidth,img.naturalHeight)),canvas=document.createElement("canvas");
 canvas.width=Math.max(1,Math.round(img.naturalWidth*scale));canvas.height=Math.max(1,Math.round(img.naturalHeight*scale));
 const ctx=canvas.getContext("2d");ctx.fillStyle="#000";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(img,0,0,canvas.width,canvas.height);
 for(const quality of [.86,.7,.5]){const data=canvas.toDataURL("image/jpeg",quality).split(",")[1];if(data&&data.length<=800000)return data;}
 throw Error("Image trop volumineuse. Essaie une image plus petite.");
 }finally{URL.revokeObjectURL(objectUrl);}
}
const key=()=> "aihub.video.v1."+owner;
function load(){try{return JSON.parse(localStorage.getItem(key())||"{}")}catch{return {}}}
function save(state){try{localStorage.setItem(key(),JSON.stringify(state));return true}catch{return false}}
function today(){return new Date().toISOString().slice(0,10)}
function state(){const s=load();return {...s,attempts:s.day===today()?s.attempts||0:0,successes:s.day===today()?s.successes||0:0,day:today(),models:s.day===today()?s.models||{}:{}}}
function update(){const s=state();$(".usage").textContent="Aujourd’hui (UTC) : "+s.attempts+" tentative(s), "+s.successes+" résultat(s). LTX : "+(s.models.ltx?.successes||0)+" · Wan : "+(s.models.wan?.successes||0)+". "+(s.job?"En cours : "+modelNames[s.jobModel||"ltx"]+".":"");$(".resumeVideo").hidden=!s.job||busy;$(".forgetVideo").hidden=!s.job||busy;$(".submitVideo").disabled=busy||!!s.job;$(".refreshQuota").disabled=busy;token.disabled=busy;$(".freeConfirmed").disabled=busy;form.elements.model.disabled=busy||!!s.job;form.elements.image.disabled=busy||!!s.job;syncModel();}
async function call(path,body){if(auth.currentUser?.uid!==owner)throw Error("Session modifiée.");const r=await fetch(PROXY_URL+"/api/v1/video/"+path,{method:"POST",headers:await getAuthHeaders(),body:JSON.stringify(body)});if(!r.ok){const e=await r.json().catch(()=>({}));throw Error(e.error||"HTTP "+r.status)}return r}
function displayQuota(q){quotaText.textContent=q.remaining===null?"Anonyme : jusqu’à 120 s GPU/jour (pool partagé), restant inconnu.":("Quota réel : "+q.remaining+" / "+q.base+" s GPU restantes. "+(q.resets_at?"Réinitialisation : "+new Date(q.resets_at).toLocaleString("fr-FR"):"Pas encore de date de réinitialisation."))}
async function refresh(){try{displayQuota(await(await call("quota",{token:token.value.trim()})).json())}catch(e){quotaText.textContent="Quota non vérifié : "+e.message}}
function videoUrl(x,model){try{const u=new URL(x);return u.origin===modelHosts[model]&&u.pathname.startsWith("/gradio_api/file=")&&u.pathname.endsWith(".mp4")?u.href:null}catch{return null}}
async function result(job,secret,model){
 status.textContent=modelNames[model]+" : génération en attente…";
 const r=await call("result",{event_id:job,token:secret,model});
 const reader=r.body.getReader(),decoder=new TextDecoder();let buffer="";
 try{while(true){const {value,done}=await reader.read();if(done)break;buffer+=decoder.decode(value,{stream:true}).replace(/\r\n/g,"\n");if(buffer.length>500000)throw Error("Réponse trop grande.");
 let i;while((i=buffer.indexOf("\n\n"))>=0){const block=buffer.slice(0,i);buffer=buffer.slice(i+2);const event=block.match(/^event:\s*(.+)$/m)?.[1];const data=block.split("\n").filter(l=>l.startsWith("data:")).map(l=>l.slice(5).trim()).join("\n");
 if(event==="error"){if(auth.currentUser?.uid!==owner)throw Error("Session modifiée.");const s=state();delete s.job;delete s.jobModel;save(s);throw Error("Le fournisseur a refusé la génération (quota, file saturée ou erreur).")}
 if(event==="complete"){if(auth.currentUser?.uid!==owner)throw Error("Session modifiée.");const output=JSON.parse(data),url=videoUrl(output?.[0]?.url,model);if(!url)throw Error("Vidéo non reconnue.");
 const s=state();delete s.job;delete s.jobModel;s.successes++;s.models[model]??={attempts:0,successes:0};s.models[model].successes++;save(s);$(".previewVideo").src=url;$(".previewVideo").hidden=false;$(".downloadVideo").href=url;$(".downloadVideo").hidden=false;status.textContent="Vidéo prête. Enregistre le MP4 maintenant.";return;}
 }}
 throw Error("Flux interrompu. Tu peux tenter de récupérer le même résultat, sans relancer le GPU.");
 }finally{await reader.cancel().catch(()=>{});}
}
async function run(resume){if(busy)return;busy=true;update();const secret=token.value.trim();try{
 let s=state(),job=s.job,model=resume?(s.jobModel||"ltx"):form.elements.model.value;
 if(!resume){if(job)throw Error("Une génération est déjà suivie.");if(secret&&!$(".freeConfirmed").checked)throw Error("Confirme ton compte gratuit.");const image=model==="wan"?await encodeImage(form.elements.image.files[0]):undefined;s.attempts++;s.models[model]??={attempts:0,successes:0};s.models[model].attempts++;if(!save(s))throw Error("Stockage local indisponible. Génération non lancée.");status.textContent="Envoi…";$(".previewVideo").hidden=true;$(".downloadVideo").hidden=true;
 const started=await(await call("start",{token:secret,freeConfirmed:$(".freeConfirmed").checked,model,image,prompt:form.elements.prompt.value,duration:Number(form.elements.duration.value),format:form.elements.format.value})).json();if(auth.currentUser?.uid!==owner)throw Error("Session modifiée.");job=started.event_id;s=state();s.job=job;s.jobModel=model;s.authenticated=!!secret;save(s);displayQuota(started.quota);
 }else if(!job||!!secret!==!!s.authenticated)throw Error("Utilise le même mode de connexion et le même jeton.");
 await result(job,secret,model);
 }catch(e){status.textContent=e.message;}finally{busy=false;update();await refresh();}}
form.elements.model.addEventListener("change",syncModel);
token.addEventListener("input",()=>{quotaText.textContent="Quota à actualiser.";});
form.addEventListener("submit",e=>{e.preventDefault();run(false)});
$(".resumeVideo").onclick=()=>run(true);
$(".forgetVideo").onclick=()=>{if(confirm("Abandonner uniquement le suivi local ? Le calcul peut encore tourner.")){const s=state();delete s.job;delete s.jobModel;save(s);update();}};
$(".refreshQuota").onclick=refresh;
$(".closeVideo").onclick=()=>{if(!busy){panel.close();token.value="";quotaText.textContent="Quota à actualiser."; }else panel.close();};
nav.onclick=()=>{if(!auth.currentUser||(busy&&auth.currentUser.uid!==owner))return;const uid=auth.currentUser.uid;if(owner!==uid){owner=uid;token.value="";form.reset();$(".freeConfirmed").checked=false;$(".previewVideo").removeAttribute("src");$(".previewVideo").hidden=true;$(".downloadVideo").hidden=true;status.textContent="Prêt.";}if(!panel.open)panel.showModal();const pending=state();if(pending.job)form.elements.model.value=pending.jobModel||"ltx";update();if(!busy)refresh();};
auth.onAuthStateChanged(user=>{if(!user||user.uid!==owner){token.value="";if(panel.open)panel.close();}});
})();
