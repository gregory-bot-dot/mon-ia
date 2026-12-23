// Accès serveur-à-serveur aux services explicitement autorisés.
function out(data,status=200,cors={}) {
  return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json; charset=utf-8","Cache-Control":"no-store",...cors}});
}
export async function handleApplicationServiceAccess(request,env,cors) {
  const url=new URL(request.url);
  if(url.pathname!=="/api/v1/apps/angus/services") return null;
  if(request.method!=="GET") return out({error:"Méthode non autorisée."},405,cors);
  if(!env.DB) return out({error:"Base D1 indisponible."},503,cors);
  try {
    const rows=await env.DB.prepare("SELECT s.id,s.name,s.category,s.description,s.website_url,s.documentation_url,s.auth_type FROM ai_application_service_grants g JOIN ai_external_services s ON s.id=g.service_id WHERE g.app_id='angus' AND g.enabled=1 AND s.review_status='verified' ORDER BY s.name").all();
    return out({app_id:"angus",services:rows.results||[]},200,cors);
  } catch {
    return out({error:"Registre des autorisations indisponible."},503,cors);
  }
}