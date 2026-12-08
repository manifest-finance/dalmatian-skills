import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { signStripe } from "../../mock/billing.js";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

const billingOf = () => ctx.mock.state.teams.acme.billing!;
const sessionOf = (upgradeId: string) => [...ctx.mock.stripe.sessions.values()].find((s) => s.metadata.attempt_id === upgradeId)!;
const currentId = () => billingOf().current_attempt_id!;

/** Stripe sends an event to the mock's webhook, signed as Stripe signs it. */
function deliver(type: string, object: object): void {
  const raw = JSON.stringify({ id: "evt_" + Math.random().toString(16).slice(2), type, data: { object } });
  assert.equal(ctx.mock.stripeWebhook(raw, signStripe(ctx.mock.webhookSecret, raw)), 200);
}
/** The person pays the team's current link; Stripe then sends checkout.session.completed. */
function pay(o: { status?: string } = {}): void {
  const s = sessionOf(currentId());
  const sub = ctx.mock.stripe.complete(s.id, o);
  deliver("checkout.session.completed", { id: s.id, subscription: sub, metadata: s.metadata });
}
/** Runs `step` at the first sleep the CLI makes, as a person acting while the CLI polls. */
function onFirstSleep(step: () => void): void {
  let done = false;
  const sleep = ctx.io.sleep;
  ctx.io.sleep = async (ms) => { await sleep(ms); if (!done) { done = true; step(); } };
}

test("upgrade --start prints the Checkout link and returns without polling", async () => {
  assert.equal(await ctx.lookout("upgrade", "--start"), 0, ctx.err());
  const lines = ctx.out().split("\n");
  assert.equal(lines[0], "Open this link on any device to approve the upgrade to pro:");
  assert.match(lines[1], /^ {2}https:\/\/checkout\.stripe\.com\/c\/pay\/cs_test_/);
  assert.equal(lines[2], "Payment is handled by Stripe. Lookout and this agent never see your card.");
  assert.match(lines[3], /^The link expires at \d{4}-\d{2}-\d{2} \d{2}:\d{2} UTC\.$/);
  assert.equal(lines[4], "To follow the payment, run: lookout upgrade status --wait");
  assert.deepEqual(ctx.sleeps, []);
});

test("upgrade --start --json prints the attempt; asking again returns the same link", async () => {
  assert.equal(await ctx.lookout("upgrade", "--start", "--json"), 0, ctx.err());
  const first = JSON.parse(ctx.out());
  assert.equal(first.state, "pending");
  assert.equal(first.plan, "pro");
  assert.match(first.url, /^https:\/\/checkout\.stripe\.com\//);
  assert.equal(await ctx.lookout("upgrade", "--start", "--plan", "pro", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), first);
});

test("upgrade prints the link, follows the attempt every 5 seconds and reports the new plan once paid", async () => {
  onFirstSleep(() => pay());
  assert.equal(await ctx.lookout("upgrade"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link on any device/);
  assert.match(ctx.out(), /\nplan: pro, 100 monitors\nupgraded: the team is on plan pro with 100 monitors\n$/);
  assert.match(ctx.err(), /waiting for the upgrade \(pending\)/);
  assert.deepEqual(ctx.sleeps, [5000]);
  assert.equal(await ctx.lookout("whoami"), 0);
  assert.match(ctx.out(), /acme {2}pro {2}0 of 100 monitors/);
});

test("upgrade --json prints the attempt, then the final status, one JSON line each", async () => {
  onFirstSleep(() => pay());
  assert.equal(await ctx.lookout("upgrade", "--json"), 0, ctx.err());
  const [attempt, final] = ctx.out().trim().split("\n").map((l) => JSON.parse(l));
  assert.equal(attempt.state, "pending");
  assert.deepEqual(final, { upgrade: { ...attempt, state: "complete" }, plan: "pro", limit: 100 });
  assert.equal(ctx.err(), "");
});

test("upgrade status reports the plan and that no upgrade was started", async () => {
  assert.equal(await ctx.lookout("upgrade", "status"), 0, ctx.err());
  assert.equal(ctx.out(), "plan: starter, 10 monitors\nno upgrade has been started; to start one, run: lookout upgrade\n");
  assert.equal(await ctx.lookout("upgrade", "status", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { upgrade: null, plan: "starter", limit: 10 });
});

test("upgrade status --wait stops after 15 minutes of polling and says what to run", async () => {
  await ctx.lookout("upgrade", "--start");
  assert.equal(await ctx.lookout("upgrade", "status", "--wait"), 0, ctx.err());
  assert.equal(ctx.sleeps.length, 179);
  assert.ok(ctx.sleeps.every((ms) => ms === 5000));
  assert.match(ctx.out(), /waiting for payment of the upgrade to pro; the link expires at .+ UTC:\n {2}https:\/\/checkout\.stripe\.com\/.+\nthen run: lookout upgrade status --wait\nstill pending after 15 minutes\n$/);
});

test("an expired link says nothing was charged and how to get a new one", async () => {
  await ctx.lookout("upgrade", "--start");
  const s = ctx.mock.stripe.expire(sessionOf(currentId()).id);
  deliver("checkout.session.expired", { id: s.id, metadata: s.metadata });
  assert.equal(await ctx.lookout("upgrade", "status"), 0);
  assert.equal(ctx.out(), "plan: starter, 10 monitors\nthe checkout link for pro expired before it was paid, so nothing was charged; "
    + "for a new link, run: lookout upgrade\n");
});

test("a subscription that ends before it is active reports failed, and the plan stays", async () => {
  await ctx.lookout("upgrade", "--start");
  pay({ status: "incomplete" });
  assert.equal(await ctx.lookout("upgrade", "status"), 0);
  assert.match(ctx.out(), /Stripe is confirming the payment for the upgrade to pro; run: lookout upgrade status --wait/);
  // A second upgrade while that one is processing is refused, with the command to follow it.
  assert.equal(await ctx.lookout("upgrade"), EXIT.upgrade_in_progress);
  assert.equal(ctx.err(), "error[upgrade_in_progress]: an upgrade is already paid and Stripe is confirming it; run: lookout upgrade status --wait\n");
  const sub = [...ctx.mock.stripe.subscriptions.keys()][0];
  ctx.mock.stripe.setStatus(sub, "incomplete_expired");
  deliver("customer.subscription.updated", { id: sub, metadata: { team: "acme" } });
  assert.equal(await ctx.lookout("upgrade", "status"), 0);
  assert.match(ctx.out(), /^plan: starter, 10 monitors\nthe upgrade to pro failed: .+ the plan did not change; to try again, run: lookout upgrade\n$/);
});

test("a team that is already subscribed is pointed at lookout billing", async () => {
  await ctx.lookout("upgrade", "--start");
  pay();
  assert.equal(await ctx.lookout("upgrade"), EXIT.already_subscribed);
  assert.equal(ctx.err(), "error[already_subscribed]: the team already has a paid subscription; to change or cancel it, run: lookout billing\n");
  assert.equal(await ctx.lookout("upgrade", "--json"), EXIT.already_subscribed);
  assert.equal(JSON.parse(ctx.out()).error.code, "already_subscribed");
});

test("a 503 from Stripe is unavailable; an upgrade still reserving is asked for again after 2 seconds", async () => {
  ctx.mock.stripe.createFailures.push("fail", "fail", "fail");
  assert.equal(await ctx.lookout("upgrade", "--start"), EXIT.unavailable);
  assert.match(ctx.err(), /^error\[unavailable\]: upgrades cannot be started right now \(could not create the Checkout Session; try again shortly\); nothing was charged/);
  // The attempt is still reserving: the CLI waits and asks again; here the reservation goes stale and is recovered.
  const stale = currentId();
  onFirstSleep(() => { billingOf().attempts[stale].reserved_at -= 61_000; });
  assert.equal(await ctx.lookout("upgrade", "--start", "--json"), 0, ctx.err());
  assert.deepEqual(ctx.sleeps, [2000]);
  assert.equal(JSON.parse(ctx.out()).state, "pending");
  assert.equal(billingOf().attempts[stale].state, "abandoned");
});

test("an upgrade that stays reserving is asked for three more times, then reported", async () => {
  ctx.mock.stripe.createFailures.push("fail", "fail", "fail");
  await ctx.lookout("upgrade", "--start");
  assert.equal(await ctx.lookout("upgrade", "--start"), EXIT.upgrade_in_progress);
  assert.deepEqual(ctx.sleeps, [2000, 2000, 2000]);
  assert.match(ctx.err(), /another upgrade for this team is starting; run: lookout upgrade status --wait/);
});

test("with billing off, upgrade exits unavailable with the API's reason, and status and billing still answer", async () => {
  ctx.mock.setBilling(false);
  assert.equal(await ctx.lookout("upgrade"), EXIT.unavailable);
  assert.equal(ctx.err(), "error[unavailable]: upgrades cannot be started right now (billing is not configured on this deployment); "
    + "nothing was charged and the plan is unchanged; try again later\n");
  assert.deepEqual(ctx.sleeps, []);
  assert.equal(await ctx.lookout("upgrade", "--start", "--json"), EXIT.unavailable);
  assert.equal(JSON.parse(ctx.out()).error.code, "unavailable");
  assert.equal(await ctx.lookout("upgrade", "status"), 0, ctx.err());
  assert.match(ctx.out(), /^plan: starter, 10 monitors\nno upgrade has been started/);
  assert.equal(await ctx.lookout("billing"), EXIT.validation_failed);
  assert.match(ctx.err(), /no billing account yet; start an upgrade first/);
});

test("billing prints the portal link for a person, and is refused for a team token", async () => {
  await ctx.lookout("upgrade", "--start");
  assert.equal(await ctx.lookout("billing"), 0, ctx.err());
  assert.match(ctx.out(), /^Open this link to manage the team's subscription: .+\n {2}https:\/\/billing\.stripe\.com\/p\/session\/\S+\n/);
  await ctx.lookout("token", "issue", "ci");
  ctx.io.env.LOOKOUT_TOKEN = ctx.out().trim();
  assert.equal(await ctx.lookout("billing", "--team", "acme"), EXIT.validation_failed);
  assert.match(ctx.err(), /team tokens cannot open the billing portal/);
  // A team token may still start and follow an upgrade: only a person on Stripe's page can pay.
  assert.equal(await ctx.lookout("upgrade", "status", "--team", "acme"), 0, ctx.err());
});

test("upgrade usage errors and an unknown team", async () => {
  assert.equal(await ctx.lookout("upgrade", "now"), EXIT.usage);
  assert.equal(await ctx.lookout("upgrade", "--plan", ""), EXIT.usage);
  assert.equal(await ctx.lookout("upgrade", "status", "extra"), EXIT.usage);
  assert.equal(await ctx.lookout("upgrade", "--plan", "gold"), EXIT.validation_failed);
  assert.equal(await ctx.lookout("upgrade", "status", "--team", "globex"), EXIT.not_found);
});

test("the next command names the team when --team chose it", async () => {
  assert.equal(await ctx.lookout("upgrade", "--start", "--team", "acme"), 0, ctx.err());
  assert.match(ctx.out(), /\nTo follow the payment, run: lookout upgrade status --team acme --wait\n$/);
  pay();
  assert.equal(await ctx.lookout("upgrade", "--team", "acme"), EXIT.already_subscribed);
  assert.match(ctx.err(), /run: lookout billing --team acme\n$/);
  assert.equal(await ctx.lookout("upgrade", "status", "--team", "acme"), 0);
  assert.equal(ctx.out(), "plan: pro, 100 monitors\nupgraded: the team is on plan pro with 100 monitors\n");
});

test("a state the CLI does not know is printed without control characters", async () => {
  await ctx.lookout("upgrade", "--start");
  const realFetch = globalThis.fetch;
  // The mock checks its replies against the contract, so the odd state is put on the wire past it.
  globalThis.fetch = async (input, init) => {
    const res = await realFetch(input, init);
    if (!String(input).endsWith("/upgrade")) return res;
    const body = { upgrade: { upgrade_id: "upg_0123456789abcdef", plan: "pro", url: null, expires_at: null, state: "weird\u001b[2J" }, plan: "starter", limit: 10 };
    return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
  };
  try {
    assert.equal(await ctx.lookout("upgrade", "status", "--wait"), 0, ctx.err());
  } finally { globalThis.fetch = realFetch; }
  assert.ok(!ctx.out().includes("\u001b") && !ctx.err().includes("\u001b"));
  assert.match(ctx.err(), /waiting for the upgrade \(weird\[2J\)/);
  assert.match(ctx.out(), /still weird\[2J after 15 minutes\n$/);
});

test("a server's limit and error message are printed without control characters, keeping line breaks", async () => {
  const realFetch = globalThis.fetch;
  let reply = { status: 200, body: { upgrade: null, plan: "starter", limit: "10\u001b]0;x\u0007" } as unknown };
  globalThis.fetch = async (input, init) => String(input).endsWith("/upgrade")
    ? new Response(JSON.stringify(reply.body), { status: reply.status, headers: { "content-type": "application/json" } })
    : realFetch(input, init);
  try {
    assert.equal(await ctx.lookout("upgrade", "status"), 0, ctx.err());
    assert.match(ctx.out(), /^plan: starter, 10\]0;x monitors\n/);
    reply = { status: 422, body: { error: { code: "validation_failed", message: "first\u001b[2J\nsecond" } } };
    assert.equal(await ctx.lookout("upgrade", "status"), EXIT.validation_failed);
    assert.equal(ctx.err(), "error[validation_failed]: first[2J\nsecond\n");
  } finally { globalThis.fetch = realFetch; }
});
