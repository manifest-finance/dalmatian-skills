// Paid-plan upgrades as the API implements them, against an in-memory stand-in for Stripe. The rules
// mirror the API's billing store (the sync decision, reserve and pending actions), so the contract tests here are the
// acceptance suite for the real API. Left out, because only real Stripe and a real database need them: idempotency-key
// pruning, conditional-write retries and fences, and the refund half of a duplicate's cleanup (the mock records
// the duplicate and cancels it; it does not refund).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors.js";

export type UpgradeState = "reserving" | "pending" | "processing" | "complete" | "failed" | "expired" | "abandoned" | "duplicate";
const NON_TERMINAL: UpgradeState[] = ["reserving", "pending", "processing"];
const isTerminal = (s: UpgradeState) => !NON_TERMINAL.includes(s);

/** The paid plans, as in the API. The limits are placeholders until pricing is decided. */
export const CATALOGUE: Record<string, { limit: number | null; lookup_key: string }> = {
  pro: { limit: 100, lookup_key: "pro_monthly" },
};
/** Every plan GET /v1/plans lists, in the API's order: `personal` (nobody buys it) and then the paid plans. */
export const PLAN_ORDER = ["personal", ...Object.keys(CATALOGUE)];
export const PERSONAL_LIMIT = 10;

/** A Stripe Price's recurring amount, as GET /v1/prices?lookup_keys[] returns it (the fields the listing shows). */
export interface FakePrice {
  /** null for a price with no flat amount, such as a tiered price (Stripe then sets unit_amount_decimal or tiers). */
  unit_amount: number | null;
  currency: string;
  /** null for a one-time price. */
  recurring: { interval: "day" | "week" | "month" | "year"; interval_count: number } | null;
}

/** The subscribed webhook events; any other type is answered 200 and changes nothing. */
const SUBSCRIBED_EVENTS = new Set([
  "checkout.session.completed", "checkout.session.expired",
  "checkout.session.async_payment_succeeded", "checkout.session.async_payment_failed",
  "customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted",
  "customer.subscription.paused", "customer.subscription.resumed",
  "invoice.paid", "invoice.payment_failed",
  "refund.updated", "refund.failed",
]);

export interface MockAttempt {
  id: string; state: UpgradeState; plan: string; session_id: string | null; url: string | null;
  expires_at: string | null; subscription_id: string | null; reserved_at: number; created_by: string;
}
/** A takeover's follow-up, kept until it is carried out. */
export type PendingAction =
  | { kind: "expire_session"; attempt_id: string; session_id: string | null }
  | { kind: "cancel_subscription"; subscription_id: string };
export interface MockBilling {
  customer_id: string; owner_subscription_id: string | null; owner_status: string | null;
  /** The owner's catalogue plan and the end of its paid period (epoch ms), as of the last sync. */
  owner_plan: string | null; current_period_end: number | null;
  /** When a cancellation scheduled in Stripe ends the owner (epoch ms), as of the last sync; null when none is. */
  cancels_at: number | null;
  /** The team's plan and limit before the owner took over, recorded at takeover; null until then. */
  base_plan: string | null; base_limit: number | null; current_attempt_id: string | null;
  attempts: Record<string, MockAttempt>;
  pending_actions: PendingAction[];
  /** Subscriptions recorded as duplicates (their cleanup rows). Such a subscription never takes ownership. */
  duplicates: string[];
}
interface BillingTeam { slug: string; plan: string; limit: number | null; billing?: MockBilling }

export interface FakeSession {
  id: string; status: "open" | "complete" | "expired"; payment_status: "paid" | "unpaid";
  customer: string; plan: string; metadata: { team: string; attempt_id: string };
  /** Epoch ms. */
  created: number; expires_at: number; subscription: string | null;
}
export interface FakeSubscription {
  id: string; status: string; customer: string; plan: string; metadata: { team: string; attempt_id: string };
  /** Epoch ms; the end of the period paid for. */
  current_period_end: number;
  /** Epoch ms; when a scheduled cancellation ends the subscription, or null when none is scheduled. */
  cancel_at: number | null;
}

/** The parts of Stripe the flow touches. Tests drive it as the person on the hosted page, as Stripe's clock, and as a failing provider. */
export class FakeStripe {
  sessions = new Map<string, FakeSession>();
  subscriptions = new Map<string, FakeSubscription>();
  /** Create calls to refuse: "fail" creates nothing; "lost" creates the session but loses the response. */
  createFailures: ("fail" | "lost")[] = [];
  /** Subscriptions whose cancellation Stripe refuses, so a cleanup or takeover cancellation stays unfinished. */
  refuseCancel = new Set<string>();
  /**
   * Billing Portal configurations marked for the API's use. The route opens a portal only when
   * exactly one exists; with none or several it answers 500 and never falls back to the account's default.
   */
  portalConfigurations = 1;
  /**
   * Active prices by lookup_key. The amounts are placeholders. Delete one to model a plan with no active price.
   */
  prices = new Map<string, FakePrice>([["pro_monthly", { unit_amount: 9900, currency: "usd", recurring: { interval: "month", interval_count: 1 } }]]);
  /** True makes every price lookup fail, as a Stripe outage would. */
  failPrices = false;
  /** GET /v1/prices?lookup_keys[]=key&active=true: the price, or null when none is active. Throws when Stripe fails. */
  priceFor(lookupKey: string): FakePrice | null {
    if (this.failPrices) throw new Error("stripe: price lookup failed");
    return this.prices.get(lookupKey) ?? null;
  }
  /** Runs after a session is created and before the route stores the response: the early-webhook window. */
  onCreate: ((s: FakeSession) => void) | null = null;

  /** Create with Idempotency-Key checkout-<attempt id>: a retry replays the session the first call created. */
  createSession(key: string, params: Omit<FakeSession, "id" | "status" | "payment_status" | "subscription">): FakeSession {
    const failure = this.createFailures.shift();
    if (failure === "fail") throw new Error("stripe: create failed");
    // The API creates the session in mode=subscription with the plan's price as the only line item, and Stripe
    // refuses that mode without a recurring price (an invalid_request_error, which is not retried). No session exists.
    const price = Object.hasOwn(CATALOGUE, params.plan) ? this.prices.get(CATALOGUE[params.plan].lookup_key) : undefined;
    if (price && !price.recurring) throw new Error("stripe: mode subscription needs at least one recurring price");
    let s = [...this.sessions.values()].find((x) => x.metadata.attempt_id === key);
    if (!s) {
      s = { ...params, id: "cs_test_" + randomBytes(12).toString("hex"), status: "open", payment_status: "unpaid", subscription: null };
      this.sessions.set(s.id, s);
    }
    if (failure === "lost") throw new Error("stripe: response lost");
    this.onCreate?.(s);
    return s;
  }
  /** List the Customer's sessions created at or after `since`, as recovery does (GET /v1/checkout/sessions?customer&created[gte]). */
  listSessions(customer: string, since: number): FakeSession[] {
    return [...this.sessions.values()].filter((s) => s.customer === customer && s.created >= since);
  }
  /** The person pays the session: it completes and creates its subscription. Returns the subscription id. */
  complete(sessionId: string, o: { paid?: boolean; status?: string; periodEnd?: number } = {}): string {
    const s = this.mustSession(sessionId);
    if (s.status !== "open") throw new Error(`session ${sessionId} is ${s.status}`);
    const sub: FakeSubscription = {
      id: "sub_" + randomBytes(8).toString("hex"), status: o.status ?? "active", customer: s.customer,
      plan: s.plan, metadata: { ...s.metadata }, current_period_end: o.periodEnd ?? s.created + 30 * 86_400_000,
      cancel_at: null,
    };
    this.subscriptions.set(sub.id, sub);
    s.status = "complete";
    s.payment_status = o.paid === false ? "unpaid" : "paid";
    s.subscription = sub.id;
    return sub.id;
  }
  /** Stripe expires the session; only an open one can expire. Returns the session as it now is. */
  expire(sessionId: string): FakeSession {
    const s = this.mustSession(sessionId);
    if (s.status === "open") s.status = "expired";
    return s;
  }
  /** DELETE /v1/subscriptions/{id}; true once the subscription is canceled. */
  cancel(subscriptionId: string): boolean {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub || this.refuseCancel.has(subscriptionId)) return false;
    sub.status = "canceled";
    return true;
  }
  setStatus(subscriptionId: string, status: string): void {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub) throw new Error(`unknown subscription ${subscriptionId}`);
    sub.status = status;
  }
  /** The person cancels in the portal, which schedules the end at the period's end; `false` undoes the cancellation. */
  cancelAtPeriodEnd(subscriptionId: string, cancel = true): void {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub) throw new Error(`unknown subscription ${subscriptionId}`);
    sub.cancel_at = cancel ? sub.current_period_end : null;
  }
  private mustSession(id: string): FakeSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`unknown session ${id}`);
    return s;
  }
}

/** A Stripe-Signature header value for a payload, as Stripe computes it over the exact bytes. */
export function signStripe(secret: string, payload: string | Buffer, t: number = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.`).update(payload).digest("hex")}`;
}

const TOLERANCE_SECONDS = 300;
/** HMAC-SHA256 over "<t>." and the raw body bytes, compared in constant time with every v1, 300 s tolerance. */
function verifySignature(secret: string, header: string | undefined, payload: Buffer, nowMs: number): boolean {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string | undefined]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.`).update(payload).digest();
  return parts.filter(([k, v]) => k === "v1" && v !== undefined && /^[0-9a-f]{64}$/.test(v))
    .some(([, v]) => timingSafeEqual(expected, Buffer.from(v!, "hex")));
}

const live = (status: string | null | undefined) => status === "active" || status === "trialing" || status === "past_due";
/** The owner subscription's billing state, or null when no subscription ever owned the team. */
const subscriptionView = (b: MockBilling | undefined) => b?.owner_subscription_id && b.owner_status ? {
  plan: b.owner_plan, status: b.owner_status,
  current_period_end: b.current_period_end === null ? null : new Date(b.current_period_end).toISOString(),
  cancels_at: b.cancels_at === null ? null : new Date(b.cancels_at).toISOString(),
  renews: (b.owner_status === "active" || b.owner_status === "trialing") && b.cancels_at === null,
} : null;
const view = (a: MockAttempt) => ({ upgrade_id: a.id, plan: a.plan, url: a.url, expires_at: a.expires_at, state: a.state });
const inProgress = (a: MockAttempt | null, retryAfter?: number) => new ApiError(
  "upgrade_in_progress",
  a ? `an upgrade is already ${a.state} for this team` : "another request is starting an upgrade for this team",
  a ? { upgrade_id: a.id, state: a.state } : undefined,
  retryAfter === undefined ? undefined : { "retry-after": String(retryAfter) });
const sameAction = (a: PendingAction, b: PendingAction) => a.kind === b.kind && (a.kind === "cancel_subscription"
  ? a.subscription_id === (b as typeof a).subscription_id
  : a.attempt_id === (b as typeof a).attempt_id && a.session_id === (b as typeof a).session_id);

/**
 * The message the API answers POST /upgrade with, as a 503 internal, on a deployment with no Stripe configuration.
 */
export const BILLING_OFF_MESSAGE = "billing is not configured on this deployment";

/** `enabled` false is the API with no Stripe configuration: no route reaches Stripe. */
export function createBilling(o: {
  stripe: FakeStripe; secret: string; now: () => number; findTeam: (slug: string) => BillingTeam | undefined; enabled?: () => boolean;
}) {
  const { stripe, now } = o;
  const enabled = o.enabled ?? (() => true);
  const current = (b: MockBilling | undefined) => b?.current_attempt_id ? b.attempts[b.current_attempt_id] : undefined;
  const checkoutUrl = (sessionId: string) => `https://checkout.stripe.com/c/pay/${sessionId}`;
  const stale = (a: MockAttempt) => now() - a.reserved_at > 60_000;
  /** The attempt's session: by its stored id, else by lookup scoped to the team's Customer and the reservation time. */
  const sessionOf = (b: MockBilling, a: MockAttempt) => a.session_id
    ? stripe.sessions.get(a.session_id)
    : stripe.listSessions(b.customer_id, a.reserved_at - 60_000).find((s) => s.metadata.attempt_id === a.id);

  /** The team's billing item and its Customer, created by the first upgrade. */
  function ensureBilling(t: BillingTeam): MockBilling {
    t.billing ??= {
      customer_id: "cus_" + randomBytes(8).toString("hex"), owner_subscription_id: null, owner_status: null,
      owner_plan: null, current_period_end: null, cancels_at: null,
      base_plan: null, base_limit: null, current_attempt_id: null, attempts: {}, pending_actions: [], duplicates: [],
    };
    return t.billing;
  }

  /** The ownership rule, as in the API: one sync of S, deciding from S's current state in Stripe. */
  function sync(subscriptionId: string): void {
    const s = stripe.subscriptions.get(subscriptionId);
    const t = s ? o.findTeam(s.metadata.team) : undefined;
    if (!s || !t?.billing) return;
    const b = t.billing;
    // Step 1: resume an unfinished duplicate cleanup first.
    if (b.duplicates.includes(s.id) && s.status !== "canceled") stripe.cancel(s.id);
    const aS = Object.hasOwn(b.attempts, s.metadata.attempt_id) ? b.attempts[s.metadata.attempt_id] : undefined;
    const move = (from: UpgradeState[], to: UpgradeState) => {
      if (aS && from.includes(aS.state)) { aS.state = to; aS.subscription_id = s.id; }
    };
    const setPlan = (plan: string, limit: number | null) => { t.plan = plan; t.limit = limit; };
    // 1. S is the owner: record its status; the plan follows the plan-state mapping.
    if (b.owner_subscription_id === s.id) {
      b.owner_status = s.status;
      b.current_period_end = s.current_period_end;
      b.cancels_at = s.cancel_at;
      if (s.status === "active" || s.status === "trialing") setPlan(s.plan, CATALOGUE[s.plan].limit);
      else if (s.status !== "past_due" && b.base_plan !== null) setPlan(b.base_plan, b.base_limit);
      return;
    }
    const paid = [...stripe.sessions.values()].find((x) => x.subscription === s.id)?.payment_status === "paid";
    // 2a-c. S is not the owner and cannot take over; entitlements do not change.
    if (s.status === "incomplete" || (live(s.status) && !paid)) return move(["reserving", "pending"], "processing");
    if (!live(s.status)) return move(NON_TERMINAL, "failed");
    // A former owner whose cancellation from a takeover is still pending is treated as 2c until it runs.
    if (b.pending_actions.some((a) => a.kind === "cancel_subscription" && a.subscription_id === s.id)) return;
    const ownerLive = b.owner_subscription_id !== null && live(b.owner_status);
    if (!ownerLive && !b.duplicates.includes(s.id)) {
      // 2d. Takeover. The team is at its base while no owner is live, so its current plan is the base.
      const previous = b.owner_subscription_id, previousStatus = b.owner_status;
      b.base_plan = t.plan;
      b.base_limit = t.limit;
      b.owner_subscription_id = s.id;
      b.owner_status = s.status;
      b.owner_plan = s.plan;
      b.current_period_end = s.current_period_end;
      b.cancels_at = s.cancel_at;
      setPlan(s.plan, CATALOGUE[s.plan].limit);
      move(NON_TERMINAL, "complete");
      // Follow-ups are recorded with the commit, from the committed state, and carried out afterwards.
      const actions: PendingAction[] = [];
      if (previous !== null && (previousStatus === "unpaid" || previousStatus === "paused")) {
        actions.push({ kind: "cancel_subscription", subscription_id: previous });
      }
      const c = current(b);
      if (c && c !== aS && (c.state === "reserving" || c.state === "pending")) {
        actions.push({ kind: "expire_session", attempt_id: c.id, session_id: c.session_id });
      }
      for (const a of actions) if (!b.pending_actions.some((x) => sameAction(a, x))) b.pending_actions.push(a);
      return;
    }
    // 2e. Duplicate: live and paid while the owner is live, or already recorded as one. Record it, then clean up.
    if (!b.duplicates.includes(s.id)) b.duplicates.push(s.id);
    move(NON_TERMINAL, "duplicate");
    stripe.cancel(s.id);
  }

  /**
   * Expires an attempt's session under the route's rules: only Stripe's answer moves the attempt. "expired": Stripe
   * expired it; "paid": it completed first, so the attempt is processing and its subscription synced; "unresolved":
   * no session was found, and the attempt is left as it is.
   */
  function expireAttempt(b: MockBilling, a: MockAttempt): "expired" | "paid" | "unresolved" {
    const found = sessionOf(b, a);
    if (!found) return "unresolved";
    const s = stripe.expire(found.id);
    a.session_id = s.id;
    if (s.status === "complete") { a.state = "processing"; sync(s.subscription!); return "paid"; }
    a.state = "expired";
    return "expired";
  }

  /** Carries out pending takeover follow-ups; one that cannot finish yet stays pending for the next sync. */
  let running = false;
  function runActions(b: MockBilling): void {
    if (running) return;
    running = true;
    try {
      for (const action of [...b.pending_actions]) {
        let done: boolean;
        if (action.kind === "cancel_subscription") done = stripe.cancel(action.subscription_id);
        else {
          const a = Object.hasOwn(b.attempts, action.attempt_id) ? b.attempts[action.attempt_id] : undefined;
          // Only a reserving or pending attempt has a link to expire; an attempt already past them needs nothing.
          done = !a || (a.state !== "reserving" && a.state !== "pending") || expireAttempt(b, a) !== "unresolved";
        }
        if (done) b.pending_actions = b.pending_actions.filter((x) => !sameAction(x, action));
      }
    } finally { running = false; }
  }
  /** A sync and then the follow-ups it, or an earlier sync, left pending. */
  function settle(subscriptionId: string): void {
    sync(subscriptionId);
    const team = o.findTeam(stripe.subscriptions.get(subscriptionId)?.metadata.team ?? "");
    if (team?.billing) runActions(team.billing);
  }

  /** Recovery of a stale reservation by looking its session up in Stripe; it never creates a session. */
  function recover(b: MockBilling, a: MockAttempt): void {
    const s = sessionOf(b, a);
    if (!s) { a.state = "abandoned"; return; }
    a.session_id = s.id;
    if (s.status === "open") {
      Object.assign(a, { state: "pending", url: checkoutUrl(s.id), expires_at: new Date(s.expires_at).toISOString() });
    } else if (s.status === "complete") { a.state = "processing"; settle(s.subscription!); }
    else a.state = "expired";
  }

  /** The reservation transaction: refused while a live subscription owns the team or the current attempt is open. */
  function reserve(t: BillingTeam, b: MockBilling, plan: string, principal: string): MockAttempt | "blocked" {
    const c = current(b);
    if ((b.owner_subscription_id !== null && live(b.owner_status)) || (c && !isTerminal(c.state))) return "blocked";
    const a: MockAttempt = {
      id: "upg_" + randomBytes(12).toString("hex"), state: "reserving", plan, session_id: null, url: null,
      expires_at: null, subscription_id: null, reserved_at: now(), created_by: principal,
    };
    b.attempts[a.id] = a;
    b.current_attempt_id = a.id;
    return a;
  }

  function start(t: BillingTeam, body: any, principal: string): { status: number; body: unknown } {
    const { plan, ...extra } = body ?? {};
    if (typeof plan !== "string" || !Object.hasOwn(CATALOGUE, plan)) {
      throw new ApiError("validation_failed", `plan must be one of ${Object.keys(CATALOGUE).join(", ")}`);
    }
    if (Object.keys(extra).length) throw new ApiError("validation_failed", `unknown field ${Object.keys(extra)[0]}`);
    // Checked before anything is stored or Stripe is called, so a refused request leaves no Customer or attempt behind.
    if (!enabled()) return { status: 503, body: { error: { code: "internal", message: BILLING_OFF_MESSAGE } } };
    const b = ensureBilling(t);
    let reserved: MockAttempt | undefined;
    // Steps 2 to 6; a reservation that fails goes back to step 2 once, then answers upgrade_in_progress.
    for (let round = 0; round < 2 && !reserved; round++) {
      if (b.owner_subscription_id !== null && live(b.owner_status)) {
        // The API's wording; the CLI prints its own.
        throw new ApiError("already_subscribed", "the team already has a live subscription; change or cancel it through POST /billing-portal");
      }
      for (let pass = 0; pass < 2; pass++) {
        const c = current(b);
        if (!c || isTerminal(c.state)) break;
        if (c.state === "pending") {
          if (c.plan === plan && Date.parse(c.expires_at!) - now() > 5 * 60_000) return { status: 201, body: view(c) };
          const r = expireAttempt(b, c);
          runActions(b);
          // Paid before it could be expired: answer with that attempt (synced, so possibly complete), never a new one.
          if (r !== "expired") throw inProgress(c);
          break;
        }
        if (c.state === "processing") throw inProgress(c);
        if (!stale(c)) throw inProgress(c, 2);
        recover(b, c);   // then decide again from its new state, once only
      }
      // The API looks the price up by lookup_key just before reserving; without an active price the plan cannot
      // be bought yet, and nothing is reserved (src/billing/upgrade.ts). GET /v1/plans shows that plan's price as null.
      let price: FakePrice | null;
      try { price = stripe.priceFor(CATALOGUE[plan].lookup_key); } catch {
        return { status: 503, body: { error: { code: "internal", message: "could not look up the plan's price; try again shortly" } } };
      }
      if (!price) return { status: 503, body: { error: { code: "internal", message: `plan ${plan} cannot be bought yet` } } };
      const r = reserve(t, b, plan, principal);
      if (r !== "blocked") reserved = r;
    }
    if (!reserved) throw inProgress(null);
    const a = reserved;
    const params = {
      customer: b.customer_id, plan, metadata: { team: t.slug, attempt_id: a.id }, created: a.reserved_at,
      expires_at: a.reserved_at + 3600_000,
    };
    // Step 7: at most three create calls with the same frozen request and idempotency key.
    let session: FakeSession | undefined;
    for (let i = 0; i < 3 && !session; i++) {
      try { session = stripe.createSession(a.id, params); } catch { /* retried; recovery settles it if all fail */ }
    }
    if (!session) return { status: 503, body: { error: { code: "internal", message: "could not create the Checkout Session; try again shortly" } } };
    // Step 8: reserving -> pending, unless a webhook moved the attempt first; then it is returned as it is.
    if (a.state === "reserving") {
      Object.assign(a, { state: "pending", session_id: session.id, url: checkoutUrl(session.id), expires_at: new Date(session.expires_at).toISOString() });
    }
    return { status: 201, body: view(a) };
  }

  function status(t: BillingTeam): { status: number; body: unknown } {
    const b = t.billing;
    const c = current(b);
    // Without Stripe the attempt is reported as stored: never expired from the clock alone.
    if (!enabled()) { /* nothing to ask */ }
    else if (b && c?.state === "pending" && Date.parse(c.expires_at!) <= now()) {
      // Never from the clock alone: ask Stripe what became of the session.
      const s = sessionOf(b, c);
      if (s?.status === "expired") c.state = "expired";
      else if (s?.status === "complete") { c.state = "processing"; settle(s.subscription!); }
    } else if (b && c?.state === "reserving" && stale(c)) recover(b, c);
    return { status: 200, body: { upgrade: c ? view(c) : null, plan: t.plan, limit: t.limit, subscription: subscriptionView(b) } };
  }

  function portal(t: BillingTeam): { status: number; body: unknown } {
    // The Customer is created by the first upgrade; before that there is nothing to manage.
    if (!t.billing) throw new ApiError("validation_failed", "the team has no billing account yet; start an upgrade first");
    // An unconfigured deployment, or anything but exactly one marked portal configuration, is the API's
    // unhandled-error answer: 500 internal "internal error". No portal session is created.
    if (!enabled() || stripe.portalConfigurations !== 1) throw new ApiError("internal", "internal error");
    return { status: 200, body: { url: `https://billing.stripe.com/p/session/test_${randomBytes(12).toString("hex")}` } };
  }

  function webhook(raw: Buffer, signature: string | undefined): { status: number; body?: unknown } {
    if (!verifySignature(o.secret, signature, raw, now())) return { status: 400 };
    let event: any;
    try { event = JSON.parse(raw.toString("utf8")); } catch { return { status: 400 }; }
    const obj = event?.data?.object ?? {};
    const type = String(event?.type ?? "");
    if (!SUBSCRIBED_EVENTS.has(type)) return { status: 200 };
    if (type === "checkout.session.expired") {
      const t = typeof obj.metadata?.team === "string" ? o.findTeam(obj.metadata.team) : undefined;
      const id = obj.metadata?.attempt_id;
      const a = t?.billing && typeof id === "string" && Object.hasOwn(t.billing.attempts, id) ? t.billing.attempts[id] : undefined;
      if (a && (a.state === "reserving" || a.state === "pending")) a.state = "expired";
    } else if (type.startsWith("checkout.session.") || type.startsWith("invoice.")) {
      if (typeof obj.subscription === "string") settle(obj.subscription);
    } else if (type.startsWith("customer.subscription.")) {
      if (typeof obj.id === "string") settle(obj.id);
    }
    // refund.* only reopens a duplicate's cleanup in the API; the mock has no refunds to reopen.
    return { status: 200 };
  }

  /**
   * GET /v1/plans: the catalogue with each paid plan's price read from Stripe by its lookup_key. A price that cannot be
   * read (billing off, no active price, a failed call) is null; the listing itself never fails for it.
   */
  function plans(): { status: number; body: unknown } {
    const priceOf = (lookupKey: string) => {
      if (!enabled()) return null;
      let p: FakePrice | null;
      try { p = stripe.priceFor(lookupKey); } catch { return null; }
      // An active price the listing cannot state as a flat recurring amount is shown as null. A recurring one with no
      // flat amount (tiered, metered) still checks out, since the upgrade route reads only its id; a one-time price
      // does not, because Stripe refuses it in subscription-mode Checkout (createSession above).
      if (!p || p.unit_amount === null || !p.recurring) return null;
      return { amount: p.unit_amount, currency: p.currency, interval: p.recurring.interval, interval_count: p.recurring.interval_count };
    };
    return { status: 200, body: { plans: PLAN_ORDER.map((id) => Object.hasOwn(CATALOGUE, id)
      ? { plan: id, limit: CATALOGUE[id].limit, purchasable: true, price: priceOf(CATALOGUE[id].lookup_key) }
      : { plan: id, limit: PERSONAL_LIMIT, purchasable: false, price: null }) } };
  }

  /** The team's subscriptions that Stripe does not report as ended: an unpaid or paused one still counts. */
  const unended = (t: BillingTeam): string[] => [...stripe.subscriptions.values()]
    .filter((s) => s.customer === t.billing?.customer_id && s.metadata.team === t.slug && !["canceled", "incomplete_expired"].includes(s.status))
    .map((s) => s.id);
  /** Account and team deletion: cancels them at once, with no refund, and records it. */
  const endAll = (t: BillingTeam): void => { for (const id of unended(t)) { stripe.cancel(id); settle(id); } };
  /** Whether an upgrade of the team is still under way. */
  const upgrading = (t: BillingTeam): boolean => { const c = current(t.billing); return c !== undefined && !isTerminal(c.state); };

  return { start, status, portal, webhook, plans, unended, endAll, upgrading, enabled };
}
