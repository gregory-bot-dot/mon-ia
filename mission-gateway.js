// Passerelle de missions : ANGUS reste seul responsable de l'identité,
// des permissions, de la propriété des missions et de leur exécution.
const ANGUS_MISSIONS_URL = "https://angus-api.pasquet-gregory.workers.dev/api/v1/missions";
export const MISSION_GATEWAY_BASE = "/api/v1/apps/what-if-lab/missions";
const MAX_PLAN_BYTES = 40 * 1024;

function reply(error, status, cors, code) {
  return Response.json({ status: "error", code, message: error }, {
    status,
    headers: { "Cache-Control": "no-store", ...cors },
  });
}

export async function handleMissionGateway(request, cors) {
  const url = new URL(request.url);
  if (url.pathname !== MISSION_GATEWAY_BASE && !url.pathname.startsWith(MISSION_GATEWAY_BASE + "/")) {
    return null;
  }
  const suffix = url.pathname.slice(MISSION_GATEWAY_BASE.length);
  const read = /^\/[A-Za-z0-9_-]{1,128}(?:\/events)?$/.test(suffix) && suffix !== "/plan";
  const advance = /^\/[A-Za-z0-9_-]{1,128}\/advance$/.test(suffix);
  const plan = suffix === "/plan";
  if (url.search || !(read || advance || plan)) {
    return reply("Route de mission non autorisée.", 404, cors, "MISSION_ROUTE_NOT_FOUND");
  }
  if (request.method !== (plan || advance ? "POST" : "GET")) {
    return reply("Méthode non autorisée.", 405, cors, "METHOD_NOT_ALLOWED");
  }

  // Transmettre uniquement le jeton Firebase de l'appelant à ANGUS.
  // Aucun jeton de service ni aucune identité déléguée n'est accepté ici.
  const authorization = request.headers.get("Authorization");
  if (!authorization || !/^Bearer [^\s]+$/i.test(authorization)) {
    return reply("Connexion ANGUS requise.", 401, cors, "UNAUTHORIZED");
  }
  const headers = { Authorization: authorization, Accept: "application/json" };
  let body;
  if (plan) {
    if (Number(request.headers.get("Content-Length") || 0) > MAX_PLAN_BYTES) {
      return reply("Requête trop volumineuse.", 413, cors, "BODY_TOO_LARGE");
    }
    const reader = request.body?.getReader();
    if (!reader) return reply("Corps JSON requis.", 400, cors, "INVALID_BODY");
    const chunks = [];
    let size = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        size += value.byteLength;
        if (size > MAX_PLAN_BYTES) {
          await reader.cancel();
          return reply("Requête trop volumineuse.", 413, cors, "BODY_TOO_LARGE");
        }
        chunks.push(value);
      }
      const bytes = new Uint8Array(size);
      let offset = 0;
      for (const chunk of chunks) { bytes.set(chunk, offset); offset += chunk.byteLength; }
      body = new TextDecoder().decode(bytes);
      const input = JSON.parse(body);
      if (!input || typeof input.message !== "string" || !input.message.trim()) throw new Error("invalid");
    } catch {
      return reply("Corps JSON invalide.", 400, cors, "INVALID_BODY");
    }
    headers["Content-Type"] = "application/json";
  }
  let phase = "fetch";
  try {
    const upstream = await fetch(ANGUS_MISSIONS_URL + suffix, {
      method: request.method, headers, ...(plan ? { body } : {}), redirect: "error",
    });
    // Les erreurs métier et autorisations ANGUS sont conservées sans retry.
    console.info("[AI_HUB_MISSION_GATEWAY] upstream response", { operation: plan ? "plan" : advance ? "advance" : "read", status: upstream.status });
    phase = "response";
    return new Response(upstream.body, {
      status: upstream.status,
      headers: {
        "Content-Type": upstream.headers.get("Content-Type") || "application/json; charset=utf-8",
        "Cache-Control": "no-store",
        ...cors,
      },
    });
  } catch (error) {
    // Détails d'exécution uniquement pour la sonde volontairement invalide, sans corps ni jeton réel.
    const diagnosticProbe = request.method === "GET" && suffix === "/test-gateway" &&
      authorization === "Bearer invalid-smoke-test-token";
    const diagnostic = diagnosticProbe && error instanceof Error
      ? String(error.message).replaceAll(authorization, "[redacted]").replaceAll("invalid-smoke-test-token", "[redacted]").slice(0, 300)
      : undefined;
    console.warn("[AI_HUB_MISSION_GATEWAY] upstream failure", {
      operation: plan ? "plan" : advance ? "advance" : "read",
      phase, errorType: error instanceof Error ? error.name : "unknown",
      ...(diagnostic !== undefined ? { diagnostic } : {}),
    });
    return reply("ANGUS est momentanément inaccessible via AI HUB.", 502, cors, "ANGUS_UNAVAILABLE");
  }
}
