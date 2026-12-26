// Sign-up without a login and claim: the mock mirrors the two routes and their rules.
import { test, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";

let mock: MockHandle;
let now = Date.parse("2026-12-11T10:00:00Z");
afterEach(async () => { await mock.close(); });
const boot = async (o: { maxUnclaimed?: number } = {}) => { now = Date.parse("2026-12-11T10:00:00Z"); mock = await startMock({ now: () => now, ...o }); };

const SIGNUP = "/v1/signup", CLAIM = "/v1/teams/{team}/claim";
async function call(method: string, path: string, template: string, o: { token?: string | null; body?: unknown; headers?: Record<string, string> } = {}) {
  const res = await fetch(mock.url + path, {
    method,
    headers: {
      ...(o.token === null ? {} : { authorization: `Bearer ${o.token ?? "test-token"}` }),
      ...(o.body !== undefined ? { "content-type": "application/json" } : {}), ...o.headers,
    },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract(method, template, res.status, body);
  return { status: res.status, body };
}
const signup = () => call("POST", SIGNUP, SIGNUP, { token: null });
const claim = (team: string, body: unknown, token?: string) => call("POST", `/v1/teams/${team}/claim`, CLAIM, { body, token });
const M = (name: string) => ({ name, network: "ethereum_mainnet", address: "0x0000000000000000000000000000000000000001", events: ["event Upgraded(address indexed implementation)"], severity: "INFO", channels: [] });
async function apply(slug: string, token: string, names: string[]) {
  const monitors = names.map(M);
  const p = await call("POST", `/v1/teams/${slug}/plan`, "/v1/teams/{team}/plan", { token, body: { base_revision: 0, monitors } });
  assert.equal(p.status, 200);
  return call("PUT", `/v1/teams/${slug}/monitors`, "/v1/teams/{team}/monitors", {
    token, headers: { "if-match": "0" }, body: { plan_id: p.body.plan_id, monitors, prune: false },
  });
}

test("sign-up opens an unclaimed team and returns a token that works for that team only", async () => {
  await boot();
  const r = await signup();
  assert.equal(r.status, 201);
  const { team, token } = r.body;
  assert.match(team.slug, /^a-[0-9a-f]{32}$/);
  assert.deepEqual({ ...team, claim_by: undefined, delete_at: undefined },
    { slug: team.slug, name: "Unclaimed", plan: "unclaimed", monitors: { current: 0, limit: 3 }, role: "member", claim_by: undefined, delete_at: undefined });
  assert.equal(team.claim_by, new Date(now + 14 * 86_400_000).toISOString());
  assert.equal(team.delete_at, new Date(now + 30 * 86_400_000).toISOString());
  assert.equal((await call("GET", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", { token })).status, 200);
  assert.equal((await call("GET", "/v1/teams/acme/monitors", "/v1/teams/{team}/monitors", { token })).status, 404);
  const other = (await signup()).body;
  assert.equal((await call("GET", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", { token: other.token })).status, 404);
});

test("sign-up reads no body: one that is not JSON still opens an account, as in the API", async () => {
  await boot();
  const res = await fetch(mock.url + SIGNUP, { method: "POST", body: "not json" });
  assert.equal(res.status, 201);
});

test("an unclaimed team takes 3 monitors with no channels and refuses a 4th at apply", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  assert.equal((await apply(team.slug, token, ["a", "b", "c"])).status, 200);
  const p = await call("POST", `/v1/teams/${team.slug}/plan`, "/v1/teams/{team}/plan", { token, body: { base_revision: 1, monitors: ["a", "b", "c", "d"].map(M) } });
  assert.equal(p.body.fits, false);
  const r = await call("PUT", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", {
    token, headers: { "if-match": "1" }, body: { plan_id: p.body.plan_id, monitors: ["a", "b", "c", "d"].map(M), prune: false },
  });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "quota_exceeded");
});

test("an unclaimed team cannot upgrade, and the message names dalmatian claim", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  const r = await call("POST", `/v1/teams/${team.slug}/upgrade`, "/v1/teams/{team}/upgrade", { token, body: { plan: "pro" } });
  assert.equal(r.status, 422);
  assert.match(r.body.error.message, /dalmatian claim/);
});

test("a person claims the team: owner, personal plan, limit 10, monitors kept, sign-up token cancelled", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  await apply(team.slug, token, ["a"]);
  const r = await claim(team.slug, { token });
  assert.equal(r.status, 200);
  const { signup_token, ...summary } = r.body;
  assert.deepEqual(summary, { slug: team.slug, name: "Unclaimed", plan: "personal", monitors: { current: 1, limit: 10 }, role: "owner" });
  assert.equal(signup_token.revoked, true);
  assert.match(signup_token.next, new RegExp(`POST /v1/teams/${team.slug}/tokens\\.$`));
  const mine = (await call("GET", "/v1/me", "/v1/me")).body.teams.find((t: any) => t.slug === team.slug);
  assert.deepEqual(mine, summary, "only the answer to a claim has signup_token");
  const mons = await call("GET", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", {});
  assert.equal(mons.status, 200);
  assert.equal(mons.body.monitors.length, 1);
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token })).status, 401);
  assert.deepEqual((await call("GET", `/v1/teams/${team.slug}/tokens`, "/v1/teams/{team}/tokens")).body.tokens, []);
  assert.deepEqual(mock.state.teams[team.slug].members, ["dev@example.com"]);
});

test("every claim refusal other than the team cap is one identical 404", async () => {
  await boot();
  const a = (await signup()).body, b = (await signup()).body;
  assert.equal((await claim(a.team.slug, { token: a.token })).status, 200);
  const refusals = [
    await claim(a.team.slug, { token: a.token }), // already claimed
    await claim(b.team.slug, { token: "lkt_wrong" }), // wrong token
    await claim(b.team.slug, { token: a.token }), // another team's token
    await claim("a-" + "0".repeat(32), { token: b.token }), // unknown team
    await claim("acme", { token: b.token }), // not unclaimed
  ];
  for (const r of refusals) assert.deepEqual([r.status, r.body], [404, refusals[0].body]);
  assert.equal(refusals[0].body.error.code, "not_found");
});

test("claim refuses a team token with 422 and a body without a string token with 422", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  assert.equal((await claim(team.slug, { token }, token)).status, 422);
  for (const b of [{}, { token: 1 }, { token: "x", extra: 1 }]) assert.equal((await claim(team.slug, b)).status, 422);
});

test("claim stops at the cap of created teams with 403 quota_exceeded", async () => {
  await boot();
  for (let i = 0; i < 10; i++) assert.equal((await call("POST", "/v1/teams", "/v1/teams", { body: { name: `t${i}` } })).status, 201);
  const { team, token } = (await signup()).body;
  const r = await claim(team.slug, { token });
  assert.equal(r.status, 403);
  assert.equal(r.body.error.code, "quota_exceeded");
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token })).status, 200, "a refused claim cancels nothing");
});

test("past delete_at the team answers 404 to its still-valid token, is left out of /v1/me and cannot be claimed", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  now += 30 * 86_400_000 + 1;
  assert.equal((await call("GET", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", { token })).status, 404);
  assert.deepEqual((await call("GET", "/v1/me", "/v1/me", { token })).body.teams, []);
  const other = (await signup()).body;
  const expired = await claim(team.slug, { token });
  const refused = await claim(other.team.slug, { token: "lkt_wrong" });
  assert.deepEqual([expired.status, expired.body], [404, refused.body]);
  assert.equal(refused.status, 404);
  assert.equal((await call("GET", "/v1/me", "/v1/me")).body.teams.some((t: any) => t.slug === team.slug), false);
});

test("/v1/me with a sign-up token lists exactly the unclaimed team and an empty email", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  await signup();
  const me = await call("GET", "/v1/me", "/v1/me", { token });
  assert.equal(me.status, 200);
  assert.equal(me.body.user.email, "");
  assert.deepEqual(me.body.teams, [{ ...team, role: "member" }]);
  // The token outlives the team: it is valid for 90 days and stops answering after that.
  now += 91 * 86_400_000;
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token })).status, 401);
});

test("POST /v1/teams refuses a given or derived slug of a- and 32 hex characters, and takes other a- slugs", async () => {
  await boot();
  const hex = "0123456789abcdef".repeat(2);
  for (const b of [{ name: "x", slug: `a-${hex}` }, { name: `A ${hex}` }]) {
    const r = await call("POST", "/v1/teams", "/v1/teams", { body: b });
    assert.equal(r.status, 422, JSON.stringify(b));
    assert.match(r.body.error.message, /reserved for unclaimed teams/);
  }
  for (const [b, slug] of [[{ name: "A Team" }, "a-team"], [{ name: "x", slug: `a-${hex}0` }, `a-${hex}0`], [{ name: "x", slug: `a-${hex.slice(0, 31)}g` }, `a-${hex.slice(0, 31)}g`]] as const) {
    const r = await call("POST", "/v1/teams", "/v1/teams", { body: b });
    assert.deepEqual([r.status, r.body.slug], [201, slug], JSON.stringify(b));
  }
});

test("an unclaimed team adds Discord and Slack channels only, and a webhook channel once claimed", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  const add = (name: string, type: string, t = token) => call("POST", `/v1/teams/${team.slug}/channels`, "/v1/teams/{team}/channels", { token: t, body: { name, type, secret: "https://hooks.example/x" } });
  const hook = await add("hook", "webhook");
  assert.equal(hook.status, 422);
  assert.equal(hook.body.error.message, "an unclaimed account can add only Discord and Slack channels; claim the account first: dalmatian claim");
  assert.deepEqual(mock.state.teams[team.slug].channels, []);
  assert.equal((await add("d", "discord")).status, 201);
  assert.equal((await add("s", "slack")).status, 201);
  assert.equal((await claim(team.slug, { token })).status, 200);
  assert.equal((await add("hook", "webhook", "test-token")).status, 201);
});

test("an unclaimed team's gaps count toward its 20 a day and are refused past them, as in the API; a claimed team's are not", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  const send = (type: string, t = token) => call("POST", `/v1/teams/${team.slug}/feedback`, "/v1/teams/{team}/feedback", { token: t, body: { type, message: `an unclaimed ${type}` } });
  for (let i = 0; i < 10; i++) assert.equal((await send("bug")).status, 201);
  for (let i = 0; i < 10; i++) assert.equal((await send("gap")).status, 201);
  const over = await send("gap");
  assert.deepEqual([over.status, over.body.error.code], [403, "quota_exceeded"]);
  assert.deepEqual(over.body, (await send("feedback")).body, "the error ordinary feedback gives");
  assert.equal((await claim(team.slug, { token })).status, 200);
  assert.equal((await send("gap", "test-token")).status, 201);
});

test("claim refuses an expired sign-up token with the same 404 as a wrong one, as the API does", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  // Keep the team live past the token's 90 days, so only the token's expiry can refuse.
  mock.state.teams[team.slug].deleteAt = now + 200 * 86_400_000;
  now += 91 * 86_400_000;
  const expired = await claim(team.slug, { token });
  const wrong = await claim(team.slug, { token: "lkt_wrong" });
  assert.deepEqual([expired.status, expired.body], [404, wrong.body]);
  assert.equal(mock.state.teams[team.slug].plan, "unclaimed");
});

test("the sixth sign-up from one address in an hour is 429 rate_limited ip; a new hour starts over", async () => {
  await boot();
  for (let i = 0; i < 5; i++) assert.equal((await signup()).status, 201);
  const r = await signup();
  assert.equal(r.status, 429);
  assert.deepEqual([r.body.error.code, r.body.error.details], ["rate_limited", { reason: "ip" }]);
  now += 3_600_000;
  assert.equal((await signup()).status, 201);
});

test("sign-up is 429 rate_limited cap at the cap, and when the cap is 0", async () => {
  await boot({ maxUnclaimed: 2 });
  await signup(); await signup();
  const r = await signup();
  assert.deepEqual([r.status, r.body.error.details], [429, { reason: "cap" }]);
  await mock.close();
  await boot({ maxUnclaimed: 0 });
  assert.deepEqual((await signup()).body.error.details, { reason: "cap" });
});

test("the cap counts live teams only: a team past delete_at frees its place", async () => {
  await boot({ maxUnclaimed: 1 });
  assert.equal((await signup()).status, 201);
  assert.equal((await signup()).status, 429);
  now += 30 * 86_400_000 + 1;
  assert.equal((await signup()).status, 201);
});

test("when the address and the cap both refuse, the answer is ip, as the API gives; the cap names no command", async () => {
  await boot({ maxUnclaimed: 5 });
  for (let i = 0; i < 5; i++) assert.equal((await signup()).status, 201);
  assert.deepEqual((await signup()).body.error.details, { reason: "ip" });
  now += 3_600_000;
  const full = await signup();
  assert.deepEqual([full.status, full.body.error.details], [429, { reason: "cap" }]);
  assert.doesNotMatch(full.body.error.message, /auth login/);
});

test("an unclaimed team cannot declare functions at plan or apply; an events-only list passes, and so do functions once claimed", async () => {
  await boot();
  const { team, token } = (await signup()).body;
  const fn = { name: "F", network: "ethereum_mainnet", address: "0x0000000000000000000000000000000000000001", functions: ["function sweep(address token, address to)"], severity: "INFO", channels: [] };
  const list = [M("E"), fn];
  const refused = [{ monitor: "F", field: "functions", message: "an unclaimed account cannot watch function calls; claim the account first: dalmatian claim" }];
  const plan = (monitors: unknown[], base: number, t = token) =>
    call("POST", `/v1/teams/${team.slug}/plan`, "/v1/teams/{team}/plan", { token: t, body: { base_revision: base, monitors } });
  const p = await plan(list, 0);
  assert.equal(p.status, 422);
  assert.equal(p.body.error.code, "validation_failed");
  assert.deepEqual(p.body.error.details.errors, refused);
  // A plan issued while the rule did not hold for the team: the apply refuses the same way.
  mock.state.teams[team.slug].plan = "personal";
  const issued = await plan(list, 0);
  assert.equal(issued.status, 200);
  mock.state.teams[team.slug].plan = "unclaimed";
  const a = await call("PUT", `/v1/teams/${team.slug}/monitors`, "/v1/teams/{team}/monitors", {
    token, headers: { "if-match": "0" }, body: { plan_id: issued.body.plan_id, monitors: list, prune: false },
  });
  assert.equal(a.status, 422);
  assert.deepEqual(a.body.error.details.errors, refused);
  assert.equal((await apply(team.slug, token, ["E"])).status, 200);
  assert.equal((await claim(team.slug, { token })).status, 200);
  assert.equal((await plan(list, 1, "test-token")).status, 200);
});
