// Paid-plan upgrades. Every response is checked against api/openapi.yaml, so these tests are
// the acceptance suite the real API's upgrade, billing-portal and webhook routes must also pass.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";
import { createHmac } from "node:crypto";
import { signStripe } from "./billing.js";
import { readFileSync } from "node:fs";

let now = Date.parse("2026-12-07T18:00:00Z");
let mock: MockHandle;
beforeEach(async () => { now = Date.parse("2026-12-07T18:00:00Z"); mock = await startMock({ now: () => now }); });
afterEach(async () => { await mock.close(); });

const UPG = "upg_0123456789abcdef01234567";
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
async function deliver(type: string, object: object, o: { sig?: string | null; t?: number; raw?: string | Buffer } = {}) {
  const raw = o.raw ?? JSON.stringify({ id: "evt_" + Math.random().toString(16).slice(2), type, data: { object } });
  const sig = o.sig === undefined ? signStripe(mock.webhookSecret, raw, o.t ?? Math.floor(now / 1000)) : o.sig;
  const res = await fetch(mock.url + HOOK, {
    method: "POST", headers: { "content-type": "application/json", ...(sig !== null ? { "stripe-signature": sig } : {}) },
    body: typeof raw === "string" ? raw : new Uint8Array(raw),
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
  const upgrade = { upgrade_id: UPG, plan: "pro", url: "https://checkout.stripe.com/c/pay/cs_1", expires_at: "2026-12-07T19:00:00Z", state: "pending" };
  assertMatchesContract("POST", UPGRADE, 201, upgrade);
  for (const state of ["reserving", "processing", "complete", "failed", "expired", "abandoned", "duplicate"]) {
    assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, state, url: null, expires_at: null });
  }
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, state: "paid" }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, upgrade_id: "1" }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, extra: 1 }));
  assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "personal", limit: 10, subscription: null });
  assertMatchesContract("GET", UPGRADE, 200, { upgrade: null, plan: "enterprise", limit: null, subscription: null });
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { plan: "personal", limit: 10, subscription: null }));
  // The owner subscription's billing state, required, null when none ever owned the team.
  const subscription = { plan: "pro", status: "active", current_period_end: "2027-01-07T18:00:00Z", cancels_at: null, renews: true };
  for (const status of ["incomplete", "incomplete_expired", "trialing", "active", "past_due", "canceled", "unpaid", "paused"]) {
    assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, status } });
  }
  assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "personal", limit: 10, subscription: { plan: null, status: "canceled", current_period_end: null, cancels_at: null, renews: false } });
  assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, cancels_at: "2027-01-07T18:00:00Z", renews: false } });
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "personal", limit: 10 }));
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, status: "ended" } }));
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, cancel_at_period_end: true } }));
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, current_period_end: "2027-01-07" } }));
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, current_period_end: undefined } }));
  for (const wrong of [{ cancels_at: undefined }, { cancels_at: "2027-01-07" }, { renews: undefined }, { renews: null }]) {
    assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade, plan: "pro", limit: 100, subscription: { ...subscription, ...wrong } }), JSON.stringify(wrong));
  }
  for (const code of ["already_subscribed", "upgrade_in_progress"]) assertMatchesContract("POST", UPGRADE, 409, { error: { code, message: "m" } });
  assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "m", details: { upgrade_id: UPG, state: "processing" } } });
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
  assert.deepEqual((await poll()).body, { upgrade: r.body, plan: "personal", limit: 10, subscription: null });
  assert.deepEqual(await me(), { slug: "acme", name: "Acme Corp", plan: "personal", monitors: { current: 0, limit: 10 }, role: "owner" });
});

test("a team that never started an upgrade polls as null with its plan and limit", async () => {
  assert.deepEqual((await poll()).body, { upgrade: null, plan: "personal", limit: 10, subscription: null });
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
  for (const body of [{}, { plan: "" }, { plan: "personal" }, { plan: "enterprise" }, { plan: "constructor" }, { plan: 1 }, { plan: "pro", extra: 1 }]) {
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
  // The session was created at 18:00; the fake subscription's period runs 30 days from then.
  assert.deepEqual(p.subscription, { plan: "pro", status: "active", current_period_end: "2027-01-06T18:00:00.000Z", cancels_at: null, renews: true });
  assert.deepEqual((await me()).monitors, { current: 0, limit: 100 });
  const again = await start();
  assert.equal(again.status, 409);
  assert.equal(again.body.error.code, "already_subscribed");
});

test("a cancellation in the portal shows as cancels_at and stops the renewal, and undoing it renews again", async () => {
  const sub = await pay((await start()).body.upgrade_id);
  const end = "2027-01-06T18:00:00.000Z";
  mock.stripe.cancelAtPeriodEnd(sub);
  await subscriptionEvent(sub);
  const p = (await poll()).body;
  assert.deepEqual([p.plan, p.subscription], ["pro", { plan: "pro", status: "active", current_period_end: end, cancels_at: end, renews: false }]);
  mock.stripe.cancelAtPeriodEnd(sub, false);
  await subscriptionEvent(sub);
  assert.deepEqual((await poll()).body.subscription, { plan: "pro", status: "active", current_period_end: end, cancels_at: null, renews: true });
  mock.stripe.setStatus(sub, "past_due");   // a failed payment: nothing is scheduled, and it does not count as renewing
  await subscriptionEvent(sub);
  const { cancels_at, renews } = (await poll()).body.subscription;
  assert.deepEqual([cancels_at, renews], [null, false]);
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
  assert.deepEqual([p.upgrade.state, p.plan], ["processing", "personal"]);
  mock.stripe.setStatus(sub, "incomplete_expired");
  await subscriptionEvent(sub);
  p = (await poll()).body;
  assert.deepEqual([p.upgrade.state, p.plan, p.limit], ["failed", "personal", 10]);
  assert.equal((await start()).status, 201);
});

test("a live subscription whose session is unpaid never takes ownership", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id, { paid: false });
  const p = (await poll()).body;
  assert.deepEqual([p.upgrade.state, p.plan], ["processing", "personal"]);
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
  assert.equal((await poll()).body.subscription.status, "past_due");   // the failed renewal shows
  assert.equal((await start()).body.error.code, "already_subscribed");
  mock.stripe.setStatus(sub, "canceled");
  await subscriptionEvent(sub, "customer.subscription.deleted");
  assert.deepEqual([(await me()).plan, (await me()).monitors.limit], ["personal", 10]);
  const ended = (await poll()).body;
  assert.equal(ended.upgrade.state, "complete");   // the attempt stays complete,
  // while the subscription shows it ended and the team's own plan is back to its base.
  assert.deepEqual([ended.plan, ended.subscription.plan, ended.subscription.status], ["personal", "pro", "canceled"]);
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
  // The subscription shown is the owner, never the duplicate.
  assert.equal(mock.state.teams.acme.billing!.owner_subscription_id, attempt(second.upgrade_id).subscription_id);
  assert.deepEqual((await poll()).body.subscription.status, "active");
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

test("an event without Dalmatian's metadata, for an unknown team or of an unhandled type is answered 200 and changes nothing", async () => {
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

test("the billing portal gives an owner a portal URL, and refuses a member, a team token and a non-member", async () => {
  await start();   // the first upgrade creates the team's Customer
  const r = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
  assert.equal(r.status, 200);
  assert.match(r.body.url, /^https:\/\/billing\.stripe\.com\/p\/session\//);
  const tok = (await call("POST", "/v1/teams/acme/tokens", "/v1/teams/{team}/tokens", { body: { name: "ci" } })).body;
  const refused = await call("POST", "/v1/teams/acme/billing-portal", PORTAL, { token: tok.token });
  assert.equal(refused.status, 422);
  assert.equal(refused.body.error.code, "validation_failed");
  assert.equal((await call("POST", "/v1/teams/globex/billing-portal", PORTAL)).status, 404);
  assert.equal((await call("POST", "/v1/teams/acme/billing-portal", PORTAL, { token: null })).status, 401);
  // A member who is not an owner may start an upgrade but not open the portal.
  const inv = (await call("POST", "/v1/teams/acme/invites", "/v1/teams/{team}/invites", { body: {} })).body;
  await call("POST", "/v1/invites/accept", "/v1/invites/accept", { body: { code: inv.code }, token: "new-token" });
  const member = await call("POST", "/v1/teams/acme/billing-portal", PORTAL, { token: "new-token" });
  assert.equal(member.status, 403);
  assert.equal(member.body.error.code, "forbidden");
  assert.equal((await poll("new-token")).status, 200);
});

// --- Regressions ------------------------------------------------

/** Signs and delivers an event in-process, for a webhook that lands inside a route call. */
function deliverNow(type: string, object: object): number {
  const raw = JSON.stringify({ id: "evt_now", type, data: { object } });
  return mock.stripeWebhook(raw, signStripe(mock.webhookSecret, raw, Math.floor(now / 1000)));
}

test("a stale reservation recovered as paid answers already_subscribed and creates no second session", async () => {
  const up = (await start()).body;
  await pay(up.upgrade_id, { webhook: false });
  Object.assign(attempt(up.upgrade_id), { state: "reserving", reserved_at: now });
  now += 61_000;
  const r = await start();
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "already_subscribed");
  assert.equal(mock.stripe.sessions.size, 1);
  assert.equal(mock.state.teams.acme.billing!.current_attempt_id, up.upgrade_id);
});

test("a takeover expires a superseded reservation's session even when its id was never stored", async () => {
  const first = (await start()).body;
  attempt(first.upgrade_id).state = "expired";   // replaced, but its session is still open in Stripe
  const second = (await start()).body;
  // The second request created its session but died before storing it: the row is reserving with no session id.
  Object.assign(attempt(second.upgrade_id), { state: "reserving", session_id: null, url: null, expires_at: null });
  await pay(first.upgrade_id);
  assert.equal((await me()).plan, "pro");
  assert.equal(sessionOf(second.upgrade_id).status, "expired");
  assert.equal(attempt(second.upgrade_id).state, "expired");
  assert.deepEqual(mock.state.teams.acme.billing!.pending_actions, []);
});

test("a takeover cancels an old owner recorded unpaid, even if Stripe now reports it active", async () => {
  const first = (await start()).body;
  const old = await pay(first.upgrade_id);
  mock.stripe.setStatus(old, "unpaid");
  await subscriptionEvent(old);   // committed: the owner is unpaid, the team back at its base
  assert.equal((await me()).plan, "personal");
  const second = (await start()).body;
  mock.stripe.setStatus(old, "active");   // revived in Stripe, its event not yet delivered
  await pay(second.upgrade_id);
  assert.equal(mock.state.teams.acme.billing!.owner_subscription_id, mock.stripe.sessions.get(sessionOf(second.upgrade_id).id)!.subscription);
  assert.equal(mock.stripe.subscriptions.get(old)!.status, "canceled");
});

test("a former owner whose takeover cancellation is still pending never takes ownership back", async () => {
  const first = (await start()).body;
  const old = await pay(first.upgrade_id);
  mock.stripe.setStatus(old, "unpaid");
  await subscriptionEvent(old);
  const second = (await start()).body;
  (mock.stripe as any).refuseCancel?.add(old);   // optional, so the test runs (and fails) on a mock without it
  const sub2 = await pay(second.upgrade_id);
  assert.deepEqual(mock.state.teams.acme.billing!.pending_actions, [{ kind: "cancel_subscription", subscription_id: old }]);
  mock.stripe.setStatus(sub2, "canceled");
  await subscriptionEvent(sub2, "customer.subscription.deleted");
  mock.stripe.setStatus(old, "active");
  await subscriptionEvent(old);
  assert.equal(mock.state.teams.acme.billing!.owner_subscription_id, sub2);
  assert.equal((await me()).plan, "personal");
});

test("a recorded duplicate never takes ownership, even after the owner it duplicated ends", async () => {
  const first = (await start()).body;
  attempt(first.upgrade_id).state = "expired";
  const second = (await start()).body;
  const owner = await pay(second.upgrade_id);
  attempt(first.upgrade_id).state = "pending";
  mock.state.teams.acme.billing!.current_attempt_id = second.upgrade_id;
  const sessionId = sessionOf(first.upgrade_id).id;
  const dup = mock.stripe.complete(sessionId);
  await deliver("checkout.session.completed", { id: sessionId, subscription: dup, metadata: sessionOf(first.upgrade_id).metadata });
  assert.equal(attempt(first.upgrade_id).state, "duplicate");
  // Its cancellation is not confirmed: Stripe refuses it and still reports the duplicate live.
  (mock.stripe as any).refuseCancel?.add(dup);
  mock.stripe.setStatus(dup, "active");
  mock.stripe.setStatus(owner, "canceled");
  await subscriptionEvent(owner, "customer.subscription.deleted");
  await subscriptionEvent(dup);
  assert.equal(mock.state.teams.acme.billing!.owner_subscription_id, owner);
  assert.equal((await me()).plan, "personal");
  assert.equal(mock.stripe.subscriptions.get(dup)!.status, "active");
});

test("only the subscribed event types are dispatched; invoice.created grants nothing", async () => {
  const up = (await start()).body;
  const s = sessionOf(up.upgrade_id);
  const sub = await pay(up.upgrade_id, { webhook: false });
  for (const type of ["invoice.created", "invoice.finalized", "invoice.upcoming", "checkout.session.updated", "customer.subscription.trial_will_end", "customer.updated"]) {
    assert.equal((await deliver(type, { id: s.id, subscription: sub, metadata: s.metadata })).status, 200, type);
    assert.equal((await me()).plan, "personal", type);
  }
  assert.equal(attempt(up.upgrade_id).state, "pending");
  await deliver("invoice.paid", { id: "in_1", subscription: sub });
  assert.equal((await me()).plan, "pro");
});

test("a pending attempt is not expired or replaced without Stripe's word on its session", async () => {
  const up = (await start()).body;
  mock.stripe.sessions.delete(sessionOf(up.upgrade_id).id);
  attempt(up.upgrade_id).session_id = null;
  now += 56 * 60_000;
  const r = await start();
  assert.equal(r.status, 409);
  assert.equal(r.body.error.code, "upgrade_in_progress");
  assert.equal(attempt(up.upgrade_id).state, "pending");
});

test("recovery only finds a session of the team's Customer created since the reservation", async () => {
  const up = (await start()).body;
  const s = sessionOf(up.upgrade_id);
  Object.assign(attempt(up.upgrade_id), { state: "reserving", session_id: null, url: null, expires_at: null, reserved_at: now });
  s.customer = "cus_someone_else";
  now += 61_000;
  assert.equal((await poll()).body.upgrade.state, "abandoned");
  const again = (await start()).body;
  Object.assign(attempt(again.upgrade_id), { state: "reserving", session_id: null, url: null, expires_at: null, reserved_at: now });
  sessionOf(again.upgrade_id).created = now - 61_000;   // older than the reservation window
  now += 61_000;
  assert.equal((await poll()).body.upgrade.state, "abandoned");
});

test("the signature binds the raw bytes on the wire, not a re-encoding of them", async () => {
  const up = (await start()).body;
  const s = sessionOf(up.upgrade_id);
  const t = Math.floor(now / 1000);
  // Insignificant JSON whitespace, signed independently of signStripe.
  const spaced = `{\n  "id" : "evt_ws",\n  "type" : "checkout.session.expired",\n  "data" : { "object" : { "id" : "${s.id}", "metadata" : { "team" : "acme", "attempt_id" : "${up.upgrade_id}" } } }\n}\n`;
  const hmac = (body: Buffer) => createHmac("sha256", mock.webhookSecret).update(Buffer.concat([Buffer.from(`${t}.`), body])).digest("hex");
  assert.equal((await deliver("", {}, { raw: Buffer.from(spaced), sig: `t=${t},v1=${hmac(Buffer.from(spaced))}` })).status, 200);
  assert.equal(attempt(up.upgrade_id).state, "expired");
  // A byte that is not valid UTF-8: decoding before the HMAC would change it.
  const bytes = Buffer.concat([Buffer.from('{"id":"evt_b","type":"charge.succeeded","data":{"object":{"note":"'), Buffer.from([0xff]), Buffer.from('"}}}')]);
  assert.equal((await deliver("", {}, { raw: bytes, sig: `t=${t},v1=${hmac(bytes)}` })).status, 200);
});

test("the billing portal refuses a team with no Customer yet, without creating billing state", async () => {
  const r = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
  assert.equal(r.status, 422);
  assert.equal(r.body.error.code, "validation_failed");
  assert.equal(mock.state.teams.acme.billing, undefined);
});

test("the base plan is recorded at takeover, from the team's plan at that moment", async () => {
  const up = (await start()).body;
  mock.state.teams.acme.plan = "personal";   // ops changed the plan after the attempt started
  mock.state.teams.acme.limit = 10;
  const sub = await pay(up.upgrade_id);
  mock.stripe.setStatus(sub, "canceled");
  await subscriptionEvent(sub, "customer.subscription.deleted");
  assert.deepEqual([(await me()).plan, (await me()).monitors.limit], ["personal", 10]);
});

test("every failed create leaves the attempt reserving and answers 503; a retry is told to wait 2 seconds", async () => {
  mock.stripe.createFailures = ["fail", "fail", "fail"];
  const r = await start();
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "internal");
  const [a] = Object.values(mock.state.teams.acme.billing!.attempts);
  assert.equal(a.state, "reserving");
  assert.equal(mock.stripe.sessions.size, 0);
  const retry = await start();
  assert.equal(retry.status, 409);
  assert.equal(retry.headers.get("retry-after"), "2");
  assert.deepEqual(retry.body.error.details, { upgrade_id: a.id, state: "reserving" });
  now += 61_000;
  assert.equal((await poll()).body.upgrade.state, "abandoned");
});

test("a lost create response is retried with the same request and returns the one session it created", async () => {
  mock.stripe.createFailures = ["lost"];
  const r = await start();
  assert.equal(r.status, 201);
  assert.equal(mock.stripe.sessions.size, 1);
  assert.equal(r.body.url, `https://checkout.stripe.com/c/pay/${[...mock.stripe.sessions.keys()][0]}`);
});

test("a webhook that moves the attempt before the route stores its response wins, with null link fields", async () => {
  mock.stripe.onCreate = (s) => {
    mock.stripe.onCreate = null;
    const sub = mock.stripe.complete(s.id);
    assert.equal(deliverNow("checkout.session.completed", { id: s.id, subscription: sub, metadata: s.metadata }), 200);
  };
  const r = await start();
  assert.equal(r.status, 201);
  assert.deepEqual([r.body.state, r.body.url, r.body.expires_at], ["complete", null, null]);
  assert.equal((await me()).plan, "pro");
});

test("the contract requires a pending attempt's link and expiry, and a well-formed expiry", () => {
  const upgrade = { upgrade_id: UPG, plan: "pro", url: "https://checkout.stripe.com/c/pay/cs_1", expires_at: "2026-12-07T19:00:00Z", state: "pending" };
  assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, expires_at: "2026-12-07T19:00:00.000Z" });
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, url: null }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, expires_at: null }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, expires_at: "tomorrow" }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, upgrade_id: "upg_1" }));
  assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, state: "processing", url: null, expires_at: null });
});

test("the contract's upgrade 409 names an attempt fully or not at all, and admits only the two upgrade codes", () => {
  assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "contention" } });
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "m", details: { upgrade_id: UPG } } }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 409, { error: { code: "upgrade_in_progress", message: "m", details: { state: "reserving" } } }));
  assert.throws(() => assertMatchesContract("POST", UPGRADE, 409, { error: { code: "quota_exceeded", message: "m" } }));
});

test("the contract rejects a malformed checkout URL or an impossible expiry, and accepts real ones", () => {
  const upgrade = { upgrade_id: UPG, plan: "pro", url: "https://checkout.stripe.com/c/pay/cs_test_a1#fid=abc", expires_at: "2026-12-07T19:00:00Z", state: "pending" };
  assertMatchesContract("POST", UPGRADE, 201, upgrade);
  for (const expires_at of ["2026-12-07T19:00:00.000Z", "2026-01-31T23:59:59Z", "2026-04-30T00:00:00Z", "2028-02-29T12:00:00Z"]) {
    assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, expires_at });
  }
  for (const url of ["x", "", "checkout.stripe.com/c/pay/cs_1", "http://checkout.stripe.com/c/pay/cs_1", "https://", "https://localhost/x", "https://checkout.stripe.com/c/pay/cs 1", "javascript:alert(1)"]) {
    assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, url }), url);
  }
  for (const expires_at of ["2026-99-99T99:99:99Z", "2026-13-01T00:00:00Z", "2026-00-10T00:00:00Z", "2026-04-31T00:00:00Z",
    "2026-02-30T00:00:00Z", "2026-12-07T24:00:00Z", "2026-12-07T19:60:00Z", "2026-12-07T19:00:60Z", "2026-12-07T19:00:00+01:00", "2026-12-07"]) {
    assert.throws(() => assertMatchesContract("POST", UPGRADE, 201, { ...upgrade, expires_at }), expires_at);
  }
  // The same rules apply when the attempt is past pending and the fields are set.
  assert.throws(() => assertMatchesContract("GET", UPGRADE, 200, { upgrade: { ...upgrade, state: "complete", url: "x" }, plan: "pro", limit: 100, subscription: null }));
});

// --- Billing off: the API with no Stripe configuration -----------------

test("with billing off, starting an upgrade is a 503 that stores nothing, after the body is validated", async () => {
  mock.setBilling(false);
  assert.equal((await start({ plan: "gold" })).status, 422);
  const r = await start();
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { error: { code: "internal", message: "billing is not configured on this deployment" } });
  assert.equal(mock.state.teams.acme.billing, undefined);
  assert.equal(mock.stripe.sessions.size, 0);
  assert.deepEqual((await poll()).body, { upgrade: null, plan: "personal", limit: 10, subscription: null });
  // No Customer exists, so the portal has nothing to manage.
  const portal = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
  assert.equal(portal.status, 422);
  assert.equal(portal.body.error.code, "validation_failed");
});

test("with billing turned off after an upgrade began, a link past its expiry is reported as stored, never expired", async () => {
  const first = (await start()).body;
  mock.setBilling(false);
  now += 61 * 60_000;
  assert.equal((await poll()).body.upgrade.state, "pending");
  // Through the contract helper: the 500 is documented, and its whole body is the API's unhandled-error answer.
  const portal = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
  assert.deepEqual({ status: portal.status, body: portal.body }, { status: 500, body: { error: { code: "internal", message: "internal error" } } });
  mock.setBilling(true);
  mock.stripe.expire(sessionOf(first.upgrade_id).id);
  assert.equal((await poll()).body.upgrade.state, "expired");
});

test("the contract documents the billing-off 503 and the portal's 500 with their exact bodies", () => {
  assertMatchesContract("POST", UPGRADE, 503, { error: { code: "internal", message: "billing is not configured on this deployment" } });
  assertMatchesContract("POST", PORTAL, 500, { error: { code: "internal", message: "internal error" } });
  assert.throws(() => assertMatchesContract("POST", PORTAL, 500, { url: "https://billing.stripe.com/p/session/x" }));
});

test("the portal opens only under exactly one marked configuration; otherwise 500 and no session", async () => {
  await start();
  for (const n of [0, 2]) {
    mock.stripe.portalConfigurations = n;
    const r = await call("POST", "/v1/teams/acme/billing-portal", PORTAL);
    assert.deepEqual({ status: r.status, body: r.body }, { status: 500, body: { error: { code: "internal", message: "internal error" } } }, `${n} configurations`);
  }
  mock.stripe.portalConfigurations = 1;
  assert.equal((await call("POST", "/v1/teams/acme/billing-portal", PORTAL)).status, 200);
});

test("already_subscribed carries the API's message", async () => {
  const first = (await start()).body;
  await pay(first.upgrade_id);
  const r = await start();
  assert.equal(r.status, 409);
  assert.equal(r.body.error.message, "the team already has a live subscription; change or cancel it through POST /billing-portal");
});

test("the POST /upgrade 503 description claims no more than the API knows", () => {
  const doc = readFileSync(new URL("../../api/openapi.yaml", import.meta.url), "utf8");
  const start = doc.indexOf("/v1/teams/{team}/upgrade:");
  const d = doc.slice(doc.indexOf('"503":', start), doc.indexOf("    get:", start)).replace(/\s+/g, " ");

  assert.doesNotMatch(d, /no attempt or Customer exists afterwards/);
  assert.doesNotMatch(d, /Otherwise every attempt to create the Checkout Session failed/);
  assert.match(d, /records that already exist are left unchanged/);
  assert.match(d, /a new attempt may or may not have been reserved/);
});
