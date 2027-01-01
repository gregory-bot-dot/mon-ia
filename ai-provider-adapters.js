// Fixed endpoints and allowlisted models; no authorization resolution here.
import { PROVIDER_CATALOG } from "./provider-catalog.js";
import { modelAllowed, supportsImages } from "./ai-router.js";
import { providerFailure } from "./ai-provider-health.js";
import { classifyProviderError, statusFromErrorPayload } from "./ai-provider-errors.js";
import { reportedTokens } from "./ai-provider-usage.js";
import { fetchChatResponse } from "./ai-chat-transport.js";
import {businessHubFreeOptions} from "./business-hub-free-policy.js";

function geminiSseAsOpenAI(body) {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let buffer = "";
  function emit(line, controller) {
    if (!line.startsWith("data:")) return;
    let event;
    try { event = JSON.parse(line.slice(5).trim()); } catch { return; }
    if (event.error || event.candidates?.[0]?.finishReason === "MAX_TOKENS") {
      throw new Error("Gemini stream incomplete");
    }
    const text = (event.candidates?.[0]?.content?.parts || []).map(part => part.text || "").join("");
    if (text) controller.enqueue(encoder.encode("data: " + JSON.stringify({choices:[{delta:{content:text}}]}) + "\n\n"));
  }
  return body.pipeThrough(new TransformStream({
    transform(chunk, controller) {
      buffer += decoder.decode(chunk, {stream:true});
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const line of lines) emit(line, controller);
    },
    flush(controller) {
      buffer += decoder.decode();
      if (buffer) emit(buffer, controller);
      controller.enqueue(encoder.encode("data: [DONE]\n\n"));
    },
  }));
}

function geminiContents(messages) {
  const systemText = messages.filter(message => message.role === "system")
    .map(message => typeof message.content === "string" ? message.content : "")
    .filter(Boolean).join("\n\n");
  const contents = messages.filter(message => message.role !== "system").map(message => {
    const role = message.role === "assistant" ? "model" : "user";
    if (typeof message.content === "string") return { role, parts: [{ text: message.content }] };
    const parts = [];
    for (const item of message.content || []) {
      if (item.type === "text" && item.text) parts.push({ text: item.text });
      if (item.type === "image_url" && item.image_url?.url?.startsWith("data:")) {
        const match = item.image_url.url.match(/^data:([^;]+);base64,(.+)$/);
        if (match) parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
      }
    }
    return { role, parts };
  }).filter(item => item.parts.length);
  return { systemText, contents };
}

// Both chat and ANGUS use this adapter and the same response validation.
export async function completeProvider({profile,provider,model,key,messages,stream=false,timeoutMs,maxTokens,validateContent,freeOnly=false}) {
  if (!Object.hasOwn(PROVIDER_CATALOG,provider) || !modelAllowed(profile,provider,model)) throw providerFailure(402,"MODEL_NOT_ALLOWED");
  if (typeof key !== "string" || !key) throw providerFailure(503,"CREDENTIAL_UNAVAILABLE");
  if (messages.some(message => Array.isArray(message.content) && message.content.some(part => part.type === "image_url")) &&
      !supportsImages(profile,provider,model)) throw providerFailure(400,"MODEL_INCOMPATIBLE");
  if (stream && profile !== "chat") throw providerFailure(400,"INVALID_STREAM_MODE");
  const freeOptions=freeOnly?businessHubFreeOptions(provider,model):{};
  const target = PROVIDER_CATALOG[provider];
  const nativeGemini = provider === "gemini";
  let endpoint = target.endpoint;
  let headers;
  let payload;
  if (nativeGemini) {
    const mapped = geminiContents(messages);
    endpoint += "/" + model + (stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
    headers = {"x-goog-api-key":key,"Content-Type":"application/json"};
    payload = {
      contents:mapped.contents,
      ...(mapped.systemText ? {systemInstruction:{parts:[{text:mapped.systemText}]}} : {}),
      generationConfig:{maxOutputTokens:maxTokens},
    };
  } else {
    headers = {Authorization:"Bearer " + key,"Content-Type":"application/json",
      ...(provider === "openrouter" ? {"X-Title":profile === "angus" ? "AI HUB ANGUS" : "AI HUB"} : {})};
    payload = {model,messages,stream,max_tokens:maxTokens,...(profile === "angus" ? {temperature:0.2} : {}),...freeOptions};
  }
  const response = await fetchChatResponse(endpoint,{method:"POST",headers,body:JSON.stringify(payload)},{stream,timeoutMs,providerId:provider});
  if (stream) return {streamStarted:true,response:nativeGemini ? new Response(geminiSseAsOpenAI(response.body),{status:200,headers:{"Content-Type":"text/event-stream"}}) : response};

  let data;
  try { data = await response.json(); } catch { throw providerFailure(502,"INVALID_RESPONSE"); }
  if (data?.error) throw classifyProviderError(provider,statusFromErrorPayload(data),response.headers.get("Retry-After"),data);
  const choice = data?.choices?.[0];
  const candidate = data?.candidates?.[0];
  const tokens = reportedTokens(data,nativeGemini);
  const incomplete = code => Object.assign(providerFailure(502,code),{reportedTokens:tokens});
  if (choice?.finish_reason === "length" || candidate?.finishReason === "MAX_TOKENS") throw incomplete("OUTPUT_TRUNCATED");
  const parts = candidate?.content?.parts;
  const content = nativeGemini ? (Array.isArray(parts) ? parts.map(part => typeof part?.text === "string" ? part.text : "").join("") : "") : choice?.message?.content;
  if (typeof content !== "string" || !content.trim()) throw incomplete("EMPTY_RESPONSE");
  try { validateContent?.(content); } catch(error) { error.reportedTokens=tokens; throw error; }
  return {response:Response.json(nativeGemini ? {choices:[{message:{role:"assistant",content}}]} : data),content:content.trim(),reportedTokens:tokens};
}
