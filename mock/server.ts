import { createServer, type IncomingMessage } from "node:http";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import type { AddressInfo } from "node:net";
import { assertMatchesContract } from "./contract.js";
import { diff, listKey, normalise, validate } from "./monitors.js";
import { BILLING_OFF_MESSAGE, createBilling, FakeStripe, type MockBilling } from "./billing.js";
import { ApiError, STATUS } from "./errors.js";
import { submitFeedback, type MockFeedback } from "./feedback.js";
import { CORS, indexDocument, noRouteHeaders, openapiDocument, plansDocument, PREFLIGHT, PUBLIC_CACHE, PUBLIC_READS, UNCLAIMED_LIMIT, type PublicInfo } from "./public.js";

export type Severity = "INFO" | "HIGH" | "CRITICAL";
export type Check =
  | { type: "frequency"; window_seconds: number; threshold: number }
  | { type: "rate_limit"; direction: "mint" | "burn"; limit: string; decimals: number; window_seconds: number }
  | { type: "supply_change"; percent: number; window_seconds: number; decimals: number }
  | { type: "oracle_change"; percent: number; window_seconds: number; decimals: number }
  | { type: "depeg"; pool: string; token0_decimals: number; token1_decimals: number;
      warn_band: [number, number]; critical_band: [number, number]; feeds: [string, string] }
  | { type: "balance_below"; holder: string; decimals: number; min: string }
  | { type: "reserve_below"; holder: string; decimals: number; reserve: string; reserve_function: string;
      reserve_decimals: number; ratio: number }
  | { type: "eoa_approval" };
export interface Monitor {
  name: string; network: string; address?: string; addresses?: string[]; events?: string[]; functions?: string[];
  transaction?: { status: "any" | "success" | "failure"; expression: string | null };
  expression: string | null; check?: Check; severity: Severity;
  channels: string[]; enabled: boolean; reason?: string;
}
/**
 * `testError`: a test alert to this channel is not delivered, and the API reports this as the destination's answer.
 * `testWaits`: the destination first answers a 429 for each of these, asking to wait that many seconds; each is used once.
 */
export interface MockChannel { name: string; type: string; secret: string; testError?: string; testWaits?: number[] }
/** A test alert the mock accepted: what POST .../channels/{name}/test was asked to send, when (epoch ms), and how often the destination was asked. */
export interface MockTestSend { channel: string; monitor?: string; at: number; attempts: number }
/** The longest wait after a destination's 429 that the API sits out, once, within the same request. */
const MAX_INLINE_WAIT_S = 2;
export interface MockAlert {
  id: string; monitor: string; severity: Severity; at: string; network: string; tx_hash: string; summary: string;
}
export interface MockTeam {
  slug: string; name: string; plan: string; members: string[];
  revision: number; monitors: Monitor[]; channels: MockChannel[];
  limit: number | null; alerts: MockAlert[]; backtest: Record<string, { matches: number; samples: string[] }>;
  /** Compile errors by monitor name at the current revision, as the API records them; an apply that changes the set clears them. */
  notRunning: Record<string, string>;
  /**
   * Monitors at the current revision that are not compiled or loaded yet, with the reason status gives, and when the
   * compiler last compiled the revision. Unset, status sends neither `pending` nor `compiled_at`, as an older
   * server does; an apply that changes the set clears both.
   */
  pending?: Record<string, string>;
  compiledAt?: string | null;
  /** The team's billing item and upgrade attempts, created by its first upgrade or portal request. */
  billing?: MockBilling;
  /**
   * Roles by member. A person with no entry is an owner, as members added before team
   * management are read in the API; a team token is always a member.
   */
  roles?: Record<string, { role: Role; label: string | null; added_at: string }>;
  /** The person who created the team through POST /v1/teams; counts toward their cap. */
  createdBy?: string;
  /** Submissions from POST /feedback, oldest first; created by the first one. */
  feedback?: MockFeedback[];
  /** Test alerts sent, oldest first; created by the first one. They count toward the 5 a minute and are no alert history. */
  testSends?: MockTestSend[];
  /** Set on an unclaimed team (epoch ms): claimBy is the deadline the API reports (the mock does not stop monitors at it), the team is gone at deleteAt. */
  claimBy?: number;
  deleteAt?: number;
}
export type Role = "owner" | "member";
/** The slug of a person's personal team, as the API derives it from the user id. DELETE /v1/me takes it as `confirm`. */
export const personalSlug = (userId: string): string => "u-" + createHash("sha256").update(userId, "utf8").digest("hex").slice(0, 32);
interface MockInvite { id: string; team: string; role: Role; label: string | null; code: string; created_by: string; created_at: string; expiresAt: number }
interface MockToken { id: string; team: string; name: string; token: string; created_by: string; created_at: string; expires_at: string }
export interface MockState { users: Record<string, { id: string; email: string }>; teams: Record<string, MockTeam> }

/** `now` is the clock team-token expiry is read from (default Date.now), so tests can move it. */
/** `maxUnclaimed` is the cap on unclaimed teams that POST /v1/signup honours (default 100; 0 closes sign-up). */
/** `billing` false starts the mock as the API runs with no Stripe configuration. */
export interface MockOptions { port?: number; autoApprove?: boolean; now?: () => number; billing?: boolean; maxUnclaimed?: number }
export interface UsageSeen { method: string; template: string; client?: string; command?: string; skill?: string }

export interface MockHandle {
  url: string; state: MockState; close(): Promise<void>;
  approve(userCode: string): void; deny(userCode: string): void;
  expireAccessTokens(): void;
  revokeAllTokens(): void;
  expireDevice(userCode: string): void;
  slowDownNext(): void;
  seen: Set<string>;
  /** The usage-attribution headers of each API route call, in order; absent headers are omitted. */
  usage: UsageSeen[];
  /** The in-memory Stripe the upgrade routes use; tests pay or expire its Checkout Sessions. */
  stripe: FakeStripe;
  /** The signing secret POST /webhooks/stripe verifies Stripe-Signature with. */
  webhookSecret: string;
  /** Delivers a webhook in-process, for a test that must land one inside a route call (FakeStripe.onCreate). Returns the status. */
  stripeWebhook(raw: string | Buffer, signature: string): number;
  /** Turns billing on or off, as a deployment with or without its Stripe configuration. */
  setBilling(enabled: boolean): void;
}

const CHANNEL_TYPES = ["discord", "slack", "webhook"];
/** The API's message, word for word. */
const UNCLAIMED_NO_FUNCTIONS = "an unclaimed account cannot watch function calls; claim the account first: dalmatian claim";
/** The API's message, word for word. */
const UNCLAIMED_CHANNEL_TYPES = "an unclaimed account can add only Discord and Slack channels; claim the account first: dalmatian claim";
/** The OAuth client id the mock's device and token endpoints accept, and its discovery document names. */
export const CLIENT_ID = "dalmatian-cli";
const SCHEMA = {
  version: 1,
  fields: {
    name: "unique monitor name",
    network: "network to watch; see the networks below",
    address: "contract address to watch; set exactly one of address and addresses",
    addresses: "2 to 20 contract addresses that share the listed events and functions; counts as one monitor",
    events: "list of event signatures, such as \"event Upgraded(address indexed implementation)\"; a monitor needs at least one of events, functions and transaction, and fires when the transaction condition holds and any listed event or function matches",
    functions: "list of function signatures, such as \"function sweep(address token, address to, uint256 amount)\"; matches only a transaction sent straight to the contract, never a call made through a Safe, timelock, router or multicall",
    transaction: 'optional { status, expression }; status is "any" (the only status available with functions or on its own: reverted transactions match too), or "success" with events only; expression is a condition over value, from, to, hash, gas_price, gas_limit, nonce and input, or null',
    expression: "optional condition over the parameter names of the listed events and functions, such as \"from == 0x0000000000000000000000000000000000000000\", or null to match every one",
    check: "optional check; see the checks below. eoa_approval takes no parameters and needs exactly the event \"event Approval(address indexed owner, address indexed spender, uint256 value)\": it alerts when the spender is an address with no code",
    severity: "INFO, HIGH or CRITICAL",
    channels: "names of the channels that receive alerts",
    enabled: "true to run the monitor, false to pause it",
    reason: "optional; why the monitor exists, in one line of up to 300 characters. Every alert from the monitor shows it",
  },
  networks: ["ethereum_mainnet"],
  severities: ["INFO", "HIGH", "CRITICAL"],
  channel_types: CHANNEL_TYPES,
  checks: {
    frequency: {
      window_seconds: "integer, seconds",
      threshold: "integer, number of events within the window",
    },
    rate_limit: {
      direction: "mint or burn",
      limit: "decimal string, whole token units summed over the window",
      decimals: "integer, token decimals",
      window_seconds: "integer, seconds",
    },
    supply_change: {
      percent: "fraction, 0.05 is 5 percent",
      window_seconds: "integer, seconds",
      decimals: "integer, token decimals",
    },
    oracle_change: {
      percent: "fraction, 0.05 is 5 percent",
      window_seconds: "integer, seconds",
      decimals: "integer, feed decimals",
    },
    depeg: {
      pool: "pool address",
      token0_decimals: "integer, token decimals",
      token1_decimals: "integer, token decimals",
      warn_band: "[low, high], price of token0 in token1",
      critical_band: "[low, high], price of token0 in token1",
      feeds: "[feed0, feed1], oracle feed addresses",
    },
    balance_below: {
      holder: "address whose balance of the watched token is read, such as a treasury or vault",
      decimals: "integer, token decimals",
      min: "decimal string, whole token units; alerts when the balance falls below it",
    },
    reserve_below: {
      holder: "address whose balance of the watched token is read, such as a vault",
      decimals: "integer, token decimals",
      reserve: "address of the contract that states what the holder must cover",
      reserve_function: 'view function on it with no arguments that returns one uint256, such as "redemptionReserve()"',
      reserve_decimals: "integer, decimals of the number it returns",
      ratio: "fraction of that number the balance must cover; 1 is all of it, 0.2 is 20 percent",
    },
    eoa_approval: {},
  },
};

interface Ctx { ip: string; params: string[]; body: any; raw: Buffer; email: string | null; query: URLSearchParams; headers: IncomingMessage["headers"] }
type Reply = { status: number; body?: unknown; headers?: Record<string, string> };
/** rawBody: the handler reads the body itself (the Stripe webhook verifies its signature before parsing). */
interface Route { method: string; template: string; re: RegExp; auth: boolean; rawBody: boolean; handler: (c: Ctx) => Reply }

function seedState(): MockState {
  return {
    users: {
      "dev@example.com": { id: "user_1", email: "dev@example.com" },
      "ops@example.com": { id: "user_2", email: "ops@example.com" },
      "new@example.com": { id: "user_3", email: "new@example.com" },
    },
    teams: {
      acme: {
        slug: "acme", name: "Acme Corp", plan: "personal", members: ["dev@example.com", "ops@example.com"],
        revision: 0, monitors: [], channels: [{ name: "security", type: "discord", secret: "https://hooks.example/security" }],
        limit: 10, alerts: [], backtest: {}, notRunning: {}, feedback: [],
      },
      globex: {
        slug: "globex", name: "Globex", plan: "enterprise", members: [],
        revision: 0, monitors: [], channels: [], limit: null, alerts: [], backtest: {}, notRunning: {}, feedback: [],
      },
    },
  };
}

/** The API's raw request-body limit: 1 MiB. */
export const MAX_BODY_BYTES = 1024 * 1024;

async function readBody(req: IncomingMessage): Promise<Buffer> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  return Buffer.concat(chunks);
}

export async function startMock(opts: MockOptions = {}): Promise<MockHandle> {
  const state = seedState();
  const seen = new Set<string>();
  const usage: UsageSeen[] = [];
  const now = opts.now ?? Date.now;
  // expiresAt (epoch ms) is set for team tokens, which stop at their expiry as in the API.
  const accessTokens = new Map<string, { email: string; expired: boolean; expiresAt?: number }>([
    ["test-token", { email: "dev@example.com", expired: false }],
    ["other-token", { email: "ops@example.com", expired: false }],
    ["new-token", { email: "new@example.com", expired: false }],
  ]);
  const refreshTokens = new Map<string, string>();
  const teamTokens = new Map<string, MockToken>();
  const invites = new Map<string, MockInvite>();
  /** Deleted teams' slugs, which are never reused (the API keeps a tombstone). */
  const deletedSlugs = new Set<string>();
  type Device = { userCode: string; status: "pending" | "approved" | "denied" | "expired" | "used" };
  const devices = new Map<string, Device>();
  let slowDown = false;
  let url = "";

  // Past delete_at an unclaimed team is gone for every route, as in the API.
  const live = (t: MockTeam) => t.deleteAt === undefined || t.deleteAt > now();
  const findTeam = (slug: string): MockTeam | undefined => Object.hasOwn(state.teams, slug) && live(state.teams[slug]) ? state.teams[slug] : undefined;
  const teamFor = (email: string, slug: string): MockTeam => {
    const t = findTeam(slug);
    if (!t || !t.members.includes(email)) throw new ApiError("not_found", "team not found");
    return t;
  };
  const issue = (email: string) => {
    // Shaped like a WorkOS access token, a JWT whose sid claim names the session; the signature is not checked.
    const claims = Buffer.from(JSON.stringify({ sid: `session_${randomBytes(8).toString("hex").toUpperCase()}` })).toString("base64url");
    const access_token = `eyJhbGciOiJub25lIn0.${claims}.${randomBytes(16).toString("hex")}`;
    const refresh_token = randomBytes(16).toString("hex");
    accessTokens.set(access_token, { email, expired: false });
    refreshTokens.set(refresh_token, email);
    return { access_token, refresh_token, expires_in: 3600, token_type: "Bearer" };
  };
  const byUserCode = (uc: string) => [...devices.values()].find((d) => d.userCode === uc);
  const setStatus = (uc: string, status: Device["status"]): boolean => {
    const d = byUserCode(uc);
    if (d) d.status = status;
    return d !== undefined;
  };
  const mustSetStatus = (uc: string, status: Device["status"]) => {
    if (!setStatus(uc, status)) throw new Error(`unknown user code ${uc}`);
  };

  const routes: Route[] = [];
  const route = (method: string, template: string, auth: boolean, handler: (c: Ctx) => Reply, rawBody = false) =>
    routes.push({ method, template, auth, rawBody, handler, re: new RegExp("^" + template.replace(/\{\w+\}/g, "([^/]+)") + "$") });

  route("GET", "/.well-known/oauth-authorization-server", false, () => ({
    status: 200,
    body: { issuer: url, device_authorization_endpoint: `${url}/oauth/device`, token_endpoint: `${url}/oauth/token`, client_id: CLIENT_ID },
  }));
  route("GET", "/v1/me", true, (c) => {
    const u = state.users[c.email!];
    return { status: 200, body: {
      user: { id: u.id, email: u.email },
      teams: Object.values(state.teams).filter((t) => live(t) && t.members.includes(c.email!)).map((t) => summary(t, c.email!)),
    } };
  });
  // Team tokens: issued by a person, scoped to one team through a "token:<id>" member.
  const personOnly = (c: Ctx) => {
    if (c.email!.startsWith("token:")) throw new ApiError("validation_failed", "team tokens cannot issue, list or revoke team tokens; sign in as a person");
  };
  const tokenView = ({ id, name, created_by, created_at, expires_at }: MockToken) => ({ id, name, created_by, created_at, expires_at });
  route("POST", "/v1/teams/{team}/tokens", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    personOnly(c);
    const { name, expires_in_days, ...extra } = c.body ?? {};
    if (typeof name !== "string" || !/^[!-~](?:[ -~]*[!-~])?$/.test(name) || name.length > 64) throw new ApiError("validation_failed", "name must be 1 to 64 printable characters");
    // Only an omitted field takes the default; an explicit null is refused, as in the API.
    const days = expires_in_days === undefined ? 90 : expires_in_days;
    if (!Number.isInteger(days) || days < 1 || days > 365) throw new ApiError("validation_failed", "expires_in_days must be an integer from 1 to 365");
    if (Object.keys(extra).length) throw new ApiError("validation_failed", `unknown field ${Object.keys(extra)[0]}`);
    if ([...teamTokens.values()].filter((x) => x.team === t.slug).length >= 50) throw new ApiError("quota_exceeded", "a team can have at most 50 unrevoked tokens; revoke one first");
    const id = randomBytes(16).toString("hex");
    const token = `lkt_${id}_${randomBytes(32).toString("base64url")}`;
    const createdAt = now(), expiresAt = createdAt + days * 86_400_000;
    const rec: MockToken = {
      id, team: t.slug, name, token, created_by: state.users[c.email!].id,
      created_at: new Date(createdAt).toISOString(), expires_at: new Date(expiresAt).toISOString(),
    };
    teamTokens.set(id, rec);
    state.users[`token:${id}`] = { id: `token:${id}`, email: "" };
    accessTokens.set(token, { email: `token:${id}`, expired: false, expiresAt });
    t.members.push(`token:${id}`);
    return { status: 201, body: { ...tokenView(rec), token } };
  });
  route("GET", "/v1/teams/{team}/tokens", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    personOnly(c);
    return { status: 200, body: { tokens: [...teamTokens.values()].filter((x) => x.team === t.slug).map(tokenView) } };
  });
  route("DELETE", "/v1/teams/{team}/tokens/{id}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    personOnly(c);
    const id = decodeURIComponent(c.params[1]);
    const rec = teamTokens.get(id);
    // A fixed message, as in the API: the id could be a pasted secret.
    if (!rec || rec.team !== t.slug) throw new ApiError("not_found", "token not found");
    teamTokens.delete(id);
    accessTokens.delete(rec.token);
    t.members = t.members.filter((m) => m !== `token:${id}`);
    return { status: 204 };
  });

  // Team management: owners and members, one-time invite codes, delete only when empty.
  const roleOf = (t: MockTeam, who: string): Role => who.startsWith("token:") ? "member" : t.roles?.[who]?.role ?? "owner";
  const summary = (t: MockTeam, who: string) => ({
    slug: t.slug, name: t.name, plan: t.plan, monitors: { current: t.monitors.length, limit: t.limit }, role: roleOf(t, who),
    ...(t.claimBy !== undefined ? { claim_by: new Date(t.claimBy).toISOString() } : {}),
    ...(t.deleteAt !== undefined ? { delete_at: new Date(t.deleteAt).toISOString() } : {}),
  });
  const person = (c: Ctx, what: string) => {
    if (c.email!.startsWith("token:")) throw new ApiError("validation_failed", `team tokens cannot ${what}; sign in as a person`);
  };
  const owner = (t: MockTeam, c: Ctx, what: string) => {
    person(c, what);
    if (roleOf(t, c.email!) !== "owner") throw new ApiError("forbidden", `only an owner can ${what}`);
  };
  const PRINTABLE = /^[!-~](?:[ -~]*[!-~])?$/;
  const teamName = (name: unknown) => {
    if (typeof name !== "string" || !PRINTABLE.test(name) || name.length > 64) throw new ApiError("validation_failed", "name must be 1 to 64 printable characters");
    return name;
  };
  const noExtra = (extra: object) => {
    if (Object.keys(extra).length) throw new ApiError("validation_failed", `unknown field ${Object.keys(extra)[0]}`);
  };
  // Members are emails for people, "org:<id>" for organizations (added by operators) and "token:<id>" for team tokens.
  const isOrg = (who: string) => who.startsWith("org:");
  const principalOf = (who: string) => isOrg(who) ? who : `user:${state.users[who].id}`;
  const setRole = (t: MockTeam, who: string, role: Role, label: string | null) => {
    t.roles = { ...t.roles, [who]: { role, label, added_at: new Date(now()).toISOString() } };
  };
  /** People who are owners; an organization's role does not count toward keeping an owner. */
  const owners = (t: MockTeam) => t.members.filter((m) => !m.startsWith("token:") && !isOrg(m) && roleOf(t, m) === "owner").length;
  const lastOwner = (t: MockTeam, who: string) => !isOrg(who) && roleOf(t, who) === "owner" && owners(t) === 1;
  const memberView = (t: MockTeam, who: string) => ({
    principal: principalOf(who), kind: isOrg(who) ? "org" : "user", role: roleOf(t, who),
    label: t.roles?.[who]?.label ?? null, added_at: t.roles?.[who]?.added_at ?? null,
  });
  const memberParam = (t: MockTeam, c: Ctx) => {
    const principal = decodeURIComponent(c.params[1]);
    const who = t.members.find((m) => !m.startsWith("token:") && principalOf(m) === principal);
    if (!who) throw new ApiError("not_found", "member not found");
    return who;
  };
  const openInvites = (t: MockTeam) => [...invites.values()].filter((i) => i.team === t.slug && i.expiresAt > now());
  const inviteView = ({ id, role, label, created_by, created_at, expiresAt }: MockInvite) =>
    ({ id, role, label, created_by, created_at, expires_at: new Date(expiresAt).toISOString() });

  route("POST", "/v1/teams", true, (c) => {
    person(c, "create teams");
    const { name, slug, ...extra } = c.body ?? {};
    teamName(name);
    noExtra(extra);
    const s = slug === undefined
      ? name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 64).replace(/-+$/, "")
      : slug;
    if (typeof s !== "string" || !/^[a-z0-9][a-z0-9-]*$/.test(s) || s.length > 64) {
      throw new ApiError("validation_failed", slug === undefined ? "the name gives no usable slug; pass slug" : "slug must be lowercase letters, digits and hyphens, starting with a letter or digit, at most 64");
    }
    if (s.startsWith("u-")) throw new ApiError("validation_failed", "slugs starting u- are reserved for personal teams");
    if (/^a-[0-9a-f]{32}$/.test(s)) throw new ApiError("validation_failed", "slugs of a- and 32 hex characters are reserved for unclaimed teams");
    if (findTeam(s) || deletedSlugs.has(s) || Object.hasOwn(Object.prototype, s)) throw new ApiError("validation_failed", `slug ${s} is taken`);
    if (Object.values(state.teams).filter((t) => t.createdBy === c.email).length >= 10) {
      throw new ApiError("quota_exceeded", "a person can have created at most 10 teams; delete one first");
    }
    const t: MockTeam = {
      slug: s, name, plan: "personal", members: [c.email!], revision: 0, monitors: [], channels: [], limit: 10,
      alerts: [], backtest: {}, notRunning: {}, feedback: [], createdBy: c.email!,
    };
    setRole(t, c.email!, "owner", null);
    state.teams[s] = t;
    return { status: 201, body: summary(t, c.email!) };
  });
  // Sign-up without a login: 5 per client address per UTC hour, and a cap on unclaimed teams.
  const signups = new Map<string, number>();
  const maxUnclaimed = opts.maxUnclaimed ?? 100;
  route("POST", "/v1/signup", false, (c) => {
    // The API's order: sign-up off, then the address's hour, then the cap, so ip wins when both refuse. A refused
    // sign-up counts toward neither. A team frees its place in the cap at delete_at here; in the API only when the
    // hourly sweep removes it, which also removes a team that applied no monitor within 24 hours. The mock has no
    // sweep and does not model that.
    const closed = new ApiError("rate_limited", "sign-up is closed for now; try again later", { reason: "cap" });
    if (maxUnclaimed === 0) throw closed;
    const hourKey = `${c.ip}:${Math.floor(now() / 3_600_000)}`;
    const n = signups.get(hourKey) ?? 0;
    if (n >= 5) throw new ApiError("rate_limited", "too many sign-ups from this address; try again in an hour", { reason: "ip" });
    if (Object.values(state.teams).filter((t) => t.plan === "unclaimed" && live(t)).length >= maxUnclaimed) throw closed;
    signups.set(hourKey, n + 1);
    const createdAt = now(), id = randomBytes(16).toString("hex");
    const token = `lkt_${id}_${randomBytes(32).toString("base64url")}`;
    const expiresAt = createdAt + 90 * 86_400_000;
    const t: MockTeam = {
      slug: `a-${randomBytes(16).toString("hex")}`, name: "Unclaimed", plan: "unclaimed", members: [`token:${id}`], revision: 0,
      monitors: [], channels: [], limit: UNCLAIMED_LIMIT, alerts: [], backtest: {}, notRunning: {}, feedback: [],
      claimBy: createdAt + 14 * 86_400_000, deleteAt: createdAt + 30 * 86_400_000,
    };
    teamTokens.set(id, {
      id, team: t.slug, name: "signup", token, created_by: "signup", created_at: new Date(createdAt).toISOString(), expires_at: new Date(expiresAt).toISOString(),
    });
    state.users[`token:${id}`] = { id: `token:${id}`, email: "" };
    accessTokens.set(token, { email: `token:${id}`, expired: false, expiresAt });
    state.teams[t.slug] = t;
    return { status: 201, body: { team: summary(t, `token:${id}`), token } };
  }, true);   // raw, as in the API: sign-up takes no body and reads none, so a body that is not JSON is no error
  route("POST", "/v1/teams/{team}/claim", true, (c) => {
    person(c, "claim teams");
    const { token, ...extra } = c.body ?? {};
    if (typeof token !== "string") throw new ApiError("validation_failed", "token is required");
    noExtra(extra);
    // One body for every refusal, so a caller learns nothing about the team or the token.
    const notFound = new ApiError("not_found", "team not found");
    const t = findTeam(decodeURIComponent(c.params[0]));
    const entry = accessTokens.get(token);
    const rec = entry?.email.startsWith("token:") ? teamTokens.get(entry.email.slice(6)) : undefined;
    if (!t || t.plan !== "unclaimed" || !rec || rec.team !== t.slug || rec.token !== token || (entry?.expiresAt ?? Infinity) <= now()) throw notFound;
    if (Object.values(state.teams).filter((x) => x.createdBy === c.email).length >= 10) {
      throw new ApiError("quota_exceeded", "a person can have created at most 10 teams; delete one first");
    }
    t.plan = "personal"; t.limit = 10; t.createdBy = c.email!;
    delete t.claimBy; delete t.deleteAt;
    // The claim cancels every token the account had, as the contract says.
    for (const [id, tok] of teamTokens) if (tok.team === t.slug) { teamTokens.delete(id); accessTokens.delete(tok.token); }
    t.members = [...t.members.filter((m) => !m.startsWith("token:")), c.email!];
    setRole(t, c.email!, "owner", null);
    const next = "The token from sign-up is cancelled: a request with it now answers 401, so delete your copy. "
      + "Go on with the sign-in of the person who claimed the account. For an agent or a CI job that runs without them, "
      + `the owner issues a new token: POST /v1/teams/${t.slug}/tokens.`;
    return { status: 200, body: { ...summary(t, c.email!), signup_token: { revoked: true, next } } };
  });
  route("PATCH", "/v1/teams/{team}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "rename the team");
    const { name, ...extra } = c.body ?? {};
    teamName(name);
    noExtra(extra);
    t.name = name;
    return { status: 200, body: summary(t, c.email!) };
  });
  /** Deletes a team with everything it holds; its slug is never used again. */
  const dropTeam = (t: MockTeam) => {
    for (const [id, tok] of teamTokens) if (tok.team === t.slug) { teamTokens.delete(id); accessTokens.delete(tok.token); }
    for (const [id, inv] of invites) if (inv.team === t.slug) invites.delete(id);
    delete state.teams[t.slug];
    deletedSlugs.add(t.slug);
  };
  // The API's checks in the API's order, all before anything is written. Left out: a failure partway (500).
  route("DELETE", "/v1/teams/{team}", true, (c) => {
    const body = c.body ?? {};
    if (typeof body !== "object" || Array.isArray(body)) throw new ApiError("validation_failed", "body must be an object");
    const { cancel_subscription, ...extra } = body;
    noExtra(extra);
    if (cancel_subscription !== undefined && typeof cancel_subscription !== "boolean") throw new ApiError("validation_failed", "cancel_subscription must be a boolean");
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "delete the team");
    // A personal team (u-<hash of the user id>) is implicit in the API: it exists for everyone in no team.
    if (t.slug.startsWith("u-")) throw new ApiError("validation_failed", "a personal team cannot be deleted");
    if (t.monitors.length) throw new ApiError("team_not_empty", `the team has ${t.monitors.length} monitor(s); prune them first`);
    if (billing.upgrading(t)) throw new ApiError("team_not_empty", "an upgrade is in progress; let it finish first (dalmatian upgrade status)");
    if ((t.billing?.customer_id || t.billing?.owner_subscription_id) && !billing.enabled()) return { status: 503, body: { error: { code: "internal", message: BILLING_OFF_MESSAGE } } };
    if (billing.unended(t).length && cancel_subscription !== true) {
      throw new ApiError("subscription_active", "the team has a subscription that has not ended; cancel it in the billing portal and delete the team once it has ended, "
        + "or send cancel_subscription: true to cancel it now, with no refund: the rest of the paid period is lost", { teams: [t.slug] });
    }
    billing.endAll(t);
    dropTeam(t);
    return { status: 204 };
  });
  route("GET", "/v1/teams/{team}/members", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const members = t.members.filter((m) => !m.startsWith("token:")).map((m) => memberView(t, m))
      .sort((a, b) => a.principal < b.principal ? -1 : a.principal > b.principal ? 1 : 0);
    return { status: 200, body: { members } };
  });
  route("PATCH", "/v1/teams/{team}/members/{principal}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "change roles");
    const who = memberParam(t, c);
    const { role, ...extra } = c.body ?? {};
    if (role !== "owner" && role !== "member") throw new ApiError("validation_failed", "role must be owner or member");
    noExtra(extra);
    if (role === "member" && lastOwner(t, who)) throw new ApiError("validation_failed", "a team keeps at least one owner; make someone else an owner first");
    t.roles = { ...t.roles, [who]: { label: null, added_at: new Date(now()).toISOString(), ...t.roles?.[who], role } };
    return { status: 200, body: memberView(t, who) };
  });
  route("DELETE", "/v1/teams/{team}/members/{principal}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    person(c, "remove members");
    const who = memberParam(t, c);
    if (who !== c.email && roleOf(t, c.email!) !== "owner") throw new ApiError("forbidden", "only an owner can remove another member");
    if (lastOwner(t, who)) throw new ApiError("validation_failed", "a team keeps at least one owner; make someone else an owner first");
    t.members = t.members.filter((m) => m !== who);
    if (t.roles) delete t.roles[who];
    return { status: 204 };
  });
  route("GET", "/v1/teams/{team}/invites", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "list invites");
    return { status: 200, body: { invites: openInvites(t).map(inviteView) } };
  });
  route("POST", "/v1/teams/{team}/invites", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "invite people");
    const { role = "member", label, ...extra } = c.body ?? {};
    if (role !== "owner" && role !== "member") throw new ApiError("validation_failed", "role must be owner or member");
    if (label !== undefined && (typeof label !== "string" || !PRINTABLE.test(label) || label.length > 128)) {
      throw new ApiError("validation_failed", "label must be 1 to 128 printable characters");
    }
    noExtra(extra);
    if (openInvites(t).length >= 50) throw new ApiError("quota_exceeded", "a team can have at most 50 open invites; revoke one first");
    const id = randomBytes(16).toString("hex");
    const createdAt = now();
    const inv: MockInvite = {
      id, team: t.slug, role, label: label ?? null, code: `lki_${id}_${randomBytes(32).toString("base64url")}`,
      created_by: state.users[c.email!].id, created_at: new Date(createdAt).toISOString(), expiresAt: createdAt + 7 * 86_400_000,
    };
    invites.set(id, inv);
    return { status: 201, body: { ...inviteView(inv), code: inv.code } };
  });
  route("DELETE", "/v1/teams/{team}/invites/{id}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    owner(t, c, "revoke invites");
    const inv = invites.get(decodeURIComponent(c.params[1]));
    // A fixed message: the id could be a pasted code.
    if (!inv || inv.team !== t.slug || inv.expiresAt <= now()) throw new ApiError("not_found", "invite not found");
    invites.delete(inv.id);
    return { status: 204 };
  });
  route("POST", "/v1/invites/accept", true, (c) => {
    person(c, "accept invites");
    const { code, ...extra } = c.body ?? {};
    if (typeof code !== "string" || !code) throw new ApiError("validation_failed", "code is required");
    noExtra(extra);
    const inv = [...invites.values()].find((i) => i.code === code && i.expiresAt > now());
    const t = inv && findTeam(inv.team);
    if (!inv || !t) throw new ApiError("not_found", "invite not found");
    if (!t.members.includes(c.email!)) {
      t.members.push(c.email!);
      setRole(t, c.email!, inv.role, inv.label);
      invites.delete(inv.id);
    }
    return { status: 200, body: summary(t, c.email!) };
  });
  route("GET", "/v1/schema", true, () => ({ status: 200, body: SCHEMA }));
  route("GET", "/v1/teams/{team}/channels", true, (c) => ({
    status: 200,
    body: { channels: teamFor(c.email!, decodeURIComponent(c.params[0])).channels.map(({ name, type }) => ({ name, type })) },
  }));
  route("POST", "/v1/teams/{team}/channels", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const { name, type, secret } = c.body ?? {};
    if (typeof name !== "string" || !name) throw new ApiError("validation_failed", "name is required");
    if (!CHANNEL_TYPES.includes(type)) throw new ApiError("validation_failed", `type must be one of ${CHANNEL_TYPES.join(", ")}`);
    if (t.plan === "unclaimed" && type !== "discord" && type !== "slack") throw new ApiError("validation_failed", UNCLAIMED_CHANNEL_TYPES);
    if (typeof secret !== "string" || !secret) throw new ApiError("validation_failed", "secret is required");
    if (t.channels.some((ch) => ch.name === name)) throw new ApiError("validation_failed", `channel ${name} already exists`);
    t.channels.push({ name, type, secret });
    return { status: 201, body: { name, type, ...(type === "webhook" ? { signing_key: `dwk_${randomBytes(32).toString("base64url")}` } : {}) } };
  });
  route("DELETE", "/v1/teams/{team}/channels/{name}", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const name = decodeURIComponent(c.params[1]);
    if (!t.channels.some((ch) => ch.name === name)) throw new ApiError("not_found", `channel ${name} not found`);
    if (t.monitors.some((m) => m.channels.includes(name))) throw new ApiError("validation_failed", `channel ${name} is used by a monitor`);
    t.channels = t.channels.filter((ch) => ch.name !== name);
    return { status: 204 };
  });
  // A test alert, as the API sends one: any member, team tokens included; at most 5 a team per clock minute. The mock
  // reaches no destination: a channel's testWaits and testError stand for what its destination answered. Like the API, it
  // tries once more after a short 429 (without the wait) and reports a longer or second one as not delivered.
  route("POST", "/v1/teams/{team}/channels/{name}/test", true, (c) => {
    const t = teamFor(c.email!, decodeURIComponent(c.params[0]));
    const name = decodeURIComponent(c.params[1]);
    const body = c.body === undefined ? {} : c.body;
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new ApiError("validation_failed", "body must be an object");
    const { monitor, ...extra } = body;
    if (Object.keys(extra).length) throw new ApiError("validation_failed", `unknown field ${Object.keys(extra)[0]}`);
    if (monitor !== undefined && (typeof monitor !== "string" || !monitor || monitor.length > 256)) {
      throw new ApiError("validation_failed", "monitor must be 1 to 256 characters");
    }
    const ch = t.channels.find((x) => x.name === name);
    if (!ch) throw new ApiError("not_found", `channel ${name} not found`);
    const m = monitor === undefined ? undefined : t.monitors.find((x) => x.name === monitor);
    if (monitor !== undefined && !m) throw new ApiError("not_found", `monitor ${monitor} not found`);
    if (m && !m.channels.includes(name)) throw new ApiError("validation_failed", `monitor ${monitor} does not alert channel ${name}`);
    const at = now();
    const sends = (t.testSends ??= []);
    if (sends.filter((s) => Math.floor(s.at / 60_000) === Math.floor(at / 60_000)).length >= 5) {
      const wait = Math.ceil((60_000 - (at % 60_000)) / 1000);
      throw new ApiError("rate_limited", `a team can send at most 5 test alerts a minute; try again in ${wait}s`, undefined, { "retry-after": String(wait) });
    }
    let attempts = 1, wait = ch.testWaits?.shift();
    if (wait !== undefined && wait <= MAX_INLINE_WAIT_S) { attempts = 2; wait = ch.testWaits?.shift(); }
    sends.push({ channel: name, ...(monitor !== undefined ? { monitor } : {}), at, attempts });
    const error = wait !== undefined ? `${ch.type === "discord" ? "discord POST" : ch.type} 429` : ch.testError;
    return { status: 200, body: error === undefined ? { delivered: true } : { delivered: false, error } };
  });

  // Plan ids are random handles; the server remembers what each was issued for.
  const plans = new Map<string, { email: string; team: string; base: number; key: string }>();
  const checkList = (t: MockTeam, list: unknown[]) => {
    const monitors = list.map(normalise);
    const { errors, badNetwork } = validate(monitors, t.channels.map((c) => c.name), SCHEMA.networks);
    if (errors.length) throw new ApiError("validation_failed", `${errors.length} validation error(s)`, { errors });
    if (badNetwork) throw new ApiError("unsupported_network", `network ${badNetwork} is not supported`, { network: badNetwork });
    // As the API: function declarations are shared per address, so an unclaimed team may declare none.
    const fns = t.plan === "unclaimed" ? monitors.filter((m) => Array.isArray(m.functions) && m.functions.length > 0) : [];
    if (fns.length) {
      throw new ApiError("validation_failed", `${fns.length} validation error(s)`, {
        errors: fns.map((m) => ({ monitor: String(m.name), field: "functions", message: UNCLAIMED_NO_FUNCTIONS })),
      });
    }
    return monitors as Monitor[];
  };
  const stale = (t: MockTeam) => new ApiError("stale_revision", `team revision is ${t.revision}`, { current_revision: t.revision });
  const teamParam = (c: Ctx) => teamFor(c.email!, decodeURIComponent(c.params[0]));

  route("GET", "/v1/teams/{team}/monitors", true, (c) => {
    const t = teamParam(c);
    return { status: 200, body: { team: t.slug, revision: t.revision, monitors: t.monitors } };
  });
  route("POST", "/v1/teams/{team}/plan", true, (c) => {
    const t = teamParam(c);
    const { base_revision, monitors } = c.body ?? {};
    if (!Number.isInteger(base_revision)) throw new ApiError("validation_failed", "base_revision must be an integer");
    if (!Array.isArray(monitors)) throw new ApiError("validation_failed", "monitors must be an array");
    if (base_revision !== t.revision) throw stale(t);
    const next = checkList(t, monitors);
    const { changes, unchanged, touched } = diff(t.monitors, next);
    const plan_id = randomBytes(16).toString("hex");
    plans.set(plan_id, { email: c.email!, team: t.slug, base: t.revision, key: listKey(monitors) });
    return { status: 200, body: {
      plan_id, base_revision: t.revision, changes, unchanged,
      backtest: next.filter((m) => touched.includes(m.name)).map((m) => {
        if (m.check) return { name: m.name, supported: false, matches: null, samples: [] };
        const b = Object.hasOwn(t.backtest, m.name) ? t.backtest[m.name] : { matches: 0, samples: [] };
        return { name: m.name, supported: true, matches: b.matches, samples: b.samples };
      }),
      usage: { monitors: { current: t.monitors.length, after: next.length, limit: t.limit } },
      fits: t.limit === null || next.length <= t.limit,
    } };
  });
  route("PUT", "/v1/teams/{team}/monitors", true, (c) => {
    const t = teamParam(c);
    const ifMatch = /^"?(\d+)"?$/.exec(String(c.headers["if-match"] ?? ""))?.[1];
    if (ifMatch === undefined || Number(ifMatch) !== t.revision) throw stale(t);
    const { plan_id, monitors, prune } = c.body ?? {};
    const issued = typeof plan_id === "string" ? plans.get(plan_id) : undefined;
    if (!issued || issued.email !== c.email || issued.team !== t.slug || issued.base !== t.revision
      || !Array.isArray(monitors) || issued.key !== listKey(monitors)) {
      throw new ApiError("plan_required", "plan_id was not issued to this caller for exactly this team, revision and monitor list");
    }
    if (typeof prune !== "boolean") throw new ApiError("validation_failed", "prune must be a boolean");
    const next = checkList(t, monitors);
    const { changes } = diff(t.monitors, next);
    const names = changes.filter((x) => x.action === "delete").map((x) => x.name);
    if (names.length && !prune) throw new ApiError("prune_required", `would delete ${names.join(", ")}`, { names });
    if (t.limit !== null && next.length > t.limit) {
      throw new ApiError("quota_exceeded", `${next.length} monitors exceeds the limit of ${t.limit}`, { limit: t.limit, after: next.length });
    }
    if (changes.length) {
      t.monitors = next;
      t.revision += 1;
      t.notRunning = {};
      delete t.pending;
      delete t.compiledAt;
      for (const [id, p] of plans) if (p.team === t.slug) plans.delete(id);
    }
    return { status: 200, body: { team: t.slug, revision: t.revision, monitors: t.monitors } };
  });
  route("GET", "/v1/teams/{team}/status", true, (c) => {
    const t = teamParam(c);
    const day = Date.now() - 24 * 3600_000;
    return { status: 200, body: { revision: t.revision, monitors: t.monitors.map((m) => {
      const mine = t.alerts.filter((a) => a.monitor === m.name);
      const last = mine.map((a) => a.at).sort().at(-1) ?? null;
      const reason = m.enabled && Object.hasOwn(t.notRunning, m.name) ? t.notRunning[m.name] : undefined;
      const pending = m.enabled && reason === undefined && t.pending && Object.hasOwn(t.pending, m.name) ? t.pending[m.name] : undefined;
      return { name: m.name, enabled: m.enabled,
        state: !m.enabled ? "paused" : reason !== undefined ? "not_running" : pending !== undefined ? "pending" : "active",
        ...(reason !== undefined ? { reason } : pending ? { reason: pending } : {}),
        ...(t.compiledAt !== undefined ? { compiled_at: t.compiledAt } : {}), last_alert_at: last,
        alerts_24h: mine.filter((a) => Date.parse(a.at) >= day).length };
    }) } };
  });
  route("GET", "/v1/teams/{team}/alerts", true, (c) => {
    const t = teamParam(c);
    const monitor = c.query.get("monitor");
    const since = c.query.get("since");
    let cutoff = 0;
    if (since !== null) {
      const m = /^(\d+)([hd])$/.exec(since);
      if (!m) throw new ApiError("validation_failed", "since must be a duration like 24h or 7d");
      cutoff = Date.now() - Number(m[1]) * (m[2] === "h" ? 3600_000 : 86_400_000);
    }
    const alerts = t.alerts.filter((a) => (monitor === null || a.monitor === monitor) && Date.parse(a.at) >= cutoff)
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
    return { status: 200, body: { alerts } };
  });

  // Feedback, bug reports and feature requests. Any member, team tokens included.
  route("POST", "/v1/teams/{team}/feedback", true, (c) => {
    const t = teamParam(c);
    return submitFeedback((t.feedback ??= []), c.body, state.users[c.email!].id, now(), t.plan === "unclaimed");
  });

  // Paid-plan upgrades, and account deletion, which cancels them.
  const stripe = new FakeStripe();
  const webhookSecret = "whsec_mock_" + randomBytes(16).toString("hex");
  let billingOn = opts.billing ?? true;
  const billing = createBilling({ stripe, secret: webhookSecret, now, findTeam, enabled: () => billingOn });
  route("GET", "/v1/plans", true, () => billing.plans());
  // Public reads: no token, and the same answer for everyone.
  const publicRead = (path: string, document: (info: PublicInfo) => unknown) => route("GET", path, false, () => ({
    status: 200, headers: PUBLIC_CACHE,
    body: document({ url, networks: SCHEMA.networks, signup: maxUnclaimed > 0, billing: billingOn }),
  }));
  publicRead("/", indexDocument);
  publicRead("/openapi.json", openapiDocument);
  publicRead("/plans", plansDocument);
  route("POST", "/v1/teams/{team}/upgrade", true, (c) => {
    const t = teamParam(c);
    if (t.plan === "unclaimed") throw new ApiError("validation_failed", "an unclaimed team cannot upgrade; claim it first with dalmatian claim");
    return billing.start(t, c.body, c.email!);
  });
  route("GET", "/v1/teams/{team}/upgrade", true, (c) => billing.status(teamParam(c)));
  route("POST", "/v1/teams/{team}/billing-portal", true, (c) => {
    const t = teamParam(c);
    owner(t, c, "open the billing portal");
    return billing.portal(t);
  });
  route("POST", "/webhooks/stripe", false, (c) => billing.webhook(c.raw, c.headers["stripe-signature"] as string | undefined), true);

  // Account deletion, with the API's checks in the API's order, all before anything is written. Left out: the 503 of a
  // deployment that cannot delete sign-ins, and a failure partway (500), which the CLI's tests answer themselves.
  route("DELETE", "/v1/me", true, (c) => {
    person(c, "close an account");
    const { confirm, cancel_subscription, ...extra } = c.body ?? {};
    noExtra(extra);
    if (confirm !== undefined && typeof confirm !== "string") throw new ApiError("validation_failed", "confirm must be a string");
    if (cancel_subscription !== undefined && typeof cancel_subscription !== "boolean") throw new ApiError("validation_failed", "cancel_subscription must be a boolean");
    const me = c.email!, userId = state.users[me].id, personal = personalSlug(userId);
    if (confirm !== personal) throw new ApiError("confirmation_required", `to close the account, send confirm with your personal team's slug, ${personal}`);
    const mine = Object.values(state.teams).filter((t) => live(t) && t.members.includes(me));
    const alone = (t: MockTeam) => t.members.every((m) => m === me || m.startsWith("token:"));
    const remove = mine.filter(alone), leave = mine.filter((t) => !alone(t));
    const refuse = (code: string, teams: MockTeam[], message: (slugs: string) => string) => {
      const slugs = teams.map((t) => t.slug);
      if (slugs.length) throw new ApiError(code, message(slugs.join(", ")), { teams: slugs });
    };
    refuse("last_owner", leave.filter((t) => lastOwner(t, me)), (s) => `you are the last owner of ${s}, which other people belong to; make another member an owner, or remove the other members, first`);
    refuse("team_not_empty", remove.filter((t) => t.monitors.length || billing.upgrading(t)), (s) => `${s}: the team has monitors or an upgrade in progress`);
    if (remove.some((t) => t.billing) && !billing.enabled()) return { status: 503, body: { error: { code: "internal", message: BILLING_OFF_MESSAGE } } };
    if (cancel_subscription !== true) {
      refuse("subscription_active", remove.filter((t) => billing.unended(t).length), (s) => `closing the account cancels the subscription on ${s} now, with no refund, and the rest of the paid period is lost; send cancel_subscription: true to go ahead`);
    }
    for (const t of remove) { billing.endAll(t); dropTeam(t); }
    for (const t of leave) {
      t.feedback = t.feedback?.filter((f) => f.submitted_by !== userId);
      t.members = t.members.filter((m) => m !== me);
      if (t.roles) delete t.roles[me];
    }
    // The sign-in is gone, so nothing can be refreshed; the access token works until it expires.
    for (const [rt, email] of refreshTokens) if (email === me) refreshTokens.delete(rt);
    return { status: 204 };
  });

  const oauth = (status: number, body: unknown): Reply => ({ status, body });
  const oauthErr = (error: string) => oauth(400, { error });
  const oauthRoutes = async (method: string, path: string, form: URLSearchParams): Promise<Reply | null> => {
    if (method !== "POST") return null;
    if (path === "/oauth/device") {
      if (form.get("client_id") !== CLIENT_ID) return oauthErr("invalid_client");
      const device_code = randomUUID();
      const user_code = randomBytes(4).toString("hex").toUpperCase().replace(/(.{4})/, "$1-");
      devices.set(device_code, { userCode: user_code, status: opts.autoApprove ? "approved" : "pending" });
      return oauth(200, {
        device_code, user_code, verification_uri: `${url}/device`,
        verification_uri_complete: `${url}/device?user_code=${user_code}`, expires_in: 600, interval: 1,
      });
    }
    if (path === "/oauth/token") {
      // A public client identifies itself on every token request (RFC 6749 section 3.2.1), with the id discovery names.
      if (form.get("client_id") !== CLIENT_ID) return oauthErr("invalid_client");
      const grant = form.get("grant_type");
      if (grant === "urn:ietf:params:oauth:grant-type:device_code") {
        const d = devices.get(form.get("device_code") ?? "");
        if (!d || d.status === "used") return oauthErr("invalid_grant");
        if (slowDown) { slowDown = false; return oauthErr("slow_down"); }
        if (d.status === "pending") return oauthErr("authorization_pending");
        if (d.status === "denied") return oauthErr("access_denied");
        if (d.status === "expired") return oauthErr("expired_token");
        d.status = "used";
        // WorkOS returns the user alongside the tokens of a device grant.
        return oauth(200, { ...issue("dev@example.com"), user: state.users["dev@example.com"] });
      }
      if (grant === "refresh_token") {
        const rt = form.get("refresh_token") ?? "";
        const email = refreshTokens.get(rt);
        if (!email) return oauthErr("invalid_grant");
        refreshTokens.delete(rt);
        return oauth(200, issue(email));
      }
      return oauthErr("unsupported_grant_type");
    }
    return null;
  };

  const server = createServer(async (req, res) => {
    const method = req.method ?? "GET";
    // Leading slashes count as one, as in the API; `//x` would otherwise be read as a host, and `//` as no URL at all.
    const target = new URL("http://x/" + (req.url ?? "").replace(/^[/\\]+/, ""));
    const path = target.pathname;
    const send = (status: number, body: unknown, template = path, headers: Record<string, string> = {}) => {
      seen.add(`${method} ${template} ${status}`);
      const text = body === undefined ? undefined : JSON.stringify(body);
      // Node sends no body for HEAD; the length is still the one GET has.
      res.writeHead(status, text === undefined ? headers : { ...headers, "content-type": "application/json", "content-length": String(Buffer.byteLength(text)) });
      res.end(text);
    };
    try {
      const bytes = await readBody(req);
      const raw = bytes.toString("utf8");
      // Scenario controls: outside the OpenAPI contract and the bearer check.
      if (path.startsWith("/__mock/")) {
        const b = raw ? JSON.parse(raw) : {};
        if (method === "POST" && path === "/__mock/approve") {
          if (!setStatus(b.user_code, "approved")) return send(404, { error: "unknown user_code" });
          return send(200, { ok: true });
        }
        if (method === "POST" && path === "/__mock/seed") {
          const t = findTeam(b.team);
          if (!t) return send(404, { error: "unknown team" });
          if (b.monitors) { t.monitors = b.monitors.map(normalise); t.revision += 1; }
          if (b.alerts) t.alerts = b.alerts;
          return send(200, { ok: true, revision: t.revision });
        }
        return send(404, { error: "not_found" });
      }
      if (path.startsWith("/oauth/")) {
        const r = await oauthRoutes(method, path, new URLSearchParams(raw));
        return r ? send(r.status, r.body) : send(404, { error: "not_found" });
      }
      const publicPath = PUBLIC_READS.has(path);
      if (publicPath && method === "OPTIONS") return send(204, undefined, path, PREFLIGHT);
      const routed = publicPath && method === "HEAD" ? "GET" : method;
      const match = routes.map((r) => ({ r, m: r.method === routed ? r.re.exec(path) : null })).find((x) => x.m);
      let reply: Reply;
      if (!match) reply = { status: 404, headers: noRouteHeaders(method, path, req.headers), body: { error: { code: "not_found", message: `no route ${method} ${path}` } } };
      else {
        const { r, m } = match;
        // Like the API, the mock accepts the optional usage headers on any route and never fails a request over them.
        const header = (h: string) => (typeof req.headers[h] === "string" ? { [h.slice("dalmatian-".length)]: req.headers[h] as string } : {});
        usage.push({ method, template: r.template, ...header("dalmatian-client"), ...header("dalmatian-command"), ...header("dalmatian-skill") });
        try {
          let email: string | null = null;
          if (r.auth) {
            const tok = /^Bearer (.+)$/.exec(req.headers.authorization ?? "")?.[1];
            const entry = tok ? accessTokens.get(tok) : undefined;
            if (!entry || entry.expired || (entry.expiresAt !== undefined && entry.expiresAt <= now())) throw new ApiError("unauthorized", "missing or invalid bearer token");
            email = entry.email;
          }
          let body: any;
          if (raw && !r.rawBody && r.method !== "GET") {
            // The API refuses an oversized body before parsing it.
            if (bytes.length > MAX_BODY_BYTES) throw new ApiError("validation_failed", `body exceeds ${MAX_BODY_BYTES} bytes`);
            try { body = JSON.parse(raw); } catch { throw new ApiError("validation_failed", "body is not valid JSON"); }
          }
          reply = r.handler({ ip: req.socket.remoteAddress ?? "", params: m!.slice(1), body, raw: bytes, email, query: target.searchParams, headers: req.headers });
        } catch (e) {
          if (!(e instanceof ApiError)) throw e;
          reply = { status: STATUS[e.code], headers: e.headers, body: { error: { code: e.code, message: e.message, ...(e.details ? { details: e.details } : {}) } } };
        }
        try {
          assertMatchesContract(routed, r.template, reply.status, reply.body);
        } catch (e) {
          return send(500, { error: { code: "internal", message: (e as Error).message } }, r.template);
        }
        return send(reply.status, reply.body, r.template, publicPath ? { ...reply.headers, ...CORS } : reply.headers);
      }
      send(reply.status, reply.body, path, reply.headers);
    } catch (e) {
      send(500, { error: { code: "internal", message: (e as Error).message } });
    }
  });

  await new Promise<void>((ok) => server.listen(opts.port ?? 0, "127.0.0.1", ok));
  url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;

  return {
    url, state, seen, usage, stripe, webhookSecret,
    stripeWebhook: (raw, signature) => billing.webhook(Buffer.from(raw), signature).status,
    setBilling: (enabled) => { billingOn = enabled; },
    close: () => new Promise((ok) => { server.close(() => ok()); server.closeAllConnections(); }),
    approve: (uc) => mustSetStatus(uc, "approved"),
    deny: (uc) => mustSetStatus(uc, "denied"),
    expireDevice: (uc) => mustSetStatus(uc, "expired"),
    expireAccessTokens: () => { for (const t of accessTokens.values()) t.expired = true; },
    revokeAllTokens: () => { accessTokens.clear(); refreshTokens.clear(); },
    slowDownNext: () => { slowDown = true; },
  };
}
