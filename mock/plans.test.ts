// The plan catalogue (lookout-api#102). Every response is checked against api/openapi.yaml, so these tests are the
// acceptance suite the real API's GET /v1/plans must also pass.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";
import { assertMatchesContract } from "./contract.js";

let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

const PLANS = "/v1/plans";
async function list(token: string | null = "test-token") {
  const res = await fetch(mock.url + PLANS, { headers: token ? { authorization: `Bearer ${token}` } : {} });
  const text = await res.text();
  const body = text ? JSON.parse(text) : undefined;
  assertMatchesContract("GET", PLANS, res.status, body);
  return { status: res.status, body };
}
const PRO_PRICE = { amount: 2900, currency: "usd", interval: "month", interval_count: 1 };

test("GET /v1/plans lists every plan with its limit, whether it can be bought, and the paid plan's price", async () => {
  const r = await list();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { plans: [
    { plan: "personal", limit: 10, purchasable: false, price: null },
    { plan: "pro", limit: 100, purchasable: true, price: PRO_PRICE },
  ] });
});

test("GET /v1/plans needs a bearer the API accepts", async () => {
  assert.equal((await list(null)).status, 401);
  assert.equal((await list("not-a-token")).status, 401);
});

test("GET /v1/plans is the same for a person in no team and for a team token: it carries no team data", async () => {
  const res = await fetch(mock.url + "/v1/teams/acme/tokens", {
    method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify({ name: "ci" }),
  });
  assert.equal(res.status, 201);
  const issued = await res.json() as { token: unknown };
  // list() falls back to the person's token for a missing value, so the team token must be real for this to test anything.
  assert.ok(typeof issued.token === "string" && issued.token.startsWith("lkt_"), "a team token was issued");
  const person = await list();
  const noTeam = await list("new-token");   // new@example.com belongs to no team in the seed state
  const teamToken = await list(issued.token as string);
  assert.equal(noTeam.status, 200);
  assert.equal(teamToken.status, 200);
  assert.deepEqual(noTeam.body, person.body);
  assert.deepEqual(teamToken.body, person.body);
  const text = JSON.stringify(person.body);
  for (const leak of ["acme", "lookup", "price_", "cus_", "sub_", "lookout_pro_monthly"]) assert.ok(!text.includes(leak), leak);
});

test("GET /v1/plans lists a paid plan with a null price when billing is off, and never fails for it", async () => {
  mock.setBilling(false);
  const r = await list();
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.plans.find((p: { plan: string }) => p.plan === "pro"), { plan: "pro", limit: 100, purchasable: true, price: null });
});

test("GET /v1/plans answers a null price when Stripe has no active price or the lookup fails", async () => {
  mock.stripe.failPrices = true;
  assert.equal((await list()).body.plans[1].price, null);
  mock.stripe.failPrices = false;
  mock.stripe.prices.delete("lookout_pro_monthly");
  const r = await list();
  assert.equal(r.status, 200);
  assert.equal(r.body.plans[1].price, null);
});

const upgrade = async (plan: string) => {
  const res = await fetch(mock.url + "/v1/teams/acme/upgrade", {
    method: "POST", headers: { authorization: "Bearer test-token", "content-type": "application/json" }, body: JSON.stringify({ plan }),
  });
  const body = await res.json();
  assertMatchesContract("POST", "/v1/teams/{team}/upgrade", res.status, body);
  return { status: res.status, body };
};

test("POST /upgrade accepts each plan listed as purchasable and refuses each plan listed as not", async () => {
  const { plans } = (await list()).body as { plans: { plan: string; purchasable: boolean }[] };
  for (const p of plans) {
    // A pending attempt for another plan is expired and replaced, so each purchasable plan gets its own 201.
    assert.equal((await upgrade(p.plan)).status, p.purchasable ? 201 : 422, p.plan);
  }
  assert.equal((await upgrade("enterprise")).status, 422);   // not in the listing at all
});

const TIERED = { unit_amount: null, currency: "usd", recurring: { interval: "month" as const, interval_count: 1 } };   // tiered or metered
const ONE_TIME = { unit_amount: 2900, currency: "usd", recurring: null };

test("GET /v1/plans answers a null price for an active price that is not a flat recurring amount", async () => {
  for (const unsupported of [TIERED, ONE_TIME]) {
    mock.stripe.prices.set("lookout_pro_monthly", unsupported);
    const r = await list();
    assert.equal(r.status, 200);
    assert.deepEqual(r.body.plans[1], { plan: "pro", limit: 100, purchasable: true, price: null });
  }
});

test("POST /upgrade starts a checkout for a recurring price with no flat amount: the route reads only the price id", async () => {
  mock.stripe.prices.set("lookout_pro_monthly", TIERED);
  const r = await upgrade("pro");
  assert.equal(r.status, 201);
  assert.equal(r.body.state, "pending");
  assert.equal(mock.stripe.sessions.size, 1);
});

test("POST /upgrade answers 503 for a one-time price: Stripe refuses it in subscription-mode Checkout", async () => {
  mock.stripe.prices.set("lookout_pro_monthly", ONE_TIME);
  const r = await upgrade("pro");
  assert.equal(r.status, 503);
  assert.equal(r.body.error.code, "internal");
  // The attempt was reserved before the create call failed, and no session exists; recovery later abandons it.
  assert.equal(mock.stripe.sessions.size, 0);
  const attempts = Object.values(mock.state.teams.acme.billing!.attempts);
  assert.deepEqual(attempts.map((a) => a.state), ["reserving"]);
});

test("POST /upgrade answers 503 and reserves nothing for a listed plan the deployment cannot price", async () => {
  mock.stripe.prices.delete("lookout_pro_monthly");
  assert.equal((await list()).body.plans[1].price, null);
  const r = await upgrade("pro");
  assert.equal(r.status, 503);
  assert.deepEqual(r.body, { error: { code: "internal", message: "plan pro cannot be bought yet" } });
  assert.deepEqual(mock.state.teams.acme.billing?.attempts ?? {}, {});
  assert.equal(mock.stripe.sessions.size, 0);
  mock.stripe.failPrices = true;
  assert.equal((await upgrade("pro")).status, 503);
  assert.deepEqual(mock.state.teams.acme.billing?.attempts ?? {}, {});
});

test("the contract refuses a listing that leaks fields or misstates a price", () => {
  const ok = { plans: [{ plan: "pro", limit: 100, purchasable: true, price: PRO_PRICE }] };
  assertMatchesContract("GET", PLANS, 200, ok);
  const bad = [
    { plans: [{ ...ok.plans[0], lookup_key: "lookout_pro_monthly" }] },
    { plans: [{ ...ok.plans[0], price: { ...PRO_PRICE, amount: 29.0 + 0.5 } }] },
    { plans: [{ ...ok.plans[0], price: { ...PRO_PRICE, currency: "USD" } }] },
    { plans: [{ ...ok.plans[0], price: { ...PRO_PRICE, interval: "fortnight" } }] },
    { plans: [{ ...ok.plans[0], price: { ...PRO_PRICE, price_id: "price_123" } }] },
    { plans: [{ plan: "pro", limit: 100, price: null }] },
    { plans: [{ plan: "personal", limit: 10, purchasable: false, price: PRO_PRICE }] },
  ];
  for (const body of bad) assert.throws(() => assertMatchesContract("GET", PLANS, 200, body), /mismatch/, JSON.stringify(body));
});
