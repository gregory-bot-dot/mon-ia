// Fixed read-only public endpoints. No user-supplied host, credentials or paid fallback.
const USER_AGENT = "AI-HUB-ANGUS/1.0 (https://github.com/gregory-bot-dot/mon-ia)";
export const PUBLIC_APIS = Object.freeze([
  ["wikipedia","Wikipedia","Recherche et connaissances","https://fr.wikipedia.org/w/api.php","https://www.mediawiki.org/wiki/API:Search","Recherche encyclopédique ; attribution et CC BY-SA selon le contenu.",{query:"Lune"}],
  ["wikidata","Wikidata","Recherche et connaissances","https://www.wikidata.org/w/api.php","https://www.wikidata.org/wiki/Wikidata:Data_access","Recherche d’entités ; données CC0.",{query:"Lune"}],
  ["crossref","Crossref","Recherche et connaissances","https://api.crossref.org/works","https://www.crossref.org/documentation/retrieve-metadata/rest-api/access-and-authentication/","Métadonnées bibliographiques ; droits des textes selon l’éditeur.",{query:"lunar tides"}],
  ["arxiv","arXiv","Recherche et connaissances","https://export.arxiv.org/api/query","https://info.arxiv.org/help/api/tou.html","Métadonnées CC0 de prépublications ; ne signifie pas évalué par les pairs.",{query:"moon orbital dynamics"}],
  ["europe-pmc","Europe PMC","Recherche et connaissances","https://www.ebi.ac.uk/europepmc/webservices/rest/search","https://europepmc.org/RestfulWebService","Métadonnées biomédicales ; licences propres aux articles.",{query:"circadian rhythm"}],
  ["usgs","USGS","Sciences et espace","https://earthquake.usgs.gov/fdsnws/event/1/query","https://earthquake.usgs.gov/fdsnws/event/1/","Catalogue des séismes ; attribution USGS et droits tiers éventuels.",{}],
  ["nager-date","Nager.Date","Famille et vie quotidienne","https://nagerholidays.com/api/v4/Holidays","https://nagerholidays.com/api","Jours fériés internationaux ; vérifier les subdivisions et conditions de réutilisation.",{country_code:"FR",year:2027}],
  ["education","API Éducation","Famille et vie quotidienne","https://data.education.gouv.fr/api/explore/v2.1/catalog/datasets/fr-en-calendrier-scolaire/records","https://data.education.gouv.fr/explore/dataset/fr-en-calendrier-scolaire/","Calendrier scolaire officiel ; Licence Ouverte 2.0.",{zone:"B",school_year:"2026-2027"}],
  ["api-geo","API Géo","Immobilier et professionnel","https://geo.api.gouv.fr/communes","https://geo.api.gouv.fr/decoupage-administratif/communes","Communes françaises et codes INSEE ; données publiques.",{query:"Ergué-Gabéric"}],
  ["frankfurter","Frankfurter","Budget et finances","https://api.frankfurter.dev/v2/rates","https://frankfurter.dev/","Taux de référence des banques centrales ; pas de cours de transaction en temps réel.",{from:"EUR",to:"USD"}],
].map(([id,name,category,endpoint,docs,description,example])=>Object.freeze({id,name,category,endpoint,docs,description,example:Object.freeze(example)})));
export const findPublicApi = id => PUBLIC_APIS.find(item=>item.id===id);
export const publicId = id => "public-api-"+id;
export function publicServiceId(service){
  if(service?.source!=="builtin"||typeof service.external_id!=="string"||!service.external_id.startsWith("public-api-"))return null;
  return findPublicApi(service.external_id.slice("public-api-".length))?.id||null;
}
export class PublicApiError extends Error {
  constructor(status,code,message){super(message);this.status=status;this.code=code;}
}
const invalid = message => {throw new PublicApiError(400,"INVALID_INPUT",message);};
const bad = () => {throw new PublicApiError(502,"INVALID_RESULT","Réponse externe inattendue.");};
const str = (v,max=300)=>typeof v==="string"?v.replace(/\s+/g," ").trim().slice(0,max):"";
const list = (v,max=10)=>{if(!Array.isArray(v))bad();return v.slice(0,max);};
const url = (base,params={}) => base+"?"+new URLSearchParams(params);
function query(body){const q=str(body.query,200);if(!q)invalid("Recherche manquante.");return q;}
function lang(body){if(body.language===undefined)return "fr";if(!["fr","en"].includes(body.language))invalid("Langue : fr ou en.");return body.language;}
function integer(v,min,max,def){if(v===undefined)return def;if(!Number.isInteger(v)||v<min||v>max)invalid("Nombre hors limites.");return v;}
function code(v,regex,def){if(v===undefined&&def!==undefined)return def;if(typeof v!=="string"||!regex.test(v))invalid("Code invalide.");return v.toUpperCase();}
function isoDate(v){if(typeof v!=="string"||!/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v)invalid("Date invalide (AAAA-MM-JJ).");return v;}
function xmlText(v){
  return str(String(v??"").replace(/<[^>]*>/g,"").replace(/&(?:amp|lt|gt|quot|apos|#\d+|#x[0-9a-f]+);/gi,m=>{
    const entities={"&amp;":"&","&lt;":"<","&gt;":">","&quot;":'"',"&apos;":"'"};
    if(entities[m])return entities[m];
    const n=m.startsWith("&#x")?parseInt(m.slice(3,-1),16):parseInt(m.slice(2,-1),10);
    return Number.isInteger(n)&&n>=0&&n<=0x10ffff?String.fromCodePoint(n):m;
  }),1500);
}
function xmlField(xml,tag){return xmlText(xml.match(new RegExp("<"+tag+"(?:\\s[^>]*)?>([\\s\\S]*?)</"+tag+">","i"))?.[1]);}
function arxivResults(xml){
  if(!/<feed(?:\s|>)/.test(xml)||!/<\/feed>/.test(xml)||/<!DOCTYPE|<!ENTITY/i.test(xml))bad();
  return [...xml.matchAll(/<entry(?:\s[^>]*)?>([\s\S]*?)<\/entry>/g)].slice(0,5).map(([,entry])=>{
    const id=xmlField(entry,"id").match(/^https?:\/\/arxiv\.org\/abs\/([\w./-]+)$/)?.[1];
    if(!id||id==="api/errors"||xmlField(entry,"title")==="Error")bad();
    return {title:xmlField(entry,"title"),url:"https://arxiv.org/abs/"+id,published_date:xmlField(entry,"published"),authors:[...entry.matchAll(/<author>([\s\S]*?)<\/author>/g)].slice(0,20).map(([,a])=>xmlField(a,"name")),content:xmlField(entry,"summary"),publication_type:"preprint"};
  });
}
function requestSpec(api,body){
  const n=integer(body.limit,1,10,5),base=api.endpoint;
  switch(api.id){
    case "wikipedia": {
      const language=lang(body),wiki="https://"+language+".wikipedia.org";
      return {url:url(wiki+"/w/api.php",{action:"query",list:"search",srsearch:query(body),srlimit:n,srprop:"snippet|timestamp",format:"json"}),map:d=>list(d.query?.search,n).map(x=>({title:str(x.title),url:wiki+"/wiki/"+encodeURIComponent(String(x.title??"").replace(/ /g,"_")),content:xmlText(x.snippet),updated_at:x.timestamp,attribution:"Wikipedia — "+str(x.title),license:"CC BY-SA (selon la page)"}))};
    }
    case "wikidata":return {url:url(base,{action:"wbsearchentities",search:query(body),language:lang(body),format:"json",limit:n,type:"item"}),map:d=>list(d.search,n).filter(x=>/^Q\d+$/.test(x.id)).map(x=>({id:x.id,title:str(x.label),content:str(x.description,1000),url:"https://www.wikidata.org/wiki/"+x.id,license:"CC0"}))};
    case "crossref":return {url:url(base,{"query.bibliographic":query(body),rows:n,select:"DOI,title,author,published,type,container-title"}),map:d=>list(d.message?.items,n).filter(x=>typeof x.DOI==="string"&&/^10\.\d{4,9}\/.+/.test(x.DOI)).map(x=>({title:str(x.title?.[0]),url:"https://doi.org/"+x.DOI.split("/").map(encodeURIComponent).join("/"),doi:str(x.DOI),authors:(x.author||[]).slice(0,20).map(a=>str([a.given,a.family].filter(Boolean).join(" "))),published_date:x.published?.["date-parts"]?.[0]?.join("-")||null,publication_type:str(x.type),journal:str(x["container-title"]?.[0])}))};
    case "arxiv":return {url:url(base,{search_query:"all:"+query(body),start:0,max_results:Math.min(n,5)}),xml:true,map:arxivResults};
    case "europe-pmc":return {url:url(base,{query:query(body),pageSize:n,format:"json",resultType:"lite"}),map:d=>list(d.resultList?.result,n).filter(x=>x.source&&x.id).map(x=>({title:str(x.title),url:"https://europepmc.org/article/"+encodeURIComponent(x.source)+"/"+encodeURIComponent(x.id),authors:str(x.authorString,1000),published_date:str(x.firstPublicationDate)||str(x.pubYear),doi:str(x.doi),publication_type:str(x.pubType),journal:str(x.journalTitle)}))};
    case "usgs": {
      const start=body.start_date===undefined?new Date(Date.now()-7*86400000).toISOString().slice(0,10):isoDate(body.start_date);
      const end=body.end_date===undefined?new Date().toISOString().slice(0,10):isoDate(body.end_date);
      if(start>end||(Date.parse(end)-Date.parse(start))/86400000>366)invalid("Période maximale : 366 jours.");
      const mag=body.min_magnitude===undefined?4.5:body.min_magnitude;
      if(typeof mag!=="number"||!Number.isFinite(mag)||mag<0||mag>10)invalid("Magnitude invalide.");
      return {url:url(base,{format:"geojson",starttime:start,endtime:end,minmagnitude:mag,limit:n,orderby:"time",eventtype:"earthquake"}),map:d=>list(d.features,n).map(x=>({title:str(x.properties?.title),url:"https://earthquake.usgs.gov/earthquakes/eventpage/"+encodeURIComponent(x.id),magnitude:x.properties?.mag,place:str(x.properties?.place),time:x.properties?.time,coordinates:x.geometry?.coordinates,attribution:"USGS"}))};
    }
    case "nager-date": {
      const country=code(body.country_code,/^[A-Za-z]{2}$/,"FR"),year=integer(body.year,1900,2100,new Date().getUTCFullYear());
      return {url:base+"/"+country+"/"+year,map:d=>list(d,100).map(x=>({date:str(x.date,10),title:str(x.localName||x.name),country_code:country,national:x.nationalHoliday??x.global??null,subdivisions:x.subdivisionCodes??x.counties??null,types:x.holidayTypes??x.types??[],url:api.docs}))};
    }
    case "education": {
      const zone=body.zone??"B",year=body.school_year??(new Date().getUTCMonth()>=8?new Date().getUTCFullYear()+"-"+(new Date().getUTCFullYear()+1):(new Date().getUTCFullYear()-1)+"-"+new Date().getUTCFullYear());
      if(!["A","B","C"].includes(zone)||typeof year!=="string"||!/^20\d\d-20\d\d$/.test(year)||Number(year.slice(5))!==Number(year.slice(0,4))+1)invalid("Zone A, B ou C et année scolaire AAAA-AAAA.");
      const academy={A:"Bordeaux",B:"Rennes",C:"Paris"}[zone];
      return {url:url(base,{where:'zones="Zone '+zone+'" AND annee_scolaire="'+year+'" AND location="'+academy+'"',limit:100,order_by:"start_date ASC",select:"description,start_date,end_date,zones,annee_scolaire"}),map:d=>{
        const seen=new Set();return list(d.results,100).filter(x=>{const key=[x.description,x.start_date,x.end_date].join("|");if(seen.has(key))return false;seen.add(key);return true;}).map(x=>({title:str(x.description),start_date:str(x.start_date),end_date:str(x.end_date),zone,academy,school_year:year,url:api.docs,license:"Licence Ouverte 2.0"}));
      }};
    }
    case "api-geo": {
      const params={limit:n,fields:"nom,code,codeDepartement,codeRegion,codesPostaux,population,centre",format:"json"};
      if(body.postal_code!==undefined)params.codePostal=code(body.postal_code,/^\d{5}$/);
      else params.nom=query(body);
      return {url:url(base,params),map:d=>list(d,n).map(x=>({title:str(x.nom),insee:x.code,department:x.codeDepartement,region:x.codeRegion,postal_codes:x.codesPostaux,population:x.population,coordinates:x.centre?.coordinates,url:api.docs}))};
    }
    case "frankfurter":{
      const from=code(body.from,/^[A-Za-z]{3}$/,"EUR"),to=code(body.to,/^[A-Za-z]{3}$/,"USD");
      if(from===to)invalid("Choisis deux devises différentes.");
      const params={base:from,quotes:to};if(body.date!==undefined)params.date=isoDate(body.date);
      return {url:url(base,params),map:d=>list(d,5).filter(x=>x.base===from&&x.quote===to&&Number.isFinite(x.rate)).map(x=>({date:x.date,base:from,quote:to,rate:x.rate,url:api.docs}))};
    }
    default:invalid("Service non pris en charge.");
  }
}
// Global D1 lease across worker instances. No waiting/retries; a busy provider returns 429.
export async function acquirePublicApi(db,api,now=Date.now()){
  const provider=["wikipedia","wikidata"].includes(api.id)?"wikimedia":api.id;
  const token=crypto.randomUUID();
  let result;
  try{result=await db.prepare("INSERT INTO ai_public_api_limits (provider,lease_token,available_at) VALUES (?,?,?) ON CONFLICT(provider) DO UPDATE SET lease_token=excluded.lease_token,available_at=excluded.available_at WHERE ai_public_api_limits.available_at<=?").bind(provider,token,now+30000,now).run();}
  catch{throw new PublicApiError(503,"PUBLIC_API_MIGRATION_REQUIRED","Applique la migration D1 0007 avant de tester les API publiques.");}
  if(!result.meta?.changes)throw new PublicApiError(429,"FREE_LIMIT","Service occupé ou délai de courtoisie en cours. Réessaie plus tard.");
  return async delay=>db.prepare("UPDATE ai_public_api_limits SET available_at=? WHERE provider=? AND lease_token=?").bind(Date.now()+delay,provider,token).run();
}
async function boundedResponse(response){
  const max=512*1024;if(Number(response.headers.get("content-length"))>max)bad();
  const reader=response.body?.getReader();if(!reader)bad();const decoder=new TextDecoder();let size=0,body="";
  try{while(true){const {done,value}=await reader.read();if(done)break;size+=value.byteLength;if(size>max){await reader.cancel();bad();}body+=decoder.decode(value,{stream:true});}return body+decoder.decode();}
  finally{reader.releaseLock();}
}
export async function executePublicApi(db,id,body={},fetcher=fetch){
  const api=findPublicApi(id);if(!api)invalid("Service inconnu.");
  if(body.action!==undefined&&!["search","lookup","test"].includes(body.action))invalid("Action non prise en charge.");
  const spec=requestSpec(api,body); // Validate before taking lease or contacting the network.
  const release=await acquirePublicApi(db,api);let delay=id==="arxiv"?3000:1000;
  const controller=new AbortController(),timer=setTimeout(()=>controller.abort(),12000);
  let stage="connection";
  try{
    // Workers compatibility dates before 2026-12-22 do not enable redirect:"error".
    // Manual mode works on the deployed runtime; reject every 3xx without following Location.
    const response=await fetcher(spec.url,{method:"GET",redirect:"manual",headers:{Accept:spec.xml?"application/atom+xml":"application/json","User-Agent":USER_AGENT},signal:controller.signal});
    stage="response";
    if(response.status>=300&&response.status<400)throw new PublicApiError(502,"UPSTREAM_REDIRECT","Le service externe a renvoyé une redirection HTTP "+response.status+" ; elle n’a pas été suivie.");
    if([402,429].includes(response.status)){
      const header=response.headers.get("retry-after"),seconds=Number(header);
      const retry=header&&Number.isFinite(seconds)?seconds*1000:Date.parse(header)-Date.now();
      delay=Math.max(60000,Number.isFinite(retry)?retry:0);
      throw new PublicApiError(429,"FREE_LIMIT","Limite du service atteinte. Aucun autre compte ni mode payant appelé.");
    }
    if(!response.ok)throw new PublicApiError(502,"UPSTREAM_ERROR","Service externe indisponible (HTTP "+response.status+").");
    const text=await boundedResponse(response);
    let parsed;try{parsed=spec.xml?text:JSON.parse(text);}catch{bad();}
    return {success:true,service:id,results:spec.map(parsed),documentation_url:api.docs,retrieved_at:new Date().toISOString()};
  }catch(e){
    if(e instanceof PublicApiError)throw e;
    if(controller.signal.aborted)throw new PublicApiError(504,"TIMEOUT","Délai de réponse du service externe dépassé (12 s).");
    if(stage==="connection")throw new PublicApiError(502,"UPSTREAM_NETWORK","Connexion réseau au service externe impossible depuis AI HUB.");
    throw new PublicApiError(502,"INVALID_RESULT","Réponse externe illisible ou inattendue.");
  }
  finally{clearTimeout(timer);try{await release(delay);}catch{/* the original lease expires automatically */}}
}
