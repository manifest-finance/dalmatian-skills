import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, MAX_BODY_BYTES, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";

let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

const FEEDBACK = "/v1/teams/{team}/feedback";
async function call(method: string, path: string, template: string, o: { token?: string; body?: unknown; raw?: string } = {}) {
  const res = await fetch(mock.url + path, {
    method,
    headers: { authorization: `Bearer ${o.token ?? "test-token"}`, "content-type": "application/json" },
    body: o.raw ?? (o.body !== undefined ? JSON.stringify(o.body) : undefined),
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract(method, template, res.status, body);
  return { status: res.status, body };
}
const send = (body: unknown, o: { token?: string; team?: string } = {}) =>
  call("POST", `/v1/teams/${o.team ?? "acme"}/feedback`, FEEDBACK, { body, token: o.token });

test("a member sends feedback with context; it is stored and acknowledged with a reference", async () => {
  const r = await send({
    type: "bug",
    message: "apply printed 500 twice.\nTx 0x" + "ab".repeat(32) + " on 0x" + "cd".repeat(20),
    context: { monitor: "Bridge paused", command: "dalmatian apply --team acme", client: "dalmatian-cli/0.1.0" },
  });
  assert.equal(r.status, 201);
  assert.match(r.body.id, /^[0-9a-f]{32}$/);
  assert.equal(r.body.type, "bug");
  assert.ok(!Number.isNaN(Date.parse(r.body.created_at)));
  const [stored] = mock.state.teams.acme.feedback!;
  assert.equal(stored.id, r.body.id);
  assert.equal(stored.submitted_by, "user_1");
  assert.deepEqual(stored.context, { monitor: "Bridge paused", command: "dalmatian apply --team acme", client: "dalmatian-cli/0.1.0" });
  for (const type of ["feedback", "feature"]) assert.equal((await send({ type, message: "x" })).status, 201, type);
});

test("a team token may send feedback for its team", async () => {
  const issued = await call("POST", "/v1/teams/acme/tokens", "/v1/teams/{team}/tokens", { body: { name: "agent" } });
  const r = await send({ type: "feature", message: "a pause command" }, { token: issued.body.token });
  assert.equal(r.status, 201);
  assert.equal(mock.state.teams.acme.feedback![0].submitted_by, `token:${issued.body.id}`);
});

test("refuses a malformed or oversized body", async () => {
  for (const b of [
    {}, { type: "bug" }, { message: "x" }, { type: "praise", message: "x" }, { type: "bug", message: "" },
    { type: "bug", message: "   \n\t" }, { type: "bug", message: "bell\u0007" }, { type: "bug", message: "x".repeat(4001) },
    { type: "bug", message: "x", extra: 1 }, { type: "bug", message: "x", context: null }, { type: "bug", message: "x", context: [] },
    { type: "bug", message: "x", context: { other: "y" } }, { type: "bug", message: "x", context: { monitor: "" } },
    { type: "bug", message: "x", context: { monitor: "m".repeat(65) } }, { type: "bug", message: "x", context: { command: "c".repeat(501) } },
    { type: "bug", message: "x", context: { client: "two\nlines" } }, { type: "bug", message: "x", context: { client: 1 } },
    [], "bug",
  ]) {
    const r = await send(b);
    assert.equal(r.status, 422, JSON.stringify(b).slice(0, 80));
    assert.equal(r.body.error.code, "validation_failed");
  }
  assert.equal((await send({ type: "bug", message: "x".repeat(4000) })).status, 201);
  assert.equal((await call("POST", "/v1/teams/acme/feedback", FEEDBACK, { raw: "{" })).status, 422);
  assert.equal(mock.state.teams.acme.feedback!.length, 1);
});

test("an unknown field is refused without repeating its name", async () => {
  for (const b of [{ type: "bug", message: "x", "lkt_sneaky": 1 }, { type: "bug", message: "x", context: { "lkt_sneaky": "y" } }]) {
    const r = await send(b);
    assert.equal(r.status, 422);
    assert.doesNotMatch(r.body.error.message, /sneaky/);
  }
});

test("refuses a body over the API's 1 MiB raw limit before parsing it, even when the report itself is small", async () => {
  const padded = JSON.stringify({ type: "bug", message: "x" }).replace("{", "{" + " ".repeat(MAX_BODY_BYTES));
  const r = await call("POST", "/v1/teams/acme/feedback", FEEDBACK, { raw: padded });
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "validation_failed");
  assert.equal(r.body.error.message, `body exceeds ${MAX_BODY_BYTES} bytes`);
  assert.equal(mock.state.teams.acme.feedback?.length ?? 0, 0);
  const fits = JSON.stringify({ type: "bug", message: "x" }).replace("{", "{" + " ".repeat(MAX_BODY_BYTES - 40));
  assert.equal((await call("POST", "/v1/teams/acme/feedback", FEEDBACK, { raw: fits })).status, 201);
});

test("refuses a submission that carries a credential, naming the kind and never the value", async () => {
  const secrets: [string, string][] = [
    ["lkt_" + "0".repeat(32) + "_" + "A".repeat(43), "team token"],
    ["https://discord.com/api/webhooks/123456789/" + "a".repeat(60), "Discord webhook"],
    ["https://hooks.slack.com/services/T000/B000/" + "x".repeat(24), "Slack webhook"],
    ["-----BEGIN OPENSSH PRIVATE KEY-----", "private key"],
    ["AKIA" + "ABCDEFGHIJKLMNOP", "AWS access key"],
    ["ghp_" + "a".repeat(36), "GitHub token"],
    ["sk_live_" + "a".repeat(24), "Stripe key"],
    ["eyJhbGciOiJSUzI1NiJ9." + "eyJzdWIiOiJ1c2VyXzEifQ." + "c2lnbmF0dXJlc2lnbmF0dXJl", "JSON Web Token"],
    ["Authorization: Bearer " + "a".repeat(40), "bearer token"],
    ["https://eth-mainnet.g.alchemy.com/v2/" + "k".repeat(32), "RPC URL"],
  ];
  for (const [secret, kind] of secrets) {
    for (const body of [
      { type: "bug", message: `it failed with ${secret} in the log` },
      { type: "bug", message: "see command", context: { command: `curl -H x ${secret}`.slice(0, 500) } },
    ]) {
      const r = await send(body);
      assert.equal(r.status, 422, kind);
      assert.match(r.body.error.message, new RegExp(kind), kind);
      assert.match(r.body.error.message, /^body\/(message|context\/command) /);
      assert.ok(!r.body.error.message.includes(secret), kind);
    }
  }
  assert.equal(mock.state.teams.acme.feedback!.length, 0);
});

test("a team may send 20 submissions per UTC day; the next is quota_exceeded until the day turns", async () => {
  await mock.close();
  let now = Date.parse("2026-12-08T10:00:00Z");
  mock = await startMock({ now: () => now });
  for (let i = 0; i < 20; i++) assert.equal((await send({ type: "feedback", message: `n${i}` })).status, 201);
  const over = await send({ type: "feedback", message: "one more" });
  assert.equal(over.status, 403);
  assert.equal(over.body.error.code, "quota_exceeded");
  assert.equal(over.body.error.details.limit, 20);
  now = Date.parse("2026-12-09T00:00:00Z");
  assert.equal((await send({ type: "feedback", message: "next day" })).status, 201);
});

test("refuses a team the caller is not in, and a missing bearer", async () => {
  assert.equal((await send({ type: "bug", message: "x" }, { team: "globex" })).status, 404);
  const res = await fetch(mock.url + "/v1/teams/acme/feedback", { method: "POST", body: JSON.stringify({ type: "bug", message: "x" }) });
  assert.equal(res.status, 401);
});

test("a gap is never refused for volume and does not use the feedback quota", async () => {
  await mock.close();
  let now = Date.parse("2026-12-10T10:00:00Z");
  mock = await startMock({ now: () => now });
  for (let i = 0; i < 20; i++) assert.equal((await send({ type: "feedback", message: `n${i}` })).status, 201);
  for (let i = 0; i < 30; i++) {
    const r = await send({ type: "gap", message: `Wanted: absence alerts ${i}` });
    assert.equal(r.status, 201);
    assert.equal(r.body.type, "gap");
  }
  assert.equal((await send({ type: "bug", message: "over" })).status, 403);
  now = Date.parse("2026-12-11T00:00:00Z");
  for (let i = 0; i < 30; i++) assert.equal((await send({ type: "gap", message: `g${i}` })).status, 201);
  for (let i = 0; i < 20; i++) assert.equal((await send({ type: "feature", message: `f${i}` })).status, 201);
});

test("a gap that carries a credential is refused like any submission", async () => {
  const r = await send({ type: "gap", message: "hook https://discord.com/api/webhooks/123456789/" + "a".repeat(60) });
  assert.equal(r.status, 422);
  assert.match(r.body.error.message, /Discord webhook/);
  assert.equal(mock.state.teams.acme.feedback?.length ?? 0, 0);
});
