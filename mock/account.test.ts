// DELETE /v1/me: a person deletes their account. Every refusal comes before anything is written, in the API's order.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { personalSlug, startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";
import { signStripe } from "./billing.js";

let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

async function call(method: string, path: string, template: string, o: { token?: string; body?: unknown } = {}) {
  const res = await fetch(mock.url + path, {
    method, headers: { authorization: `Bearer ${o.token ?? "test-token"}`, "content-type": "application/json" },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract(method, template, res.status, body);
  return { status: res.status, body };
}
const CONFIRM = personalSlug("user_1");
const close = (extra: object = {}, token?: string) => call("DELETE", "/v1/me", "/v1/me", { token, body: { confirm: CONFIRM, ...extra } });
const create = (name: string) => call("POST", "/v1/teams", "/v1/teams", { body: { name } });

test("it deletes the teams the person is alone in, leaves the others, and can be sent again", async () => {
  await create("Alone");
  const ci = (await call("POST", "/v1/teams/alone/tokens", "/v1/teams/{team}/tokens", { body: { name: "ci" } })).body.token;
  for (const token of ["test-token", "other-token"]) {
    await call("POST", "/v1/teams/acme/feedback", "/v1/teams/{team}/feedback", { token, body: { type: "gap", message: "a wish" } });
  }
  assert.equal((await close()).status, 204);
  assert.equal(mock.state.teams.alone, undefined);
  assert.equal((await call("GET", "/v1/me", "/v1/me", { token: ci })).status, 401);
  assert.deepEqual(mock.state.teams.acme.members, ["ops@example.com"]);
  assert.deepEqual(mock.state.teams.acme.feedback!.map((f) => f.submitted_by), ["user_2"]);
  assert.equal((await close()).status, 204);
  // The slug of a deleted team is never used again.
  assert.equal((await call("POST", "/v1/teams", "/v1/teams", { token: "other-token", body: { name: "Alone" } })).status, 422);
});

test("it refuses a team token, a malformed body and a confirm that is not the person's", async () => {
  const ci = (await call("POST", "/v1/teams/acme/tokens", "/v1/teams/{team}/tokens", { body: { name: "ci" } })).body.token;
  assert.equal((await close({}, ci)).status, 422);
  for (const extra of [{ extra: 1 }, { confirm: 1 }, { cancel_subscription: "yes" }]) assert.equal((await close(extra)).status, 422, JSON.stringify(extra));
  for (const confirm of [undefined, "", personalSlug("user_2")]) {
    const r = await close({ confirm });
    assert.deepEqual([r.status, r.body.error.code], [400, "confirmation_required"], String(confirm));
  }
  assert.ok(mock.state.teams.acme.members.includes("dev@example.com"));
});

test("it refuses the last owner, then monitors or an upgrade under way, then a subscription, and names the teams", async () => {
  await create("Alone");
  await create("Shared");
  mock.state.teams.shared.members.push("org:org_1");
  const refused = async (code: string, teams: string[], extra?: object) => {
    const r = await close(extra);
    assert.deepEqual([r.status, r.body.error.code, r.body.error.details.teams], [409, code, teams]);
    assert.ok(mock.state.teams.alone);
  };
  assert.equal((await call("POST", "/v1/teams/alone/upgrade", "/v1/teams/{team}/upgrade", { body: { plan: "pro" } })).status, 201);
  await refused("last_owner", ["shared"], { cancel_subscription: true });
  mock.state.teams.shared.members = ["dev@example.com"];
  await refused("team_not_empty", ["alone"], { cancel_subscription: true });

  const s = [...mock.stripe.sessions.values()][0];
  const sub = mock.stripe.complete(s.id);
  const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: s.id, subscription: sub, metadata: s.metadata } } });
  assert.equal(mock.stripeWebhook(raw, signStripe(mock.webhookSecret, raw)), 200);
  await refused("subscription_active", ["alone"]);
  // Unpaid is not ended: Stripe can bill it again.
  mock.stripe.setStatus(sub, "unpaid");
  await refused("subscription_active", ["alone"], { cancel_subscription: false });
  mock.setBilling(false);
  assert.equal((await close({ cancel_subscription: true })).status, 503);
  mock.setBilling(true);
  assert.equal((await close({ cancel_subscription: true })).status, 204);
  assert.equal(mock.stripe.subscriptions.get(sub)!.status, "canceled");
});
