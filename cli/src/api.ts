import { EXIT, LookoutError, type ErrorCode } from "./errors.js";
import { clearCredentials, readCredentials, writeCredentials } from "./config.js";
import type { Io } from "./main.js";

export const baseUrl = (io: Io): string => {
  const u = io.env.LOOKOUT_API_URL;
  if (!u) throw new LookoutError("usage", "LOOKOUT_API_URL is not set");
  // The bearer token and channel secrets go to this URL, so the identity-provider rule applies.
  if (!endpointOk(u)) throw new LookoutError("usage", "LOOKOUT_API_URL must be https, or plain http only on a loopback address such as 127.0.0.1");
  return u.replace(/\/+$/, "");
};

/** For people and for agents, whose shell cannot show the code while plain `lookout login` waits. */
export const LOGIN_HINT = "run: lookout login (agents: lookout login --start, then lookout login --wait)";

const sameOrigin = (a: string, b: string) => {
  try { return new URL(a).origin === new URL(b).origin; } catch { return false; }
};

interface Raw { status: number; text: string }

async function send(io: Io, url: string, init: RequestInit): Promise<Raw> {
  try {
    // redirect: "error" keeps the bearer from following a redirect to another host.
    const res = await fetch(url, { ...init, redirect: "error", signal: AbortSignal.timeout(io.timeoutMs ?? 30000) });
    return { status: res.status, text: await res.text() };
  } catch (e) {
    throw new LookoutError("unavailable", `cannot reach the API: ${(e as Error).name === "TimeoutError" ? "request timed out" : "network error"}`);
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

/** Read the identity provider's endpoints from the API's discovery document. */
export async function discover(io: Io): Promise<Endpoints> {
  const r = await send(io, baseUrl(io) + "/.well-known/oauth-authorization-server", { method: "GET" });
  const d = parse(r.text) as Partial<Endpoints> | undefined;
  if (r.status !== 200 || !d || typeof d !== "object") throw new LookoutError("unavailable", `the API returned HTTP ${r.status} for its discovery document`);
  if (!endpointOk(d.device_authorization_endpoint) || !endpointOk(d.token_endpoint)) {
    throw new LookoutError("unavailable", "the discovery document has a missing or insecure endpoint");
  }
  return { device_authorization_endpoint: d.device_authorization_endpoint, token_endpoint: d.token_endpoint };
}

/** POST an OAuth form to an identity-provider endpoint. The body is RFC 8628 shaped, not the Lookout envelope. */
export async function oauthPost(io: Io, endpoint: string, form: Record<string, string>): Promise<{ status: number; body: any }> {
  if (!endpointOk(endpoint)) throw new LookoutError("unavailable", "refusing an insecure or malformed identity-provider endpoint");
  const r = await send(io, endpoint, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form),
  });
  const body = parse(r.text);
  if (body === null || typeof body !== "object") throw new LookoutError("unavailable", `the API returned HTTP ${r.status} with an unreadable body`);
  return { status: r.status, body };
}

async function request<T>(io: Io, method: string, path: string, token: string, opts: { body?: unknown; headers?: Record<string, string> }): Promise<T> {
  const r = await send(io, baseUrl(io) + path, {
    method,
    headers: {
      ...(opts.body !== undefined ? { "content-type": "application/json" } : {}),
      ...opts.headers,
      authorization: `Bearer ${token}`,
    },
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
  });
  if (r.status >= 200 && r.status < 300) {
    if (r.status === 204 || r.text.trim() === "") return undefined as T;
    const ok = parse(r.text);
    if (ok === undefined) throw new LookoutError("unavailable", `the API returned HTTP ${r.status} with a non-JSON body`);
    return ok as T;
  }
  const body = parse(r.text) as { error?: { code?: unknown; message?: unknown; details?: Record<string, unknown> } } | undefined;
  if (body === undefined) throw new LookoutError("unavailable", `the API returned HTTP ${r.status} with a non-JSON body`);
  const e = body?.error;
  if (!e || typeof e.code !== "string" || !Object.hasOwn(EXIT, e.code)) {
    throw new LookoutError("internal", `the API returned HTTP ${r.status} with an unrecognised error`);
  }
  throw new LookoutError(e.code as ErrorCode, typeof e.message === "string" ? e.message : "", e.details);
}

const NOT_SIGNED_IN = `not signed in; ${LOGIN_HINT}`;

export async function api<T>(io: Io, method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}): Promise<T> {
  const base = baseUrl(io);
  const envToken = io.env.LOOKOUT_TOKEN;
  if (envToken) return request<T>(io, method, path, envToken, opts);

  const creds = readCredentials(io);
  if (!creds) throw new LookoutError("unauthorized", NOT_SIGNED_IN);
  if (!sameOrigin(creds.api_url, base)) throw new LookoutError("unauthorized", `signed in to a different API; ${LOGIN_HINT}`);

  try {
    return await request<T>(io, method, path, creds.access_token, opts);
  } catch (e) {
    if (!(e instanceof LookoutError) || e.code !== "unauthorized") throw e;
  }

  const fail = () => { clearCredentials(io); return new LookoutError("unauthorized", NOT_SIGNED_IN); };
  // The refresh token goes only to the endpoint recorded at login, never to a rediscovered one.
  const r = await oauthPost(io, creds.token_endpoint, { grant_type: "refresh_token", refresh_token: creds.refresh_token, client_id: "lookout-cli" });
  const t = r.body;
  if (r.status >= 400 && r.status < 500 && (t.error === "invalid_grant" || t.error === "invalid_client")) throw fail();
  if (r.status !== 200 || typeof t.access_token !== "string" || typeof t.refresh_token !== "string") {
    throw new LookoutError("unavailable", `the identity provider returned HTTP ${r.status} for the refresh`);
  }
  const fresh = { api_url: creds.api_url, token_endpoint: creds.token_endpoint, access_token: t.access_token, refresh_token: t.refresh_token,
    expires_at: Date.now() + (typeof t.expires_in === "number" ? t.expires_in : 3600) * 1000 };
  writeCredentials(io, fresh);
  try {
    return await request<T>(io, method, path, fresh.access_token, opts);
  } catch (e) {
    if (e instanceof LookoutError && e.code === "unauthorized") throw fail();
    throw e;
  }
}
