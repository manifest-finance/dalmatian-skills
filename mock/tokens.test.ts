import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";

let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

const TOKENS = "/v1/teams/{team}/tokens", TOKEN = "/v1/teams/{team}/tokens/{id}";
async function call(method: string, path: string, template: string, o: { token?: string; body?: unknown } = {}) {
  const res = await fetch(mock.url + path, {
    method,
    headers: { authorization: `Bearer ${o.token ?? "test-token"}`, ...(o.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract(method, template, res.status, body);
  return { status: res.status, body };
}
const issue = (body: unknown, token?: string) => call("POST", "/v1/teams/acme/tokens", TOKENS, { body, token });

test("a token is issued once, acts for its team only, and stops working when revoked", async () => {
  const r = await issue({ name: "ci", expires_in_days: 30 });
  assert.equal(r.status, 201);
  assert.match(r.body.token, /^lkt_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
  assert.equal(r.body.created_by, "user_1");
  const list = await call("GET", "/v1/teams/acme/tokens", TOKENS);
  assert.deepEqual(list.body.tokens.map((t: any) => t.id), [r.body.id]);
  assert.ok(!JSON.stringify(list.body).includes(r.body.token));

  const me = await call("GET", "/v1/me", "/v1/me", { token: r.body.token });
  assert.deepEqual(me.body.user, { id: `token:${r.body.id}`, email: "" });
  assert.deepEqual(me.body.teams.map((t: any) => t.slug), ["acme"]);

  assert.equal((await call("DELETE", `/v1/teams/acme/tokens/${r.body.id}`, TOKEN)).status, 204);
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token: r.body.token })).status, 401);
  assert.equal((await call("DELETE", `/v1/teams/acme/tokens/${r.body.id}`, TOKEN)).status, 404);
  assert.ok(!mock.state.teams.acme.members.includes(`token:${r.body.id}`));
});

test("a team token cannot issue, list or revoke tokens", async () => {
  const { body } = await issue({ name: "ci" });
  for (const r of [
    await issue({ name: "x" }, body.token),
    await call("GET", "/v1/teams/acme/tokens", TOKENS, { token: body.token }),
    await call("DELETE", `/v1/teams/acme/tokens/${body.id}`, TOKEN, { token: body.token }),
  ]) assert.equal(r.status, 422);
});

test("refuses a malformed body, and a team the caller is not in", async () => {
  for (const b of [{}, { name: "" }, { name: " x" }, { name: "x".repeat(65) }, { name: "x", expires_in_days: 0 },
    { name: "x", expires_in_days: 366 }, { name: "x", expires_in_days: 1.5 }, { name: "x", extra: 1 },
    { name: "x", expires_in_days: null }]) {
    assert.equal((await issue(b)).status, 422, JSON.stringify(b));
  }
  assert.equal((await call("POST", "/v1/teams/globex/tokens", TOKENS, { body: { name: "x" } })).status, 404);
});

test("holds at most 50 unrevoked tokens per team", async () => {
  let first = "";
  for (let i = 0; i < 50; i++) {
    const r = await issue({ name: `t${i}` });
    assert.equal(r.status, 201);
    first ||= r.body.id;
  }
  const over = await issue({ name: "over" });
  assert.equal(over.status, 403);
  assert.equal(over.body.error.code, "quota_exceeded");
  await call("DELETE", `/v1/teams/acme/tokens/${first}`, TOKEN);
  assert.equal((await issue({ name: "again" })).status, 201);
});

test("a team token is 401 from its expiry, and stays listed and counted until revoked", async () => {
  await mock.close();
  let now = Date.parse("2026-12-01T00:00:00Z");
  mock = await startMock({ now: () => now });
  const r = await issue({ name: "ci", expires_in_days: 1 });
  assert.equal(r.body.expires_at, "2026-12-02T00:00:00.000Z");
  now += 86_400_000 - 1;
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token: r.body.token })).status, 200);
  now += 1;   // expires_at itself is past, as in the API (expiresAt <= now)
  const me = await call("GET", "/v1/me", "/v1/me", { token: r.body.token });
  assert.equal(me.status, 401);
  assert.equal(me.body.error.code, "unauthorized");
  assert.deepEqual((await call("GET", "/v1/teams/acme/tokens", TOKENS)).body.tokens.map((t: any) => t.id), [r.body.id]);
  for (let i = 1; i < 50; i++) assert.equal((await issue({ name: `t${i}` })).status, 201);
  assert.equal((await issue({ name: "over" })).status, 403);
  assert.equal((await call("DELETE", `/v1/teams/acme/tokens/${r.body.id}`, TOKEN)).status, 204);
  assert.equal((await issue({ name: "again" })).status, 201);
});

test("revoking an unknown id answers a fixed message that never repeats the id", async () => {
  const { body } = await issue({ name: "ci" });
  for (const id of [body.token, "0".repeat(32), "not-an-id"]) {
    const r = await call("DELETE", `/v1/teams/acme/tokens/${encodeURIComponent(id)}`, TOKEN);
    assert.equal(r.status, 404);
    assert.equal(r.body.error.message, "token not found");
  }
});
