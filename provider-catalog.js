import { WORKERS_AI_MODEL, WORKERS_AI_LABEL } from "./free-provider-discovery.js";
// Source unique des fournisseurs intégrés à AI HUB.
// Les adaptateurs conservent les contrats existants : chat, administration, ANGUS.
// Ce catalogue ne constitue pas une confirmation des quotas ou tarifs en temps réel.
const GROQ = Object.freeze({
  main: "openai/gpt-oss-120b",
  test: "openai/gpt-oss-20b",
});
const OPENROUTER = Object.freeze({
  main: "openrouter/free",
  nemotron: "nvidia/nemotron-3-ultra-550b-a55b:free",
  gemma: "google/gemma-4-26b-a4b-it:free",
  ernie: "baidu/ernie-5.5-flash-preview:free",
  code: "particle-ai/particle-1:free",
  vision: "nvidia/nemotron-3.5-super-vl:free",
});
const GEMINI = Object.freeze({
  main: "gemini-helium",
  secondary: "gemini-4-hydrogen",
});

const managementCatalog = {
  groq: {
    name: "Groq",
    endpoint: "https://api.groq.com/openai/v1/chat/completions",
    testModel: GROQ.test,
    models: [GROQ.main, GROQ.test],
  },
  openrouter: {
    name: "OpenRouter",
    endpoint: "https://openrouter.ai/api/v1/chat/completions",
    testModel: OPENROUTER.main,
    models: Object.values(OPENROUTER),
  },
  gemini: {
    name: "Google Gemini",
    endpoint: "https://generativelanguage.googleapis.com/v1beta/models",
    apiType: "gemini",
    testModel: GEMINI.main,
    vision: true,
    models: Object.values(GEMINI),
  },
};
for (const provider of Object.values(managementCatalog)) {
  Object.freeze(provider.models);
  Object.freeze(provider);
}
export const PROVIDER_CATALOG = Object.freeze(managementCatalog);

// La résolution des clés du chat reste distincte des autorisations serveur ANGUS.
// Ne pas renommer les secrets existants ni élargir les accès durant cette phase.
function chatProvider(id, label, keyName) {
  const { endpoint, models } = PROVIDER_CATALOG[id];
  return Object.freeze({ label, endpoint, ...(keyName ? { keyName } : {}), models });
}
export const CHAT_PROVIDERS = Object.freeze({
  groq: chatProvider("groq", "Groq", "GROQ_API_KEY"),
  gemini: chatProvider("gemini", "Gemini"),
  openrouter: chatProvider("openrouter", "OpenRouter", "Ai-Hub"),
  cloudflare: Object.freeze({label:WORKERS_AI_LABEL,models:Object.freeze([WORKERS_AI_MODEL])}),
});
export const CHAT_MODES = Object.freeze({
  auto: Object.freeze([OPENROUTER.main]),
  nemotron: Object.freeze([OPENROUTER.nemotron, OPENROUTER.main]),
  gemma: Object.freeze([OPENROUTER.gemma, OPENROUTER.main]),
  ernie: Object.freeze([OPENROUTER.ernie, OPENROUTER.main]),
  code: Object.freeze([OPENROUTER.code, OPENROUTER.main]),
  vision: Object.freeze([OPENROUTER.vision, OPENROUTER.gemma, OPENROUTER.main]),
});

export const DEFAULT_MODELS = Object.freeze({
  groq: GROQ.main,
  openrouter: OPENROUTER.main,
  gemini: GEMINI.main,
});

// Gemini est limité au modèle testé, en texte uniquement et après autorisation dédiée.
export const ANGUS_PROVIDERS = Object.freeze({
  cloudflare: Object.freeze({model:WORKERS_AI_MODEL}),
  gemini: Object.freeze({endpoint: PROVIDER_CATALOG.gemini.endpoint, model: GEMINI.main}),
  groq: Object.freeze({
    endpoint: PROVIDER_CATALOG.groq.endpoint,
    model: GROQ.main,
    quotaFallbackModel: GROQ.test,
  }),
  openrouter: Object.freeze({
    endpoint: PROVIDER_CATALOG.openrouter.endpoint,
    model: OPENROUTER.main,
    fallbackModels: Object.freeze([
      OPENROUTER.gemma, OPENROUTER.nemotron, OPENROUTER.ernie, OPENROUTER.code,
    ]),
    visionModel: OPENROUTER.vision,
  }),
});
