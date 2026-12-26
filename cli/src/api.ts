import { EXIT, DalmatianError, type ErrorCode } from "./errors.js";
import { clearCredentials, readCredentials, readSignedOut, readSignup, signupExpired, signupPath, writeCredentials, writeSignedOut, type Signup } from "./config.js";
import { DEFAULT_API_URL, sameService } from "./hosted.js";
import type { Io } from "./main.js";

export { DEFAULT_API_URL, LEGACY_API_URL } from "./hosted.js";

export const baseUrl = (io: Io): string => {
  // DALMATIAN_API_URL overrides the default, for the local mock and development.
  const u = io.env.DALMATIAN_API_URL || DEFAULT_API_URL;
  // The bearer token and channel secrets go to this URL, so the identity-provider rule applies.
  if (!endpointOk(u)) throw new DalmatianError("usage", "DALMATIAN_API_URL must be https, or plain http only on a loopback address such as 127.0.0.1");
  return u.replace(/\/+$/, "");
};

/**
 * The OAuth client id the device flow sends: DALMATIAN_CLIENT_ID when set, otherwise the client_id the API's discovery
 * document names. An older deployment serves none, and the id must then be configured.
 * Refresh does not call this: it sends the id stored with the session at login.
 */
export const clientId = (io: Io, discovered: string | undefined): string => {
  const id = io.env.DALMATIAN_CLIENT_ID || discovered;
  if (!id) {
    throw new DalmatianError("usage", `DALMATIAN_CLIENT_ID is not set and ${baseUrl(io)}/.well-known/oauth-authorization-server names no client_id; `
      + "set DALMATIAN_CLIENT_ID to the client id of the identity provider it names (the local mock accepts dalmatian-cli)");
  }
  return id;
};

/** For people and for agents, whose shell cannot show the code while plain `dalmatian login` waits. */
export const LOGIN_HINT = "run: dalmatian login (agents: dalmatian login --start, then dalmatian login --wait)";

/**
 * Was this stored URL recorded for the API the environment points at? Compares origins, and counts the hosted API's
 * official and AWS addresses as one, so what an older CLI stored under the AWS address is still used (hosted.ts).
 */
export const sameApi = (io: Io, stored: string): boolean => sameService(stored, baseUrl(io));

interface Raw { status: number; text: string; retryAfter: string | null }

const TIMED_OUT = "cannot reach the API: request timed out";

/**
 * The timeout for one request, in whole milliseconds (AbortSignal.timeout refuses a fraction): the usual per-request
 * timeout, capped to what is left before `deadline`, a time on the io.now clock. Past the deadline nothing is sent.
 */
function budget(io: Io, deadline?: number): number {
  const cap = io.timeoutMs ?? 30000;
  if (deadline === undefined) return Math.max(1, Math.floor(cap));
  const left = Math.floor(Math.min(cap, deadline - (io.now ?? (() => performance.now()))()));
  if (left <= 0) throw new DalmatianError("unavailable", TIMED_OUT);
  return left;
}

async function send(io: Io, url: string, init: RequestInit, deadline?: number): Promise<Raw> {
  const ms = budget(io, deadline);
  try {
    // redirect: "manual" keeps the bearer from following a redirect to another host, and the caller reports the 3xx status.
    const res = await fetch(url, { ...init, redirect: "manual", signal: AbortSignal.timeout(ms) });
    return { status: res.status, text: await res.text(), retryAfter: res.headers.get("retry-after") };
  } catch (e) {
    throw new DalmatianError("unavailable", (e as Error).name === "TimeoutError" ? TIMED_OUT : "cannot reach the API: network error");
  }
}

const parse = (text: string): unknown => {
  try { return JSON.parse(text); } catch { return undefined; }
};

const LOOPBACK = ["127.0.0.1", "localhost", "[::1]", "::1"];

/** An identity-provider endpoint must be https, or plain http only on loopback (local mock). */
export function endpointOk(u: unknown): u is string {
  if (typeof u !== "string") return false;
  try {
    const x = new URL(u);
    return x.protocol === "https:" || (x.protocol === "http:" && LOOPBACK.includes(x.hostname));
  } catch { return false; }
}

export interface Endpoints { device_authorization_endpoint: string; token_endpoint: string }

/**
 * Read the identity provider's endpoints from the API's discovery document, and the client id it names, if any.
 * A client_id that is not a non-empty string is treated as absent.
 */
export async function discover(io: Io): Promise<{ endpoints: Endpoints; client_id?: string }> {
  const r = await send(io, baseUrl(io) + "/.well-known/oauth-authorization-server", { method: "GET" });
  const d = parse(r.text) as (Partial<Endpoints> & { client_id?: unknown }) | undefined;
  if (r.status !== 200 || !d || typeof d !== "object") throw new DalmatianError("unavailable", `the API returned HTTP ${r.status} for its discovery document`);
  if (!endpointOk(d.device_authorization_endpoint) || !endpointOk(d.token_endpoint)) {
    throw new DalmatianError("unavailable", "the discovery document has a missing or insecure endpoint");
  }
  return {
    endpoints: { device_authorization_endpoint: d.device_authorization_endpoint, token_endpoint: d.token_endpoint },
    ...(typeof d.client_id === "string" && d.client_id !== "" ? { client_id: d.client_id } : {}),
  };
}

/** POST an OAuth form to an identity-provider endpoint. The body is RFC 8628 shaped, not the Dalmatian envelope. */
export async function oauthPost(io: Io, endpoint: string, form: Record<string, string>, deadline?: number): Promise<{ status: number; body: any }> {
  if (!endpointOk(endpoint)) throw new DalmatianError("unavailable", "refusing an insecure or malformed identity-provider endpoint");
  const r = await send(io, endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  }, deadline);
  const body = parse(r.text);
  if (body === null || typeof body !== "object") throw new DalmatianError("unavailable", `the API returned HTTP ${r.status} with an unreadable body`);
  return { status: r.status, body };
}

/**
 * `deadline`, a time on the io.now clock, bounds the whole call for a caller with a deadline of its own: the request,
 * a token refresh after a 401 and the request sent again. Each is capped to the time left, and none starts after it.
 */
type Opts = { body?: unknown; headers?: Record<string, string>; deadline?: number };

async function request<T>(io: Io, method: string, path: string, token: string | null, opts: Opts): Promise<T> {
  budget(io, opts.deadline);   // past the deadline it throws here, before anything is sent
  const r = await send(io, baseUrl(io) + path, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...io.usage,
      ...opts.headers,
      ...(token !== null ? { authorization: `Bearer ${token}` } : {}),
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  }, opts.deadline).catch((e) => { if (e instanceof DalmatianError) e.outcomeUnknown = true; throw e; });
  const failed = (code: ErrorCode, message: string, details?: Record<string, unknown>): DalmatianError => {
    const err = new DalmatianError(code, message, details);
    if (r.status >= 500 || (r.status >= 200 && r.status < 300)) err.outcomeUnknown = true;
    return err;
  };
  if (r.status >= 200 && r.status < 300) {
    if (r.status === 204 || r.text.trim() === "") return undefined as T;
    const ok = parse(r.text);
    if (ok === undefined) throw failed("unavailable", `the API returned HTTP ${r.status} with a non-JSON body`);
    return ok as T;
  }
  const body = parse(r.text) as { error?: { code?: unknown; message?: unknown; details?: Record<string, unknown> } } | undefined;
  if (body === undefined) throw failed("unavailable", `the API returned HTTP ${r.status} with a non-JSON body`);
  const e = body?.error;
  if (!e || typeof e.code !== "string" || !Object.hasOwn(EXIT, e.code)) {
    throw failed("internal", `the API returned HTTP ${r.status} with an unrecognised error`);
  }
  // A 503 is the API saying it cannot do this right now (for an upgrade, Stripe unreachable or billing not configured
  // on the deployment), not a fault in the request: it is reported as unavailable whatever code the body carries.
  const code = r.status === 503 && e.code === "internal" ? "unavailable" : e.code as ErrorCode;
  const err = failed(code, typeof e.message === "string" ? e.message : "", e.details);
  err.http = { status: r.status, code: e.code, ...(r.retryAfter !== null ? { retryAfter: r.retryAfter } : {}) };
  throw err;
}

/** Credentials written before the client id was configurable were issued to this id, which keeps the command's old name. */
const LEGACY_CLIENT_ID = "lookout-cli";

const NOT_SIGNED_IN = `not signed in; ${LOGIN_HINT}, or dalmatian signup to start without an account`;
/**
 * A stored session that could not be refreshed: the person had an account, so this is not a reason to sign up. Said
 * again by every later command until a sign-in or a sign-up, as SIGNED_OUT is after `dalmatian logout` (config.ts SignedOut).
 */
const SESSION_ENDED = `your session ended; ${LOGIN_HINT}`;
const SIGNED_OUT = `signed out; ${LOGIN_HINT}`;

const TEAMMATE_CLAIMED = "If someone on your team did, ask them for an invite code, then run dalmatian login and dalmatian team join. ";
/**
 * The stored sign-up token reaches no account. The API answers the same whether the account was claimed, which can cancel
 * the token, or is gone, so the message names both and what to do in each case. signup replaces a file whose delete_at has
 * passed and refuses any other. claim is the way back to a claimed account until then: it signs in, finds the account
 * and removes the file, which login would leave behind. Past delete_at claim refuses, and login is the way.
 */
export const signupGone = (io: Io, s: Signup): DalmatianError => new DalmatianError("unauthorized", signupExpired(s)
  ? `the unclaimed account ${s.team} has expired and is deleted, with its monitors, unless it was claimed. `
    + "If you claimed it, run dalmatian login. " + TEAMMATE_CLAIMED + "Only if nobody claimed it, run dalmatian signup to open a new account"
  : `the stored sign-up token no longer reaches an account: ${s.team} was claimed, has expired or was deleted. `
    + "If you claimed it, it still exists with its monitors: run dalmatian claim again to get back to it. " + TEAMMATE_CLAIMED
    + `Only if nobody claimed it, remove ${signupPath(io)} and run dalmatian signup to open a new account`);

/** The stored sign-up when api() sends its token: DALMATIAN_TOKEN is unset and no session is stored for this API. */
export function signupInUse(io: Io): Signup | null {
  if (io.env.DALMATIAN_TOKEN) return null;
  const c = readCredentials(io);
  if (c && sameApi(io, c.api_url)) return null;
  const s = readSignup(io);
  return s && sameApi(io, s.api_url) ? s : null;
}

/**
 * Whether the team is the stored sign-up's and not claimed yet. The file, not the a- slug, tells an unclaimed team apart,
 * since a claimed team keeps its slug. The file can outlast the claim, but a person's session reaches claimed teams only.
 */
export function isSignupTeam(io: Io, team: string): boolean {
  const c = readCredentials(io);
  const person = !io.env.DALMATIAN_TOKEN && c !== null && sameApi(io, c.api_url);
  return !person && readSignup(io)?.team === team;
}

/** A call that needs no sign-in: the same request path as api(), with no Authorization header. */
export const apiPublic = <T>(io: Io, method: string, path: string, opts: Opts = {}): Promise<T> =>
  request<T>(io, method, path, null, opts);

export async function api<T>(io: Io, method: string, path: string, opts: Opts = {}): Promise<T> {
  baseUrl(io);   // fail early on an insecure DALMATIAN_API_URL
  const envToken = io.env.DALMATIAN_TOKEN;
  if (envToken) {
    // A token from the environment carries no record of the API that issued it, unlike a stored session, so it goes
    // only to an API named explicitly: never silently to the default.
    if (!io.env.DALMATIAN_API_URL) {
      throw new DalmatianError("usage", "DALMATIAN_TOKEN is set but DALMATIAN_API_URL is not; set DALMATIAN_API_URL to the API that issued the token "
        + `(the hosted API: ${DEFAULT_API_URL}), or unset DALMATIAN_TOKEN to use dalmatian login`);
    }
    try { return await request<T>(io, method, path, envToken, opts); } catch (e) {
      // The variable wins over stored credentials, so `dalmatian login` cannot repair this.
      if (e instanceof DalmatianError && e.code === "unauthorized") throw new DalmatianError("unauthorized", "the API rejected DALMATIAN_TOKEN; replace it, or unset it to use dalmatian login");
      throw e;
    }
  }

  // A session stored for another API is not used here, and does not hide a sign-up made on this one.
  const stored = readCredentials(io);
  const creds = stored && sameApi(io, stored.api_url) ? stored : null;
  if (!creds) {
    const s = readSignup(io);
    // The sign-up token goes only to the API that issued it.
    if (!s || !sameApi(io, s.api_url)) {
      if (stored) throw new DalmatianError("unauthorized", `signed in to a different API; ${LOGIN_HINT}`);
      if (s) throw new DalmatianError("unauthorized", `signed up on a different API; ${LOGIN_HINT}`);
      const out = readSignedOut(io);
      const gone = out && sameApi(io, out.api_url) ? (out.reason === "ended" ? SESSION_ENDED : SIGNED_OUT) : null;
      throw new DalmatianError("unauthorized", gone ?? NOT_SIGNED_IN);
    }
    // Past delete_at the API still answers /v1/me with no teams; the CLI says what happened instead.
    if (signupExpired(s)) throw signupGone(io, s);
    try { return await request<T>(io, method, path, s.token, opts); } catch (e) {
      if (e instanceof DalmatianError && e.code === "unauthorized") throw signupGone(io, s);
      throw e;
    }
  }

  try {
    return await request<T>(io, method, path, creds.access_token, opts);
  } catch (e) {
    if (!(e instanceof DalmatianError) || e.code !== "unauthorized") throw e;
  }

  const fail = () => {
    clearCredentials(io);
    writeSignedOut(io, { api_url: creds.api_url, reason: "ended" });
    return new DalmatianError("unauthorized", SESSION_ENDED);
  };
  if (!creds.refresh_token) throw fail();   // the provider issued none at login
  // The refresh token goes only to the endpoint recorded at login, never to a rediscovered one.
  const r = await oauthPost(io, creds.token_endpoint, { grant_type: "refresh_token", refresh_token: creds.refresh_token, client_id: creds.client_id ?? LEGACY_CLIENT_ID }, opts.deadline);
  const t = r.body;
  if (r.status >= 400 && r.status < 500 && (t.error === "invalid_grant" || t.error === "invalid_client")) {
    // Another dalmatian process may have spent this refresh token first; its session is used, not cleared.
    const now = readCredentials(io);
    if (!now || now.refresh_token === creds.refresh_token || !sameApi(io, now.api_url)) throw fail();
    return request<T>(io, method, path, now.access_token, opts);
  }
  if (r.status !== 200 || typeof t.access_token !== "string") {
    throw new DalmatianError("unavailable", `the identity provider returned HTTP ${r.status} for the refresh`);
  }
  // A provider that does not rotate refresh tokens sends no new one; the current one stays valid (RFC 6749, section 6).
  const fresh = { api_url: creds.api_url, token_endpoint: creds.token_endpoint, client_id: creds.client_id, access_token: t.access_token,
    refresh_token: typeof t.refresh_token === "string" ? t.refresh_token : creds.refresh_token };
  writeCredentials(io, fresh);
  try {
    return await request<T>(io, method, path, fresh.access_token, opts);
  } catch (e) {
    if (e instanceof DalmatianError && e.code === "unauthorized") throw fail();
    throw e;
  }
}
