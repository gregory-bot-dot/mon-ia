
// AI HUB — WORKER SECURISE
// Auth Firebase + Proxy IA multi-fournisseurs + sauvegarde KV
// GitHub : lecture, écriture simple et commit multi-fichiers

import { CHAT_MODES as MODELS, CHAT_PROVIDERS as AI_PROVIDERS, DEFAULT_MODELS } from "./provider-catalog.js";
import { handleMissionGateway } from "./mission-gateway.js";

const FIREBASE_LOOKUP =
  "https://identitytoolkit.googleapis.com/v1/accounts:lookup";

const SYSTEM_PROMPT =
  "Tu es AI HUB, un assistant personnel. Réponds en français, sauf si l'utilisateur écrit dans une autre langue. " +
  "Va droit au but, sois clair et concis. Utilise le format Markdown quand cela aide. " +
  "Si tu ne sais pas, dis-le au lieu d'inventer.";

const MAX_MESSAGES = 20;
const MAX_BODY_SIZE = 8_000_000;

async function geminiSseAsOpenAI(body) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      let buffer = "";
      try {
        while (true) {
          const part = await reader.read();
          if (part.done) break;
          buffer += decoder.decode(part.value, { stream: true });
          const lines = buffer.split("\n");
          buffer = lines.pop() || "";
          for (const line of lines) {
            if (!line.startsWith("data:")) continue;
            try {
              const event = JSON.parse(line.slice(5).trim());
              const text = (event.candidates?.[0]?.content?.parts || [])
                .map(part => part.text || "").join("");
              if (text) controller.enqueue(encoder.encode("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n"));
            } catch {}
          }
        }
        if (buffer.startsWith("data:")) {
          try {
            const event = JSON.parse(buffer.slice(5).trim());
            const text = (event.candidates?.[0]?.content?.parts || []).map(part => part.text || "").join("");
            if (text) controller.enqueue(encoder.encode("data: " + JSON.stringify({ choices: [{ delta: { content: text } }] }) + "\n\n"));
          } catch {}
        }
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      } catch (error) {
        controller.error(error);
      } finally {
        reader.releaseLock();
      }
    }
  });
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

// ========================================
// REPONSES JSON
// ========================================

function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": "no-store",
      ...headers
    }
  });
}

// ========================================
// CORS
// ========================================

function allowedOrigins(env) {
  const raw = env.ALLOWED_ORIGINS || env.ALLOWED_ORIGIN || "";

  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

function corsHeaders(request, env) {
  const origin = request.headers.get("Origin");
  const list = allowedOrigins(env);

  if (origin && list.includes(origin)) {
    return {
      "Access-Control-Allow-Origin": origin,
      "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
      "Access-Control-Allow-Headers": "Content-Type, Authorization",
      "Access-Control-Expose-Headers": "X-AI-HUB-Provider, X-AI-HUB-Model, X-AI-HUB-Fallback",
      "Access-Control-Max-Age": "86400",
      Vary: "Origin"
    };
  }

  return {};
}

// ========================================
// FIREBASE
// ========================================

async function lookupFirebase(idToken, apiKey) {
  const response = await fetch(
    FIREBASE_LOOKUP + "?key=" + encodeURIComponent(apiKey),
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ idToken })
    }
  );

  if (!response.ok) return null;

  const result = await response.json();
  const user = result.users && result.users[0];

  return user && user.localId ? user : null;
}

async function authenticate(request, env) {
  const auth = request.headers.get("Authorization") || "";
  const match = auth.match(/^Bearer\s+(.+)$/i);

  if (!match) {
    return {
      ok: false,
      status: 401,
      error: "Connexion requise."
    };
  }

  const idToken = match[1];

  const primaryKey = env.FIREBASE_API_KEY;

  const menuKey =
    env.MENU_FIREBASE_API_KEY || env.FIREBASE_API_KEY_MENU;

  const opmKey = env.OPM_FIREBASE_API_KEY;

  if (!primaryKey && !menuKey && !opmKey) {
    return {
      ok: false,
      status: 500,
      error: "Configuration Firebase incomplète."
    };
  }

  try {
    const keys = [
      ...new Set(
        [primaryKey, menuKey, opmKey].filter(Boolean)
      )
    ];

    for (const key of keys) {
      const user = await lookupFirebase(idToken, key);

      if (user) {
        return {
          ok: true,
          user
        };
      }
    }

    return {
      ok: false,
      status: 401,
      error: "Session Firebase invalide."
    };

  } catch {
    return {
      ok: false,
      status: 503,
      error: "Vérification Firebase momentanément indisponible."
    };
  }
}

// ========================================
// CONNEXION GITHUB APP
// ========================================

function base64Url(value) {
  return btoa(value)
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

function base64UrlBytes(bytes) {
  let binary = "";

  for (const byte of bytes) {
    binary += String.fromCharCode(byte);
  }

  return base64Url(binary);
}

function joinBytes(...arrays) {
  const length = arrays.reduce(
    (sum, item) => sum + item.length,
    0
  );

  const result = new Uint8Array(length);
  let offset = 0;

  for (const item of arrays) {
    result.set(item, offset);
    offset += item.length;
  }

  return result;
}

function derLength(length) {
  if (length < 128) {
    return new Uint8Array([length]);
  }

  const bytes = [];
  let value = length;

  while (value > 0) {
    bytes.unshift(value & 255);
    value >>= 8;
  }

  return new Uint8Array([
    128 | bytes.length,
    ...bytes
  ]);
}

function derBlock(tag, content) {
  return joinBytes(
    new Uint8Array([tag]),
    derLength(content.length),
    content
  );
}

function privateKeyToPkcs8(pem) {
  const clean = pem
    .replace(/-----BEGIN RSA PRIVATE KEY-----/g, "")
    .replace(/-----END RSA PRIVATE KEY-----/g, "")
    .replace(/-----BEGIN PRIVATE KEY-----/g, "")
    .replace(/-----END PRIVATE KEY-----/g, "")
    .replace(/\s/g, "");

  const binary = atob(clean);

  const pkcs1 = Uint8Array.from(
    binary,
    (character) => character.charCodeAt(0)
  );

  if (pem.includes("BEGIN PRIVATE KEY")) {
    return pkcs1;
  }

  const algorithm = new Uint8Array([
    0x30, 0x0d,
    0x06, 0x09,
    0x2a, 0x86, 0x48, 0x86,
    0xf7, 0x0d, 0x01, 0x01, 0x01,
    0x05, 0x00
  ]);

  const version = new Uint8Array([
    0x02, 0x01, 0x00
  ]);

  const privateKey = derBlock(0x04, pkcs1);

  return derBlock(
    0x30,
    joinBytes(version, algorithm, privateKey)
  );
}

async function createGitHubToken(env) {
  if (
    !env.GITHUB_APP_ID ||
    !env.GITHUB_PRIVATE_KEY ||
    !env.GITHUB_INSTALLATION_ID
  ) {
    throw new Error("Configuration GitHub incomplète.");
  }

  const now = Math.floor(Date.now() / 1000);

  const header = base64Url(
    JSON.stringify({
      alg: "RS256",
      typ: "JWT"
    })
  );

  const payload = base64Url(
    JSON.stringify({
      iat: now - 60,
      exp: now + 540,
      iss: String(env.GITHUB_APP_ID)
    })
  );

  const unsigned = header + "." + payload;

  const keyData = privateKeyToPkcs8(
    env.GITHUB_PRIVATE_KEY
  );

  const privateKey = await crypto.subtle.importKey(
    "pkcs8",
    keyData,
    {
      name: "RSASSA-PKCS1-v1_5",
      hash: "SHA-256"
    },
    false,
    ["sign"]
  );

  const signature = await crypto.subtle.sign(
    "RSASSA-PKCS1-v1_5",
    privateKey,
    new TextEncoder().encode(unsigned)
  );

  const jwt =
    unsigned + "." +
    base64UrlBytes(new Uint8Array(signature));

  const response = await fetch(
    "https://api.github.com/app/installations/" +
    encodeURIComponent(env.GITHUB_INSTALLATION_ID) +
    "/access_tokens",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + jwt,
        Accept: "application/vnd.github+json",
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "AI-HUB"
      }
    }
  );

  const result = await response.json();

  if (!response.ok || !result.token) {
    throw new Error(
      result.message ||
      "Impossible de se connecter à GitHub."
    );
  }

  return result.token;
}

// ========================================
// API GITHUB
// ========================================

async function githubApi(token, path, options = {}) {
  const response = await fetch(
    "https://api.github.com" + path,
    {
      ...options,
      headers: {
        Accept: "application/vnd.github+json",
        Authorization: "Bearer " + token,
        "X-GitHub-Api-Version": "2022-11-28",
        "User-Agent": "AI-HUB",
        ...(options.headers || {})
      }
    }
  );

  const raw = await response.text();

  let data;

  try {
    data = raw ? JSON.parse(raw) : {};
  } catch {
    data = { message: raw };
  }

  return {
    ok: response.ok,
    status: response.status,
    data
  };
}

// ========================================
// DEPOTS AUTORISES
// ========================================

async function getInstalledRepo(token, requestedRepo) {
  const allowedRepositories = [
    "gregory-bot-dot/mon-ia",
    "gregory-bot-dot/family-hub",
    "gregory-bot-dot/angus"
  ];

  const requested = String(requestedRepo)
    .trim()
    .toLowerCase();

  const requestedFullName = requested.includes("/")
    ? requested
    : "gregory-bot-dot/" + requested;

  if (!allowedRepositories.includes(requestedFullName)) {
    throw new Error(
      "Ce dépôt n'est pas autorisé pour AI HUB."
    );
  }

  const result = await githubApi(
    token,
    "/installation/repositories?per_page=100"
  );

  if (!result.ok) {
    throw new Error(
      result.data.message ||
      "Impossible de lire les dépôts GitHub."
    );
  }

  const repositories = result.data.repositories || [];

  const repo = repositories.find((item) =>
    String(item.full_name).toLowerCase() === requestedFullName
  );

  if (!repo) {
    throw new Error(
      "Dépôt absent de l'installation GitHub."
    );
  }

  return repo;
}

// ========================================
// ENCODAGE UTF-8
// ========================================

function encodeBase64Utf8(content) {
  const bytes = new TextEncoder().encode(content);
  let binary = "";

  for (let i = 0; i < bytes.length; i++) {
    binary += String.fromCharCode(bytes[i]);
  }

  return btoa(binary);
}

// ========================================
// VERIFICATION SHA FICHIER
// ========================================

async function verifyGitHubFileSha(
  token,
  repoPath,
  filePath,
  expectedSha,
  branch
) {
  const encodedPath = filePath
    .split("/")
    .map(encodeURIComponent)
    .join("/");

  const result = await githubApi(
    token,
    "/repos/" + repoPath + "/contents/" +
    encodedPath + "?ref=" + encodeURIComponent(branch)
  );

  if (!result.ok) {
    throw new Error(
      "Impossible de vérifier le fichier sur GitHub."
    );
  }

  if (result.data.sha !== expectedSha) {
    throw new Error(
      "Le fichier a changé sur GitHub depuis sa lecture. Recharge-le avant de continuer."
    );
  }

  return result.data;
}

// ========================================
// WORKER PRINCIPAL
// ========================================

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const cors = corsHeaders(request, env);
    const origin = request.headers.get("Origin");
    const list = allowedOrigins(env);

    if (origin && list.length && !list.includes(origin)) {
      return json(
        { error: "Origine non autorisée." },
        403
      );
    }

    // OPTIONS CORS
    if (request.method === "OPTIONS") {
      if (!origin || !list.length || !list.includes(origin)) {
        return new Response(null, { status: 403 });
      }

      return new Response(null, {
        status: 204,
        headers: cors
      });
    }

    // Les missions des applications sont authentifiées par ANGUS, pas par le Firebase AI HUB.
    const missionGateway = await handleMissionGateway(request, cors);
    if (missionGateway) return missionGateway;

        // AUTHENTIFICATION
    const isFamilyHubRoute = url.pathname === "/family-hub/assistant";
    const isAngusAICompletionRoute = url.pathname === "/api/v1/apps/angus/ai/complete";
    const isAngusServiceRoute = isAngusAICompletionRoute || url.pathname === "/api/v1/apps/angus/services" || url.pathname === "/api/v1/apps/angus/services/execute";
    let auth;

    if (isAngusServiceRoute) {
      const expected = env.ANGUS_SERVICE_TOKEN;
      const supplied = request.headers.get("Authorization") || "";
      if (!expected || supplied !== "Bearer " + expected) {
        return json({ error: "Accès ANGUS refusé." }, 401, cors);
      }
      auth = { ok: true, app_id: "angus" };
    } else if (isFamilyHubRoute) {
      const expected = env.FAMILY_HUB_SERVICE_TOKEN;
      const supplied = request.headers.get("Authorization") || "";
      if (request.method !== "POST") return json({ error: "Méthode non autorisée." }, 405, cors);
      if (!expected || supplied !== "Bearer " + expected) {
        return json({ error: "Accès Family Hub refusé." }, 401, cors);
      }
      url.pathname = "/";
      auth = { ok: true };
    } else {
      auth = await authenticate(request, env);
    }

    if (!auth.ok) {
      return json(
        { error: auth.error },
        auth.status,
        cors
      );
    }

    if (isAngusAICompletionRoute) {
      const delegatedUserId = request.headers.get("X-Angus-User-Id") || "";
      if (!delegatedUserId) {
        return json({ error: "Identité utilisateur déléguée absente." }, 401, cors);
      }
      const { handleAngusAICompletion } = await import("./angus-ai-completion.js");
      return await handleAngusAICompletion(request, env, cors, delegatedUserId);
    }

    if (isAngusServiceRoute) {
      const { handleApplicationServiceAccess } = await import("./application-service-access.js");
      const response = await handleApplicationServiceAccess(request, env, cors);
      if (response) return response;
    }

    // Gestionnaire des clés API de services non-IA (ex. Tavily).
    if (!isFamilyHubRoute && url.pathname.startsWith("/api/v1/service-credentials")) {
      const { handleServiceCredentialManagement } = await import("./service-credentials.js");
      const response = await handleServiceCredentialManagement(request, env, auth, cors);
      if (response) return response;
    }

    // Gestionnaire fournisseurs : réservé aux sessions Firebase utilisateur.
    if (!isFamilyHubRoute && url.pathname.startsWith("/api/v1/providers")) {
      const { handleProviderManagement } = await import("./provider-management.js");
      const response = await handleProviderManagement(request, env, auth, cors);
      if (response) return response;
    }

    // Gestionnaire des services API non-IA.
    if (!isFamilyHubRoute && url.pathname.startsWith("/api/v1/services")) {
      const { handleServiceManagement } = await import("./service-management.js");
      const response = await handleServiceManagement(request, env, auth, cors);
      if (response) return response;
    }

    // ========================================
    // TEST TEMPORAIRE — TRANSCRIPTION D'UNE VIDEO MP4 TIKTOK
    // Reçoit une URL MP4 TikTok CDN et envoie le fichier à Groq Whisper.
    // Cette route est indépendante de TikWM et de /tiktok/transcribe.
    // ========================================
    if (url.pathname === "/tiktok/transcribe-video-test") {
      if (request.method !== "POST") {
        return json({ error: "Méthode non autorisée." }, 405, cors);
      }

      try {
        const body = await request.json();
        const tiktokUrl = String(body.video_url || "").trim();
        let parsed;

        try {
          parsed = new URL(tiktokUrl);
        } catch {
          return json({ error: "URL de publication TikTok invalide." }, 400, cors);
        }

        const host = parsed.hostname.toLowerCase();
        if (
          parsed.protocol !== "https:" ||
          !(host === "tiktok.com" || host.endsWith(".tiktok.com")) ||
          !parsed.pathname.includes("/video/")
        ) {
          return json({ error: "Seules les URL publiques de publication TikTok sont acceptées." }, 400, cors);
        }

        if (!env.GROQ_API_KEY) {
          return json({ error: "Clé Groq absente dans Cloudflare." }, 503, cors);
        }

        const downloadUrl = new URL("https://download-tktk-video.drummerduck.com/api/download");
        downloadUrl.searchParams.set("url", parsed.toString());
        downloadUrl.searchParams.set("quality", "720p");

        const videoResponse = await fetch(downloadUrl.toString(), {
          headers: { "Accept": "video/mp4" }
        });

        if (!videoResponse.ok) {
          return json({ error: "Téléchargement de la vidéo impossible (HTTP " + videoResponse.status + ")." }, 502, cors);
        }

        const declaredSize = Number(videoResponse.headers.get("content-length") || 0);
        if (declaredSize > 25 * 1024 * 1024) {
          return json({ error: "La vidéo dépasse la limite Groq de 25 Mo." }, 413, cors);
        }

        const videoBytes = await videoResponse.arrayBuffer();
        if (!videoBytes.byteLength) {
          return json({ error: "Le fichier vidéo est vide." }, 502, cors);
        }
        if (videoBytes.byteLength > 25 * 1024 * 1024) {
          return json({ error: "La vidéo dépasse la limite Groq de 25 Mo." }, 413, cors);
        }

        const groqForm = new FormData();
        groqForm.append(
          "file",
          new Blob([videoBytes], { type: "video/mp4" }),
          "tiktok-video.mp4"
        );
        groqForm.append("model", "whisper-large-v3-turbo");
        groqForm.append("language", "fr");
        groqForm.append("response_format", "verbose_json");
        groqForm.append("timestamp_granularities[]", "segment");

        const groqResponse = await fetch(
          "https://api.groq.com/openai/v1/audio/transcriptions",
          {
            method: "POST",
            headers: { Authorization: "Bearer " + env.GROQ_API_KEY },
            body: groqForm
          }
        );

        if (!groqResponse.ok) {
          const detail = await groqResponse.text();
          return json({
            error: groqResponse.status === 429
              ? "Limite gratuite Groq atteinte."
              : "Groq n'a pas pu transcrire la vidéo.",
            status: groqResponse.status,
            detail: detail.slice(0, 300),
            video_size: videoBytes.byteLength
          }, groqResponse.status === 429 ? 429 : 502, cors);
        }

        const transcription = await groqResponse.json();
        return json({
          success: true,
          text: String(transcription.text || "").trim(),
          segments: Array.isArray(transcription.segments)
            ? transcription.segments.map(segment => ({
                start: Number(segment.start) || 0,
                end: Number(segment.end) || 0,
                text: String(segment.text || "").trim()
              })).filter(segment => segment.text)
            : [],
          language: transcription.language || "fr",
          model: "whisper-large-v3-turbo",
          source: "drummerduck-mp4",
          video_size: videoBytes.byteLength
        }, 200, cors);
      } catch (error) {
        return json({
          error: error.message || "Test de transcription vidéo impossible."
        }, 502, cors);
      }
    }

    // ========================================
    // RECUPERATION SECURISEE DES METADONNEES TIKTOK
    // ========================================
    // ========================================
    // TRANSCRIPTION AUDIO TIKTOK — GROQ WHISPER
    // ========================================
    if (url.pathname === "/tiktok/transcribe") {
      if (request.method !== "POST") {
        return json({ error: "Méthode non autorisée." }, 405, cors);
      }

      let meta = null;
      try {
        const body = await request.json();
        const videoUrl = String(body.url || "").trim();
        let parsed;

        try {
          parsed = new URL(videoUrl);
        } catch {
          return json({ error: "Lien TikTok invalide." }, 400, cors);
        }

        const host = parsed.hostname.toLowerCase();
        if (
          !["tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"].includes(host) ||
          !/^https?:$/.test(parsed.protocol)
        ) {
          return json({ error: "Seuls les liens TikTok sont acceptés." }, 400, cors);
        }

        const tikwmForm = new URLSearchParams();
        tikwmForm.set("url", videoUrl);
        tikwmForm.set("hd", "1");

        let tikwmResponse = null;
        let tikwmResult = null;
        let tikwmRateLimited = false;
        let tikwmQuotaExhausted = false;

        // Ne pas retenter lorsque TikWM confirme l'épuisement du quota journalier.
        for (let attempt = 0; attempt < 3; attempt++) {
          if (attempt > 0) {
            await new Promise(resolve =>
              setTimeout(resolve, attempt === 1 ? 1500 : 2500)
            );
          }

          tikwmResponse = await fetch("https://www.tikwm.com/api/", {
            method: "POST",
            headers: {
              "Content-Type": "application/x-www-form-urlencoded",
              "Accept": "application/json",
              "User-Agent": "Mozilla/5.0"
            },
            body: tikwmForm.toString()
          });

          try {
            tikwmResult = await tikwmResponse.clone().json();
          } catch {
            tikwmResult = {};
          }

          const tikwmMessage = String(
            tikwmResult.msg || tikwmResult.message || ""
          );
          tikwmQuotaExhausted = /free api limit/i.test(tikwmMessage);
          tikwmRateLimited =
            tikwmResponse.status === 429 ||
            /rate.?limit|too many requests/i.test(tikwmMessage);

          if (tikwmQuotaExhausted || !tikwmRateLimited || attempt === 2) break;
        }

        if (!tikwmResponse || !tikwmResponse.ok && !tikwmRateLimited && !tikwmQuotaExhausted) {
          return json({ error: "TikWM est momentanément indisponible." }, 502, cors);
        }

        if (tikwmQuotaExhausted) {
          return json({
            error: "Le quota journalier gratuit de TikWM est épuisé. Aucun nouvel essai ne sera effectué."
          }, 429, cors);
        }

        if (tikwmRateLimited) {
          return json({
            error: "TikWM limite temporairement les demandes après plusieurs tentatives espacées. Réessaie plus tard."
          }, 429, cors);
        }

        const video = tikwmResult.data || {};
        const captionTextKeys = ["title", "content_desc", "desc", "description", "caption", "text"];
        const captionFieldLengths = Object.fromEntries(captionTextKeys.map(key => [
          key,
          typeof video[key] === "string" ? video[key].trim().length : 0
        ]));
        const captionFieldNames = captionTextKeys
          .filter(key => captionFieldLengths[key] > 0);
        const captionParts = captionFieldNames.map(key => video[key]);
        const caption = [...new Set(captionParts.map(value => value.trim()))].join("\n");
        meta = {
          title: String(video.title || "").trim(),
          caption,
          tikwm_fields: Object.keys(video),
          caption_fields: captionFieldNames,
          caption_field_lengths: captionFieldLengths,
          author: video.author && video.author.unique_id ? video.author.unique_id : "",
          cover_url: video.cover || "",
          video_url: video.hdplay || video.play || "",
          audio_url: video.music || "",
          source: "tikwm"
        };
        const audioUrl = video.music;
        if (tikwmResult.code !== 0 || !audioUrl) {
          return json({
            meta,
            error: tikwmResult.msg || "Aucune piste audio disponible pour cette vidéo."
          }, 502, cors);
        }
        let audioParsed;
        try {
          audioParsed = new URL(audioUrl);
        } catch {
          return json({ meta, error: "Lien audio fourni par TikWM invalide." }, 502, cors);
        }

        if (audioParsed.protocol !== "https:") {
          return json({ meta, error: "La source audio n’est pas sécurisée." }, 502, cors);
        }

        const audioResponse = await fetch(audioParsed.toString(), {
          headers: { "User-Agent": "Mozilla/5.0" }
        });

        if (!audioResponse.ok) {
          return json({ meta, error: "Téléchargement de l’audio TikTok impossible." }, 502, cors);
        }

        const declaredSize = Number(audioResponse.headers.get("content-length") || 0);
        if (declaredSize > 25 * 1024 * 1024) {
          return json({ meta, error: "Le fichier audio dépasse la limite gratuite de 25 Mo." }, 413, cors);
        }

        const audioBytes = await audioResponse.arrayBuffer();
        if (!audioBytes.byteLength) {
          return json({ meta, error: "La piste audio TikTok est vide." }, 502, cors);
        }
        if (audioBytes.byteLength > 25 * 1024 * 1024) {
          return json({ error: "Le fichier audio dépasse la limite gratuite de 25 Mo." }, 413, cors);
        }

        const path = audioParsed.pathname.toLowerCase();
        const extension = (path.match(/\.(mp3|m4a|mp4|mpeg|mpga|ogg|wav|webm|flac)$/) || [])[1] || "mp3";
        const mimeTypes = {
          mp3: "audio/mpeg",
          m4a: "audio/mp4",
          mp4: "audio/mp4",
          mpeg: "audio/mpeg",
          mpga: "audio/mpeg",
          ogg: "audio/ogg",
          wav: "audio/wav",
          webm: "audio/webm",
          flac: "audio/flac"
        };

        let transcription = null;
        let transcriptionSource = "";
        let groqFailure = null;

        if (env.GROQ_API_KEY) {
          const groqForm = new FormData();
          groqForm.append(
            "file",
            new Blob([audioBytes], {
              type: mimeTypes[extension] || "audio/mpeg"
            }),
            "tiktok-audio." + extension
          );
          groqForm.append("model", "whisper-large-v3-turbo");
          groqForm.append("language", "fr");
          groqForm.append("response_format", "verbose_json");
          groqForm.append("timestamp_granularities[]", "segment");

          try {
            const groqResponse = await fetch(
              "https://api.groq.com/openai/v1/audio/transcriptions",
              {
                method: "POST",
                headers: {
                  Authorization: "Bearer " + env.GROQ_API_KEY
                },
                body: groqForm
              }
            );

            if (groqResponse.ok) {
              transcription = await groqResponse.json();
              transcriptionSource = "groq";
            } else {
              const detail = await groqResponse.text();
              if (groqResponse.status === 401 || groqResponse.status === 403) {
                return json({
                  meta,
                  error: "La clé Groq configurée dans Cloudflare est refusée.",
                  detail: detail.slice(0, 300)
                }, 502, cors);
              }
              if (groqResponse.status !== 429 && groqResponse.status < 500) {
                return json({
                  meta,
                  error: "Groq n’a pas pu transcrire cette piste audio.",
                  detail: detail.slice(0, 300)
                }, 502, cors);
              }
              groqFailure = "Groq HTTP " + groqResponse.status;
            }
          } catch (error) {
            groqFailure = error.message || "Groq inaccessible";
          }
        } else {
          groqFailure = "Clé Groq absente";
        }

        if (!transcription) {
          if (!env.AI || typeof env.AI.run !== "function") {
            return json({
              meta,
              error: "Groq indisponible et liaison Cloudflare AI non configurée.",
              detail: groqFailure
            }, 503, cors);
          }

          try {
            const bytes = new Uint8Array(audioBytes);
            let binaryAudio = "";
            const base64ChunkSize = 0x8000;
            for (let offset = 0; offset < bytes.length; offset += base64ChunkSize) {
              binaryAudio += String.fromCharCode(
                ...bytes.subarray(offset, Math.min(offset + base64ChunkSize, bytes.length))
              );
            }
            const audioBase64 = btoa(binaryAudio);
            transcription = await env.AI.run(
              "@cf/openai/whisper-large-v3-turbo",
              {
                audio: audioBase64,
                language: "fr",
                task: "transcribe"
              }
            );
            transcriptionSource = "cloudflare-workers-ai";
          } catch (error) {
            return json({
              meta,
              error: "Groq indisponible et Cloudflare Whisper n’a pas pu prendre le relais.",
              detail: String(error.message || error).slice(0, 300),
              groq_error: groqFailure
            }, 502, cors);
          }
        }

        return json({
          meta,
          text: String(transcription.text || "").trim(),
          segments: Array.isArray(transcription.segments)
            ? transcription.segments.map(segment => ({
                start: Number(segment.start) || 0,
                end: Number(segment.end) || 0,
                text: String(segment.text || "").trim()
              })).filter(segment => segment.text)
            : [],
          language: transcription.language || "fr",
          model: transcriptionSource === "groq"
            ? "whisper-large-v3-turbo"
            : "@cf/openai/whisper-large-v3-turbo",
          source: transcriptionSource
        }, 200, cors);
      } catch (error) {
        return json({
          ...(meta ? { meta } : {}),
          error: error.message || "Transcription audio impossible."
        }, 502, cors);
      }
    }

    if (url.pathname === "/tiktok/oembed") {
      if (request.method !== "POST") {
        return json({ error: "Méthode non autorisée." }, 405, cors);
      }

      try {
        const body = await request.json();
        const videoUrl = String(body.url || "").trim();
        let parsed;

        try {
          parsed = new URL(videoUrl);
        } catch {
          return json({ error: "Lien TikTok invalide." }, 400, cors);
        }

        const host = parsed.hostname.toLowerCase();
        if (
          !["tiktok.com", "www.tiktok.com", "vm.tiktok.com", "vt.tiktok.com", "m.tiktok.com"].includes(host) ||
          !/^https?:$/.test(parsed.protocol)
        ) {
          return json({ error: "Seuls les liens TikTok sont acceptés." }, 400, cors);
        }

        // TikWM first, then official TikTok oEmbed for public metadata.
        const form = new URLSearchParams();
        form.set("url", videoUrl);
        form.set("hd", "1");
        let primaryError = "";
        try {
          const upstream = await fetch("https://www.tikwm.com/api/", {
            method: "POST",
            headers: {"Content-Type": "application/x-www-form-urlencoded", "Accept": "application/json", "User-Agent": "Mozilla/5.0"},
            body: form.toString(),
            signal: AbortSignal.timeout(7000)
          });
          const result = await upstream.json();
          if (!upstream.ok || result.code !== 0 || !result.data) {
            throw new Error(String(result.msg || "TikWM HTTP " + upstream.status));
          }
          const video = result.data;
          const caption = [video.title, video.content_desc, video.desc, video.description, video.caption, video.text]
            .filter(value => typeof value === "string" && value.trim()).sort((a,b) => b.length-a.length)[0] || "";
          if (!caption.trim()) throw new Error("TikWM : légende absente.");
          return json({
            title: String(video.title || caption).trim(),
            caption: caption.trim(),
            author: video.author && video.author.unique_id ? video.author.unique_id : "",
            cover_url: video.cover || "",
            video_url: video.hdplay || video.play || "",
            audio_url: video.music || "",
            source: "tikwm"
          }, 200, cors);
        } catch (error) {
          primaryError = String(error.message || "TikWM indisponible");
        }
        try {
          const endpoint = new URL("https://www.tiktok.com/oembed");
          endpoint.searchParams.set("url", videoUrl);
          const fallback = await fetch(endpoint.toString(), {
            headers: {"Accept": "application/json"},
            signal: AbortSignal.timeout(7000)
          });
          if (!fallback.ok) throw new Error("HTTP " + fallback.status);
          const data = await fallback.json();
          const title = typeof data.title === "string" ? data.title.trim() : "";
          if (!title) throw new Error("Aucune description disponible");
          return json({
            title, caption: title,
            author: typeof data.author_name === "string" ? data.author_name : "",
            cover_url: typeof data.thumbnail_url === "string" ? data.thumbnail_url : "",
            video_url: "", audio_url: "",
            source: "tiktok-oembed",
            partial: true
          }, 200, cors);
        } catch (error) {
          const embedError = String(error.message || "indisponible");
          try {
            let target = new URL(videoUrl);
            let page;
            for (let hop = 0; hop < 4; hop++) {
              if (target.protocol !== "https:" || !["tiktok.com","www.tiktok.com","vm.tiktok.com","vt.tiktok.com","m.tiktok.com"].includes(target.hostname)) throw new Error("Redirection non autorisée");
              page = await fetch(target.href, {redirect:"manual",headers:{"Accept":"text/html","User-Agent":"Mozilla/5.0"},signal:AbortSignal.timeout(3000)});
              if (page.status < 300 || page.status >= 400) break;
              const location = page.headers.get("location");
              if (!location) throw new Error("Redirection vide");
              target = new URL(location,target);
            }
            if (!page.ok) throw new Error("HTTP " + page.status);
            const html = await page.text();
            let caption = "", cover = "", subtitles = "";
            const script = html.match(/<script[^>]+id=["']__UNIVERSAL_DATA_FOR_REHYDRATION__["'][^>]*>([\s\S]*?)<\/script>/i);
            if (script) {
              try {
                const item = JSON.parse(script[1])?.__DEFAULT_SCOPE__?.["webapp.video-detail"]?.itemInfo?.itemStruct;
                if (typeof item?.desc === "string") caption = item.desc.trim();
                if (typeof item?.video?.cover === "string" && /^https:\/\//i.test(item.video.cover)) cover = item.video.cover;
                const tracks = item?.video?.subtitleInfos || item?.video?.SubtitleInfos || [];
                const track = Array.isArray(tracks) ? tracks.find(t => /^fr(?:[-_]|$)/i.test(t.LanguageCode || t.languageCode || "")) || tracks[0] : null;
                const subtitleUrl = track?.Url || track?.url;
                if (typeof subtitleUrl === "string") {
                  try {
                    const u = new URL(subtitleUrl);
                    if (u.protocol === "https:" && !u.username && !u.password && (!u.port || u.port === "443") && /(?:^|\.)(?:tiktokcdn\.com|tiktokcdn-us\.com|tiktokv\.com|byteoversea\.com)$/.test(u.hostname)) {
                      const response = await fetch(u.href,{redirect:"error",signal:AbortSignal.timeout(2500)});
                      if (response.ok) {
                        const raw = (await response.text()).slice(0,60000);
                        subtitles = raw.split(/\r?\n/).filter(line => line.trim() && !/^(WEBVTT|NOTE|STYLE|REGION|\d+$)/.test(line.trim()) && !line.includes("-->")).join("\n").slice(0,12000);
                      }
                    }
                  } catch {}
                }
              } catch {}
            }
            if (!caption) {
              for (const tag of html.match(/<meta\b[^>]*>/gi) || []) {
                if (!/\bproperty=["']og:description["']/i.test(tag)) continue;
                const value = tag.match(/\bcontent=(["'])(.*?)\1/i);
                if (value) caption = value[2].replace(/&quot;/g,'"').replace(/&#39;/g,"'").replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&amp;/g,"&").trim();
              }
            }
            if (!caption || /^(TikTok|Watch videos on TikTok)$/i.test(caption)) throw new Error("Aucune légende publique");
            return json({title:caption,caption,subtitles,author:"",cover_url:cover,video_url:"",audio_url:"",source:"tiktok-public-page",partial:true},200,cors);
          } catch (pageError) {
            return json({error:"TikWM : " + primaryError + " ; TikTok oEmbed : " + embedError + " ; Page publique : " + String(pageError.message || "indisponible")},502,cors);
          }
        }
      } catch (error) {
        return json(
          { error: error.message || "Récupération TikTok impossible." },
          502,
          cors
        );
      }
    }

    // ========================================
    // GITHUB
    // ========================================

    if (url.pathname.startsWith("/github/")) {
      const isWriteRoute =
        url.pathname === "/github/write" ||
        url.pathname === "/github/commit";

      if (
        (isWriteRoute && request.method !== "POST") ||
        (!isWriteRoute && request.method !== "GET")
      ) {
        return json(
          { error: "Méthode non autorisée." },
          405,
          cors
        );
      }

      try {
        const token = await createGitHubToken(env);

        // LISTE DES DEPOTS
        if (url.pathname === "/github/repos") {
          const result = await githubApi(
            token,
            "/installation/repositories?per_page=100"
          );

          if (!result.ok) {
            return json(
              {
                error:
                  result.data.message || "Erreur GitHub."
              },
              result.status,
              cors
            );
          }

          const repositories =
            (result.data.repositories || []).map((repo) => ({
              name: repo.name,
              full_name: repo.full_name,
              private: repo.private,
              default_branch: repo.default_branch,
              html_url: repo.html_url
            }));

          return json(
            { success: true, repositories },
            200,
            cors
          );
        }

        // DEPOT DEMANDE
        const requestedRepo = url.searchParams.get("repo");

        if (!requestedRepo) {
          return json(
            { error: "Nom du dépôt manquant." },
            400,
            cors
          );
        }

        const repo = await getInstalledRepo(
          token,
          requestedRepo
        );

        const repoPath = repo.full_name
          .split("/")
          .map(encodeURIComponent)
          .join("/");

        // ========================================
        // ECRITURE SECURISEE D'UN FICHIER
        // ========================================

        if (url.pathname === "/github/write") {
          let body;

          try {
            body = await request.json();
          } catch {
            return json(
              { error: "Données JSON invalides." },
              400,
              cors
            );
          }

          const filePath = body.path;
          const expectedSha = body.sha;
          const content = body.content;
          const confirmed = body.confirmed;
          const branch = body.branch;

          if (confirmed !== true) {
            return json(
              { error: "Confirmation obligatoire." },
              403,
              cors
            );
          }

          if (
            typeof filePath !== "string" ||
            !filePath ||
            filePath.startsWith("/") ||
            filePath.includes("\\") ||
            filePath.split("/").some(
              (part) =>
                !part ||
                part === "." ||
                part === ".." ||
                part.toLowerCase() === ".git"
            )
          ) {
            return json(
              { error: "Chemin de fichier invalide." },
              400,
              cors
            );
          }

          if (
            typeof expectedSha !== "string" ||
            !/^[a-f0-9]{40}$/i.test(expectedSha)
          ) {
            return json(
              { error: "SHA du fichier invalide." },
              400,
              cors
            );
          }

          if (
            typeof content !== "string" ||
            content.length > 900000
          ) {
            return json(
              { error: "Contenu absent ou trop volumineux." },
              400,
              cors
            );
          }

          if (branch !== repo.default_branch) {
            return json(
              { error: "Branche non autorisée." },
              403,
              cors
            );
          }

          try {
            await verifyGitHubFileSha(
              token,
              repoPath,
              filePath,
              expectedSha,
              repo.default_branch
            );
          } catch (error) {
            return json(
              { error: error.message },
              409,
              cors
            );
          }

          const encodedPath = filePath
            .split("/")
            .map(encodeURIComponent)
            .join("/");

          const result = await githubApi(
            token,
            "/repos/" + repoPath +
            "/contents/" + encodedPath,
            {
              method: "PUT",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                message: "Modification depuis AI HUB",
                content: encodeBase64Utf8(content),
                sha: expectedSha,
                branch: repo.default_branch
              })
            }
          );

          if (!result.ok) {
            return json(
              {
                error:
                  result.data.message ||
                  "Écriture GitHub impossible."
              },
              result.status,
              cors
            );
          }

          return json(
            {
              success: true,
              message: "Fichier mis à jour sur GitHub.",
              path: filePath,
              sha: result.data.content?.sha || null,
              commit: result.data.commit?.sha || null
            },
            200,
            cors
          );
        }

        // ========================================
        // COMMIT MULTI-FICHIERS ATOMIQUE
        // ========================================

        if (url.pathname === "/github/commit") {
          let body;

          try {
            body = await request.json();
          } catch {
            return json(
              { error: "Données JSON invalides." },
              400,
              cors
            );
          }

          if (body.confirmed !== true) {
            return json(
              { error: "Confirmation utilisateur obligatoire." },
              400,
              cors
            );
          }

          const branch = repo.default_branch;
          const baseCommit = body.baseCommit;
          const changes = body.changes;

          if (body.branch !== branch) {
            return json(
              { error: "Branche non autorisée." },
              400,
              cors
            );
          }

          if (
            typeof baseCommit !== "string" ||
            !/^[a-f0-9]{40}$/i.test(baseCommit)
          ) {
            return json(
              { error: "Commit de référence invalide." },
              400,
              cors
            );
          }

          if (
            !Array.isArray(changes) ||
            changes.length < 1 ||
            changes.length > 30
          ) {
            return json(
              { error: "Nombre de fichiers invalide (1 à 30)." },
              400,
              cors
            );
          }

          let totalSize = 0;
          const seenPaths = new Set();

          for (const change of changes) {
            if (!change || typeof change !== "object") {
              return json(
                { error: "Modification de fichier invalide." },
                400,
                cors
              );
            }

            const path = change.path;
            const operation = change.operation;

            if (
              typeof path !== "string" ||
              !path ||
              path.length > 500 ||
              path.startsWith("/") ||
              path.includes("\\") ||
              path.includes("\0") ||
              path.split("/").some(part =>
                !part ||
                part === "." ||
                part === ".." ||
                part.toLowerCase() === ".git"
              )
            ) {
              return json(
                { error: "Chemin de fichier interdit." },
                400,
                cors
              );
            }

            if (seenPaths.has(path)) {
              return json(
                { error: "Chemin de fichier dupliqué : " + path },
                400,
                cors
              );
            }

            seenPaths.add(path);

            if (!["create", "update", "delete"].includes(operation)) {
              return json(
                { error: "Opération invalide pour " + path },
                400,
                cors
              );
            }

            if (
              operation === "create" ||
              operation === "update"
            ) {
              if (typeof change.content !== "string") {
                return json(
                  { error: "Contenu invalide pour " + path },
                  400,
                  cors
                );
              }

              const size = new TextEncoder()
                .encode(change.content).length;

              if (size > 250000) {
                return json(
                  { error: "Fichier trop volumineux : " + path },
                  400,
                  cors
                );
              }

              totalSize += size;
            }

            if (
              operation === "update" ||
              operation === "delete"
            ) {
              if (
                typeof change.sha !== "string" ||
                !/^[a-f0-9]{40}$/i.test(change.sha)
              ) {
                return json(
                  { error: "SHA manquant ou invalide : " + path },
                  400,
                  cors
                );
              }
            }
          }

          if (totalSize > 1200000) {
            return json(
              { error: "Volume total des fichiers trop important." },
              400,
              cors
            );
          }

          // 1. VERIFIER LA BRANCHE
          const refResult = await githubApi(
            token,
            "/repos/" + repoPath +
            "/git/ref/heads/" + encodeURIComponent(branch)
          );

          if (!refResult.ok) {
            return json(
              {
                error: "Impossible de vérifier la branche GitHub.",
                details: refResult.data
              },
              502,
              cors
            );
          }

          if (refResult.data.object.sha !== baseCommit) {
            return json(
              {
                error: "Le projet a changé depuis sa lecture. Recharge les fichiers avant de recommencer.",
                conflict: true
              },
              409,
              cors
            );
          }

          // 2. RECUPERER L'ARBORESCENCE
          const treeResult = await githubApi(
            token,
            "/repos/" + repoPath +
            "/git/trees/" + baseCommit + "?recursive=1"
          );

          if (
            !treeResult.ok ||
            !Array.isArray(treeResult.data.tree)
          ) {
            return json(
              { error: "Impossible de vérifier les fichiers actuels." },
              502,
              cors
            );
          }

          if (treeResult.data.truncated) {
            return json(
              {
                error: "Arborescence GitHub trop volumineuse pour une vérification sûre."
              },
              409,
              cors
            );
          }

          const currentFiles = new Map(
            treeResult.data.tree
              .filter(item => item.type === "blob")
              .map(item => [item.path, item.sha])
          );

          // 3. VERIFIER CHAQUE FICHIER
          for (const change of changes) {
            const currentSha = currentFiles.get(change.path);

            if (
              change.operation === "create" &&
              currentSha
            ) {
              return json(
                {
                  error: "Le fichier existe déjà : " + change.path,
                  conflict: true
                },
                409,
                cors
              );
            }

            if (
              (
                change.operation === "update" ||
                change.operation === "delete"
              ) &&
              currentSha !== change.sha
            ) {
              return json(
                {
                  error: "Le fichier a changé depuis sa lecture : " + change.path,
                  conflict: true
                },
                409,
                cors
              );
            }
          }

          // 4. CONSTRUIRE LE NOUVEL ARBRE
          const treeEntries = changes.map(change => {
            if (change.operation === "delete") {
              return {
                path: change.path,
                mode: "100644",
                type: "blob",
                sha: null
              };
            }

            return {
              path: change.path,
              mode: "100644",
              type: "blob",
              content: change.content
            };
          });

          const newTree = await githubApi(
            token,
            "/repos/" + repoPath + "/git/trees",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                base_tree: treeResult.data.sha,
                tree: treeEntries
              })
            }
          );

          if (!newTree.ok) {
            return json(
              {
                error: "Impossible de préparer le nouvel arbre Git.",
                details: newTree.data
              },
              502,
              cors
            );
          }

          // 5. CREER UN COMMIT UNIQUE
          const commitResult = await githubApi(
            token,
            "/repos/" + repoPath + "/git/commits",
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                message: "AI HUB : modification multi-fichiers",
                tree: newTree.data.sha,
                parents: [baseCommit]
              })
            }
          );

          if (!commitResult.ok) {
            return json(
              {
                error: "Impossible de créer le commit GitHub.",
                details: commitResult.data
              },
              502,
              cors
            );
          }

          // 6. PUBLIER SANS ECRASER UN CHANGEMENT CONCURRENT
          const updateRef = await githubApi(
            token,
            "/repos/" + repoPath +
            "/git/refs/heads/" + encodeURIComponent(branch),
            {
              method: "PATCH",
              headers: {
                "Content-Type": "application/json"
              },
              body: JSON.stringify({
                sha: commitResult.data.sha,
                force: false
              })
            }
          );

          if (!updateRef.ok) {
            return json(
              {
                error: "Le commit a été créé mais la branche n'a pas pu être mise à jour. Recharge le projet avant toute nouvelle tentative.",
                commit: commitResult.data.sha,
                details: updateRef.data
              },
              409,
              cors
            );
          }

          return json(
            {
              success: true,
              repository: repo.full_name,
              branch,
              commit: commitResult.data.sha,
              commitUrl: commitResult.data.html_url,
              filesChanged: changes.length,
              message: "Toutes les modifications ont été appliquées dans un seul commit."
            },
            200,
            cors
          );
        }

        // ========================================
        // ARBORESCENCE COMPLETE DU PROJET
        // ========================================

        if (url.pathname === "/github/project-tree") {
          const branch = repo.default_branch;

          const refResult = await githubApi(
            token,
            "/repos/" + repoPath +
            "/git/ref/heads/" + encodeURIComponent(branch)
          );

          if (!refResult.ok) {
            return json(
              { error: "Impossible de récupérer la branche GitHub." },
              refResult.status,
              cors
            );
          }

          const commitSha = refResult.data.object?.sha;

          if (!commitSha) {
            return json(
              { error: "Identifiant du commit introuvable." },
              500,
              cors
            );
          }

          const treeResult = await githubApi(
            token,
            "/repos/" + repoPath +
            "/git/trees/" + encodeURIComponent(commitSha) +
            "?recursive=1"
          );

          if (!treeResult.ok) {
            return json(
              { error: "Impossible de lire l'arborescence GitHub." },
              treeResult.status,
              cors
            );
          }

          if (!Array.isArray(treeResult.data.tree)) {
            return json(
              { error: "Arborescence GitHub invalide." },
              500,
              cors
            );
          }

          const files = treeResult.data.tree
            .filter(item => item.type === "blob")
            .map(item => ({
              path: item.path,
              name: item.path.split("/").pop(),
              size: item.size || 0,
              sha: item.sha
            }));

          return json(
            {
              success: true,
              repository: repo.full_name,
              branch,
              commit: commitSha,
              truncated: treeResult.data.truncated === true,
              total: files.length,
              files
            },
            200,
            cors
          );
        }

        // ========================================
        // CHEMIN DU DOSSIER OU FICHIER
        // ========================================

        const filePath =
          url.searchParams.get("path") || "";

        if (
          filePath.startsWith("/") ||
          filePath.includes("\\") ||
          filePath.split("/").some(
            (part) => part === "." || part === ".."
          )
        ) {
          return json(
            { error: "Chemin de fichier invalide." },
            400,
            cors
          );
        }

        const encodedPath = filePath
          .split("/")
          .filter(Boolean)
          .map(encodeURIComponent)
          .join("/");

        const apiPath =
          "/repos/" + repoPath + "/contents/" + encodedPath;

        // ========================================
        // EXPLORATION DES DOSSIERS
        // ========================================

        if (url.pathname === "/github/tree") {
          const result = await githubApi(
            token,
            apiPath + "?ref=" +
            encodeURIComponent(repo.default_branch)
          );

          if (!result.ok) {
            return json(
              {
                error:
                  result.data.message || "Dossier inaccessible."
              },
              result.status,
              cors
            );
          }

          if (!Array.isArray(result.data)) {
            return json(
              { error: "Ce chemin n'est pas un dossier." },
              400,
              cors
            );
          }

          const files = result.data.map((item) => ({
            name: item.name,
            path: item.path,
            type: item.type,
            size: item.size,
            html_url: item.html_url
          }));

          return json(
            {
              success: true,
              repository: repo.full_name,
              branch: repo.default_branch,
              path: filePath,
              files
            },
            200,
            cors
          );
        }

        // ========================================
        // LECTURE DU CONTENU D'UN FICHIER
        // ========================================

        if (url.pathname === "/github/file") {
          if (!filePath) {
            return json(
              { error: "Chemin du fichier manquant." },
              400,
              cors
            );
          }

          const result = await githubApi(
            token,
            apiPath + "?ref=" +
            encodeURIComponent(repo.default_branch)
          );

          if (!result.ok) {
            return json(
              {
                error:
                  result.data.message || "Fichier inaccessible."
              },
              result.status,
              cors
            );
          }

          const file = result.data;

          if (file.type !== "file" || !file.content) {
            return json(
              {
                error: "Fichier non disponible en lecture directe."
              },
              400,
              cors
            );
          }

          const binary = atob(
            file.content.replace(/\s/g, "")
          );

          const bytes = Uint8Array.from(
            binary,
            (character) => character.charCodeAt(0)
          );

          const content = new TextDecoder().decode(bytes);

          return json(
            {
              success: true,
              repository: repo.full_name,
              branch: repo.default_branch,
              name: file.name,
              path: file.path,
              size: file.size,
              sha: file.sha,
              content
            },
            200,
            cors
          );
        }

        return json(
          { error: "Route GitHub inconnue." },
          404,
          cors
        );

      } catch (error) {
        return json(
          {
            error:
              error.message ||
              "Erreur de connexion GitHub."
          },
          500,
          cors
        );
      }
    }

    // ========================================
    // SAUVEGARDE CLOUD
    // ========================================

    if (url.pathname === "/backup") {
      if (!env.AI_HUB_BACKUP) {
        return json(
          { error: "Sauvegarde cloud non configurée." },
          503,
          cors
        );
      }

      if (request.method === "GET") {
        const data = await env.AI_HUB_BACKUP.get("sessions");

        return new Response(data || "[]", {
          headers: {
            "Content-Type": "application/json",
            "Cache-Control": "no-store",
            ...cors
          }
        });
      }

      if (request.method === "POST") {
        try {
          const body = await request.json();

          if (body.data === undefined) {
            return json(
              { error: "Données manquantes." },
              400,
              cors
            );
          }

          await env.AI_HUB_BACKUP.put(
            "sessions",
            typeof body.data === "string"
              ? body.data
              : JSON.stringify(body.data)
          );

          return json(
            { success: true },
            200,
            cors
          );

        } catch {
          return json(
            { error: "Erreur de sauvegarde." },
            400,
            cors
          );
        }
      }

      return json(
        { error: "Méthode non autorisée." },
        405,
        cors
      );
    }

    // ========================================
    // PROXY IA MULTI-FOURNISSEURS
    // ========================================

    if (url.pathname !== "/" || request.method !== "POST") {
      return json(
        { error: "Route ou méthode non autorisée." },
        404,
        cors
      );
    }

    const length = Number(
      request.headers.get("Content-Length") || 0
    );

    if (length > MAX_BODY_SIZE) {
      return json(
        { error: "Requête trop volumineuse." },
        413,
        cors
      );
    }

    let body;

    try {
      body = await request.json();
    } catch {
      return json(
        { error: "JSON invalide." },
        400,
        cors
      );
    }

    if (isFamilyHubRoute) {
      if (
        typeof body.question !== "string" ||
        !body.question.trim()
      ) {
        return json({ error: "Question manquante." }, 400, cors);
      }

      if (
        !body.familyContext ||
        typeof body.familyContext !== "object" ||
        Array.isArray(body.familyContext)
      ) {
        return json({ error: "Contexte familial invalide." }, 400, cors);
      }

      const contextText = JSON.stringify(body.familyContext);

      if (contextText.length > 30000) {
        return json({ error: "Contexte familial trop volumineux." }, 413, cors);
      }

      body.messages = [{
        role: "user",
        content:
          "QUESTION : " + body.question.trim() +
          "\n\nDONNÉES FAMILIALES : " + contextText
      }];

      const today = new Intl.DateTimeFormat("fr-FR", {
  timeZone: "Europe/Paris",
  dateStyle: "full"
}).format(new Date());

body.systemPrompt =
  "Tu es l'assistant familial intelligent de Family Hub. " +
  "Tu analyses les données familiales transmises sans rien inventer. " +
  "La date actuelle est : " + today + ". " +

  "RÈGLE PRIORITAIRE : utilise familyContext.assistantView pour toutes les questions sur les prochaines échéances. " +
  "Pour les tâches à venir, utilise uniquement assistantView.upcomingTasks. " +
  "Pour les tâches en retard, utilise assistantView.overdueTasks et identifie-les clairement comme en retard. " +
  "Pour les événements à venir, utilise assistantView.upcomingEvents et affiche occurrenceDate comme date de l'événement. " +
  "Ne recalcule jamais les récurrences à partir de la date initiale des événements. " +
  "Pour les courses en attente, utilise assistantView.pendingShopping. " +
  "Pour les demandes d'organisation et de préparation, croise les tâches, les événements et les courses. " +
"Pour « cette semaine », considère la période du lundi au dimanche de la semaine contenant assistantView.today. " +
"Identifie uniquement les préparatifs réellement enregistrés comme tâches dans assistantView.upcomingTasks. " +
"Ne transforme jamais un événement en tâche et n'ajoute jamais « préparer » au nom d'une activité. " +
"Les préparatifs non enregistrés peuvent uniquement apparaître dans les suggestions, clairement identifiés comme tels. " +
"Utilise assistantView.today comme seule référence pour déterminer les dates. " +
"Vérifie la correspondance entre chaque date et son jour de la semaine avant de l'afficher. " +
"Exclus systématiquement les événements déjà terminés. " +
"Utilise uniquement les tâches et événements présents dans assistantView pour les échéances. " +
"Utilise pendingShopping pour identifier les courses déjà prévues. " +
"Présente séparément les préparatifs identifiés, les courses existantes et les suggestions éventuelles. " +
"Ne présente jamais une suggestion comme une tâche ou une course déjà enregistrée. " +
  "N'affiche jamais un événement passé dans les prochaines échéances. " +
  "La date du jour est assistantView.today. " +

  "Pour les questions historiques, utilise les données originales de familyContext. " +
  "Ne confonds jamais historique et prochaines échéances. " +

  "Présente les listes de plusieurs éléments dans des tableaux Markdown simples et lisibles. " +
  "Utilise des colonnes courtes : date, activité, personne, horaire, lieu, statut ou priorité. " +
  "Ne crée pas de tableau pour un seul élément. " +
  "Si aucune échéance n'existe, dis-le clairement. " +

  "Sois chaleureux, organisé, naturel et méthodique. " +
  "Anticipe les besoins et propose des solutions concrètes. " +
  "Tu ne réalises jamais une action sans validation explicite de l'utilisateur.";

      body.stream = false;
      body.mode = "auto";
    }

    if (!Array.isArray(body.messages) || body.messages.length === 0) {
      return json(
        { error: "Aucun message reçu." },
        400,
        cors
      );
    }

    const recent = body.messages
      .filter(
        (m) =>
          m &&
          ["user", "assistant"].includes(m.role) &&
          (
            typeof m.content === "string" ||
            (
              Array.isArray(m.content) &&
              m.content.length > 0 &&
              m.content.every(
                (part) =>
                  part &&
                  (
                    (
                      part.type === "text" &&
                      typeof part.text === "string"
                    ) ||
                    (
                      part.type === "image_url" &&
                      part.image_url &&
                      typeof part.image_url.url === "string" &&
                      part.image_url.url.startsWith("data:image/")
                    )
                  )
              )
            )
          )
      )
      .slice(-MAX_MESSAGES);

    if (recent.length === 0) {
      return json(
        { error: "Messages invalides." },
        400,
        cors
      );
    }

    const messages = [
      {
        role: "system",
        content: SYSTEM_PROMPT
      }
    ];

    if (
      typeof body.systemPrompt === "string" &&
      body.systemPrompt.trim().length > 0
    ) {
      messages.push({
        role: "system",
        content: body.systemPrompt.trim().slice(0, 4000)
      });
    }

    messages.push(...recent);

    // ========================================
    // SELECTION DU FOURNISSEUR ET DU MODELE
    // ========================================

    const mode = MODELS[body.mode] ? body.mode : "auto";
    const stream = body.stream !== false;

    if (
      body.provider !== undefined &&
      !Object.prototype.hasOwnProperty.call(
        AI_PROVIDERS,
        body.provider
      )
    ) {
      return json(
        { error: "Fournisseur IA inconnu." },
        400,
        cors
      );
    }

    const providerName = body.provider || "openrouter";

    const provider = AI_PROVIDERS[providerName];
    let apiKey = providerName === "gemini" ? null : env[provider.keyName];
    if (providerName === "gemini") {
      try {
        const { getActiveProviderCredential } = await import("./provider-management.js");
        apiKey = await getActiveProviderCredential(env, auth.user.localId, "gemini");
      } catch {
        apiKey = null;
      }
    }

    if (!apiKey) {
      return json(
        {
          error:
            providerName === "gemini"
              ? "Aucune clé Gemini active et testée dans AI HUB. Ajoutez-la dans Fournisseurs IA puis testez la connexion."
              : "Clé API " + provider.label + " absente dans Cloudflare."
        },
        503,
        cors
      );
    }

    const requestedModel = body.model;

    if (
      requestedModel !== undefined &&
      (
        typeof requestedModel !== "string" ||
        !provider.models.includes(requestedModel)
      )
    ) {
      return json(
        {
          error:
            "Modèle non autorisé pour " +
            provider.label + "."
        },
        400,
        cors
      );
    }

    const selectedModel = requestedModel ||
      (
        providerName === "openrouter"
          ? MODELS[mode][0]
          : provider.models[0]
      );

        
    
    // Basculement automatique entre Groq et OpenRouter.

    const fallbackName =
      providerName === "groq" ? "openrouter" : "groq";

    const fallbackProvider = AI_PROVIDERS[fallbackName];

    const fallbackModel =
      fallbackName === "openrouter"
        ? DEFAULT_MODELS.openrouter
        : DEFAULT_MODELS.groq;

    const hasImages = messages.some((message) =>
      Array.isArray(message.content) &&
      message.content.some((part) => part.type === "image_url")
    );

    async function callProvider(name, model) {
      const target = AI_PROVIDERS[name];
      let key = env[target.keyName];
      if (name === "gemini") {
        const { getActiveProviderCredential } = await import("./provider-management.js");
        key = await getActiveProviderCredential(env, auth.user.localId, "gemini");
      }

      if (!key) {
        throw new Error("Clé API " + target.label + " absente ou non testée dans AI HUB.");
      }

      if (name === "gemini") {
        const mapped = geminiContents(messages);
        const endpoint = target.endpoint + "/" + model + (stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
        const response = await fetch(endpoint, {
          method: "POST",
          headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
          body: JSON.stringify({
            contents: mapped.contents,
            ...(mapped.systemText ? { systemInstruction: { parts: [{ text: mapped.systemText }] } } : {}),
            generationConfig: { maxOutputTokens: 8192 }
          })
        });
        if (!response.ok) return response;
        if (stream) return new Response(await geminiSseAsOpenAI(response.body), { status: 200, headers: { "Content-Type": "text/event-stream" } });
        const data = await response.json();
        const text = (data.candidates?.[0]?.content?.parts || []).map(part => part.text || "").join("");
        return new Response(JSON.stringify({ choices: [{ message: { role: "assistant", content: text } }] }), {
          status: 200, headers: { "Content-Type": "application/json" }
        });
      }

      const headers = {
        Authorization: "Bearer " + key,
        "Content-Type": "application/json"
      };

      if (name === "openrouter") {
        headers["X-Title"] = "AI HUB";
      }

      const payload = JSON.stringify({
        model,
        messages,
        stream
      });

      // Les réponses complètes (non-streaming) sont bornées dans le temps,
      // corps compris, afin de déclencher le fournisseur de secours si ça bloque.
      if (stream) {
        return fetch(target.endpoint, {
          method: "POST",
          headers,
          body: payload
        });
      }

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 25000);

      try {
        const response = await fetch(target.endpoint, {
          method: "POST",
          headers,
          body: payload,
          signal: controller.signal
        });
        const responseText = await response.text();

        return new Response(responseText, {
          status: response.status,
          statusText: response.statusText,
          headers: response.headers
        });
      } finally {
        clearTimeout(timeout);
      }
    }

    let activeProvider = providerName;
    let activeModel = selectedModel;
    let upstream = null;
    let primaryError = "";
    let fallbackError = "";
    let failureStatus = 502;

    try {
      upstream = await callProvider(providerName, selectedModel);

      if (!upstream.ok) {
        failureStatus = upstream.status;
        primaryError = await upstream.text();
      }
    } catch (error) {
      primaryError = error.message || "Connexion au fournisseur principal impossible.";
    }

    const shouldFallback =
      !upstream ||
      // Un endpoint de modèle peut disparaître chez un fournisseur (404).
      // Ne pas confondre ce statut amont avec une route AI HUB inexistante.
      upstream.status === 404 ||
      upstream.status === 408 ||
      upstream.status === 429 ||
      upstream.status >= 500;
          if (shouldFallback && primaryError) {
      console.error("[AI HUB] Échec du modèle principal :", {
        provider: providerName,
        model: selectedModel,
        status: failureStatus,
        error: primaryError.slice(0, 500)
      });
    }
    // Si un modèle OpenRouter spécialisé échoue,
    // essayer OpenRouter Free avant l'autre fournisseur.
    if (
      shouldFallback &&
      providerName === "openrouter" &&
      selectedModel !== DEFAULT_MODELS.openrouter &&
      !hasImages
    ) {
      try {
        upstream = await callProvider("openrouter", DEFAULT_MODELS.openrouter);

        if (upstream.ok) {
          activeModel = DEFAULT_MODELS.openrouter;
        } else {
          failureStatus = upstream.status;
          fallbackError =
            "Secours OpenRouter Free HTTP " +
            upstream.status + " : " +
            (await upstream.text()).slice(0, 300);
        }
      } catch (error) {
        fallbackError =
          error.message || "Connexion à OpenRouter Free impossible.";
        upstream = null;
      }
    }
    if (upstream && !upstream.ok && !shouldFallback) {
      return json(
        {
          error: primaryError.slice(0, 500) ||
            "Erreur " + provider.label + " HTTP " + upstream.status,
          provider: providerName,
          model: selectedModel,
          status: upstream.status
        },
        502,
        cors
      );
    }

    if (shouldFallback && (!upstream || !upstream.ok)) {
      if (hasImages && fallbackName === "groq") {
        fallbackError = "Secours Groq ignoré pour une demande contenant des images.";
      } else {
        try {
          upstream = await callProvider(fallbackName, fallbackModel);

          if (upstream.ok) {
            activeProvider = fallbackName;
            activeModel = fallbackModel;
          } else {
            failureStatus = upstream.status;
            fallbackError =
              "Fournisseur de secours HTTP " +
              upstream.status + " : " +
              (await upstream.text()).slice(0, 300);
          }
        } catch (error) {
          fallbackError =
            error.message || "Connexion au fournisseur de secours impossible.";
          upstream = null;
        }
      }
    }

    if (!upstream || !upstream.ok) {
      return json(
        {
          error:
            (primaryError || "Erreur du fournisseur principal.") +
            (fallbackError ? " | " + fallbackError : ""),
          provider: providerName,
          model: selectedModel,
          fallbackAttempted: shouldFallback,
          status: failureStatus
        },
        502,
        cors
      );
    }
      

    return new Response(upstream.body, {
      status: 200,
      headers: {
        "Content-Type":
          upstream.headers.get("Content-Type") ||
          (stream ? "text/event-stream" : "application/json"),
        "Cache-Control": "no-cache",
        "X-AI-HUB-Provider": activeProvider,
        "X-AI-HUB-Model": activeModel,
        "X-AI-HUB-Fallback": String(
  activeProvider !== providerName || activeModel !== selectedModel
),
                ...cors
      }
    });
  }
};

