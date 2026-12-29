import test from "node:test";
import assert from "node:assert/strict";
import { PROVIDER_CATALOG, CHAT_MODES, CHAT_PROVIDERS, ANGUS_PROVIDERS, DEFAULT_MODELS } from "../provider-catalog.js";

test("le catalogue contient les trois fournisseurs et les dix modèles historiques", () => {
  assert.deepEqual(Object.keys(PROVIDER_CATALOG), ["groq", "openrouter", "gemini"]);
  assert.deepEqual(PROVIDER_CATALOG.groq.models, ["openai/gpt-oss-120b", "openai/gpt-oss-20b"]);
  assert.deepEqual(PROVIDER_CATALOG.openrouter.models, [
    "openrouter/free", "nvidia/nemotron-3-ultra-550b-a55b:free",
    "google/gemma-4-26b-a4b-it:free", "baidu/ernie-5.5-flash-preview:free",
    "particle-ai/particle-1:free", "nvidia/nemotron-3.5-super-vl:free",
  ]);
  assert.deepEqual(PROVIDER_CATALOG.gemini.models, ["gemini-helium", "gemini-4-hydrogen"]);
  assert.equal(PROVIDER_CATALOG.gemini.apiType, "gemini");
});

test("chat, gestion et ANGUS utilisent les mêmes endpoints et modèles référencés", () => {
  for (const [id, provider] of Object.entries(PROVIDER_CATALOG)) {
    assert.equal(CHAT_PROVIDERS[id].endpoint, provider.endpoint);
    assert.equal(CHAT_PROVIDERS[id].models, provider.models);
    assert.ok(provider.models.includes(provider.testModel));
    assert.ok(provider.models.includes(DEFAULT_MODELS[id]));
    if (ANGUS_PROVIDERS[id]) {
      assert.equal(ANGUS_PROVIDERS[id].endpoint, provider.endpoint);
      for (const model of [ANGUS_PROVIDERS[id].model, ...(ANGUS_PROVIDERS[id].fallbackModels || []), ...(ANGUS_PROVIDERS[id].visionModel ? [ANGUS_PROVIDERS[id].visionModel] : [])]) assert.ok(provider.models.includes(model));
    }
  }
});

test("les modes du chat et les noms de secrets existants ne changent pas", () => {
  assert.equal(CHAT_PROVIDERS.groq.keyName, "GROQ_API_KEY");
  assert.equal(CHAT_PROVIDERS.openrouter.keyName, "Ai-Hub");
  assert.equal(CHAT_PROVIDERS.gemini.keyName, undefined);
  assert.deepEqual(CHAT_MODES, {
    auto: ["openrouter/free"],
    nemotron: ["nvidia/nemotron-3-ultra-550b-a55b:free", "openrouter/free"],
    gemma: ["google/gemma-4-26b-a4b-it:free", "openrouter/free"],
    ernie: ["baidu/ernie-5.5-flash-preview:free", "openrouter/free"],
    code: ["particle-ai/particle-1:free", "openrouter/free"],
    vision: ["nvidia/nemotron-3.5-super-vl:free", "google/gemma-4-26b-a4b-it:free", "openrouter/free"],
  });
});

test("ANGUS conserve Groq et OpenRouter; Gemini limité au modèle testé", () => {
  assert.deepEqual(Object.keys(ANGUS_PROVIDERS).sort(), ["cloudflare", "gemini", "groq", "openrouter"]);
  assert.equal(ANGUS_PROVIDERS.gemini.model, "gemini-helium");
  assert.equal(ANGUS_PROVIDERS.gemini.visionModel, undefined);
  assert.equal(ANGUS_PROVIDERS.groq.model, "openai/gpt-oss-120b");
  assert.equal(ANGUS_PROVIDERS.openrouter.model, "openrouter/free");
  assert.deepEqual(ANGUS_PROVIDERS.openrouter.fallbackModels, [
    "google/gemma-4-26b-a4b-it:free", "nvidia/nemotron-3-ultra-550b-a55b:free",
    "baidu/ernie-5.5-flash-preview:free", "particle-ai/particle-1:free",
  ]);
  assert.equal(ANGUS_PROVIDERS.openrouter.visionModel, "nvidia/nemotron-3.5-super-vl:free");
  assert.ok(PROVIDER_CATALOG.openrouter.models.every(model => model.endsWith(":free") || model === "openrouter/free"));
});

test("le catalogue ne peut pas être modifié par les consommateurs", () => {
  assert.throws(() => PROVIDER_CATALOG.groq.models.push("model-paid"), TypeError);
  assert.throws(() => { ANGUS_PROVIDERS.groq.model = "model-paid"; }, TypeError);
});
