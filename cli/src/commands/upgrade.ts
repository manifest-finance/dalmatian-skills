import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api, signupInUse } from "../api.js";
import { isSignupTeam } from "../config.js";
import type { Io } from "../main.js";
import { emit, printable as p, utc } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";
import { teamTarget } from "./sync.js";
import { plansTable, priceText, rateText, readPlans, type Price } from "./plans.js";

// Paid-plan upgrades. The person pays on a Stripe-hosted page; the CLI only
// prints the link and follows the attempt, so no card data reaches Dalmatian, the CLI or an agent.
//
// Exit status: `upgrade status` (with or without --wait) exits 0 whenever it read the attempt, whatever its state,
// including no attempt and a --wait that ran out of time; the state is in the output. A --wait whose later reads
// failed still exits 0 with the state it last read, marked by `read_error`. It exits non-zero when no read succeeded,
// or when a read failed in a way trying again cannot fix (signed out, forbidden, no such team).

type State = "reserving" | "pending" | "processing" | "complete" | "failed" | "expired" | "abandoned" | "duplicate";
interface Upgrade { upgrade_id: string; plan: string; url: string | null; expires_at: string | null; state: State }
/**
 * The subscription that owns, or last owned, the team's paid plan. `cancels_at` and `renews` are optional:
 * an older API leaves them out, and the CLI then says nothing about renewal.
 */
interface Subscription {
  plan: string | null; status: string; current_period_end: string | null;
  /** When a cancellation scheduled in Stripe ends the subscription; null when none is scheduled. */
  cancels_at?: string | null;
  /** Whether it renews at current_period_end: active or trialing with no cancellation scheduled. */
  renews?: boolean;
}
/** `subscription` is absent from an older API; the CLI then says nothing about it. */
interface UpgradeStatus { upgrade: Upgrade | null; plan: string; limit: number | null; subscription?: Subscription | null }

const TERMINAL: State[] = ["complete", "failed", "expired", "abandoned", "duplicate"];
/** Follow the attempt every 5 seconds for at most 15 minutes of wall-clock time. */
export const POLL_MS = 5000;
export const WAIT_MS = 15 * 60_000;
/** Status reads that fail this way are tried again on the polling cadence until the deadline. */
const TRANSIENT = ["unavailable", "internal"];
/** upgrade_in_progress for a reservation still being made answers Retry-After: 2; ask again this many times. */
const RESERVING_RETRIES = 3;
const RESERVING_WAIT_MS = 2000;
/** The API's message when the deployment has no Stripe configuration: an explicit refusal that stores nothing. */
export const BILLING_OFF = "billing is not configured on this deployment";

const USAGE = "usage: dalmatian upgrade --plan <plan> [--start] | upgrade status [--wait]";
const BILLING_USAGE = "usage: dalmatian billing | billing status";
/** Statuses under which a subscription holds the paid plan, as the API counts them. */
const LIVE = ["active", "trialing", "past_due"];
const ended = (sub: Subscription | null | undefined) => !!sub && !LIVE.includes(sub.status);

const at = (iso: string | null) => iso === null ? "an unknown time" : utc(iso);
/** The API refuses any upgrade of an unclaimed team, so no plan is worth naming to it. */
const CLAIM_FIRST = "an unclaimed account cannot upgrade; claim it first with: dalmatian claim";
const limitText = (limit: number | null) => limit === null ? "unlimited monitors" : `${p(String(limit))} monitors`;
/**
 * A pending attempt whose Checkout deadline has passed. The API reports it as stored when it could not ask Stripe
 * (billing off, or Stripe unreachable), so the link must not be offered: it no longer opens, and it may have been paid.
 */
const linkExpired = (u: Upgrade) => u.state === "pending" && u.expires_at !== null && Date.parse(u.expires_at) <= Date.now();
/** The JSON output: the API's object, plus `link_expired` for a pending attempt. */
const withLink = (u: Upgrade) => u.state === "pending" ? { ...u, link_expired: linkExpired(u) } : u;
/** A completed upgrade whose subscription still holds the plan: the output then names the plan's price. */
const holds = (s: UpgradeStatus) => s.upgrade?.state === "complete" && !ended(s.subscription);
/** The JSON output: the API's status, plus `price` (from GET /v1/plans, null when unknown) for a completed upgrade. */
const statusJson = (team: string, s: UpgradeStatus, price: Price | null = null) => ({ team, ...s,
  upgrade: s.upgrade && withLink(s.upgrade), ...(holds(s) && { price }) });
/** What a --wait found: the status last read, whether the 15 minutes ran out, and why the last reads failed, if they did. */
interface Followed { s: UpgradeStatus; timedOut: boolean; readError?: string }
const followedJson = (team: string, f: Followed, price: Price | null) => ({ ...statusJson(team, f.s, price), timed_out: f.timedOut,
  ...(f.readError !== undefined && { read_error: f.readError }) });

/**
 * The catalogue price of the team's paid plan, read only when the output names it: for a completed upgrade, or a
 * subscription that renews. The price only adds to the status, so a failed read leaves it out (null) instead of failing.
 */
async function priceFor(io: Io, s: UpgradeStatus): Promise<Price | null> {
  if (!holds(s) && s.subscription?.renews !== true) return null;
  const plan = s.subscription?.plan ?? s.upgrade?.plan;
  if (!plan) return null;
  try {
    return (await readPlans(io))?.find((x) => x.plan === plan)?.price ?? null;
  } catch {
    return null;
  }
}

/** The link, naming the team so a person can check it is the right one. */
const linkText = (team: string, u: Upgrade) => [
  `Open this link on any device to approve the upgrade of team ${p(team)} to ${p(u.plan)}:`,
  `  ${p(u.url ?? "")}`,
  "Payment is handled by Stripe. Dalmatian and this agent never see your card.",
  `The link expires at ${at(u.expires_at)}.`,
].join("\n");

/**
 * What a completed upgrade signed the team up for: the price, that it renews until canceled and when, and how to
 * cancel. A subscription the API reports as canceled gets its end date instead of a renewal.
 */
function termsText(team: Omit<UpgradeStatus, "upgrade">, price: Price | null, t: string): string {
  const sub = team.subscription;
  const cost = `price: ${price ? priceText(price, true) : "see dalmatian plans"}`;
  if (sub?.renews === false && sub.cancels_at) {
    return `${cost}; canceled: it does not renew, and the team keeps plan ${p(team.plan)} until ${at(sub.cancels_at)}`;
  }
  // Without `renews` (an older API), an active or trialing subscription is taken to renew.
  const renews = sub?.renews ?? (!sub || sub.status === "active" || sub.status === "trialing");
  const next = renews && sub?.current_period_end ? `; next renewal ${at(sub.current_period_end)}` : "";
  return `${cost}, renews automatically until canceled${next}\n`
    + `to cancel: a team owner runs dalmatian billing${t}; canceling stops it at the end of the paid period`;
}

/** Where the attempt stands and what to run next. `team` is the team's plan and limit, when the response has them. */
function stateText(u: Upgrade, t: string, team?: Omit<UpgradeStatus, "upgrade">, price: Price | null = null): string {
  const plan = p(u.plan);
  const again = `run: dalmatian upgrade --plan ${plan}${t}`, follow = `run: dalmatian upgrade status${t} --wait`;
  switch (u.state) {
    case "reserving": return `the upgrade to ${plan} is starting; ${follow}`;
    case "pending": return linkExpired(u)
      ? `the checkout link for ${plan} passed its expiry at ${at(u.expires_at)} and Stripe has not yet confirmed whether `
        + `it was paid; do not use the link or start another upgrade; later, ${follow}`
      : `waiting for payment of the upgrade to ${plan}; the link expires at ${at(u.expires_at)}:\n  ${p(u.url ?? "")}\nthen ${follow}`;
    case "processing": return `the upgrade to ${plan} is processing: Stripe has not yet confirmed it; ${follow}`;
    case "complete":
      // The attempt stays complete after its subscription ends; then the team is back on its earlier plan.
      if (team && ended(team.subscription)) {
        return `the upgrade to ${plan} completed earlier, but its subscription is now ${p(team.subscription!.status)}, so the team `
          + `is on plan ${p(team.plan)} with ${limitText(team.limit)}; to subscribe again, ${again}`;
      }
      return team ? `upgraded: the team is on plan ${p(team.plan)} with ${limitText(team.limit)}\n${termsText(team, price, t)}`
        : `upgraded to ${plan}`;
    case "failed": return `the upgrade to ${plan} failed: the subscription ended before it became active, so the plan did not `
      + `change; to try again, ${again}`;
    case "expired": return `the checkout link for ${plan} expired before it was paid, so nothing was charged; for a new link, ${again}`;
    case "abandoned": return `the upgrade to ${plan} was abandoned before a checkout link existed, so nothing was charged; `
      + `to try again, ${again}`;
    case "duplicate": return "this payment duplicated a subscription the team already had: it is being canceled and refunded"
      + (team ? `, and the team keeps plan ${p(team.plan)}` : "");
    default: return `the upgrade is ${p(String(u.state))}; run: dalmatian upgrade status${t}`;
  }
}

/**
 * The subscription's billing state and where to manage it, or null when no subscription ever owned
 * the team. The portal is named here so that an agent reading the status finds cancel, card and invoices.
 */
function subscriptionText(sub: Subscription | null | undefined, t: string, price: Price | null = null): string | null {
  if (!sub) return null;
  const head = `subscription: ${p(sub.plan ?? "unknown plan")}, ${p(sub.status)}`;
  const manage = `to cancel, update the card or see invoices, a team owner runs: dalmatian billing${t}`;
  const end = sub.current_period_end === null ? "" : `; the current period ends at ${at(sub.current_period_end)}`;
  if (sub.status === "past_due") {
    return `${head}: the last renewal payment failed and Stripe is retrying it; the team keeps the plan meanwhile${end}; `
      + `to update the card or see invoices, a team owner runs: dalmatian billing${t}`;
  }
  if (LIVE.includes(sub.status)) {
    // Renewal is named only as the API states it (`renews`, `cancels_at`); an API without them gets the period end.
    if (sub.renews === true) {
      const when = sub.current_period_end === null ? "renews automatically" : `renews on ${at(sub.current_period_end)}`;
      return `${head}; ${when}${price ? ` at ${rateText(price)}` : ""}; ${manage}`;
    }
    if (sub.renews === false && sub.cancels_at) {
      return `${head}; canceled: stays on ${sub.plan === null ? "the paid plan" : `plan ${p(sub.plan)}`} until `
        + `${at(sub.cancels_at)}, then the team returns to its earlier plan; to undo the cancellation or see invoices, `
        + `a team owner runs: dalmatian billing${t}`;
    }
    return `${head}${end}; ${manage}`;
  }
  // The team keeps its Stripe Customer after the subscription ends, so the portal still shows its past invoices.
  return `${head}: it no longer holds the paid plan; to see past invoices, a team owner runs: dalmatian billing${t}`;
}

/** The team, its plan and limit, its subscription, then where its upgrade stands. `price` is its paid plan's, if known. */
function describe(team: string, f: Followed, t: string, price: Price | null = null): string {
  const { s, timedOut, readError } = f;
  const sub = subscriptionText(s.subscription, t, price);
  const head = `team ${p(team)}: plan ${p(s.plan)}, ${limitText(s.limit)}` + (sub === null ? "" : `\n${sub}`);
  const u = s.upgrade;
  if (!u) {
    return `${head}\nno upgrade has been started; ${s.plan === "unclaimed" ? CLAIM_FIRST
      : `to see the plans, run: dalmatian plans; to start one, run: dalmatian upgrade --plan <plan>${t}`}`;
  }
  const stale = readError === undefined ? ""
    : `; the last status reads failed (${p(readError)}), so this is the state last read; the upgrade may still finish`;
  return `${head}\n${stateText(u, t, s, price)}${timedOut ? `\nstill ${p(String(u.state))} after 15 minutes${stale}` : ""}`;
}

/**
 * Poll GET /upgrade every POLL_MS until the attempt is terminal or WAIT_MS of wall-clock time has passed. The deadline
 * bounds each read, with any token refresh it needs, and a read that fails transiently is tried again on the same
 * cadence. Reads that keep failing end the wait with the state last read; only a wait with no successful read throws.
 * Text mode reports each new state, and each failed read, on stderr.
 */
async function follow(io: Io, base: string, t: string, json: boolean): Promise<Followed> {
  const now = io.now ?? (() => performance.now());
  const deadline = now() + WAIT_MS;
  let seen: State | null = null;
  let last: UpgradeStatus | undefined;
  let failure: DalmatianError | undefined;
  while (Math.floor(deadline - now()) > 0) {
    try {
      const s = await api<UpgradeStatus>(io, "GET", `${base}/upgrade`, { deadline });
      last = s; failure = undefined;
      const state = s.upgrade?.state;
      if (!state || TERMINAL.includes(state)) return { s, timedOut: false };
      if (!json && state !== seen) {
        io.stderr(state === "processing" ? "Stripe has not yet confirmed the upgrade...\n" : `waiting for the upgrade (${p(String(state))})...\n`);
        seen = state;
      }
    } catch (e) {
      if (!(e instanceof DalmatianError) || !TRANSIENT.includes(e.code)) throw e;
      failure = e;
      if (!json) io.stderr(`could not read the upgrade status (${p(e.message)}); trying again...\n`);
    }
    const pause = Math.floor(Math.min(POLL_MS, deadline - now()));
    if (pause > 0) await io.sleep(pause);
  }
  if (!last) {
    throw new DalmatianError(failure?.code ?? "unavailable", `could not read the upgrade status before the 15 minutes ran out `
      + `(${p(failure?.message ?? "no response")}); the upgrade may still finish; run: dalmatian upgrade status${t} --wait`);
  }
  return { s: last, timedOut: true, ...(failure && { readError: failure.message }) };
}

/** The API's refusals and lost answers, with the next step a person or an agent can take. */
function explain(e: DalmatianError, t: string): DalmatianError {
  const state = e.details?.state;
  const check = `check with: dalmatian upgrade status${t}`;
  if (e.code === "already_subscribed") {
    return new DalmatianError(e.code, "the team already has a paid subscription; to cancel it, update the card or see invoices, "
      + `run: dalmatian billing${t}; changing plans is not offered yet`, e.details);
  }
  if (e.code === "validation_failed") {
    // The request carries only the plan, so the API refused the plan: point at the listing.
    return new DalmatianError(e.code, `${e.message}; to see the plans, run: dalmatian plans`, e.details);
  }
  if (e.code === "upgrade_in_progress") {
    const what = typeof state === "string" ? `an upgrade for this team is already ${p(state)}` : "another upgrade for this team is starting";
    return new DalmatianError(e.code, `${what}; run: dalmatian upgrade status${t} --wait`, e.details);
  }
  if (e.http?.status === 503 && e.http.code === "internal" && e.message === BILLING_OFF) {
    // The API's explicit refusal, made before it stores anything or calls Stripe: this request started no upgrade.
    // The same words in any other answer (a gateway's 502, another code) prove nothing, so they stay outcome_unknown.
    return new DalmatianError(e.code, `upgrades are not available on this deployment (${BILLING_OFF}); no upgrade was started `
      + "and the plan is unchanged", { ...e.details, reason: "billing_disabled" });
  }
  if (e.code === "unavailable" || e.code === "internal") {
    // A timeout, a network error or a 5xx: the request may have started an upgrade, or another may have settled.
    return new DalmatianError(e.code, `the upgrade request did not complete (${p(e.message || "no answer")}), so whether an `
      + `upgrade started is not known; ${check} before trying again`, { ...e.details, reason: "outcome_unknown" });
  }
  return e;
}

/** The team the `--team` and `--file` values select, and its API path. */
async function target(io: Io, values: { team?: string; file?: string }): Promise<{ base: string; team: string; t: string }> {
  const base = await teamPath(io, values);
  return { base, team: decodeURIComponent(base.slice(base.lastIndexOf("/") + 1)), t: teamTarget(values) };
}

/**
 * `dalmatian upgrade` with no --plan: print the plans and exit 2 (usage) without starting anything, so a checkout is
 * always an explicit choice. With --json the plans are in error.details.plans.
 */
async function choose(io: Io, values: { team?: string; file?: string }, json: boolean): Promise<never> {
  // The stored sign-up's token reaches its unclaimed team only, which no plan can be bought for.
  if (signupInUse(io)) throw new DalmatianError("usage", `no upgrade was started: ${CLAIM_FIRST}`);
  const t = teamTarget(values);
  let list: Awaited<ReturnType<typeof readPlans>>;
  try {
    list = await readPlans(io);
  } catch (e) {
    // Signed out keeps exit 10, so the skills send the user to sign in. Any other failure still answers the missing
    // --plan (exit 2): the guidance matters more than the listing, and nothing was started either way.
    if (!(e instanceof DalmatianError) || e.code === "unauthorized") throw e;
    throw new DalmatianError("usage", `choose a plan: no upgrade was started; re-run with --plan <plan>${t}; the plans could `
      + `not be read (${p(e.message || "no answer")}), so try dalmatian plans again shortly to see them`,
      { reason: "plans_unavailable" });
  }
  if (list === null) {
    throw new DalmatianError("usage", "choose a plan: re-run with --plan <plan>; this deployment's API does not list plans yet "
      + `(GET /v1/plans answered 404), and until it does the paid plan is pro: dalmatian upgrade --plan pro${t}`);
  }
  if (!json) io.stdout(plansTable(list, t) + "\n");
  const names = list.filter((x) => x.purchasable).map((x) => p(x.plan));
  throw new DalmatianError("usage", `choose a plan: no upgrade was started; re-run with --plan <plan>, such as: `
    + `dalmatian upgrade --plan ${names[0] ?? "<plan>"}${t}`, { plans: list });
}

/**
 * Refuses a --plan the catalogue does not sell, before any checkout starts, with the same exit status (16,
 * validation_failed) the API's own refusal has. An API without GET /v1/plans leaves the check to POST /upgrade.
 */
async function checkPlan(io: Io, plan: string): Promise<void> {
  let list: Awaited<ReturnType<typeof readPlans>>;
  try {
    list = await readPlans(io);
  } catch (e) {
    // Signed out or a rejected token: the usual message and exit status, which the skills hand to dalmatian-setup.
    if (!(e instanceof DalmatianError) || e.code === "unauthorized") throw e;
    // Read before the upgrade request, so unlike a lost upgrade answer this one certainly started nothing.
    throw new DalmatianError(e.code, `could not read the plans (${p(e.message || "no answer")}), so no upgrade was started; `
      + "try again shortly", { ...e.details, reason: "plans_unavailable" });
  }
  if (list === null) return;
  const buyable = list.filter((x) => x.purchasable).map((x) => x.plan);
  if (buyable.includes(plan)) return;
  const why = list.some((x) => x.plan === plan) ? `plan ${p(plan)} cannot be bought` : `there is no plan ${p(plan)}`;
  throw new DalmatianError("validation_failed", `${why}; choose one of: ${buyable.map(p).join(", ") || "none"}; `
    + "to see the plans, run: dalmatian plans", { plan, purchasable: buyable });
}

async function start(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, plan: { type: "string" }, start: { type: "boolean" } }, allowPositionals: false });
  const plan = values.plan;
  if (plan === undefined) return choose(io, values, json);
  if (!plan.trim()) throw new DalmatianError("usage", "--plan needs a plan name; to see the plans, run: dalmatian plans");
  await checkPlan(io, plan);
  const { base, team, t } = await target(io, values);
  let u: Upgrade | undefined;
  for (let i = 0; !u; i++) {
    try {
      u = await api<Upgrade>(io, "POST", `${base}/upgrade`, { body: { plan } });
    } catch (e) {
      if (!(e instanceof DalmatianError)) throw e;
      if (e.code === "upgrade_in_progress" && e.details?.state === "reserving" && i < RESERVING_RETRIES) {
        await io.sleep(RESERVING_WAIT_MS);
        continue;
      }
      // An unclaimed account is refused whatever the plan, and the API's message names dalmatian claim: no plans hint.
      if (e.code === "validation_failed" && isSignupTeam(io, team)) throw e;
      throw explain(e, t);
    }
  }
  const attempt = u;
  // A webhook can move the attempt before the route stores its Checkout response; then there may be no link to show.
  const open = attempt.state === "pending" && !linkExpired(attempt);
  emit(io, json, { team, ...withLink(attempt) }, () => !open ? stateText(attempt, t)
    : linkText(team, attempt) + (values.start ? `\nTo follow the payment, run: dalmatian upgrade status${t} --wait` : ""));
  if (values.start) return;
  const f = await follow(io, base, t, json);
  const price = await priceFor(io, f.s);
  emit(io, json, followedJson(team, f, price), () => describe(team, f, t, price));
}

async function status(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, wait: { type: "boolean" } }, allowPositionals: false });
  const { base, team, t } = await target(io, values);
  if (values.wait) {
    const f = await follow(io, base, t, json);
    const price = await priceFor(io, f.s);
    emit(io, json, followedJson(team, f, price), () => describe(team, f, t, price));
  } else {
    const s = await api<UpgradeStatus>(io, "GET", `${base}/upgrade`);
    const price = await priceFor(io, s);
    emit(io, json, statusJson(team, s, price), () => describe(team, { s, timedOut: false }, t, price));
  }
}

export async function upgrade(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "status") await status(io, rest, json);
  else if (sub === undefined || sub.startsWith("-")) await start(io, args, json);
  else throw new DalmatianError("usage", USAGE);
}

/** The portal's refusals and failures, with the next step that applies. */
function explainPortal(io: Io, e: DalmatianError): DalmatianError {
  if (e.code === "validation_failed" && io.env.DALMATIAN_TOKEN) {
    // The team token wins over a stored login for as long as DALMATIAN_TOKEN is set, so signing in alone changes nothing.
    return new DalmatianError(e.code, `${e.message}; DALMATIAN_TOKEN is set, and the CLI uses it even after dalmatian login: `
      + "a team owner runs dalmatian billing in a shell where DALMATIAN_TOKEN is not set, signed in with dalmatian login", e.details);
  }
  if (e.code === "internal" && e.http?.status === 500) {
    // The API answers the same 500 for a portal that is not configured and for a Stripe call that failed.
    return new DalmatianError(e.code, `the billing portal could not be opened (${p(e.message)}): the deployment's portal may not `
      + "be set up, or a call to Stripe failed; no change was made; try again later, and if it keeps failing, report it with "
      + "dalmatian feedback", e.details);
  }
  return e;
}

/**
 * POST /billing-portal: a person's link to cancel, update the card or see invoices. Owners only; team tokens are
 * refused. `billing status` reads the plan and subscription instead, which any member or team token may do.
 */
export async function billing(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "status") return status(io, rest, json);
  if (sub !== undefined && !sub.startsWith("-")) throw new DalmatianError("usage", BILLING_USAGE);
  const { values } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: false });
  const { base, team } = await target(io, values);
  let r: { url: string };
  try {
    r = await api<{ url: string }>(io, "POST", `${base}/billing-portal`);
  } catch (e) {
    throw e instanceof DalmatianError ? explainPortal(io, e) : e;
  }
  emit(io, json, { team, ...r }, () => [
    `Open this link to manage team ${p(team)}'s subscription: cancel it, update the card or see invoices.`,
    `  ${p(r.url)}`,
    "It opens the team's Stripe billing account, so keep it to yourself.",
  ].join("\n"));
}
