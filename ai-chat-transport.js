import { providerFailure } from "./ai-provider-health.js";
import { classifyProviderError, statusFromErrorPayload } from "./ai-provider-errors.js";

const STREAM_IDLE_MS = 30000;
const STREAM_MAX_MS = 120000;
const STREAM_PREFIX_MAX_BYTES = 262144;

function sseInspector(providerId,retryAfter) {
  const decoder = new TextDecoder();
  let buffer = "";
  let hasContent = false;
  let terminal = false;
  function line(raw) {
    if (!raw.trimStart().startsWith("data:")) return;
    const value = raw.trim().slice(5).trim();
    if (value === "[DONE]") { terminal = true; return; }
    let event;
    try { event = JSON.parse(value); } catch { return; }
    if (event.error) {
      throw classifyProviderError(providerId,statusFromErrorPayload(event),retryAfter,event);
    }
    const choice = event.choices?.[0];
    const candidate = event.candidates?.[0];
    if (choice?.finish_reason === "length" || candidate?.finishReason === "MAX_TOKENS") {
      throw providerFailure(502, "OUTPUT_TRUNCATED");
    }
    if (choice?.finish_reason || candidate?.finishReason) terminal = true;
    if (typeof choice?.delta?.content === "string" && choice.delta.content.length ||
      candidate?.content?.parts?.some(part => typeof part.text === "string" && part.text.length)) hasContent = true;
  }
  return {
    add(chunk) {
      buffer += decoder.decode(chunk, {stream:true});
      const lines = buffer.split("\n");
      buffer = lines.pop() || "";
      for (const raw of lines) line(raw);
      if (buffer.length > STREAM_PREFIX_MAX_BYTES) throw providerFailure(502,"INVALID_STREAM");
    },
    finish() {
      buffer += decoder.decode();
      if (buffer) line(buffer);
      if (!hasContent) throw providerFailure(502,"EMPTY_STREAM");
      if (!terminal) throw providerFailure(502,"INCOMPLETE_STREAM");
    },
    get hasContent() {return hasContent;},
    get terminal() {return terminal;},
  };
}

// Bound error metadata independently; never retain raw upstream text.
async function readErrorPayload(response) {
  if (!response.body) return null;
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let bytes = 0;
  let raw = "";
  let timer;
  try {
    const limit = new Promise((_,reject) => {timer = setTimeout(() => reject(new Error("Error body timeout")),300);});
    while (true) {
      const part = await Promise.race([reader.read(),limit]);
      if (part.done) break;
      bytes += part.value.byteLength;
      if (bytes > 16384) return null;
      raw += decoder.decode(part.value,{stream:true});
    }
    raw += decoder.decode();
    return JSON.parse(raw);
  } catch { return null; }
  finally {clearTimeout(timer); void reader.cancel().catch(() => {});}
}

// The attempt timeout covers headers, non-streaming response bodies, or first
// actual assistant content. Heartbeats alone do not count as a successful start.
// Once a stream is exposed to the client, never replay the prompt.
export async function fetchChatResponse(endpoint, options, {stream, timeoutMs, providerId}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(new DOMException("Provider timeout", "TimeoutError")), timeoutMs);
  try {
    const response = await fetch(endpoint, {...options, signal:controller.signal});
    if (!response.ok) {
      const payload = await readErrorPayload(response);
      throw classifyProviderError(providerId,response.status,response.headers.get("Retry-After"),payload);
    }
    if (!stream) {
      const raw = await response.text();
      return new Response(raw, {status:200, headers:{"Content-Type":response.headers.get("Content-Type") || "application/json",...(response.headers.has("Retry-After") ? {"Retry-After":response.headers.get("Retry-After")} : {})}});
    }
    if (!response.body || !response.headers.get("Content-Type")?.toLowerCase().includes("text/event-stream")) {
      if (response.body) void response.body.cancel().catch(() => {});
      throw providerFailure(502, "INVALID_STREAM");
    }
    const reader = response.body.getReader();
    const inspector = sseInspector(providerId,response.headers.get("Retry-After"));
    const pending = [];
    let prefixBytes = 0;
    try {
      while (!inspector.hasContent) {
        const first = await reader.read();
        if (first.done) { inspector.finish(); break; }
        prefixBytes += first.value.byteLength;
        if (prefixBytes > STREAM_PREFIX_MAX_BYTES) throw providerFailure(502, "INVALID_STREAM");
        pending.push(first.value);
        inspector.add(first.value);
        if (inspector.terminal && !inspector.hasContent) throw providerFailure(502, "EMPTY_STREAM");
      }
    } catch (error) {
      controller.abort();
      void reader.cancel().catch(() => {});
      throw error;
    }
    const deadline = Date.now() + STREAM_MAX_MS;
    const body = new ReadableStream({
      async pull(target) {
        let idleTimer;
        try {
          if (pending.length) { target.enqueue(pending.shift()); return; }
          const remaining = Math.min(STREAM_IDLE_MS, deadline - Date.now());
          if (remaining <= 0) throw new DOMException("Stream timeout", "TimeoutError");
          const part = await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
              idleTimer = setTimeout(() => reject(new DOMException("Stream timeout", "TimeoutError")), remaining);
            }),
          ]);
          if (part.done) {
            inspector.finish();
            reader.releaseLock();
            target.close();
          } else {
            inspector.add(part.value);
            target.enqueue(part.value);
          }
        } catch (error) {
          controller.abort();
          void reader.cancel().catch(() => {});
          target.error(error);
        } finally {
          clearTimeout(idleTimer);
        }
      },
      cancel(reason) {
        controller.abort();
        return reader.cancel(reason).catch(() => {});
      },
    });
    return new Response(body, {status:200, headers:{"Content-Type":"text/event-stream"}});
  } finally {
    clearTimeout(timer);
  }
}
