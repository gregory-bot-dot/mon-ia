import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import worker from "../worker.js";
import { PROVIDER_CATALOG } from "../provider-catalog.js";

const response = content => new Response(JSON.stringify({ choices: [{ message: { content } }] }), {
  headers: { "Content-Type": "application/json" },
});

function chatRequest(body) {
  return new Request("https://example.test/", {
    method: "POST",
    headers: { Authorization: "Bearer mock-firebase-token", "Content-Type": "application/json" },
    body: JSON.stringify({ stream: false, messages: [{ role: "user", content: "Bonjour" }], ...body }),
  });
}

test("le chat sélectionne Groq et bascule vers OpenRouter en cas de quota", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://identitytoolkit.googleapis.com/")) {
      return Response.json({ users: [{ localId: "mock-user" }] });
    }
    const model = JSON.parse(options.body).model;
    calls.push([String(url), model]);
    if (calls.length === 1) return new Response("quota", { status: 429 });
    return response("OK");
  });
  const result = await worker.fetch(chatRequest({ provider: "groq" }), {
    FIREBASE_API_KEY: "mock", GROQ_API_KEY: "mock-groq", "Ai-Hub": "mock-openrouter",
  });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("X-AI-HUB-Provider"), "openrouter");
  assert.equal(result.headers.get("X-AI-HUB-Fallback"), "true");
  assert.deepEqual(calls, [
    [PROVIDER_CATALOG.groq.endpoint, "openai/gpt-oss-120b"],
    [PROVIDER_CATALOG.openrouter.endpoint, "openrouter/free"],
  ]);
});

test("l'administration teste la connexion Groq avec le modèle historique 20b", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://identitytoolkit.googleapis.com/")) return Response.json({ users: [{ localId: "mock-user" }] });
    calls.push([String(url), JSON.parse(options.body).model]);
    return response("OK");
  });
  const result = await worker.fetch(new Request("https://example.test/api/v1/providers/runtime/groq/test", {
    method: "POST", headers: { Authorization: "Bearer mock-firebase-token" },
  }), { FIREBASE_API_KEY: "mock", DB: {}, GROQ_API_KEY: "mock-groq" });
  assert.equal(result.status, 200);
  assert.equal((await result.json()).model, "openai/gpt-oss-20b");
  assert.deepEqual(calls, [[PROVIDER_CATALOG.groq.endpoint, "openai/gpt-oss-20b"]]);
});

function angusRequest(signatureOverride, message = "Bonjour") {
  const body = JSON.stringify({ message, mode: "conversation", skills: [] });
  const timestamp = String(Date.now());
  const signature = createHmac("sha256", "mock-angus-service-token").update("mock-user\n" + timestamp + "\n" + body).digest("base64url");
  return new Request("https://example.test/api/v1/apps/angus/ai/complete", {
    method: "POST",
    headers: { Authorization: "Bearer mock-angus-service-token", "Content-Type": "application/json", "X-Angus-User-Id": "mock-user", "X-Angus-Timestamp": timestamp, "X-Angus-Signature": signatureOverride ?? signature },
    body,
  });
}
const mockEnv = () => ({
  ANGUS_SERVICE_TOKEN: "mock-angus-service-token",
  GROQ_API_KEY: "mock-groq", OPENROUTER_API_KEY: "mock-openrouter",
  DB: { prepare: sql => ({ bind: () => ({ first: async () => {
    assert.match(sql, /ai_runtime_application_grants/);
    return { enabled: 1 };
  } }) }) },
});

test("ANGUS conserve le basculement Groq vers les modèles OpenRouter dans leur ordre", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    calls.push([String(url), JSON.parse(options.body).model]);
    return calls.length < 3 ? Response.json({ error: { code: "rate_limit", message: "quota" } }, { status: 429 }) : response("OK");
  });
  const result = await worker.fetch(angusRequest(), mockEnv());
  assert.equal(result.status, 200);
  const body = await result.json();
  assert.equal(body.provider, "openrouter");
  assert.equal(body.model, "google/gemma-4-26b-a4b-it:free");
  assert.equal(body.fallbackUsed, true);
  assert.deepEqual(calls, [
    [PROVIDER_CATALOG.groq.endpoint, "openai/gpt-oss-120b"],
    [PROVIDER_CATALOG.openrouter.endpoint, "openrouter/free"],
    [PROVIDER_CATALOG.openrouter.endpoint, "google/gemma-4-26b-a4b-it:free"],
  ]);
});

test("une signature ANGUS invalide ne déclenche aucun appel fournisseur", async t => {
  const mock = t.mock.method(globalThis, "fetch", async () => { throw new Error("appel interdit"); });
  const result = await worker.fetch(angusRequest("invalid"), mockEnv());
  assert.equal(result.status, 401);
  assert.equal(mock.mock.callCount(), 0);
});

test("404 d'un modèle OpenRouter spécialisé : essai du modèle libre générique, puis Groq", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://identitytoolkit.googleapis.com/")) {
      return Response.json({ users: [{ localId: "mock-user" }] });
    }
    const model = JSON.parse(options.body).model;
    calls.push([String(url), model]);
    if (calls.length <= 2) return Response.json({ error: { message: "Provider returned error", code: 404 } }, { status: 404 });
    return response("OK");
  });
  const result = await worker.fetch(chatRequest({
    provider: "openrouter", model: "nvidia/nemotron-3-ultra-550b-a55b:free",
  }), { FIREBASE_API_KEY: "mock", GROQ_API_KEY: "mock-groq", "Ai-Hub": "mock-openrouter" });
  assert.equal(result.status, 200);
  assert.equal(result.headers.get("X-AI-HUB-Provider"), "groq");
  assert.equal(result.headers.get("X-AI-HUB-Fallback"), "true");
  assert.deepEqual(calls, [
    [PROVIDER_CATALOG.openrouter.endpoint, "nvidia/nemotron-3-ultra-550b-a55b:free"],
    [PROVIDER_CATALOG.openrouter.endpoint, "openrouter/free"],
    [PROVIDER_CATALOG.groq.endpoint, "openai/gpt-oss-120b"],
  ]);
});

test("404 OpenRouter générique : basculement direct vers Groq", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://identitytoolkit.googleapis.com/")) return Response.json({ users: [{ localId: "mock-user" }] });
    calls.push(JSON.parse(options.body).model);
    return calls.length === 1 ? Response.json({ error: { code: 404 } }, { status: 404 }) : response("OK");
  });
  const result = await worker.fetch(chatRequest({ provider: "openrouter", model: "openrouter/free" }), {
    FIREBASE_API_KEY: "mock", GROQ_API_KEY: "mock-groq", "Ai-Hub": "mock-openrouter",
  });
  assert.equal(result.status, 200);
  assert.deepEqual(calls, ["openrouter/free", "openai/gpt-oss-120b"]);
});

test("401 fournisseur : pas de basculement non autorisé", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    if (String(url).startsWith("https://identitytoolkit.googleapis.com/")) return Response.json({ users: [{ localId: "mock-user" }] });
    calls.push(JSON.parse(options.body).model);
    return new Response("Unauthorized", { status: 401 });
  });
  const result = await worker.fetch(chatRequest({ provider: "openrouter", model: "openrouter/free" }), {
    FIREBASE_API_KEY: "mock", GROQ_API_KEY: "mock-groq", "Ai-Hub": "mock-openrouter",
  });
  assert.equal(result.status, 502);
  assert.equal((await result.json()).status, 401);
  assert.deepEqual(calls, ["openrouter/free"]);
});

test("quota 120b et secours OpenRouter indisponibles : Groq 20b reprend sans nouvelle mission", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const model = JSON.parse(opts.body).model;
    calls.push(model);
    if (model === "openai/gpt-oss-20b") return response("Script");
    return Response.json({ error: { code: "rate_limit", message: "quota" } }, { status: model === "openai/gpt-oss-120b" ? 429 : 404 });
  });
  const result = await worker.fetch(angusRequest(), mockEnv());
  assert.equal(result.status, 200);
  const data = await result.json();
  assert.equal(data.model,"openai/gpt-oss-20b");
  assert.equal(data.fallbackUsed,true);
  assert.equal(calls[0],"openai/gpt-oss-120b");
  assert.equal(calls[1],"openrouter/free");
  assert.equal(calls.at(-1),"openai/gpt-oss-20b");
});
test("échec global : les statuts OpenRouter et Groq 20b sont visibles avant la longue erreur primaire", async t => {
  t.mock.method(globalThis, "fetch", async (url, opts) => Response.json({error:{code:"quota",message:"x".repeat(240)}}, {status: String(url).includes("groq") ? 429 : 404}));
  const result=await worker.fetch(angusRequest(),mockEnv());
  assert.equal(result.status,502);
  const data=await result.json();
  assert.match(data.error,/openrouter\/free : HTTP 404/);
  assert.match(data.error,/openai\/gpt-oss-20b : HTTP 429/);
  assert.equal(data.fallbackDiagnostic.attempts.at(-1).model,"openai/gpt-oss-20b");
});

test("quota journalier du 120b : OpenRouter Free puis Groq 20b avant les modèles spécialisés", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    const model = JSON.parse(opts.body).model;
    calls.push(model);
    if(model === "openai/gpt-oss-120b") return Response.json({error:{code:"rate_limit_exceeded",message:"Rate limit reached on tokens per day (TPD)"}},{status:429});
    if(model === "openrouter/free") throw new DOMException("timeout","TimeoutError");
    if(model === "openai/gpt-oss-20b") return response("Dossier corrigé");
    throw new Error("Les modèles spécialisés ne doivent pas être appelés avant 20b");
  });
  const result=await worker.fetch(angusRequest(),mockEnv());
  assert.equal(result.status,200);
  assert.equal((await result.json()).model,"openai/gpt-oss-20b");
  assert.deepEqual(calls,["openai/gpt-oss-120b","openrouter/free","openai/gpt-oss-20b"]);
});
test("la vérification finale demande une sortie bornée et refuse une réponse tronquée", async t => {
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url,opts)=>{
    const payload=JSON.parse(opts.body);
    calls.push(payload);
    if(calls.length===1)return Response.json({choices:[{finish_reason:"length",message:{content:"réponse partielle"}}]});
    return response('{"verdict":"pass","feedback":"OK"}');
  });
  const result=await worker.fetch(angusRequest(undefined,"RÔLE : VÉRIFICATEUR INDÉPENDANT ANGUS\nVérifier le script"),mockEnv());
  assert.equal(result.status,200);
  assert.equal(calls[0].max_tokens,1200);
  assert.equal(calls[1].max_tokens,1200);
  assert.equal((await result.json()).provider,"openrouter");
});

test("auto routing is restricted to the AI HUB session and does not widen third-party access",async t=>{
  const calls=[];
  t.mock.method(globalThis,"fetch",async(url)=>{
    calls.push(String(url));
    assert.match(String(url),/identitytoolkit.googleapis.com/);
    return String(url).endsWith("key=menu")?Response.json({users:[{localId:"u"}]}):new Response("",{status:401});
  });
  const result=await worker.fetch(chatRequest({provider:"groq",routing:"auto"}),{FIREBASE_API_KEY:"hub",MENU_FIREBASE_API_KEY:"menu",GROQ_API_KEY:"fake"});
  assert.equal(result.status,403);
  assert.equal(calls.length,2);
});
