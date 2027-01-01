export const BUSINESS_HUB_FREE_MODEL="openrouter/free";
export function businessHubFreeEnabled(env){return env.BUSINESS_HUB_OPENROUTER_FREE_CONFIRMED==="true"}
export function businessHubFreeOptions(provider,model){
 if(provider!=="openrouter"||model!==BUSINESS_HUB_FREE_MODEL)throw Error("Fournisseur non autorisé pour Business Hub");
 return {provider:{max_price:{prompt:0,completion:0}},plugins:[{id:"web",enabled:false},{id:"moderation",enabled:false},{id:"alignment",enabled:false}]};
}
