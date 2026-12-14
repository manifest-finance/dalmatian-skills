import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { LookoutError } from "../errors.js";
import { api, apiPublic, baseUrl, LOGIN_HINT, sameApi } from "../api.js";
import { clearSignup, readCredentials, readSignup, removePrivate, signupExpired, signupPath, writePrivate, writeSignup } from "../config.js";
import type { Io } from "../main.js";
import { emit } from "../output.js";
import { loginStart, loginWait } from "./auth.js";

interface Team { slug: string; plan: string; monitors: { current: number; limit: number | null }; claim_by?: string; delete_at?: string }

/** A person session stored for the API in use; one for another API is not used here (api.ts). */
const signedIn = (io: Io): boolean => {
  const c = readCredentials(io);
  return c !== null && sameApi(io, c.api_url);
};

export async function signup(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: {}, allowPositionals: false });
  baseUrl(io);
  if (io.env.LOOKOUT_TOKEN) throw new LookoutError("usage", "LOOKOUT_TOKEN is set, so there is already an account to use; unset it to sign up");
  // A session stored for another API does not count here; signing up leaves it as it is.
  if (signedIn(io)) throw new LookoutError("usage", "you are signed in; sign up is for use without an account");
  const old = readSignup(io);
  // A file that is there but cannot be read may hold an account's only token, so it is not replaced either.
  if (!old && existsSync(signupPath(io))) {
    throw new LookoutError("usage", `${signupPath(io)} exists but is not a readable sign-up; it may hold an account's token, so it is not replaced. Move it away to open a new account`);
  }
  // Another API's account may still be live there, so it is never replaced; the person decides.
  if (old && !sameApi(io, old.api_url)) {
    throw new LookoutError("usage", `an unclaimed account (${old.team}) exists for another API, ${old.api_url}; if it is no longer wanted, remove ${signupPath(io)}`);
  }
  if (old && !signupExpired(old)) throw new LookoutError("usage", `an unclaimed account already exists (${old.team}); claim it with: lookout claim`);
  // The token exists only in the response, so storing it is proven before the account is opened.
  try { writePrivate(io, "signup.check", ""); removePrivate(io, "signup.check"); } catch (e) {
    throw new LookoutError("usage", `cannot store the account's token (${(e as Error).message}); no account was opened`);
  }
  let r: { team: Team; token: string };
  try { r = await apiPublic<{ team: Team; token: string }>(io, "POST", "/v1/signup"); } catch (e) {
    // An API that predates sign-up answers 404. To the caller that is sign-up being closed, so it has the same exit status.
    if (e instanceof LookoutError && e.http?.status === 404) {
      throw new LookoutError("rate_limited", `this API does not offer sign-up without an account (POST /v1/signup answered 404); ${LOGIN_HINT}`);
    }
    throw e;
  }
  writeSignup(io, { api_url: baseUrl(io), team: r.team.slug, token: r.token, ...(r.team.delete_at && { delete_at: r.team.delete_at }) });
  if (old) io.stderr("the earlier unclaimed account had expired; this is a new one\n");
  const t = r.team;
  emit(io, json, t, () => {
    const dates = [t.claim_by && `claim by ${t.claim_by.slice(0, 10)}`, t.delete_at && `deleted ${t.delete_at.slice(0, 10)}`].filter(Boolean).join(", ");
    return [t.slug, `${t.monitors.limit} monitors`, ...(dates ? [dates] : []), "claim it with: lookout claim"].join("\n");
  });
}

export async function claim(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { start: { type: "boolean" }, wait: { type: "boolean" } }, allowPositionals: false });
  if (values.start && values.wait) throw new LookoutError("usage", "use --start or --wait, not both");
  const s = readSignup(io);
  if (!s) throw new LookoutError("usage", "nothing to claim; lookout signup opens an account");
  if (!sameApi(io, s.api_url)) {
    throw new LookoutError("usage", `the unclaimed account ${s.team} was opened on another API, ${s.api_url}; `
      + `to claim it, set LOOKOUT_API_URL to ${s.api_url} and run lookout claim again`);
  }
  if (!io.env.LOOKOUT_TOKEN && !signedIn(io)) {
    // The device flow `login` runs; its "signed in" line is dropped so the output is the claim's alone.
    if (!values.wait) await loginStart(io, json);
    if (values.start) return;
    await loginWait({ ...io, stdout: () => {} }, json, "claim");
  }
  try {
    const t = await api<Team>(io, "POST", `/v1/teams/${encodeURIComponent(s.team)}/claim`, { body: { token: s.token } });
    clearSignup(io);
    emit(io, json, t, `claimed ${t.slug}: ${t.plan} plan, up to ${t.monitors.limit} monitors`);
  } catch (e) {
    if (!(e instanceof LookoutError && e.http?.status === 404)) throw e;
    // The claim may have committed before an earlier run could clear the file: the team is then the person's.
    const mine = (await api<{ teams: Team[] }>(io, "GET", "/v1/me")).teams.find((t) => t.slug === s.team);
    if (!mine) {
      throw new LookoutError("not_found", `the account ${s.team} was not found, was claimed by someone else, or has expired; lookout whoami shows your teams; the stored sign-up is kept`);
    }
    clearSignup(io);
    emit(io, json, mine, `claimed ${mine.slug}: ${mine.plan} plan, up to ${mine.monitors.limit} monitors`);
  }
}
