// Paid-plan upgrades as lookout-api ADR-0009 specifies them, against an in-memory stand-in for Stripe.
// The mock keeps the ADR's attempt states, transition guards and ownership rule, so the contract tests here are
// the acceptance suite for the real API. It leaves out what only matters against real Stripe: idempotency keys,
// conditional writes, retries, and the duplicate cleanup's refund steps (a duplicate is canceled at once).
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { ApiError } from "./errors.js";

export type UpgradeState = "reserving" | "pending" | "processing" | "complete" | "failed" | "expired" | "abandoned" | "duplicate";
const OPEN_STATES: UpgradeState[] = ["reserving", "pending", "processing"];
const TERMINAL = new Set<UpgradeState>(["complete", "failed", "expired", "abandoned", "duplicate"]);

/** The paid plans. Limits are placeholders until pricing is decided, as in lookout-api's src/domain/plans.ts. */
export const CATALOGUE: Record<string, { limit: number | null; lookup_key: string }> = {
  pro: { limit: 100, lookup_key: "lookout_pro_monthly" },
};

export interface MockAttempt {
  id: string; state: UpgradeState; plan: string; session_id: string | null; url: string | null;
  expires_at: string | null; subscription_id: string | null; reserved_at: number; created_by: string;
}
export interface MockBilling {
  customer_id: string; owner_subscription_id: string | null; owner_status: string | null;
  base_plan: string; base_limit: number | null; current_attempt_id: string | null;
  attempts: Record<string, MockAttempt>;
  /** Subscriptions found to be duplicates, canceled in the fake Stripe. */
  duplicates: string[];
}
interface BillingTeam { slug: string; plan: string; limit: number | null; billing?: MockBilling }

export interface FakeSession {
  id: string; status: "open" | "complete" | "expired"; payment_status: "paid" | "unpaid";
  customer: string; plan: string; metadata: { team: string; attempt_id: string }; expires_at: number;
  subscription: string | null;
}
export interface FakeSubscription { id: string; status: string; customer: string; plan: string; metadata: { team: string; attempt_id: string } }

/** The parts of Stripe the flow touches. Tests drive it as the person on the hosted page and as Stripe's clock would. */
export class FakeStripe {
  sessions = new Map<string, FakeSession>();
  subscriptions = new Map<string, FakeSubscription>();
  /** The person pays the session: it completes and creates its subscription. Returns the subscription id. */
  complete(sessionId: string, o: { paid?: boolean; status?: string } = {}): string {
    const s = this.mustSession(sessionId);
    if (s.status !== "open") throw new Error(`session ${sessionId} is ${s.status}`);
    const sub: FakeSubscription = {
      id: "sub_" + randomBytes(8).toString("hex"), status: o.status ?? "active", customer: s.customer,
      plan: s.plan, metadata: { ...s.metadata },
    };
    this.subscriptions.set(sub.id, sub);
    s.status = "complete";
    s.payment_status = o.paid === false ? "unpaid" : "paid";
    s.subscription = sub.id;
    return sub.id;
  }
  /** Stripe expires the session; only an open one can expire. */
  expire(sessionId: string): FakeSession {
    const s = this.mustSession(sessionId);
    if (s.status === "open") s.status = "expired";
    return s;
  }
  setStatus(subscriptionId: string, status: string): void {
    const sub = this.subscriptions.get(subscriptionId);
    if (!sub) throw new Error(`unknown subscription ${subscriptionId}`);
    sub.status = status;
  }
  private mustSession(id: string): FakeSession {
    const s = this.sessions.get(id);
    if (!s) throw new Error(`unknown session ${id}`);
    return s;
  }
}

/** A Stripe-Signature header value for a payload, as Stripe computes it. */
export function signStripe(secret: string, payload: string, t: number = Math.floor(Date.now() / 1000)): string {
  return `t=${t},v1=${createHmac("sha256", secret).update(`${t}.${payload}`).digest("hex")}`;
}

const TOLERANCE_SECONDS = 300;
function verifySignature(secret: string, header: string | undefined, payload: string, nowMs: number): boolean {
  if (!header) return false;
  const parts = header.split(",").map((p) => p.split("=", 2) as [string, string | undefined]);
  const t = Number(parts.find(([k]) => k === "t")?.[1]);
  if (!Number.isInteger(t) || Math.abs(nowMs / 1000 - t) > TOLERANCE_SECONDS) return false;
  const expected = createHmac("sha256", secret).update(`${t}.${payload}`).digest();
  return parts.filter(([k, v]) => k === "v1" && v !== undefined && /^[0-9a-f]{64}$/.test(v))
    .some(([, v]) => timingSafeEqual(expected, Buffer.from(v!, "hex")));
}

const live = (status: string | null | undefined) => status === "active" || status === "trialing" || status === "past_due";
const view = (a: MockAttempt) => ({ upgrade_id: a.id, plan: a.plan, url: a.url, expires_at: a.expires_at, state: a.state });
const inProgress = (a: MockAttempt, retryAfter?: number) => new ApiError(
  "upgrade_in_progress", `an upgrade is already ${a.state} for this team`, { upgrade_id: a.id, state: a.state },
  retryAfter === undefined ? undefined : { "retry-after": String(retryAfter) });

export function createBilling(o: { stripe: FakeStripe; secret: string; now: () => number; findTeam: (slug: string) => BillingTeam | undefined }) {
  const { stripe, now } = o;
  const current = (b: MockBilling | undefined) => b?.current_attempt_id ? b.attempts[b.current_attempt_id] : undefined;
  const sessionOf = (a: MockAttempt) => [...stripe.sessions.values()].find((s) => s.metadata.attempt_id === a.id);

  /** The team's billing item, with its Customer; created on first use, recording the plan to return to. */
  function ensureBilling(t: BillingTeam): MockBilling {
    t.billing ??= {
      customer_id: "cus_" + randomBytes(8).toString("hex"), owner_subscription_id: null, owner_status: null,
      base_plan: t.plan, base_limit: t.limit, current_attempt_id: null, attempts: {}, duplicates: [],
    };
    return t.billing;
  }

  /** Subscription sync: applies the subscription's current state under the ownership rule, never an event's contents. */
  function sync(subscriptionId: string): void {
    const s = stripe.subscriptions.get(subscriptionId);
    const t = s ? o.findTeam(s.metadata.team) : undefined;
    if (!s || !t?.billing) return;
    const b = t.billing;
    const aS = Object.hasOwn(b.attempts, s.metadata.attempt_id) ? b.attempts[s.metadata.attempt_id] : undefined;
    const move = (from: UpgradeState[], to: UpgradeState) => {
      if (aS && from.includes(aS.state)) { aS.state = to; aS.subscription_id = s.id; }
    };
    const paid = [...stripe.sessions.values()].find((x) => x.subscription === s.id)?.payment_status === "paid";
    // 1. S is the owner: record its status; the plan follows the plan-state mapping.
    if (b.owner_subscription_id === s.id) {
      b.owner_status = s.status;
      if (s.status === "active" || s.status === "trialing") { t.plan = s.plan; t.limit = CATALOGUE[s.plan].limit; }
      else if (s.status !== "past_due") { t.plan = b.base_plan; t.limit = b.base_limit; }
      return;
    }
    // 2a-c. S is not the owner and cannot take over; entitlements do not change.
    if (s.status === "incomplete" || (live(s.status) && !paid)) return move(["reserving", "pending"], "processing");
    if (!live(s.status)) return move(OPEN_STATES, "failed");
    // 2e. Live and paid while another live subscription owns the team: a duplicate, canceled (and refunded in the API).
    if (live(b.owner_status)) {
      move(OPEN_STATES, "duplicate");
      s.status = "canceled";
      b.duplicates.push(s.id);
      return;
    }
    // 2d. Takeover.
    const old = b.owner_subscription_id ? stripe.subscriptions.get(b.owner_subscription_id) : undefined;
    b.owner_subscription_id = s.id;
    b.owner_status = s.status;
    t.plan = s.plan;
    t.limit = CATALOGUE[s.plan].limit;
    move(OPEN_STATES, "complete");
    if (old && (old.status === "unpaid" || old.status === "paused")) old.status = "canceled";
    const c = current(b);
    if (c && c !== aS && c.state === "pending") expireAttempt(c);
  }

  /** Expires a pending attempt's session and records Stripe's final word. Returns true if it was paid first. */
  function expireAttempt(a: MockAttempt): boolean {
    const s = a.session_id ? stripe.expire(a.session_id) : undefined;
    if (s?.status === "complete") { a.state = "processing"; sync(s.subscription!); return true; }
    a.state = "expired";
    return false;
  }

  /** Recovery of a stale reservation by looking its session up in Stripe; it never creates a session. */
  function recover(a: MockAttempt): void {
    const s = sessionOf(a);
    if (!s) { a.state = "abandoned"; return; }
    a.session_id = s.id;
    if (s.status === "open") {
      a.state = "pending"; a.url = checkoutUrl(s.id); a.expires_at = new Date(s.expires_at).toISOString();
    } else if (s.status === "complete") { a.state = "processing"; sync(s.subscription!); }
    else a.state = "expired";
  }
  const stale = (a: MockAttempt) => now() - a.reserved_at > 60_000;
  const checkoutUrl = (sessionId: string) => `https://checkout.stripe.com/c/pay/${sessionId}`;

  function start(t: BillingTeam, body: any, principal: string): { status: number; body: unknown } {
    const { plan, ...extra } = body ?? {};
    if (typeof plan !== "string" || !Object.hasOwn(CATALOGUE, plan)) {
      throw new ApiError("validation_failed", `plan must be one of ${Object.keys(CATALOGUE).join(", ")}`);
    }
    if (Object.keys(extra).length) throw new ApiError("validation_failed", `unknown field ${Object.keys(extra)[0]}`);
    const b = ensureBilling(t);
    if (live(b.owner_status)) throw new ApiError("already_subscribed", "the team already has a live subscription; use the billing portal to change it");
    for (let pass = 0; pass < 2; pass++) {
      const c = current(b);
      if (!c || TERMINAL.has(c.state)) break;
      if (c.state === "pending") {
        if (c.plan === plan && Date.parse(c.expires_at!) - now() > 5 * 60_000) return { status: 201, body: view(c) };
        // Paid before it could be expired: answer with that attempt (synced, so possibly complete), never a new one.
        if (expireAttempt(c)) throw inProgress(c);
        break;
      }
      if (c.state === "processing") throw inProgress(c);
      if (!stale(c)) throw inProgress(c, 2);
      recover(c);   // then decide again from its new state, once only
    }
    const c = current(b);
    if (c && !TERMINAL.has(c.state)) throw inProgress(c);
    const at = now();
    const a: MockAttempt = {
      id: "upg_" + randomBytes(12).toString("hex"), state: "reserving", plan, session_id: null, url: null,
      expires_at: null, subscription_id: null, reserved_at: at, created_by: principal,
    };
    b.attempts[a.id] = a;
    b.current_attempt_id = a.id;
    const session: FakeSession = {
      id: "cs_test_" + randomBytes(12).toString("hex"), status: "open", payment_status: "unpaid", customer: b.customer_id,
      plan, metadata: { team: t.slug, attempt_id: a.id }, expires_at: at + 3600_000, subscription: null,
    };
    stripe.sessions.set(session.id, session);
    Object.assign(a, { state: "pending", session_id: session.id, url: checkoutUrl(session.id), expires_at: new Date(session.expires_at).toISOString() });
    return { status: 201, body: view(a) };
  }

  function status(t: BillingTeam): { status: number; body: unknown } {
    const c = current(t.billing);
    if (c?.state === "pending" && Date.parse(c.expires_at!) <= now()) {
      // Never from the clock alone: ask Stripe what became of the session.
      const s = stripe.sessions.get(c.session_id!);
      if (s?.status === "expired") c.state = "expired";
      else if (s?.status === "complete") { c.state = "processing"; sync(s.subscription!); }
    } else if (c?.state === "reserving" && stale(c)) recover(c);
    return { status: 200, body: { upgrade: c ? view(c) : null, plan: t.plan, limit: t.limit } };
  }

  function portal(t: BillingTeam): { status: number; body: unknown } {
    ensureBilling(t);
    return { status: 200, body: { url: `https://billing.stripe.com/p/session/test_${randomBytes(12).toString("hex")}` } };
  }

  function webhook(raw: string, signature: string | undefined): { status: number; body?: unknown } {
    if (!verifySignature(o.secret, signature, raw, now())) return { status: 400 };
    let event: any;
    try { event = JSON.parse(raw); } catch { return { status: 400 }; }
    const obj = event?.data?.object ?? {};
    const type = String(event?.type ?? "");
    if (type === "checkout.session.expired") {
      const t = typeof obj.metadata?.team === "string" ? o.findTeam(obj.metadata.team) : undefined;
      const id = obj.metadata?.attempt_id;
      const a = t?.billing && typeof id === "string" && Object.hasOwn(t.billing.attempts, id) ? t.billing.attempts[id] : undefined;
      if (a && (a.state === "reserving" || a.state === "pending")) a.state = "expired";
    } else if (type.startsWith("checkout.session.") || type.startsWith("invoice.")) {
      if (typeof obj.subscription === "string") sync(obj.subscription);
    } else if (type.startsWith("customer.subscription.")) {
      if (typeof obj.id === "string") sync(obj.id);
    }
    // refund.* only reopens a duplicate's cleanup in the API; the mock has no cleanup rows. Anything else is ignored.
    return { status: 200 };
  }

  return { start, status, portal, webhook };
}
