// Paid-plan upgrades (lookout-api ADR-0009). Every response is checked against api/openapi.yaml, so these tests are
// the acceptance suite the real API's upgrade, billing-portal and webhook routes must also pass.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";
import { signStripe } from "./billing.js";

let now = Date.parse("2026-12-07T18:00:00Z");
let mock: MockHandle;
beforeEach(async () => { now = Date.parse("2026-12-07T18:00:00Z"); mock = await startMock({ now: () => now }); });
afterEach(async () => { await mock.close(); });

const UPGRADE = "/v1/teams/{team}/upgrade", PORTAL = "/v1/teams/{team}/billing-portal", HOOK = "/webhooks/stripe";
async function call(method: string, path: string, template: string, o: { token?: string | null; body?: unknown } = {}) {
  const token = o.token === undefined ? "test-token" : o.token;
  const res = await fetch(mock.url + path, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(o.body !== undefined ? { "content-type": "application/json" } : {}) },
    body: o.body !== undefined ? JSON.stringify(o.body) : undefined,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract(method, template, res.status, body);
  return { status: res.status, body, headers: res.headers };
}
const start = (body: unknown = { plan: "pro" }, token?: string | null) => call("POST", "/v1/teams/acme/upgrade", UPGRADE, { body, token });
const poll = (token?: string) => call("GET", "/v1/teams/acme/upgrade", UPGRADE, { token });
const me = async () => (await call("GET", "/v1/me", "/v1/me")).body.teams.find((t: any) => t.slug === "acme");
const sessionOf = (upgradeId: string) => [...mock.stripe.sessions.values()].find((s) => s.metadata.attempt_id === upgradeId)!;
const attempt = (upgradeId: string) => mock.state.teams.acme.billing!.attempts[upgradeId];

/** Delivers a signed event as Stripe would; `sig` overrides the header. */
async function deliver(type: string, object: object, o: { sig?: string | null; t?: number; raw?: string } = {}) {
  const raw = o.raw ?? JSON.stringify({ id: "evt_" + Math.random().toString(16).slice(2), type, data: { object } });
  const sig = o.sig === undefined ? signStripe(mock.webhookSecret, raw, o.t ?? Math.floor(now / 1000)) : o.sig;
  const res = await fetch(mock.url + HOOK, {
    method: "POST", headers: { "content-type": "application/json", ...(sig !== null ? { "stripe-signature": sig } : {}) }, body: raw,
  });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract("POST", HOOK, res.status, body);
  return { status: res.status, body };
}
/** The person pays the link; Stripe then sends checkout.session.completed. */
async function pay(upgradeId: string, o: { paid?: boolean; status?: string; webhook?: boolean } = {}) {
  const s = sessionOf(upgradeId);
  const sub = mock.stripe.complete(s.id, o);
  if (o.webhook !== false) assert.equal((await deliver("checkout.session.completed", { id: s.id, subscription: sub, metadata: s.metadata })).status, 200);
  return sub;
}
const subscriptionEvent = (sub: string, type = "customer.subscription.updated") => deliver(type, { id: sub, metadata: { team: "acme" } });

test("the contract describes the upgrade attempt, its states and both new error codes", () => {
  const upgrade = { upgrade_id: "upg_1", plan: "pro", url: "https://checkout.stripe.com/c/pay/cs_1", expires_at: "2026-12-07T19:00:00Z", state: "pending" };
  assertMatchesContract("POST", UPGRADE, 201, upgrade);
  for (const state of ["reserving", "processing", "complete", "failed", "expired", "abandoned", "duplicate"]) {
    assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, state, url: null, expires_at: null });
  }
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, state: "paid" }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, upgrade_id: "1" }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, extra: 1 }));
  assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "personal", limit: 10 });
  assertMatchesContract("GET", UPGRADE, 200, { upgrade: null, plan: "enterprise", limit: null });
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { plan: "personal", limit: 10 }));
  for (const code of ["already_subscribed", "upgrade_in_progress"]) assertMatchesContract("POST", UPGRADE, 409, { error: { code, message: "m" } });
  assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "m", details: { upgrade_id: "upg_1", state: "processing" } } });
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "m", details: { state: "paid" } } }));
  assertMatchesContract("POST", UPGRADE, 503, { error: { code: "internal", message: "could not create the Checkout Session" } });
  assertMatchesContract("POST", PORTAL, 200, { url: "https://billing.stripe.com/p/session/x" });
  assertMatchesContract("POST", HOOK, 200, undefined);
  assertMatchesContract("POST", HOOK, 400, undefined);
  assert.throws(() => assertMatchesContract("POST", HOOK, 400, { error: { code: "unauthorized", message: "bad signature" } }));
  assertMatchesContract("POST", HOOK, 500, { error: { code: "internal", message: "m" } });
});

test("starting an upgrade returns a pending Checkout link that expires in an hour, and polling shows it", async () => {
  const r = await start();
  assert.equal(r.status, 201);
  assert.equal(r.body.state, "pending");
  assert.equal(r.body.plan, "pro");
  assert.match(r.body.upgrade_id, /^upg_/);
  assert.match(r.body.url, /^https:\/\/checkout\.stripe\.com\/c\/pay\/cs_/);
  assert.equal(r.body.expires_at, "2026-12-07T19:00:00.000Z");
  assert.deepEqual((await poll()).body, { upgrade: r.body, plan: "starter", limit: 10 });
  assert.deepEqual(await me(), { slug: "acme", name: "Acme Corp", plan: "starter", monitors: { current: 0, limit: 10 } });
});

test("a team that never started an upgrade polls as null with its plan and limit", async () => {
  assert.deepEqual((await poll()).body, { upgrade: null, plan: "starter", limit: 10 });
});

test("asking twice for the same plan returns the same link until it is within 5 minutes of expiring", async () => {
  const first = (await start()).body;
  now += 54 * 60_000;
  assert.deepEqual((await start()).body, first);
  now += 60_000;   // 5 minutes left: the old session is expired and a new attempt starts
  const second = (await start()).body;
  assert.notEqual(second.upgrade_id, first.upgrade_id);
  assert.equal(attempt(first.upgrade_id).state, "expired");
  assert.equal(sessionOf(first.upgrade_id).status, "expired");
  assert.equal(second.state, "pending");
});

test("a link paid before the route could expire it answers upgrade_in_progress with that attempt", async () => {
  const first = (await start()).body;
  await pay(first.upgrade_id, { webhook: false });
  now += 56 * 60_000;
  const r = await start();
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "upgrade_in_progress");
  assert.equal(r.body.error.details.upgrade_id, first.upgrade_id);
  assert.equal(r.body.error.details.state, "complete");   // synced at once: the paid subscription took ownership
  assert.equal((await me()).plan, "pro");
});

test("refuses an unknown or unpaid plan, a malformed body, a non-member and a missing bearer", async () => {
  for (const body of [{}, { plan: "" }, { plan: "starter" }, { plan: "enterprise" }, { plan: "constructor" }, { plan: 1 }, { plan: "pro", extra: 1 }]) {
    const r = await start(body);
    assert.equal(r.status, 422, JSON.stringify(body));
    assert.equal(r.body.error.code, "validation_failed");
  }
  assert.equal((await call("POST", "/v1/teams/globex/upgrade", UPGRADE, { body: { plan: "pro" } })).status, 404);
  assert.equal((await call("GET", "/v1/teams/globex/upgrade", UPGRADE)).status, 404);
  assert.equal((await start({ plan: "pro" }, null)).status, 401);
  assert.equal((await call("GET", "/v1/teams/acme/upgrade", UPGRADE, { token: null })).status, 401);
});

test("a team token may start an upgrade, because only a person on Stripe's page can pay", async () => {
  const tok = (await call("POST", "/v1/teams/acme/tokens", "/v1/teams/{team}/tokens", { body: { name: "ci" } })).body;
  const r = await start({ plan: "pro" }, tok.token);
  assert.equal(r.status, 201);
  assert.equal(attempt(r.body.upgrade_id).created_by, `token:${tok.id}`);
  assert.equal((await poll(tok.token)).status, 200);
});

test("a paid checkout completes the attempt and upgrades the team; a second upgrade is already_subscribed", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id);
  const p = (await poll()).body;
  assert.equal(p.upgrade.state, "complete");
  assert.deepEqual([p.plan, p.limit], ["pro", 100]);
  assert.deepEqual((await me()).monitors, { current: 0, limit: 100 });
  const again = await start();
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "already_subscribed");
});

test("checkout.session.expired expires the attempt and frees the team for a new link", async () => {
  const up = (await start()).body;
  const s = mock.stripe.expire(sessionOf(up.upgrade_id).id);
  assert.equal((await deliver("checkout.session.expired", { id: s.id, metadata: s.metadata })).status, 200);
  assert.equal((await poll()).body.upgrade.state, "expired");
  assert.equal((await deliver("checkout.session.expired", { id: s.id, metadata: s.metadata })).status, 200);   // a repeat changes nothing
  const next = await start();
  assert.equal(next.status, 201);
  assert.notEqual(next.body.upgrade_id, up.upgrade_id);
});

test("polling past expires_at asks Stripe, so a paid link is never reported expired", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id, { webhook: false });   // the webhook is late
  now += 61 * 60_000;
  const p = (await poll()).body;
  assert.equal(p.upgrade.state, "complete");
  assert.equal(p.plan, "pro");
});

test("polling past expires_at reports expired only when Stripe has expired the session, and pending while it is open", async () => {
  const up = (await start()).body;
  now += 61 * 60_000;
  assert.equal((await poll()).body.upgrade.state, "pending");   // clock skew: Stripe still has it open
  mock.stripe.expire(sessionOf(up.upgrade_id).id);
  assert.equal((await poll()).body.upgrade.state, "expired");
});

test("a processing or freshly reserving attempt blocks a new one; a reserving one says to retry in 2 seconds", async () => {
  const up = (await start()).body;
  attempt(up.upgrade_id).state = "processing";
  let r = await start();
  assert.equal(r.status, 409);
  assert.deepEqual(r.body.error.details, { upgrade_id: up.upgrade_id, state: "processing" });
  assert.equal(r.headers.get("retry-after"), null);
  Object.assign(attempt(up.upgrade_id), { state: "reserving", reserved_at: now - 60_000 });
  r = await start();
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "upgrade_in_progress");
  assert.equal(r.headers.get("retry-after"), "2");
});

test("a stale reservation is recovered from Stripe: its open session becomes the pending link", async () => {
  const up = (await start()).body;
  Object.assign(attempt(up.upgrade_id), { state: "reserving", url: null, expires_at: null, session_id: null, reserved_at: now });
  now += 61_000;
  const r = await start();
  assert.equal(r.status, 201);
  assert.deepEqual(r.body, up);   // recovered to pending, then returned unchanged
});

test("a stale reservation with no session in Stripe is abandoned, on a poll or a new upgrade", async () => {
  const up = (await start()).body;
  mock.stripe.sessions.delete(sessionOf(up.upgrade_id).id);
  Object.assign(attempt(up.upgrade_id), { state: "reserving", url: null, expires_at: null, session_id: null, reserved_at: now });
  now += 61_000;
  assert.equal((await poll()).body.upgrade.state, "abandoned");
  const next = await start();
  assert.equal(next.status, 201);
  assert.notEqual(next.body.upgrade_id, up.upgrade_id);
});

test("a stale reservation whose session was paid is processing, then synced", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id, { webhook: false });
  Object.assign(attempt(up.upgrade_id), { state: "reserving", reserved_at: now });
  now += 61_000;
  assert.equal((await poll()).body.upgrade.state, "complete");
});

test("an incomplete subscription is processing without changing the plan, then failed when it expires", async () => {
  const up = (await start()).body;
  const sub = await pay(up.upgrade_id, { status: "incomplete" });
  let p = (await poll()).body;
  assert.deepEqual([p.upgrade.state, p.plan], ["processing", "starter"]);
  mock.stripe.setStatus(sub, "incomplete_expired");
  await subscriptionEvent(sub);
  p = (await poll()).body;
  assert.deepEqual([p.upgrade.state, p.plan, p.limit], ["failed", "starter", 10]);
  assert.equal((await start()).status, 201);
});

test("a live subscription whose session is unpaid never takes ownership", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id, { paid: false });
  const p = (await poll()).body;
  assert.deepEqual([p.upgrade.state, p.plan], ["processing", "starter"]);
});

test("a subscription canceled before its first payment fails the attempt", async () => {
  const up = (await start()).body;
  const sub = await pay(up.upgrade_id, { status: "incomplete" });
  mock.stripe.setStatus(sub, "canceled");
  await subscriptionEvent(sub, "customer.subscription.deleted");
  assert.equal((await poll()).body.upgrade.state, "failed");
});

test("the owner keeps the paid plan while past_due, and returns the team to its base plan when canceled", async () => {
  const up = (await start()).body;
  const sub = await pay(up.upgrade_id);
  mock.stripe.setStatus(sub, "past_due");
  await deliver("invoice.payment_failed", { id: "in_1", subscription: sub });
  assert.deepEqual([(await me()).plan, (await me()).monitors.limit], ["pro", 100]);
  assert.equal((await start()).body.error.code, "already_subscribed");
  mock.stripe.setStatus(sub, "canceled");
  await subscriptionEvent(sub, "customer.subscription.deleted");
  assert.deepEqual([(await me()).plan, (await me()).monitors.limit], ["starter", 10]);
  assert.equal((await poll()).body.upgrade.state, "complete");   // the attempt stays complete
  assert.equal((await start()).status, 201);                     // and a new checkout is allowed
});

test("a late event for a canceled subscription that a replacement superseded changes nothing", async () => {
  const first = (await start()).body;
  const old = await pay(first.upgrade_id);
  mock.stripe.setStatus(old, "canceled");
  await subscriptionEvent(old, "customer.subscription.deleted");
  const second = (await start()).body;
  await pay(second.upgrade_id);
  await subscriptionEvent(old, "customer.subscription.deleted");
  assert.equal((await me()).plan, "pro");
  assert.equal(mock.state.teams.acme.billing!.owner_status, "active");
});

test("a second paid link while the team is subscribed is a duplicate: canceled, attempt marked, plan unchanged", async () => {
  // Two links raced: the first attempt's row was replaced while its session stayed open in Stripe.
  const first = (await start()).body;
  attempt(first.upgrade_id).state = "expired";
  const second = (await start()).body;
  await pay(second.upgrade_id);
  attempt(first.upgrade_id).state = "pending";   // as if the replacement had not reached it
  mock.state.teams.acme.billing!.current_attempt_id = second.upgrade_id;
  const dup = await pay(first.upgrade_id);
  assert.equal(attempt(first.upgrade_id).state, "duplicate");
  assert.equal(attempt(second.upgrade_id).state, "complete");
  assert.equal(mock.stripe.subscriptions.get(dup)!.status, "canceled");
  assert.deepEqual(mock.state.teams.acme.billing!.duplicates, [dup]);
  assert.equal((await me()).plan, "pro");
});

test("a takeover by an older link expires the team's current pending link", async () => {
  const first = (await start()).body;
  attempt(first.upgrade_id).state = "expired";   // replaced, but its session is still open in Stripe
  const second = (await start()).body;
  await pay(first.upgrade_id);
  assert.equal((await me()).plan, "pro");                       // the payment is real, so ownership moves
  assert.equal(attempt(first.upgrade_id).state, "expired");     // a terminal row is not rewritten
  assert.equal(attempt(second.upgrade_id).state, "expired");
  assert.equal(sessionOf(second.upgrade_id).status, "expired");
});

test("the webhook verifies Stripe-Signature over the raw body, with 300 seconds of tolerance and any v1", async () => {
  const up = (await start()).body;
  const s = sessionOf(up.upgrade_id);
  const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.expired", data: { object: { id: s.id, metadata: s.metadata } } });
  const t = Math.floor(now / 1000);
  const good = signStripe(mock.webhookSecret, raw, t);
  const v1 = good.split("v1=")[1];
  for (const [sig, label] of [
    [null, "missing header"], ["", "empty header"], [signStripe("whsec_other", raw, t), "other secret"],
    [signStripe(mock.webhookSecret, raw, t - 301), "stale timestamp"], [signStripe(mock.webhookSecret, raw, t + 301), "future timestamp"],
    [`t=${t},v0=${v1}`, "only a v0"], [`t=${t + 1},v1=${v1}`, "timestamp changed"],
  ] as [string | null, string][]) {
    const r = await deliver("", {}, { raw, sig });
    assert.equal(r.status, 400, label);
    assert.equal(r.body, undefined, label);
  }
  assert.equal((await deliver("", {}, { raw: raw.replace("evt_1", "evt_2"), sig: good })).status, 400, "tampered body");
  assert.equal((await deliver("", {}, { raw: "not json", sig: null })).status, 400, "unsigned non-JSON");
  assert.equal(attempt(up.upgrade_id).state, "pending");
  const r = await deliver("", {}, { raw, sig: `t=${t},v1=${"0".repeat(64)},v1=${v1}` });   // rolled secrets send several v1
  assert.equal(r.status, 200);
  assert.equal(attempt(up.upgrade_id).state, "expired");
  assert.equal((await deliver("", {}, { raw, sig: signStripe(mock.webhookSecret, raw, t - 300) })).status, 200, "at the tolerance");
});

test("an event without Lookout's metadata, for an unknown team or of an unhandled type is answered 200 and changes nothing", async () => {
  const up = (await start()).body;
  const s = sessionOf(up.upgrade_id);
  for (const [type, object] of [
    ["checkout.session.expired", { id: s.id }],
    ["checkout.session.expired", { id: s.id, metadata: { team: "nope", attempt_id: up.upgrade_id } }],
    ["checkout.session.expired", { id: s.id, metadata: { team: "acme", attempt_id: "upg_nope" } }],
    ["checkout.session.completed", { id: s.id, subscription: "sub_unknown" }],
    ["customer.subscription.updated", { id: "sub_unknown" }],
    ["refund.updated", { id: "re_1", metadata: {} }],
    ["charge.succeeded", { id: "ch_1" }],
  ] as [string, object][]) {
    assert.equal((await deliver(type, object)).status, 200, type);
  }
  assert.equal(attempt(up.upgrade_id).state, "pending");
});

test("the billing portal gives a member a portal URL, and refuses a team token and a non-member", async () => {
  const r = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
  assert.equal(r.status, 200);
  assert.match(r.body.url, /^https:\/\/billing\.stripe\.com\/p\/session\//);
  const tok = (await call("POST", "/v1/teams/acme/tokens", "/v1/teams/{team}/tokens", { body: { name: "ci" } })).body;
  const refused = await call("POST", "/v1/teams/acme/billing-portal", PORTAL, { token: tok.token });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, "validation_failed");
  assert.equal((await call("POST", "/v1/teams/globex/billing-portal", PORTAL)).status, 404);
  assert.equal((await call("POST", "/v1/teams/acme/billing-portal", PORTAL, { token: null })).status, 401);
});
