import { WORKERS_AI_MODEL, WORKERS_AI_POOL, workersAIEnabled, workersAIConfigured } from "./free-provider-discovery.js";
import { providerFailure } from "./ai-provider-health.js";
import { reportedTokens } from "./ai-provider-usage.js";

// Native binding errors are untrusted; never return their free-form text.
// Cloudflare's documented internal errors distinguish exhausted account quota
// from transient capacity.
function bindingFailure(error) {
  const structured=Number(error?.code ?? error?.errors?.[0]?.code);
  // Some bindings wrap upstream errors in a message; recognize only documented
  // codes at a code boundary, never expose the actual message.
  const text=String(error?.message||"").slice(0,512);
  const known=text.match(/(?:^|\b(?:code|error)[: ]+)(3036|3040|5035|3042|5007|5028|3007|3008)\b/i);
  const code=Number.isFinite(structured)?structured:Number(known?.[1]);
  const status=Number(error?.status ?? error?.statusCode);
  if(code===3036) {
    const next=new Date(); next.setUTCHours(24,0,0,0);
    return Object.assign(providerFailure(429,"HTTP_429",String(Math.max(1,Math.ceil((next-Date.now())/1000)))),{providerWide:true,dailyQuota:true,providerMessage:"Quota journalier Workers AI atteint."});
  }
  if(code===3040||status===429) return providerFailure(429,"HTTP_429");
  if(code===5035||status===402||status===403) return providerFailure(403,"HTTP_403");
  if(code===3042||code===5007||code===5028||status===404||status===410) return providerFailure(404,"HTTP_404");
  if(code===3007||code===3008||status===408) return providerFailure(408,"HTTP_408");
  if(status>=400&&status<=599) return providerFailure(status,"HTTP_"+status);
  return providerFailure(502,"HTTP_502");
}

export async function completeWorkersAI({env,auth,profile,model,key,messages,stream=false,timeoutMs,maxTokens,angusAuthorized=false,validateContent}) {
  const authorized=profile==="chat"?workersAIEnabled(env,auth):profile==="angus"&&angusAuthorized===true&&!stream&&workersAIConfigured(env);
  if(!authorized||model!==WORKERS_AI_MODEL||key!==WORKERS_AI_POOL) throw providerFailure(403,"WORKERS_AI_NOT_ENABLED");
  if(!Array.isArray(messages)||messages.some(m=>typeof m.content!=="string")) throw providerFailure(400,"MODEL_INCOMPATIBLE");
  // Conservative text limit. No truncation of the latest user request.
  if(JSON.stringify(messages).length>24000) throw providerFailure(400,"INPUT_TOO_LARGE");
  const limit=Math.min(profile==="angus"?4096:1024,Number.isSafeInteger(maxTokens)&&maxTokens>0?maxTokens:1024);
  let timer;
  let data;
  // Workers binding does not expose a documented abort signal. Return a bounded
  // error if it stalls, but never start a replacement generation automatically.
  try {
    data=await Promise.race([
      env.AI.run(WORKERS_AI_MODEL,{messages,stream:false,max_tokens:limit}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(new DOMException("Provider timeout","TimeoutError")),timeoutMs);}),
    ]);
  } catch(error) {
    if(error?.name==="TimeoutError") throw error;
    throw bindingFailure(error);
  } finally {clearTimeout(timer);}
  if(data?.error||data?.success===false||data?.errors?.length) throw bindingFailure(data.error||data);
  const content=data?.response;
  const tokens=reportedTokens(data);
  if(data?.finish_reason==="length"||data?.usage?.completion_tokens>=limit) throw Object.assign(providerFailure(502,"OUTPUT_TRUNCATED"),{reportedTokens:tokens});
  if(typeof content!=="string"||!content.trim()) throw Object.assign(providerFailure(502,"EMPTY_RESPONSE"),{reportedTokens:tokens});
  try {validateContent?.(content.trim());} catch(error) {error.reportedTokens=tokens;throw error;}
  // Native completion is buffered before exposing anything, then normalized to
  // the existing chat SSE contract. This is not incremental token streaming.
  const response=stream
    ? new Response("data: "+JSON.stringify({choices:[{delta:{content}}]})+"\n\ndata: [DONE]\n\n",{headers:{"Content-Type":"text/event-stream"}})
    : Response.json({choices:[{message:{role:"assistant",content}}]});
  return {response,content:content.trim(),reportedTokens:tokens};
}
