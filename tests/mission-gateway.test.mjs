import test from "node:test";
import assert from "node:assert/strict";
import worker from "../worker.js";

const origin = "https://gregory-bot-dot.github.io";
const env = { ALLOWED_ORIGINS: origin };
const base = "https://hub.example/api/v1/apps/what-if-lab/missions";
const upstream = "https://angus-api.pasquet-gregory.workers.dev/api/v1/missions";
function request(suffix, method = "GET", body, extraHeaders = {}) {
  const headers = { Origin: origin, Authorization: "Bearer firebase-user-token", ...extraHeaders };
  return new Request(base + suffix, { method, headers, ...(body === undefined ? {} : { body }) });
}
test("plan : transmet le jeton utilisateur uniquement et conserve la réponse", async t => {
  const body = JSON.stringify({ message: "Prépare une mission", projectId: "project-1" });
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    assert.equal(url, upstream + "/plan");
    assert.equal(opts.method, "POST");
    assert.equal(opts.headers.Authorization, "Bearer firebase-user-token");
    assert.equal(opts.headers["X-Angus-User-Id"], undefined);
    assert.equal(opts.headers.Cookie, undefined);
    assert.equal(opts.redirect, "manual");
    assert.equal(opts.body, body);
    return Response.json({ mission: { id: "m-1" } }, { status: 201, headers: { "Set-Cookie": "secret=1" } });
  });
  const result = await worker.fetch(request("/plan", "POST", body, {"X-Angus-User-Id":"forged", Cookie:"private=1"}), env);
  assert.equal(result.status, 201);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"), origin);
  assert.equal(result.headers.get("Cache-Control"), "no-store");
  assert.equal(result.headers.get("Set-Cookie"), null);
  assert.deepEqual(await result.json(), { mission: { id: "m-1" } });
});
test("lecture, historique et avancement conservent les routes existantes", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push([url, opts.method, opts.body]);
    return Response.json({ status: "success" });
  });
  for (const [path, method] of [["/m-1","GET"],["/m-1/events","GET"],["/m-1/advance","POST"]]) {
    assert.equal((await worker.fetch(request(path,method),env)).status,200);
  }
  assert.deepEqual(calls, [["/m-1","GET"],["/m-1/events","GET"],["/m-1/advance","POST"]].map(([p,m])=>[upstream+p,m,undefined]));
});
test("refuse routes, méthodes, identités absentes et origines interdites sans appel ANGUS", async t => {
  t.mock.method(globalThis,"fetch",async()=>assert.fail("appel inattendu"));
  for (const [req,expected] of [
    [request("/m-1/delete","POST"),404],
    [request("/m-1?user=other"),404],
    [request("/m-1","DELETE"),405],
    [request("/plan","GET"),405],
    [request("/m-1","GET",undefined,{Authorization:""}),401],
    [request("/m-1","GET",undefined,{Origin:"https://evil.example"}),403],
    [request("/plan","POST","{}"),400],
    [request("/plan","POST",JSON.stringify({message:"x".repeat(41000)})),413],
  ]) assert.equal((await worker.fetch(req,env)).status,expected);
});
test("préserve les erreurs ANGUS sans nouvel appel ni fallback de mission", async t => {
  let count=0;
  let status=401;
  t.mock.method(globalThis,"fetch",async()=>{count++;return Response.json({status:"error",code:"ANGUS_ERROR"},{status});});
  for (status of [401,403,404,429,502]) {
    const result=await worker.fetch(request("/m-1/advance","POST"),env);
    assert.equal(result.status,status);
    assert.equal((await result.json()).code,"ANGUS_ERROR");
  }
  assert.equal(count,5);
});
test("erreur réseau : pas de retry susceptible de créer une double mission", async t => {
  let count=0;
  t.mock.method(globalThis,"fetch",async()=>{count++;throw new Error("offline");});
  const result=await worker.fetch(request("/plan","POST",JSON.stringify({message:"Créer"})),env);
  assert.equal(result.status,502);
  assert.equal((await result.json()).code,"ANGUS_UNAVAILABLE");
  assert.equal(count,1);
});
test("préflight autorisé avec les en-têtes existants",async()=>{
  const result=await worker.fetch(new Request(base+"/plan",{method:"OPTIONS",headers:{Origin:origin,"Access-Control-Request-Method":"POST","Access-Control-Request-Headers":"authorization,content-type"}}),env);
  assert.equal(result.status,204);
  assert.equal(result.headers.get("Access-Control-Allow-Origin"),origin);
  assert.match(result.headers.get("Access-Control-Allow-Headers"),/Authorization/);
});
test("les redirections sont refusées sans transmettre le jeton ni effectuer de retry", async t => {
  let calls = 0;
  let status = 301;
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls++;
    assert.equal(url, upstream + "/plan");
    assert.equal(opts.redirect, "manual");
    return new Response(null, {status, headers: {Location: "https://evil.example/redirect"}});
  });
  for (status of [301, 302, 303, 307, 308]) {
    const result = await worker.fetch(request("/plan", "POST", JSON.stringify({message: "Créer"})), env);
    assert.equal(result.status, 502);
    assert.equal(result.headers.get("Location"), null);
    assert.equal((await result.json()).code, "ANGUS_REDIRECT_REFUSED");
  }
  assert.equal(calls, 5);
});
test("Cloudflare sans fetch_redirect_error accepte le mode manuel", async t => {
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    if (!["follow", "manual"].includes(opts.redirect)) throw new TypeError("Invalid redirect value");
    return Response.json({status: "error", code: "UNAUTHORIZED"}, {status: 401});
  });
  const result = await worker.fetch(request("/test-gateway"), env);
  assert.equal(result.status, 401);
  assert.equal((await result.json()).code, "UNAUTHORIZED");
});

test("job : transmet lancement et suivi sans changer les routes existantes", async t => {
  const calls = [];
  t.mock.method(globalThis, "fetch", async (url, opts) => {
    calls.push([url, opts.method, opts.body]);
    assert.equal(opts.headers.Authorization, "Bearer firebase-user-token");
    return Response.json({ job: { id: "j1", status: "queued" } }, { status: opts.method === "POST" ? 202 : 200 });
  });
  assert.equal((await worker.fetch(request("/m-1/job", "POST", '{"retryStepId":"s1"}'), env)).status, 202);
  assert.equal((await worker.fetch(request("/m-1/job"), env)).status, 200);
  assert.equal((await worker.fetch(request("/m-1/job", "DELETE"), env)).status, 405);
  assert.deepEqual(calls, [[upstream+"/m-1/job","POST",'{"retryStepId":"s1"}'],[upstream+"/m-1/job","GET",undefined]]);
});
