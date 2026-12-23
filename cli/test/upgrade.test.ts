import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { stringify } from "yaml";
import { EXIT } from "../src/errors.js";
import { WAIT_MS } from "../src/commands/upgrade.js";
import { signStripe } from "../../mock/billing.js";
import { setup, signIn, write, loginViaDeviceFlow, FILE, type Ctx } from "./helpers.js";

let ctx: Ctx;
let realFetch: typeof fetch;
beforeEach(async () => { ctx = await setup(); signIn(ctx); realFetch = globalThis.fetch; });
afterEach(async () => { globalThis.fetch = realFetch; await ctx.close(); });

const billingOf = (team = "acme") => ctx.mock.state.teams[team].billing!;
const sessionOf = (upgradeId: string) => [...ctx.mock.stripe.sessions.values()].find((s) => s.metadata.attempt_id === upgradeId)!;
const currentId = (team = "acme") => billingOf(team).current_attempt_id!;
const current = (team = "acme") => billingOf(team).attempts[currentId(team)];

/** Stripe sends an event to the mock's webhook, signed as Stripe signs it. */
function deliver(type: string, object: object): void {
  const raw = JSON.stringify({ id: "evt_" + Math.random().toString(16).slice(2), type, data: { object } });
  assert.equal(ctx.mock.stripeWebhook(raw, signStripe(ctx.mock.webhookSecret, raw)), 200);
}
/** The person pays the team's current link; Stripe then sends checkout.session.completed. */
function pay(o: { status?: string } = {}, team = "acme"): void {
  const s = sessionOf(currentId(team));
  const sub = ctx.mock.stripe.complete(s.id, o);
  deliver("checkout.session.completed", { id: s.id, subscription: sub, metadata: s.metadata });
}
/** Runs `step` at the first sleep the CLI makes, as a person acting while the CLI polls. */
function onFirstSleep(step: () => void): void {
  let done = false;
  const sleep = ctx.io.sleep;
  ctx.io.sleep = async (ms) => { await sleep(ms); if (!done) { done = true; step(); } };
}
/**
 * Puts `handler` in front of the mock for requests to the upgrade route: it returns a Response to answer in the
 * mock's place, throws to fail the request as the network would, or returns undefined to pass it through.
 */
function intercept(handler: (method: string, n: number) => Response | undefined): { gets: () => number } {
  let gets = 0;
  globalThis.fetch = async (input, init) => {
    const method = init?.method ?? "GET";
    if (!/\/upgrade$/.test(String(input))) return realFetch(input, init);
    if (method === "GET") gets++;
    return handler(method, gets) ?? realFetch(input, init);
  };
  return { gets: () => gets };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

test("upgrade --start prints the Checkout link for the named team and returns without polling", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start"), 0, ctx.err());
  const lines = ctx.out().split("\n");
  assert.equal(lines[0], "Open this link on any device to approve the upgrade of team acme to pro:");
  assert.match(lines[1], /^ {2}https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
  assert.equal(lines[2], "Payment is handled by Stripe. Dalmatian and this agent never see your card.");
  assert.match(lines[3], /^The link expires at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\.$/);
  assert.equal(lines[4], "To follow the payment, run: dalmatian upgrade status --wait");
  assert.deepEqual(ctx.sleeps, []);
});

test("upgrade --start --json prints the team and the attempt; asking again returns the same link", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), 0, ctx.err());
  const first = JSON.parse(ctx.out());
  assert.equal(first.team, "acme");
  assert.equal(first.state, "pending");
  assert.equal(first.plan, "pro");
  assert.equal(first.link_expired, false);
  assert.match(first.url, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal(await ctx.dalmatian("upgrade", "--start", "--plan", "pro", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), first);
});

test("upgrade prints the link, follows the attempt every 5 seconds and reports the new plan once paid", async () => {
  onFirstSleep(() => pay());
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link on any device/);
  assert.match(ctx.out(), /\nteam acme: plan pro, 100 monitors\nsubscription: pro, active; .+\nupgraded: the team is on plan pro with 100 monitors\n/);
  assert.match(ctx.out(), /\nprice: 99\.00 USD per month, renews automatically until canceled; next renewal \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\n/);
  assert.match(ctx.out(), /\nto cancel: a team owner runs dalmatian billing; canceling stops it at the end of the paid period\n$/);
  assert.match(ctx.err(), /waiting for the upgrade \(pending\)/);
  assert.deepEqual(ctx.sleeps, [5000]);
  assert.equal(await ctx.dalmatian("whoami"), 0);
  assert.match(ctx.out(), /acme {2}pro {2}0 of 100 monitors/);
});

test("upgrade --json prints the attempt, then the final status, one JSON line each", async () => {
  onFirstSleep(() => pay());
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--json"), 0, ctx.err());
  const [attempt, final] = ctx.out().trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(attempt.state, "pending");
  const { team, link_expired, ...upgrade } = attempt;
  assert.deepEqual(final, { team, upgrade: { ...upgrade, state: "complete" }, plan: "pro", limit: 100, timed_out: false,
    subscription: { plan: "pro", status: "active", current_period_end: final.subscription.current_period_end, cancels_at: null, renews: true },
    price: { amount: 9900, currency: "usd", interval: "month", interval_count: 1 } });
  assert.match(final.subscription.current_period_end, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(ctx.err(), "");
});

test("upgrade status reports the team, its plan and that no upgrade was started", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.equal(ctx.out(), "team acme: plan personal, 10 monitors\nno upgrade has been started; to see the plans, run: dalmatian plans; to start one, run: dalmatian upgrade --plan <plan>\n");
  assert.equal(await ctx.dalmatian("upgrade", "status", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { team: "acme", upgrade: null, plan: "personal", limit: 10, subscription: null });
});

// --- A wall-clock deadline, and transient failures retried -------------------------

test("upgrade status --wait stops after 15 minutes of wall-clock time, polling every 5 seconds", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), 0, ctx.err());
  assert.ok(ctx.sleeps.every((ms) => ms === 5000));
  assert.equal(ctx.clock.ms, WAIT_MS);
  assert.match(ctx.out(), /waiting for payment of the upgrade to pro; the link expires at .+ UTC:\n {2}https:\/\/checkout\.stripe\.com\/.+\nthen run: dalmatian upgrade status --wait\nstill pending after 15 minutes\n$/);
});

test("slow status reads count against the 15 minutes instead of extending them", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  const seen = intercept((method) => { if (method === "GET") ctx.clock.ms += 10_000; return undefined; });   // each read takes 10 s
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait", "--json"), 0, ctx.err());
  assert.ok(ctx.clock.ms <= WAIT_MS + 10_000, `waited ${ctx.clock.ms / 1000} s`);
  assert.equal(seen.gets(), 60);   // 15 s per round: one 10 s read and a 5 s pause
  assert.equal(JSON.parse(ctx.out()).upgrade.state, "pending");
});

test("a status read that fails with a 5xx is tried again on the polling cadence, and the wait goes on", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  intercept((method, n) => method === "GET" && n === 1 ? json(503, { error: { code: "internal", message: "busy" } }) : undefined);
  onFirstSleep(() => pay());
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), 0, ctx.err());
  assert.match(ctx.err(), /could not read the upgrade status \(busy\); trying again/);
  assert.deepEqual(ctx.sleeps, [5000]);
  assert.match(ctx.out(), /upgraded: the team is on plan pro with 100 monitors\nprice: .+\nto cancel: .+\n$/);
});

test("status reads that keep failing after a successful read end the wait at the deadline, exit 0, with the state last read", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  intercept((method, n) => method === "GET" && n > 1 ? json(500, { error: { code: "internal", message: "internal error" } }) : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), 0, ctx.err());
  assert.equal(ctx.clock.ms, WAIT_MS);
  assert.match(ctx.out(), /^team acme: plan personal, 10 monitors\nwaiting for payment of the upgrade to pro/);
  assert.match(ctx.out(), /\nstill pending after 15 minutes; the last status reads failed \(internal error\), so this is the state last read; the upgrade may still finish\n$/);
  intercept((method, n) => method === "GET" && n > 1 ? json(500, { error: { code: "internal", message: "internal error" } }) : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.equal(r.upgrade.state, "pending");
  assert.equal(r.timed_out, true);
  assert.equal(r.read_error, "internal error");
});

test("status --wait exits non-zero only when no status read succeeded before the deadline", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  intercept((method) => method === "GET" ? json(500, { error: { code: "internal", message: "internal error" } }) : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), EXIT.internal);
  assert.equal(ctx.clock.ms, WAIT_MS);
  assert.match(ctx.err(), /could not read the upgrade status before the 15 minutes ran out \(internal error\); the upgrade may still finish; run: dalmatian upgrade status --wait\n$/);
});

for (const state of ["complete", "failed", "expired", "abandoned", "duplicate"] as const)
  test(`upgrade status --wait returns at once, exit 0, when the upgrade is ${state}`, async () => {
    await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
    current().state = state;
    assert.equal(await ctx.dalmatian("upgrade", "status", "--wait", "--json"), 0, ctx.err());
    assert.equal(JSON.parse(ctx.out()).upgrade.state, state);
    assert.deepEqual(ctx.sleeps, []);
  });

test("an expired link says nothing was charged and how to get a new one", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  const s = ctx.mock.stripe.expire(sessionOf(currentId()).id);
  deliver("checkout.session.expired", { id: s.id, metadata: s.metadata });
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0);
  assert.equal(ctx.out(), "team acme: plan personal, 10 monitors\nthe checkout link for pro expired before it was paid, so nothing was charged; "
    + "for a new link, run: dalmatian upgrade --plan pro\n");
});

// --- Payment is not assumed, and an unanswered request is not reported as refused ----------------------

test("a processing upgrade is not called paid, and a subscription that ends before it is active reports failed", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay({ status: "incomplete" });
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0);
  assert.match(ctx.out(), /the upgrade to pro is processing: Stripe has not yet confirmed it; run: dalmatian upgrade status --wait/);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro"), EXIT.upgrade_in_progress);
  assert.equal(ctx.err(), "error[upgrade_in_progress]: an upgrade for this team is already processing; run: dalmatian upgrade status --wait\n");
  assert.doesNotMatch(ctx.err(), /paid/);
  const sub = [...ctx.mock.stripe.subscriptions.keys()][0];
  ctx.mock.stripe.setStatus(sub, "incomplete_expired");
  deliver("customer.subscription.updated", { id: sub, metadata: { team: "acme" } });
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0);
  assert.match(ctx.out(), /^team acme: plan personal, 10 monitors\nthe upgrade to pro failed: .+ the plan did not change; to try again, run: dalmatian upgrade --plan pro\n$/);
});

test("a pending attempt the API could not replace is not called paid", async () => {
  intercept((method) => method === "POST"
    ? json(409, { error: { code: "upgrade_in_progress", message: "m", details: { upgrade_id: "upg_0123456789abcdef", state: "pending" } } })
    : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro"), EXIT.upgrade_in_progress);
  assert.equal(ctx.err(), "error[upgrade_in_progress]: an upgrade for this team is already pending; run: dalmatian upgrade status --wait\n");
});

test("an upgrade request that times out does not claim nothing was charged; it says to check the status", async () => {
  intercept((method) => { if (method === "POST") throw Object.assign(new Error("timed out"), { name: "TimeoutError" }); return undefined; });
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), EXIT.unavailable);
  const e = JSON.parse(ctx.out()).error;
  assert.equal(e.details.reason, "outcome_unknown");
  assert.equal(e.message, "the upgrade request did not complete (cannot reach the API: request timed out), so whether an upgrade "
    + "started is not known; check with: dalmatian upgrade status before trying again");
  assert.doesNotMatch(e.message, /nothing was charged|plan is unchanged/);
});

test("a 503 from Stripe leaves the outcome unknown; an upgrade still reserving is asked for again after 2 seconds", async () => {
  ctx.mock.stripe.createFailures.push("fail", "fail", "fail");
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start"), EXIT.unavailable);
  assert.match(ctx.err(), /^error\[unavailable\]: the upgrade request did not complete \(could not create the Checkout Session; try again shortly\), so whether an upgrade started is not known; check with: dalmatian upgrade status before trying again\n$/);
  // The attempt is still reserving: the CLI waits and asks again; here the reservation goes stale and is recovered.
  const stale = currentId();
  onFirstSleep(() => { billingOf().attempts[stale].reserved_at -= 61_000; });
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), 0, ctx.err());
  assert.deepEqual(ctx.sleeps, [2000]);
  assert.equal(JSON.parse(ctx.out()).state, "pending");
  assert.equal(billingOf().attempts[stale].state, "abandoned");
});

test("an upgrade that stays reserving is asked for three more times, then reported", async () => {
  ctx.mock.stripe.createFailures.push("fail", "fail", "fail");
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start"), EXIT.upgrade_in_progress);
  assert.deepEqual(ctx.sleeps, [2000, 2000, 2000]);
  assert.match(ctx.err(), /an upgrade for this team is already reserving; run: dalmatian upgrade status --wait/);
});

test("with billing off, upgrade says so and that no upgrade was started; status and billing still answer", async () => {
  ctx.mock.setBilling(false);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro"), EXIT.unavailable);
  assert.equal(ctx.err(), "error[unavailable]: upgrades are not available on this deployment (billing is not configured on this "
    + "deployment); no upgrade was started and the plan is unchanged\n");
  assert.deepEqual(ctx.sleeps, []);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), EXIT.unavailable);
  assert.deepEqual(JSON.parse(ctx.out()).error.details, { reason: "billing_disabled" });
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.match(ctx.out(), /^team acme: plan personal, 10 monitors\nno upgrade has been started/);
  assert.equal(await ctx.dalmatian("billing"), EXIT.validation_failed);
  assert.match(ctx.err(), /no billing account yet; start an upgrade first/);
});

// --- A pending link past its deadline is never offered ------------------------------------------------

test("a pending link past its expiry is not shown: Stripe has not confirmed whether it was paid", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json");
  const url = JSON.parse(ctx.out()).url;
  // With billing off the API cannot ask Stripe, so it reports the stored attempt: pending, past its deadline.
  ctx.mock.setBilling(false);
  current().expires_at = new Date(Date.now() - 60_000).toISOString();
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.match(ctx.out(), /^team acme: plan personal, 10 monitors\nthe checkout link for pro passed its expiry at .+ UTC and Stripe has not yet confirmed whether it was paid; do not use the link or start another upgrade; later, run: dalmatian upgrade status --wait\n$/);
  assert.ok(!ctx.out().includes(url));
  assert.equal(await ctx.dalmatian("upgrade", "status", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).upgrade.link_expired, true);
});

// --- The Billing Portal cancels, updates the card and shows invoices; it does not change plans ---------

test("a team that is already subscribed is pointed at dalmatian billing, without promising a plan change", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro"), EXIT.already_subscribed);
  assert.equal(ctx.err(), "error[already_subscribed]: the team already has a paid subscription; to cancel it, update the card or "
    + "see invoices, run: dalmatian billing; changing plans is not offered yet\n");
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--json"), EXIT.already_subscribed);
  assert.equal(JSON.parse(ctx.out()).error.code, "already_subscribed");
});

test("billing prints the portal link for a person, and is refused for a team token", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  assert.equal(await ctx.dalmatian("billing"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link to manage team acme's subscription: cancel it, update the card or see invoices\.\n {2}https:\/\/billing\.stripe\.com\/p\/session\/\S+\n/);
  assert.doesNotMatch(ctx.out(), /plan/);
  await ctx.dalmatian("token", "issue", "ci");
  ctx.io.env.DALMATIAN_TOKEN = ctx.out().trim();
  assert.equal(await ctx.dalmatian("billing", "--team", "acme"), EXIT.validation_failed);
  assert.match(ctx.err(), /team tokens cannot open the billing portal/);
  // A stored login does not take effect while DALMATIAN_TOKEN is set, so the next step says where to run it.
  assert.match(ctx.err(), /DALMATIAN_TOKEN is set, and the CLI uses it even after dalmatian login: a team owner runs dalmatian billing in a shell where DALMATIAN_TOKEN is not set/);
  // A team token may still start and follow an upgrade: only a person on Stripe's page can pay.
  assert.equal(await ctx.dalmatian("upgrade", "status", "--team", "acme"), 0, ctx.err());
});

test("billing with no marked portal configuration is the API's 500, reported as internal", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  ctx.mock.stripe.portalConfigurations = 0;
  assert.equal(await ctx.dalmatian("billing", "--json"), EXIT.internal);
  const err = JSON.parse(ctx.out()).error;
  assert.equal(err.code, "internal");
  // The same 500 covers a missing portal configuration and a failed Stripe call, so neither is claimed alone.
  assert.equal(err.message, "the billing portal could not be opened (internal error): the deployment's portal may not be set up, "
    + "or a call to Stripe failed; no change was made; try again later, and if it keeps failing, report it with dalmatian feedback");
});

// --- The team target is kept ---------------------------------------------------------------------------

test("--file selects its own team over dalmatian.yaml for upgrade, status and billing, and every hint keeps it", async () => {
  ctx.mock.state.teams.globex.members.push("dev@example.com");
  write(ctx, FILE(0));                                                                   // dalmatian.yaml: team acme
  write(ctx, stringify({ team: "globex", revision: 0, monitors: [] }), "private.yaml");   // the caller's private file
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--file", "private.yaml"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link on any device to approve the upgrade of team globex to pro:\n/);
  assert.match(ctx.out(), /\nTo follow the payment, run: dalmatian upgrade status --file private\.yaml --wait\n$/);
  assert.equal(ctx.mock.state.teams.acme.billing, undefined, "nothing was started for the team in dalmatian.yaml");
  assert.ok(ctx.mock.state.teams.globex.billing);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--file", "private.yaml"), 0, ctx.err());
  assert.match(ctx.out(), /^team globex: plan enterprise, unlimited monitors\nwaiting for payment/);
  assert.equal(await ctx.dalmatian("billing", "--file", "private.yaml"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link to manage team globex's subscription/);
  pay({}, "globex");
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--file", "private.yaml"), EXIT.already_subscribed);
  assert.match(ctx.err(), /run: dalmatian billing --file private\.yaml; /);
});

test("the next command names the team when --team chose it", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--team", "acme"), 0, ctx.err());
  assert.match(ctx.out(), /\nTo follow the payment, run: dalmatian upgrade status --team acme --wait\n$/);
  pay();
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--team", "acme"), EXIT.already_subscribed);
  assert.match(ctx.err(), /run: dalmatian billing --team acme; /);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--team", "acme"), 0);
  assert.match(ctx.out(), /^team acme: plan pro, 100 monitors\nsubscription: pro, active; renews on .+ UTC at 99\.00 USD\/month; to cancel, update the card or see invoices, a team owner runs: dalmatian billing --team acme\nupgraded: the team is on plan pro with 100 monitors\nprice: .+\nto cancel: a team owner runs dalmatian billing --team acme; canceling stops it at the end of the paid period\n$/);
});

// --- The subscription's billing state, and the portal named where an agent reads the status -------

/** The team's subscription in Stripe changes, and Stripe tells the webhook. */
function subscriptionBecomes(status: string, team = "acme"): void {
  const sub = billingOf(team).owner_subscription_id!;
  ctx.mock.stripe.setStatus(sub, status);
  deliver("customer.subscription.updated", { id: sub, metadata: { team } });
}

// --- Renews or cancels, as the API states it ------------------------------------------------------------------------

/** GET /upgrade as an older API answers it: the subscription without `cancels_at` and `renews`. */
function withoutRenewal(): void {
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const r = await realFetch(input, init);
    if (!/\/upgrade$/.test(String(input)) || (init?.method ?? "GET") !== "GET" || r.status !== 200) return r;
    const { subscription, ...body } = await r.json() as { subscription: Record<string, unknown> };
    const { cancels_at: _cancelsAt, renews: _renews, ...older } = subscription;
    return json(200, { ...body, subscription: older });
  }) as typeof fetch;
}
/** A team owner cancels in the billing portal, or undoes it, and Stripe tells the webhook. */
function cancelInPortal(cancel = true, team = "acme"): void {
  const sub = billingOf(team).owner_subscription_id!;
  ctx.mock.stripe.cancelAtPeriodEnd(sub, cancel);
  deliver("customer.subscription.updated", { id: sub, metadata: { team } });
}
const periodEnd = () => new Date(billingOf().current_period_end!).toISOString();
const minute = (iso: string) => iso.slice(0, 16).replace("T", " ");

test("renews absent: an older API's status gives the period end and the price, and says nothing about renewal", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  withoutRenewal();
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.equal(ctx.out(), "team acme: plan pro, 100 monitors\n"
    + `subscription: pro, active; the current period ends at ${minute(periodEnd())} UTC; to cancel, update the card or see invoices, a team owner runs: dalmatian billing\n`
    + "upgraded: the team is on plan pro with 100 monitors\n"
    + "price: 99.00 USD per month\n"
    + "to cancel: a team owner runs dalmatian billing; canceling stops it at the end of the paid period\n");
  assert.doesNotMatch(ctx.out(), /renew/);
});

test("renews true: status says when it renews and at what price; the completed upgrade adds price, renewal and how to cancel", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  assert.equal(await ctx.dalmatian("billing", "status"), 0, ctx.err());
  const at = minute(periodEnd());
  const renewing = "team acme: plan pro, 100 monitors\n"
    + `subscription: pro, active; renews on ${at} UTC at 99.00 USD/month; to cancel, update the card or see invoices, a team owner runs: dalmatian billing\n`
    + "upgraded: the team is on plan pro with 100 monitors\n"
    + `price: 99.00 USD per month, renews automatically until canceled; next renewal ${at} UTC\n`
    + "to cancel: a team owner runs dalmatian billing; canceling stops it at the end of the paid period\n";
  assert.equal(ctx.out(), renewing);
  assert.equal(await ctx.dalmatian("billing", "status", "--json"), 0, ctx.err());
  const s = JSON.parse(ctx.out());
  assert.deepEqual([s.subscription.renews, s.subscription.cancels_at], [true, null]);
  assert.deepEqual(s.price, { amount: 9900, currency: "usd", interval: "month", interval_count: 1 });
  // A cancellation undone in the portal renews again.
  cancelInPortal();
  cancelInPortal(false);
  assert.equal(await ctx.dalmatian("billing", "status"), 0, ctx.err());
  assert.equal(ctx.out(), renewing);
});

test("renews false: a subscription canceled in the portal stays on the plan until it ends, and is never said to renew", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  cancelInPortal();
  assert.equal(await ctx.dalmatian("upgrade", "status", "--team", "acme"), 0, ctx.err());
  const at = minute(periodEnd());
  assert.equal(ctx.out(), "team acme: plan pro, 100 monitors\n"
    + `subscription: pro, active; canceled: stays on plan pro until ${at} UTC, then the team returns to its earlier plan; `
    + "to undo the cancellation or see invoices, a team owner runs: dalmatian billing --team acme\n"
    + "upgraded: the team is on plan pro with 100 monitors\n"
    + `price: 99.00 USD per month; canceled: it does not renew, and the team keeps plan pro until ${at} UTC\n`);
  assert.doesNotMatch(ctx.out(), /renews (on|automatically)/);
});

test("a completed upgrade whose plans cannot be read still reports it, pointing at dalmatian plans for the price", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => /\/v1\/plans$/.test(String(input))
    ? json(503, { error: { code: "unavailable", message: "busy" } }) : realFetch(input, init)) as typeof fetch;
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.match(ctx.out(), /\nupgraded: the team is on plan pro with 100 monitors\nprice: see dalmatian plans, renews automatically until canceled; next renewal .+ UTC\nto cancel: /);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--json"), 0, ctx.err());
  assert.equal(JSON.parse(ctx.out()).price, null);
});

test("a failed renewal says the card can be updated with dalmatian billing, and the team keeps its plan", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  subscriptionBecomes("past_due");
  assert.equal(await ctx.dalmatian("upgrade", "status", "--team", "acme"), 0, ctx.err());
  assert.match(ctx.out(), /^team acme: plan pro, 100 monitors\nsubscription: pro, past_due: the last renewal payment failed and Stripe is retrying it; the team keeps the plan meanwhile; the current period ends at .+ UTC; to update the card or see invoices, a team owner runs: dalmatian billing --team acme\n/);
  // The API says renews false with no cancellation: neither a renewal nor a cancellation is claimed.
  assert.match(ctx.out(), /\nprice: 99\.00 USD per month\nto cancel: /);
});

test("after the subscription ends, status no longer says upgraded: it names the ended subscription and the plan the team is back on", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  subscriptionBecomes("canceled");
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  // The Customer outlives the subscription, so the invoice path stays visible.
  assert.equal(ctx.out(), "team acme: plan personal, 10 monitors\nsubscription: pro, canceled: it no longer holds the paid plan; "
    + "to see past invoices, a team owner runs: dalmatian billing\n"
    + "the upgrade to pro completed earlier, but its subscription is now canceled, so the team is on plan personal with 10 monitors; "
    + "to subscribe again, run: dalmatian upgrade --plan pro\n");
  assert.doesNotMatch(ctx.out(), /upgraded:/);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).subscription, { plan: "pro", status: "canceled", current_period_end: periodEnd(), cancels_at: null, renews: false });
});

test("billing status reads the plan and subscription, for a member or a team token, without opening the portal", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  pay();
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0);
  const upgradeStatus = ctx.out();
  assert.equal(await ctx.dalmatian("billing", "status"), 0, ctx.err());
  assert.equal(ctx.out(), upgradeStatus);
  await ctx.dalmatian("token", "issue", "ci");
  ctx.io.env.DALMATIAN_TOKEN = ctx.out().trim();
  assert.equal(await ctx.dalmatian("billing", "status", "--team", "acme", "--json"), 0, ctx.err());
  const s = JSON.parse(ctx.out());
  assert.deepEqual([s.team, s.plan, s.subscription.status], ["acme", "pro", "active"]);
  assert.equal(s.url, undefined, "no portal link");
  assert.equal(await ctx.dalmatian("billing", "cancel"), EXIT.usage);
  assert.equal(ctx.err(), "error[usage]: usage: dalmatian billing | billing status\n");
});

test("an API without the subscription field prints the status as before", async () => {
  intercept((method) => method === "GET"
    ? json(200, { upgrade: null, plan: "personal", limit: 10 }) : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.equal(ctx.out(), "team acme: plan personal, 10 monitors\nno upgrade has been started; to see the plans, run: dalmatian plans; to start one, run: dalmatian upgrade --plan <plan>\n");
});

test("dalmatian <command> --help prints that command's usage, so billing's cancel, card and invoices are found from the CLI", async () => {
  assert.equal(await ctx.dalmatian("billing", "--help"), 0);
  assert.equal(ctx.out(), "usage: dalmatian billing [--json]\n  billing | billing status: a team owner's link to cancel, update the card or see invoices; "
    + "status shows the plan and subscription\n");
  assert.equal(await ctx.dalmatian("upgrade", "status", "-h"), 0);
  assert.match(ctx.out(), /^usage: dalmatian upgrade \[--json\]\n {2}upgrade --plan <plan> \[--start\]/);
  assert.equal(await ctx.dalmatian("--help"), 0);
  assert.match(ctx.out(), /\n {2}billing {3}billing \| billing status: a team owner's link to cancel, update the card or see invoices/);
});

test("upgrade usage errors and an unknown team", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "now"), EXIT.usage);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", ""), EXIT.usage);
  assert.equal(await ctx.dalmatian("upgrade", "status", "extra"), EXIT.usage);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "gold"), EXIT.validation_failed);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--team", "globex"), EXIT.not_found);
});

test("a state the CLI does not know is printed without control characters", async () => {
  intercept((method) => method === "GET"
    ? json(200, { upgrade: { upgrade_id: "upg_0123456789abcdef", plan: "pro", url: null, expires_at: null, state: "weird\u001b[2J" }, plan: "personal", limit: 10 })
    : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), 0, ctx.err());
  assert.ok(!ctx.out().includes("\u001b") && !ctx.err().includes("\u001b"));
  assert.match(ctx.err(), /waiting for the upgrade \(weird\[2J\)/);
  assert.match(ctx.out(), /still weird\[2J after 15 minutes\n$/);
});

test("a server's limit and error message are printed without control characters, keeping line breaks", async () => {
  let reply: Response = json(200, { upgrade: null, plan: "personal", limit: "10\u001b]0;x\u0007" });
  intercept(() => reply);
  assert.equal(await ctx.dalmatian("upgrade", "status"), 0, ctx.err());
  assert.match(ctx.out(), /^team acme: plan personal, 10\]0;x monitors\n/);
  reply = json(422, { error: { code: "validation_failed", message: "first\u001b[2J\nsecond" } });
  assert.equal(await ctx.dalmatian("upgrade", "status"), EXIT.validation_failed);
  assert.equal(ctx.err(), "error[validation_failed]: first[2J\nsecond\n");
});

// --- Waiting and polling --------------------------------------------------------------------------------------------

test("a fractional time left still reaches the API: the last capped read is sent", async () => {
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  ctx.clock.ms = 0.25;
  // The first read takes 875,000.25 ms, so after the 5 s pause 19,999.75 ms are left for the second.
  const seen = intercept((method, n) => { if (method === "GET" && n === 1) ctx.clock.ms += 875_000.25; return undefined; });
  onFirstSleep(() => pay());
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait"), 0, ctx.err());
  assert.equal(seen.gets(), 2);
  assert.match(ctx.out(), /upgraded: the team is on plan pro with 100 monitors\nprice: .+\nto cancel: .+\n$/);
});

test("a token refresh on the last poll does not carry the wait past its deadline", async () => {
  await loginViaDeviceFlow(ctx);
  await ctx.dalmatian("upgrade", "--plan", "pro", "--start");
  let refreshes = 0, lateGets = 0, deadline = 0;
  const intercepted = intercept((method, n) => {
    if (method !== "GET") return undefined;
    if (n === 1) { deadline = ctx.clock.ms + WAIT_MS; ctx.clock.ms = deadline - 8000; return undefined; }   // 3 s left after the pause
    if (ctx.clock.ms >= deadline) lateGets++;
    return json(401, { error: { code: "unauthorized", message: "token expired" } });
  });
  const inner = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (String(init?.body ?? "").includes("grant_type=refresh_token")) { refreshes++; ctx.clock.ms += 10_000; }   // a slow refresh
    return inner(input, init);
  };
  assert.equal(await ctx.dalmatian("upgrade", "status", "--wait", "--json"), 0, ctx.err());
  assert.equal(refreshes, 1);
  assert.equal(lateGets, 0, "a status read was sent after the deadline");
  assert.equal(intercepted.gets(), 2);
  const r = JSON.parse(ctx.out());
  assert.equal(r.timed_out, true);
  assert.equal(r.upgrade.state, "pending");
});

test("only an HTTP 503 with the wire code internal and the exact message is billing_disabled", async () => {
  for (const [status, code] of [[502, "unavailable"], [503, "unavailable"], [500, "internal"]] as const) {
    intercept((method) => method === "POST" ? json(status, { error: { code, message: "billing is not configured on this deployment" } }) : undefined);
    await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json");
    const e = JSON.parse(ctx.out()).error;
    assert.equal(e.details.reason, "outcome_unknown", `HTTP ${status} ${code}`);
    assert.doesNotMatch(e.message, /no upgrade was started/);
  }
  intercept((method) => method === "POST" ? json(503, { error: { code: "internal", message: "billing is not configured on this deployment" } }) : undefined);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), EXIT.unavailable);
  assert.equal(JSON.parse(ctx.out()).error.details.reason, "billing_disabled");
});
