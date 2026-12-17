// Plan discovery and an explicit choice before checkout (lookout-api#102).
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { priceText } from "../src/commands/plans.js";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
let realFetch: typeof fetch;
beforeEach(async () => { ctx = await setup(); signIn(ctx); realFetch = globalThis.fetch; });
afterEach(async () => { globalThis.fetch = realFetch; await ctx.close(); });

const TABLE = [
  "PLAN             MONITORS  PRICE",
  "free (personal)  10        free",
  "pro              100       29.00 USD per month",
].join("\n");
const PLANS = [
  { plan: "personal", limit: 10, purchasable: false, price: null },
  { plan: "pro", limit: 100, purchasable: true, price: { amount: 2900, currency: "usd", interval: "month", interval_count: 1 } },
];
/** No checkout session was created and no attempt recorded. */
const nothingStarted = () => {
  assert.equal(ctx.mock.stripe.sessions.size, 0);
  assert.equal(ctx.mock.state.teams.acme.billing, undefined);
  assert.ok(![...ctx.mock.seen].some((s) => s.startsWith("POST /v1/teams/{team}/upgrade")));
};
/** Answers GET /v1/plans as an API that predates it does (404 not_found); everything else goes to the mock. */
function noPlansRoute(): void {
  globalThis.fetch = async (input, init) => /\/v1\/plans$/.test(String(input))
    ? new Response(JSON.stringify({ error: { code: "not_found", message: "no route GET /v1/plans" } }), { status: 404, headers: { "content-type": "application/json" } })
    : realFetch(input, init);
}

test("dalmatian plans prints each plan's monitor limit and price, and how to buy one", async () => {
  assert.equal(await ctx.dalmatian("plans"), 0, ctx.err());
  assert.equal(ctx.out(), `${TABLE}\n\nto buy a plan, run: dalmatian upgrade --plan <plan> (one of: pro)\n`);
  assert.ok(ctx.mock.seen.has("GET /v1/plans 200"));
});

test("dalmatian plans --json prints the API's listing", async () => {
  assert.equal(await ctx.dalmatian("plans", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), { plans: PLANS });
});

test("dalmatian plans says when the deployment cannot price a plan, instead of inventing one", async () => {
  ctx.mock.setBilling(false);
  assert.equal(await ctx.dalmatian("plans"), 0, ctx.err());
  assert.match(ctx.out(), /^pro {14}100 {7}price not available$/m);
});

test("dalmatian plans against an API without GET /v1/plans exits 11 and names the paid plan", async () => {
  noPlansRoute();
  assert.equal(await ctx.dalmatian("plans"), EXIT.not_found);
  assert.match(ctx.err(), /does not list plans yet \(GET \/v1\/plans answered 404\).*dalmatian upgrade --plan pro/);
});

test("bare dalmatian upgrade prints the plans and exits 2 without starting a checkout", async () => {
  assert.equal(await ctx.dalmatian("upgrade"), EXIT.usage);
  assert.equal(ctx.out(), `${TABLE}\n\nto buy a plan, run: dalmatian upgrade --plan <plan> (one of: pro)\n`);
  assert.equal(ctx.err(), "error[usage]: choose a plan: no upgrade was started; re-run with --plan <plan>, such as: dalmatian upgrade --plan pro\n");
  nothingStarted();
});

test("bare dalmatian upgrade --start --team keeps the target in the commands it suggests", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--start", "--team", "acme"), EXIT.usage);
  assert.match(ctx.out(), /run: dalmatian upgrade --plan <plan> --team acme \(one of: pro\)\n$/);
  assert.match(ctx.err(), /such as: dalmatian upgrade --plan pro --team acme\n$/);
  nothingStarted();
});

test("bare dalmatian upgrade --json is one error object carrying the plans", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--json"), EXIT.usage);
  const out = JSON.parse(ctx.out());
  assert.equal(out.error.code, "usage");
  assert.match(out.error.message, /re-run with --plan <plan>/);
  assert.deepEqual(out.error.details, { plans: PLANS });
  nothingStarted();
});

test("bare dalmatian upgrade against an API without GET /v1/plans still starts nothing", async () => {
  noPlansRoute();
  assert.equal(await ctx.dalmatian("upgrade"), EXIT.usage);
  assert.match(ctx.err(), /re-run with --plan <plan>.*dalmatian upgrade --plan pro/);
  nothingStarted();
});

test("bare dalmatian upgrade keeps exit 2 and the --plan guidance when the plans cannot be read", async () => {
  globalThis.fetch = async (input, init) => /\/v1\/plans$/.test(String(input)) ? Promise.reject(new TypeError("fetch failed")) : realFetch(input, init);
  assert.equal(await ctx.dalmatian("upgrade", "--json"), EXIT.usage);
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.code, "usage");
  assert.equal(error.details.reason, "plans_unavailable");
  assert.match(error.message, /^choose a plan: no upgrade was started; re-run with --plan <plan>; the plans could not be read \(.+\)/);
  assert.equal(await ctx.dalmatian("upgrade", "--team", "acme"), EXIT.usage);
  assert.match(ctx.err(), /re-run with --plan <plan> --team acme; the plans could not be read/);
  nothingStarted();
});

test("bare dalmatian upgrade while signed out exits 10, so the skills send the user to sign in", async () => {
  ctx.mock.revokeAllTokens();
  assert.equal(await ctx.dalmatian("upgrade"), EXIT.unauthorized);
});

test("upgrade --plan with a typo exits 16 before any checkout, naming the plans that can be bought", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "proo", "--start"), EXIT.validation_failed);
  assert.equal(ctx.err(), "error[validation_failed]: there is no plan proo; choose one of: pro; to see the plans, run: dalmatian plans\n");
  nothingStarted();
});

test("upgrade --plan for a plan nobody can buy exits 16 before any checkout", async () => {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "personal", "--start", "--json"), EXIT.validation_failed);
  assert.deepEqual(JSON.parse(ctx.out()).error, {
    code: "validation_failed", message: "plan personal cannot be bought; choose one of: pro; to see the plans, run: dalmatian plans",
    details: { plan: "personal", purchasable: ["pro"] },
  });
  nothingStarted();
});

test("upgrade --plan against an API without GET /v1/plans leaves the check to the upgrade route", async () => {
  noPlansRoute();
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), 0, ctx.err());
  assert.equal(JSON.parse(ctx.out()).state, "pending");
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "proo", "--start"), EXIT.validation_failed);
  // The API's own refusal, with the listing named.
  assert.match(ctx.err(), /^error\[validation_failed\]: plan must be one of pro; to see the plans, run: dalmatian plans\n$/);
});

test("a failed plans read stops upgrade --plan before any checkout, and says nothing was started", async () => {
  globalThis.fetch = async (input, init) => /\/v1\/plans$/.test(String(input)) ? Promise.reject(new TypeError("fetch failed")) : realFetch(input, init);
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--json"), EXIT.unavailable);
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.details.reason, "plans_unavailable");
  assert.match(error.message, /^could not read the plans \(.+\), so no upgrade was started; try again shortly$/);
  nothingStarted();
});

test("a signed-out plans read keeps its own exit status, so the skills send the user to sign in", async () => {
  ctx.mock.revokeAllTokens();
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start"), EXIT.unauthorized);
  assert.equal(await ctx.dalmatian("plans"), EXIT.unauthorized);
});

test("dalmatian plans accepts and ignores --team and --file: the listing names no team", async () => {
  assert.equal(await ctx.dalmatian("plans", "--team", "acme"), 0, ctx.err());
  assert.match(ctx.out(), /^PLAN {13}MONITORS {2}PRICE\n/);
});

test("priceText reads the amount in the currency's smallest unit and the billing period", () => {
  assert.equal(priceText({ amount: 2900, currency: "usd", interval: "month", interval_count: 1 }, true), "29.00 USD per month");
  assert.equal(priceText({ amount: 5000, currency: "jpy", interval: "year", interval_count: 1 }, true), "5000 JPY per year");
  assert.equal(priceText({ amount: 7500, currency: "eur", interval: "month", interval_count: 3 }, true), "75.00 EUR every 3 months");
  assert.equal(priceText(null, true), "price not available");
  assert.equal(priceText(null, false), "not for sale");
});
