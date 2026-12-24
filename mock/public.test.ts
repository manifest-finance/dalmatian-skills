// The routes anyone may read without a token: GET /, /openapi.json and /plans. Every body is checked against
// api/openapi.yaml. The expected answers are the hosted API's, apart from the address and what the mock does not serve.
import { test } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle, type MockOptions } from "./server.js";
import { assertMatchesContract, documentedOperations } from "./contract.js";

async function withMock(opts: MockOptions, run: (mock: MockHandle) => Promise<void>) {
  const mock = await startMock(opts);
  try { await run(mock); } finally { await mock.close(); }
}
async function read(mock: MockHandle, path: string, headers: Record<string, string> = {}) {
  const res = await fetch(mock.url + path, { headers });
  const body = await res.json() as any;
  assert.equal(res.status, 200, path);
  assertMatchesContract("GET", path, 200, body);
  return { body, headers: res.headers };
}
const READS = ["/", "/openapi.json", "/plans"];
const SIGN_IN = "/.well-known/oauth-authorization-server";

test("GET / links to what the mock serves, at the mock's own address", () => withMock({}, async (mock) => {
  const { body } = await read(mock, "/");
  assert.equal(body.name, "Dalmatian API");
  // No docs, llms, mcp, mcp_authorization or connect: the mock has no MCP endpoint.
  assert.deepEqual(Object.keys(body.links), ["openapi", "plans", "upgrade", "authorization", "signup", "source"]);
  const { source, ...own } = body.links;
  assert.equal(source.url, "https://github.com/manifest-finance/dalmatian");
  for (const [name, link] of Object.entries<{ url: string }>(own)) assert.ok(link.url.startsWith(`${mock.url}/`), name);
  for (const name of ["openapi", "plans", "authorization"]) assert.equal((await fetch(own[name].url)).status, 200, name);
}));

test("GET / lists every operation of GET /openapi.json, in its order", () => withMock({}, async (mock) => {
  const { routes } = (await read(mock, "/")).body;
  const { paths } = (await read(mock, "/openapi.json")).body;
  assert.deepEqual(routes, Object.entries<any>(paths).flatMap(([path, ops]) =>
    Object.entries<any>(ops).filter(([key]) => key !== "parameters").map(([method, op]) => ({ method: method.toUpperCase(), path, summary: op.summary }))));
  assert.deepEqual(routes[0], { method: "GET", path: "/", summary: "List what this API offers" });
  assert.ok(!routes.some((r: { path: string }) => r.path === "/webhooks/stripe"));
}));

test("GET / leaves out sign-up when it is closed and upgrades when billing is off", () => withMock({ maxUnclaimed: 0, billing: false }, async (mock) => {
  const { body } = await read(mock, "/");
  assert.deepEqual(Object.keys(body.links), ["openapi", "plans", "authorization", "source"]);
  // The routes are the contract's, whatever this server has switched off.
  assert.ok(body.routes.some((r: { path: string }) => r.path === "/v1/signup"));
}));

test("GET /openapi.json is the contract with the mock's address and without the webhook, which only Stripe calls", () => withMock({}, async (mock) => {
  const { body } = await read(mock, "/openapi.json");
  assert.deepEqual(body.servers, [{ url: mock.url }]);
  const documented = new Set(documentedOperations().map((o) => o.path));
  assert.ok(documented.delete("/webhooks/stripe"));
  assert.deepEqual(new Set(Object.keys(body.paths)), documented);
  const ids = Object.values<any>(body.paths).flatMap((ops) =>
    Object.entries<any>(ops).filter(([key]) => key !== "parameters").map(([, op]) => {
      assert.ok(op.summary, op.operationId);
      return op.operationId;
    }));
  assert.ok(ids.every((id) => typeof id === "string"));
  assert.equal(new Set(ids).size, ids.length, "operation names are unique");
}));

test("GET /plans states each plan's limit and price, and how to upgrade", () => withMock({}, async (mock) => {
  const { body } = await read(mock, "/plans");
  assert.deepEqual(body.networks, ["ethereum_mainnet"]);
  const free = { amount: 0, currency: "usd", interval: "month", interval_count: 1, display: "free" };
  assert.deepEqual(body.plans.map(({ description, ...p }: { description: string }) => p), [
    { plan: "unclaimed", name: "Unclaimed", limits: { monitors: 3 }, price: free },
    { plan: "personal", name: "Free", limits: { monitors: 10 }, price: free },
    { plan: "pro", name: "Pro", limits: { monitors: 100 }, price: { ...free, amount: 9900, display: "99.00 USD per month" } },
  ]);
  assert.equal(body.upgrade.available, true);
  assert.deepEqual(body.upgrade.plans, ["pro"]);
  assert.equal(body.upgrade.url, `${mock.url}/v1/teams/{team}/upgrade`);
}));

test("GET /plans agrees with GET /v1/plans and with the limits teams get", () => withMock({}, async (mock) => {
  const { body } = await read(mock, "/plans");
  const limits = Object.fromEntries(body.plans.map((p: any) => [p.plan, p.limits.monitors]));
  const listed = await (await fetch(`${mock.url}/v1/plans`, { headers: { authorization: "Bearer test-token" } })).json() as any;
  for (const p of listed.plans) {
    assert.equal(limits[p.plan], p.limit, p.plan);
    assert.equal(body.upgrade.plans.includes(p.plan), p.purchasable, p.plan);
    if (p.price) {
      const { display, ...price } = body.plans.find((x: any) => x.plan === p.plan).price;
      assert.deepEqual(price, p.price);
    }
  }
  const signup = await (await fetch(`${mock.url}/v1/signup`, { method: "POST" })).json() as any;
  assert.equal(limits.unclaimed, signup.team.monitors.limit);
}));

test("GET /plans never calls Stripe, so a Stripe outage does not change it", () => withMock({}, async (mock) => {
  const before = (await read(mock, "/plans")).body;
  mock.stripe.failPrices = true;
  assert.deepEqual((await read(mock, "/plans")).body, before);
}));

test("GET /plans states no paid price and no upgrade when billing is off, and no unclaimed plan when sign-up is closed", () =>
  withMock({ maxUnclaimed: 0, billing: false }, async (mock) => {
    const { body } = await read(mock, "/plans");
    assert.deepEqual(body.plans.map((p: any) => [p.plan, p.price?.display ?? null]), [["personal", "free"], ["pro", null]]);
    assert.deepEqual(Object.keys(body.upgrade), ["available", "reason"]);
    assert.equal(body.upgrade.available, false);
  }));

test("the public reads ignore a token, may be cached, and any site may read them", () => withMock({}, async (mock) => {
  for (const path of READS) {
    const plain = await read(mock, path);
    assert.deepEqual((await read(mock, path, { authorization: "Bearer not-a-token" })).body, plain.body, path);
    assert.equal(plain.headers.get("cache-control"), "public, max-age=300", path);
    assert.equal(plain.headers.get("access-control-allow-origin"), "*", path);
  }
  const signIn = await fetch(mock.url + SIGN_IN);
  assert.equal(signIn.headers.get("access-control-allow-origin"), "*");
  assert.equal(signIn.headers.get("cache-control"), null);
}));

test("the public reads answer HEAD without a body and OPTIONS with 204", () => withMock({}, async (mock) => {
  for (const path of [...READS, SIGN_IN]) {
    const get = await fetch(mock.url + path);
    const head = await fetch(mock.url + path, { method: "HEAD" });
    assert.equal(head.status, 200, path);
    assert.equal(head.headers.get("content-length"), String((await get.arrayBuffer()).byteLength), path);
    assert.equal(await head.text(), "", path);
    const options = await fetch(mock.url + path, { method: "OPTIONS" });
    assert.equal(options.status, 204, path);
    assert.equal(options.headers.get("allow"), "GET, HEAD, OPTIONS", path);
    assert.equal(options.headers.get("access-control-allow-origin"), "*", path);
    assert.equal(options.headers.get("access-control-allow-methods"), "GET, HEAD", path);
    assert.equal(options.headers.get("access-control-allow-headers"), "*", path);
    assert.equal(options.headers.get("access-control-max-age"), "3600", path);
  }
}));

test("each operation asks for a token exactly when the contract says so, and only the public reads send a CORS header", () => withMock({}, async (mock) => {
  const open: string[] = [];
  for (const { method, path, needsToken } of documentedOperations()) {
    const res = await fetch(mock.url + path.replace(/\{\w+\}/g, "x"), { method });
    await res.arrayBuffer();
    const name = `${method} ${path}`;
    assert.equal(res.status === 401, needsToken, name);
    assert.equal(res.headers.get("access-control-allow-origin"), [...READS, SIGN_IN].includes(path) ? "*" : null, name);
    if (!needsToken) open.push(name);
  }
  assert.deepEqual(open, [...[...READS, SIGN_IN].map((path) => `GET ${path}`), "POST /v1/signup", "POST /webhooks/stripe"]);
}));

test("leading slashes count as one, and GET // does not stop the mock", () => withMock({}, async (mock) => {
  // A mock that stopped never answers; the time limit makes that a failure and not a hang.
  const get = (path: string) => fetch(mock.url + path, { signal: AbortSignal.timeout(3000) });
  for (const path of ["//", "///", "//?x=1"]) assert.equal((await (await get(path)).json() as any).name, "Dalmatian API", path);
  const unknown = await get("//pricing");
  assert.equal(unknown.status, 404);
  assert.deepEqual(await unknown.json(), { error: { code: "not_found", message: "no route GET /pricing" } });
  assert.equal((await get("//v1/me")).status, 401);
}));

test("any site may read the 404 of a GET for an unknown one-segment path, unless the request carries credentials", () => withMock({}, async (mock) => {
  const get = async (path: string, headers: Record<string, string> = {}) => {
    const res = await fetch(mock.url + path, { headers });
    assert.equal(res.status, 404, path);
    assert.deepEqual(await res.json(), { error: { code: "not_found", message: `no route GET ${path.split("?")[0]}` } });
    return res.headers.get("access-control-allow-origin");
  };
  for (const path of ["/pricing", "/pricing?x=1", "/v1", "/oauth"]) assert.equal(await get(path), "*", path);
  assert.equal(await get("/pricing", { authorization: "Bearer test-token" }), null);
  assert.equal(await get("/pricing", { cookie: "a=b" }), null);
}));

test("every other method and path answers 404 with no CORS header", () => withMock({}, async (mock) => {
  for (const [method, path] of [["POST", "/plans"], ["POST", "/"], ["GET", "/plans/"], ["GET", "/v1/nope"], ["GET", "/webhooks/stripe"],
    ["POST", "/pricing"], ["HEAD", "/pricing"], ["OPTIONS", "/pricing"], ["OPTIONS", "/v1/me"], ["HEAD", "/v1/me"]]) {
    const res = await fetch(mock.url + path, { method });
    assert.equal(res.status, 404, `${method} ${path}`);
    assert.equal(res.headers.get("access-control-allow-origin"), null, `${method} ${path}`);
    if (method !== "HEAD") assert.deepEqual(await res.json(), { error: { code: "not_found", message: `no route ${method} ${path}` } });
  }
  const me = await fetch(`${mock.url}/v1/me`, { headers: { authorization: "Bearer test-token" } });
  assert.equal(me.status, 200);
  assert.equal(me.headers.get("access-control-allow-origin"), null);
}));
