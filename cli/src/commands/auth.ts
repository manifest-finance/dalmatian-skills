import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api, baseUrl, clientId, discover, endpointOk, LOGIN_HINT, oauthPost, sameApi, signupGone, signupInUse } from "../api.js";
import { type Credentials, clearCredentials, clearSignedOut, readCredentials, readPrivate, readSignup, signupExpired, removePrivate, writeCredentials, writePrivate, writeSignedOut } from "../config.js";
import type { Io } from "../main.js";
import { emit, utc } from "../output.js";
import { NO_TEAM } from "../team.js";

const PENDING = "pending-login.json";
const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const SLOW_DOWN_STEP_MS = 5000;

interface Pending {
  api_url: string; client_id: string; device_authorization_endpoint: string; token_endpoint: string; device_code: string; interval: number; expires_in: number;
  sign_in_host?: string;
}

/**
 * The device page signs in as whoever the browser is already signed in as and offers no way to change it. With no
 * stored session there is no logout URL to give (a bare AuthKit /api/logout lands on an error page), so this says how.
 */
export const switchAccountHint = (host?: string): string =>
  `If the browser signs you in as the wrong account, open the device link in a private window, or clear that browser's cookies for ${host ?? "the Dalmatian sign-in site"} first`;

/** A device code's lifetime in words: "5 minutes", "1 minute", "45 seconds". */
const lifetime = (s: number): string => {
  const n = s >= 60 ? Math.round(s / 60) : s;
  return `${n} ${s >= 60 ? "minute" : "second"}${n === 1 ? "" : "s"}`;
};

const hostOf = (u: unknown): string | undefined => typeof u === "string" && endpointOk(u) ? new URL(u).host : undefined;

/**
 * WorkOS's documented logout URL for the stored session: it ends that session, signs the browser out and lands on the
 * default sign-out URI set in the dashboard (the device page in Production), where a bare AuthKit /api/logout, having
 * no session, falls back to the app homepage. The session id is the access token's `sid` claim; the token is decoded
 * only to read it, unverified, and is never printed. Absent when there is no session, the token names no session or the token endpoint is not WorkOS's.
 */
export function endSessionUri(c: Credentials | null): string | undefined {
  if (!c || !endpointOk(c.token_endpoint)) return undefined;
  // The URL is WorkOS's: build it only for WorkOS's API or the AuthKit domain the session signed in on.
  const tokenHost = new URL(c.token_endpoint).host;
  if (tokenHost !== "api.workos.com" && tokenHost !== c.sign_in_host) return undefined;
  const parts = c.access_token.split(".");
  if (parts.length !== 3) return undefined;
  let sid: unknown;
  try { sid = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"))?.sid; } catch { return undefined; }
  if (typeof sid !== "string" || !/^[A-Za-z0-9_]{1,128}$/.test(sid)) return undefined;
  const u = new URL("/user_management/sessions/logout", c.token_endpoint);
  u.searchParams.set("session_id", sid);
  return u.href;
}

export async function loginStart(io: Io, json: boolean): Promise<void> {
  const base = baseUrl(io);
  const found = await discover(io);
  const ep = found.endpoints;
  const client_id = clientId(io, found.client_id);   // checked before anything is sent to the identity provider
  const r = await oauthPost(io, ep.device_authorization_endpoint, { client_id });
  const d = r.body;
  // RFC 8628 requires verification_uri; verification_uri_complete is optional and some providers omit it.
  const complete = typeof d.verification_uri_complete === "string";
  if (r.status !== 200 || typeof d.device_code !== "string" || typeof d.user_code !== "string"
    || (!complete && typeof d.verification_uri !== "string")) {
    throw new DalmatianError("unavailable", "the API did not issue a device code");
  }
  const host = hostOf(complete ? d.verification_uri_complete : d.verification_uri);
  const stored = readCredentials(io);
  const end = stored && sameApi(io, stored.api_url) ? endSessionUri(stored) : undefined;
  const pending: Pending = {
    api_url: base, client_id, ...ep, device_code: d.device_code,
    interval: Number(d.interval) > 0 ? Number(d.interval) : 5,
    expires_in: Number(d.expires_in) > 0 ? Number(d.expires_in) : 600,
    ...(host && { sign_in_host: host }),
  };
  writePrivate(io, PENDING, JSON.stringify(pending));
  // The identity provider sets the lifetime (WorkOS: 300 s), so the person relaying the code needs to see the deadline.
  const expires_at = new Date(Date.now() + pending.expires_in * 1000).toISOString();
  const open = (complete ? `Open ${d.verification_uri_complete}\nand confirm the code ${d.user_code}` : `Open ${d.verification_uri}\nand enter the code ${d.user_code}`)
    + `\nCode expires in ${lifetime(pending.expires_in)} (at ${utc(expires_at)})`;
  emit(io, json, { user_code: d.user_code, verification_uri: d.verification_uri, verification_uri_complete: d.verification_uri_complete, expires_in: pending.expires_in, expires_at,
    ...(end ? { switch_account_uri: end } : { switch_account_hint: switchAccountHint(host) }) },
    end ? `${open}\nTo sign in as a different account than this browser uses, first open ${end}\nthen the link above` : `${open}\n${switchAccountHint(host)}`);
}

/** `cmd` is the command running the device flow: its errors name that command, so `claim` is not sent to a bare login. */
export async function loginWait(io: Io, json: boolean, cmd: "login" | "claim" = "login"): Promise<void> {
  const hint = cmd === "login" ? LOGIN_HINT : `run: dalmatian ${cmd} (agents: dalmatian ${cmd} --start, then dalmatian ${cmd} --wait)`;
  const p = readPrivate(io, PENDING) as Partial<Pending> | null;
  if (!p || typeof p.device_code !== "string" || typeof p.api_url !== "string" || typeof p.client_id !== "string"
    || !URL.canParse(p.api_url) || !endpointOk(p.token_endpoint) || !endpointOk(p.device_authorization_endpoint)
    || !(p.interval! > 0) || !(p.expires_in! > 0)) {
    removePrivate(io, PENDING);
    throw new DalmatianError("usage", `no login in progress; run: dalmatian ${cmd} --start`);
  }
  if (!sameApi(io, p.api_url)) {
    removePrivate(io, PENDING);
    throw new DalmatianError("usage", `the pending login was started against a different API; run: dalmatian ${cmd} --start`);
  }
  // Says plainly that the code ran out unapproved and how to get a new one; the error code stays `unauthorized`.
  const expired = `login code expired after ${lifetime(p.expires_in!)} before it was approved; run dalmatian ${cmd} --start for a new code`;
  const polls = Math.ceil(p.expires_in! / p.interval!);
  let interval = p.interval! * 1000;
  for (let i = 0; i < polls; i++) {
    const r = await oauthPost(io, p.token_endpoint, { grant_type: GRANT, device_code: p.device_code, client_id: p.client_id });
    const t = r.body;
    if (r.status === 200 && typeof t.access_token === "string") {
      // A provider may issue no refresh token (RFC 6749, section 5.1); the session then ends when the access token does.
      const host = hostOf(typeof p.sign_in_host === "string" ? `https://${p.sign_in_host}` : undefined);
      writeCredentials(io, { api_url: p.api_url, token_endpoint: p.token_endpoint, client_id: p.client_id, access_token: t.access_token,
        refresh_token: typeof t.refresh_token === "string" ? t.refresh_token : "", ...(host && { sign_in_host: host }) });
      removePrivate(io, PENDING);
      clearSignedOut(io, baseUrl(io));
      // WorkOS returns the user with the tokens; naming them is how a person sees the browser chose the wrong account.
      const email = typeof t.user?.email === "string" && t.user.email !== "" ? t.user.email as string : undefined;
      emit(io, json, { signed_in: true, ...(email && { email }) },
        email ? `signed in as ${email}\nnot you? run: dalmatian logout, then open the link it prints before dalmatian login` : "signed in");
      return;
    }
    // A server fault says nothing about the device code, so the login stays pending.
    if (r.status >= 500) throw new DalmatianError("unavailable", `the identity provider returned HTTP ${r.status}; try again with: dalmatian ${cmd} --wait`);
    if (t.error === "slow_down") interval += SLOW_DOWN_STEP_MS;
    else if (t.error !== "authorization_pending") {
      removePrivate(io, PENDING);
      throw new DalmatianError("unauthorized", t.error === "access_denied" ? "login was denied"
        : t.error === "expired_token" ? expired : `login failed; ${hint}`);
    }
    if (i < polls - 1) await io.sleep(interval);
  }
  removePrivate(io, PENDING);
  throw new DalmatianError("unauthorized", expired);
}

export async function login(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { start: { type: "boolean" }, wait: { type: "boolean" } }, allowPositionals: false });
  if (values.start && values.wait) throw new DalmatianError("usage", "use --start or --wait, not both");
  if (!values.wait) await loginStart(io, json);
  if (!values.start) await loginWait(io, json);
}

export async function logout(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: {}, allowPositionals: false });
  // A person who signs out still has an account: later commands say so, and signup asks before opening another.
  const creds = readCredentials(io);
  if (creds) writeSignedOut(io, { api_url: creds.api_url, reason: "logout" });
  clearCredentials(io);
  removePrivate(io, PENDING);
  // The sign-up is kept: deleting it would lose the account. One past delete_at has nothing left to claim, as in whoami.
  const s = readSignup(io);
  const kept = s && !signupExpired(s) ? s : null;
  // The browser stays signed in to the identity provider, so a later login would sign straight back in as this person.
  const end = endSessionUri(creds);
  const signInHost = typeof creds?.sign_in_host === "string" ? hostOf(`https://${creds.sign_in_host}`) : undefined;
  const hint = creds && !end ? switchAccountHint(signInHost) : undefined;
  emit(io, json, { signed_out: true, ...(kept && { unclaimed_team: { slug: kept.team } }), ...(end && { switch_account_uri: end }),
    ...(hint && { switch_account_hint: hint }) },
    `signed out${kept ? `; the unclaimed account ${kept.team} is kept, claim it with: dalmatian claim` : ""}`
    + (end ? `\nyour browser may still be signed in; to sign in as another account, open ${end} before dalmatian login` : "")
    + (hint ? `\n${hint}` : ""));
}

interface Me { user: { id: string; email: string }; teams: { slug: string; name: string; plan: string; monitors: { current: number; limit: number | null }; claim_by?: string }[] }

export async function whoami(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: {}, allowPositionals: false });
  const me = await api<Me>(io, "GET", "/v1/me");
  const lines = [me.user.email || (me.teams.some((t) => t.claim_by) ? "unclaimed account" : ""),
    ...me.teams.map((t) => `${t.slug}  ${t.plan}  ${t.monitors.current} of ${t.monitors.limit ?? "unlimited"} monitors${t.claim_by ? `  claim by ${utc(t.claim_by)}` : ""}`)];
  if (!me.teams.length) {
    // The stored sign-up's token reaches no team: its account is gone, and creating a team cannot help.
    const mine = signupInUse(io);
    if (mine) throw signupGone(io, mine);
    lines.push(NO_TEAM);
  }
  // A person (an empty email included) whose sign-up on this API is still live has an account to claim. Never the token.
  // An account among the person's teams is claimed already. Its file stays: reading the account must not delete a stored
  // token, and dalmatian claim removes it.
  const s = readSignup(io);
  const waiting = s && !me.user.id.startsWith("token:") && sameApi(io, s.api_url) && !signupExpired(s)
    && !me.teams.some((t) => t.slug === s.team) ? s : null;
  if (waiting) lines.push(`an unclaimed account ${waiting.team} is waiting: dalmatian claim`);
  emit(io, json, waiting ? { ...me, unclaimed_team: { slug: waiting.team, ...(waiting.delete_at && { delete_at: waiting.delete_at }) } } : me,
    lines.join("\n"));
}
