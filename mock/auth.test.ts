import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract, documentedOperations } from "./contract.js";

// One mock per test keeps each test independent of the others; a mock opened for the whole file also hangs a run whose name filter selects none of them.
let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
async function raw(method: string, path: string, o: { token?: string | null; body?: unknown } = {}) {
  const token = o.token === undefined ? "test-token" : o.token;
  const res = await fetch(mock.url + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(o.body ? { "content-type": "application/json" } : {}) },
    body: o.body ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  return { status: res.status, body: text ? JSON.parse(text) : undefined };
}
function check(method: string, template: string, r: { status: number; body: unknown }) {
  assertMatchesContract(method, template, r.status, r.body);
  return r.body as any;
}
const get = async (path: string, template = path) => check("GET", template, await raw("GET", path));
const post = async (path: string, body: unknown, template = path) => check("POST", template, await raw("POST", path, { body }));
async function form(path: string, data: Record<string, string>) {
  const res = await fetch(mock.url + path, { method: "POST", body: new URLSearchParams(data) });
  return { status: res.status, body: (await res.json()) as any };
}
const deviceGrant = (d: { body: any }) => ({ grant_type: GRANT, device_code: d.body.device_code, client_id: "dalmatian-cli" });
const CH = "/v1/teams/{team}/channels";

test("me returns the user and the team's usage against its limit", async () => {
  const me = await get("/v1/me");
  assert.deepEqual(me.teams, [{ slug: "acme", name: "Acme Corp", plan: "personal", monitors: { current: 0, limit: 10 }, role: "owner" }]);
  assert.deepEqual(me.user, { id: "user_1", email: "dev@example.com" });
});

test("no bearer is unauthorized", async () => {
  const r = await raw("GET", "/v1/me", { token: null });
  assert.equal(r.status, 401);
  assertMatchesContract("GET", "/v1/me", 401, r.body);
  assert.equal(r.body.error.code, "unauthorized");
  assert.equal((await raw("GET", "/v1/me", { token: "nope" })).status, 401);
});

test("the second seeded bearer is ops@example.com in acme", async () => {
  const r = await raw("GET", "/v1/me", { token: "other-token" });
  assert.equal(r.body.user.email, "ops@example.com");
  assert.equal(r.body.teams[0].slug, "acme");
});

test("a team the caller is not in is indistinguishable from a missing team", async () => {
  const a = await raw("GET", "/v1/teams/globex/channels"), b = await raw("GET", "/v1/teams/nope/channels");
  assert.equal(a.status, 404); assert.deepEqual(a.body, b.body);
  assertMatchesContract("GET", CH, 404, a.body);
  assert.equal(mock.state.teams.globex.limit, null);
  assert.equal((await raw("GET", "/v1/teams/constructor/channels")).status, 404);
  assert.equal((await raw("GET", "/v1/teams/ac%6De/channels")).status, 200);
});

test("well-known metadata points at the device and token endpoints and names the client id they accept", async () => {
  const m = await get("/.well-known/oauth-authorization-server");
  assert.equal(m.device_authorization_endpoint, `${mock.url}/oauth/device`);
  assert.equal(m.token_endpoint, `${mock.url}/oauth/token`);
  assert.equal(m.client_id, "dalmatian-cli");
  assert.equal((await form("/oauth/device", { client_id: m.client_id })).status, 200);
  assert.equal((await form("/oauth/device", { client_id: "someone-else" })).body.error, "invalid_client");
});

test("the contract allows a discovery document without client_id, from a deployment before lookout-api#110", () => {
  const doc = { issuer: mock.url, device_authorization_endpoint: `${mock.url}/oauth/device`, token_endpoint: `${mock.url}/oauth/token` };
  assertMatchesContract("GET", "/.well-known/oauth-authorization-server", 200, doc);
  assert.throws(() => assertMatchesContract("GET", "/.well-known/oauth-authorization-server", 200, { ...doc, client_id: 7 }), /mismatch/);
});

test("channel secret is accepted and never returned", async () => {
  const created = await post("/v1/teams/acme/channels", { name: "ops", type: "slack", secret: "https://hooks.example/abc" }, CH);
  assert.deepEqual(created, { name: "ops", type: "slack" });
  const list = await get("/v1/teams/acme/channels", CH);
  assert.ok(!JSON.stringify(list).includes("hooks.example"));
  assert.deepEqual(list.channels.map((c: any) => c.name).sort(), ["ops", "security"]);
  assert.equal(mock.state.teams.acme.channels.find((c) => c.name === "ops")!.secret, "https://hooks.example/abc");
});

test("duplicate channel name and unknown type are validation_failed", async () => {
  for (const body of [{ name: "security", type: "slack", secret: "x" }, { name: "new", type: "sms", secret: "x" }]) {
    const r = await raw("POST", "/v1/teams/acme/channels", { body });
    assert.equal(r.status, 422);
    assertMatchesContract("POST", CH, 422, r.body);
    assert.equal(r.body.error.code, "validation_failed");
  }
});

test("deleting a channel removes it; one a monitor references is validation_failed", async () => {
  await post("/v1/teams/acme/channels", { name: "temp", type: "webhook", secret: "https://hooks.example/t" }, CH);
  const del = await raw("DELETE", "/v1/teams/acme/channels/temp");
  assert.equal(del.status, 204);
  assertMatchesContract("DELETE", `${CH}/{name}`, 204, del.body);
  assert.ok(!(await get("/v1/teams/acme/channels", CH)).channels.some((c: any) => c.name === "temp"));

  mock.state.teams.acme.monitors.push({
    name: "m", network: "ethereum_mainnet", address: "0x0", events: [], expression: null,
    severity: "INFO", channels: ["security"], enabled: true,
  });
  const r = await raw("DELETE", "/v1/teams/acme/channels/security");
  assert.equal(r.status, 422);
  assertMatchesContract("DELETE", `${CH}/{name}`, 422, r.body);
  mock.state.teams.acme.monitors.length = 0;
  assert.equal((await raw("DELETE", "/v1/teams/acme/channels/missing")).status, 404);
});

test("device flow: pending, then approved, then tokens work", async () => {
  const d = await form("/oauth/device", { client_id: "dalmatian-cli" });
  assert.equal(d.body.expires_in, 600); assert.equal(d.body.interval, 1);
  assert.equal((await form("/oauth/token", deviceGrant(d))).body.error, "authorization_pending");
  mock.approve(d.body.user_code);
  const t = (await form("/oauth/token", deviceGrant(d))).body;
  assert.equal(t.token_type, "Bearer");
  assert.equal((await raw("GET", "/v1/me", { token: t.access_token })).status, 200);
  assert.equal((await form("/oauth/token", deviceGrant(d))).body.error, "invalid_grant");
});

test("denied, expired and slow_down device polls use the RFC 8628 errors", async () => {
  const denied = await form("/oauth/device", { client_id: "dalmatian-cli" });
  mock.deny(denied.body.user_code);
  assert.equal((await form("/oauth/token", deviceGrant(denied))).body.error, "access_denied");
  const expired = await form("/oauth/device", { client_id: "dalmatian-cli" });
  mock.expireDevice(expired.body.user_code);
  assert.equal((await form("/oauth/token", deviceGrant(expired))).body.error, "expired_token");
  const slow = await form("/oauth/device", { client_id: "dalmatian-cli" });
  mock.slowDownNext();
  assert.equal((await form("/oauth/token", deviceGrant(slow))).body.error, "slow_down");
  assert.equal((await form("/oauth/token", deviceGrant(slow))).body.error, "authorization_pending");
});

test("denied device code returns access_denied", async () => {
  const d = await form("/oauth/device", { client_id: "dalmatian-cli" });
  mock.deny(d.body.user_code);
  const r = await form("/oauth/token", deviceGrant(d));
  assert.equal(r.status, 400); assert.equal(r.body.error, "access_denied");
});

// Token-killing tests run on their own mock: they also invalidate the seeded bearers.
async function ownMock(fn: (m: MockHandle) => Promise<void>) {
  const m = await startMock({ autoApprove: true });
  try { await fn(m); } finally { await m.close(); }
}
async function login(m: MockHandle) {
  const post = (path: string, data: Record<string, string>) =>
    fetch(m.url + path, { method: "POST", body: new URLSearchParams(data) }).then((r) => r.json() as Promise<any>);
  const d = await post("/oauth/device", { client_id: "dalmatian-cli" });
  return { post, tokens: await post("/oauth/token", { grant_type: GRANT, device_code: d.device_code, client_id: "dalmatian-cli" }) };
}
const me = (m: MockHandle, token: string) => fetch(m.url + "/v1/me", { headers: { authorization: `Bearer ${token}` } }).then((r) => r.status);

test("expired access token is 401 and refresh issues a working one", () => ownMock(async (m) => {
  const { post, tokens: t } = await login(m);
  m.expireAccessTokens();
  assert.equal(await me(m, t.access_token), 401);
  const r = await post("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: "dalmatian-cli" });
  assert.equal(await me(m, r.access_token), 200);
}));

test("the token endpoint refuses a missing or wrong client_id on device polls and refreshes, and spends nothing", () => ownMock(async (m) => {
  const { post, tokens: t } = await login(m);
  const d = await post("/oauth/device", { client_id: "dalmatian-cli" });
  for (const id of [undefined, "", "someone-else"]) {
    const extra: Record<string, string> = id === undefined ? {} : { client_id: id };
    const poll = await fetch(m.url + "/oauth/token", { method: "POST", body: new URLSearchParams({ grant_type: GRANT, device_code: d.device_code, ...extra }) });
    assert.equal(poll.status, 400); assert.equal(((await poll.json()) as any).error, "invalid_client", String(id));
    assert.equal((await post("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, ...extra })).error, "invalid_client", String(id));
  }
  // The device code and the refresh token are still good for the right client id.
  assert.ok((await post("/oauth/token", { grant_type: GRANT, device_code: d.device_code, client_id: "dalmatian-cli" })).access_token);
  assert.ok((await post("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: "dalmatian-cli" })).access_token);
}));

test("revokeAllTokens makes refresh fail", () => ownMock(async (m) => {
  const { post, tokens: t } = await login(m);
  m.revokeAllTokens();
  assert.equal((await post("/oauth/token", { grant_type: "refresh_token", refresh_token: t.refresh_token, client_id: "dalmatian-cli" })).error, "invalid_grant");
  assert.equal(await me(m, t.access_token), 401);
}));

test("autoApprove issues tokens on the first poll", async () => {
  const auto = await startMock({ autoApprove: true });
  try {
    const d = await (await fetch(auto.url + "/oauth/device", { method: "POST", body: new URLSearchParams({ client_id: "dalmatian-cli" }) })).json() as any;
    const res = await fetch(auto.url + "/oauth/token", { method: "POST", body: new URLSearchParams({ grant_type: GRANT, device_code: d.device_code, client_id: "dalmatian-cli" }) });
    assert.equal(res.status, 200);
  } finally { await auto.close(); }
});

test("schema lists the checks with their parameters", async () => {
  const s = await get("/v1/schema");
  assert.deepEqual(Object.keys(s.checks).sort(), ["depeg", "eoa_approval", "frequency", "oracle_change", "rate_limit", "supply_change"]);
  assert.deepEqual(Object.keys(s.checks.depeg).sort(),
    ["critical_band", "feeds", "pool", "token0_decimals", "token1_decimals", "warn_band"]);
});

test("the contract rejects undocumented shapes, statuses and routes", () => {
  assert.throws(() => assertMatchesContract("GET", "/v1/me", 200, { user: { id: "1", email: "a" }, teams: [], extra: 1 }));
  assert.throws(() => assertMatchesContract("GET", "/v1/me", 418, {}));
  assert.throws(() => assertMatchesContract("GET", "/v1/nope", 200, {}));
  assert.throws(() => assertMatchesContract("POST", CH, 201, { name: "a", type: "slack", secret: "s" }));
  assert.ok(documentedOperations().some((o) => o.method === "DELETE" && o.statuses.includes(204)));
});

// lookout-api sends status with an engine object (its ADR-0008); the mock sends none. Both must conform.
test("the contract accepts status with or without engine health, and rejects a malformed engine", () => {
  const S = "/v1/teams/{team}/status";
  const monitors = [{ name: "A", enabled: true, state: "not_running", reason: "network ethereum_mainnet is not running", last_alert_at: null, alerts_24h: 0 }];
  const network = { name: "ethereum_mainnet", state: "watching", last_block: 21345678, last_block_at: "2026-12-03T18:42:47Z", written_at: "2026-12-03T18:42:53Z", rules_version: "v7" };
  const engine = { state: "live", stale_after_seconds: 180, networks: [network] };
  assertMatchesContract("GET", S, 200, { revision: 1, monitors });
  assertMatchesContract("GET", S, 200, { revision: 1, engine, monitors });
  assertMatchesContract("GET", S, 200, {
    revision: 1, monitors,
    engine: { state: "unknown", stale_after_seconds: 180, networks: [{ ...network, state: "unknown", reason: "the engine has not reported its status", last_block: null, last_block_at: null, written_at: null, rules_version: null }] },
  });
  assert.throws(() => assertMatchesContract("GET", S, 200, { revision: 1, monitors, engine: { ...engine, state: "up" } }));
  assert.throws(() => assertMatchesContract("GET", S, 200, { revision: 1, monitors, engine: { ...engine, extra: 1 } }));
  assert.throws(() => assertMatchesContract("GET", S, 200, { revision: 1, monitors, engine: { state: "live", networks: [] } }));
});

test("seen records each response by method, template and status", async () => {
  await raw("GET", "/v1/teams/acme/channels"); await raw("GET", "/v1/me", { token: null });
  assert.ok(mock.seen.has("GET /v1/teams/{team}/channels 200"));
  assert.ok(mock.seen.has("GET /v1/me 401"));
});

test("a response that drifts from the contract is answered 500 internal", () => ownMock(async (m) => {
  m.state.teams.acme.name = 42 as any;
  const res = await fetch(m.url + "/v1/me", { headers: { authorization: "Bearer test-token" } });
  assert.equal(res.status, 500);
  assert.equal(((await res.json()) as any).error.code, "internal");
}));
