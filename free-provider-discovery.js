// Reviewed snapshot, not an executable import of a third-party catalogue.
// Review date follows the project user timezone. No URLs, models or credentials
// from this directory can be used to call an inference endpoint.
export const REVIEW_DATE="2026-12-29";
export const DISCOVERY_SOURCE="https://github.com/open-free-llm-api/awesome-freellm-apis";
export const WORKERS_AI_MODEL="@cf/meta/llama-3.3-70b-instruct-fp8-fast";
export const WORKERS_AI_POOL="ai-hub-workers-ai-binding-pool-v1";
export const WORKERS_AI_FREE_FLAG="AI_HUB_WORKERS_AI_FREE_CONFIRMED";
export const WORKERS_AI_LABEL="Cloudflare Workers AI";
export function workersAIEnabled(env,auth) {
  return auth?.aiHubSession===true && env?.[WORKERS_AI_FREE_FLAG]==="true" && typeof env?.AI?.run==="function";
}
const rows=[
  {id:"cloudflare",name:WORKERS_AI_LABEL,decision:"prepared",offer:"10 000 neurones/jour sur Workers Free ; au-delà, les requêtes échouent sur Free. Workers Paid peut facturer les dépassements.",source:"https://developers.cloudflare.com/workers-ai/platform/pricing/",model:WORKERS_AI_MODEL,modelSource:"https://developers.cloudflare.com/workers-ai/models/llama-3.3-70b-instruct-fp8-fast/",condition:"Confirmer le forfait Workers Free et l’absence de facturation AI Gateway ; activer uniquement le chat texte."},
  {id:"cerebras",name:"Cerebras",decision:"excluded",offer:"Crédit d’essai de 5 USD après ajout d’un moyen de paiement, valable 30 jours.",source:"https://inference-docs.cerebras.ai/console/account-billing",condition:"Pas de gratuité durable confirmée."},
  {id:"cohere",name:"Cohere",decision:"evaluation_only",offer:"Clé d’essai limitée à 1 000 appels par mois ; clés de production payantes.",source:"https://docs.cohere.com/docs/rate-limits",condition:"Réservé aux évaluations ; pas d’intégration de production."},
  {id:"github-models",name:"GitHub Models",decision:"excluded",offer:"Service retiré le 30 juillet 2026.",source:"https://docs.github.com/en/github-models",condition:"Ne pas intégrer."},
  {id:"nvidia",name:"NVIDIA NIM",decision:"unverified",offer:"Présent dans le catalogue ; gratuité permanente et conditions de compte non confirmées ici.",source:DISCOVERY_SOURCE,condition:"Vérifier sur les documents officiels avant toute intégration."},
  {id:"ovh",name:"OVHcloud AI Endpoints",decision:"unverified",offer:"Présent dans le catalogue ; conditions de gratuité non confirmées ici.",source:DISCOVERY_SOURCE,condition:"Vérifier sur les documents officiels avant toute intégration."},
  {id:"mistral",name:"Mistral AI",decision:"unverified",offer:"Offre à crédits mentionnée dans le catalogue ; conditions de gratuité durable non confirmées.",source:DISCOVERY_SOURCE,condition:"Vérifier le plan et l’absence de facturation avant intégration."},
];
for(const row of rows) Object.freeze(row);
Object.freeze(rows);
export function discoverySnapshot(env,auth) {
  return {reviewedOn:REVIEW_DATE,directory:DISCOVERY_SOURCE,workersAIEnabled:workersAIEnabled(env,auth),providers:rows};
}
