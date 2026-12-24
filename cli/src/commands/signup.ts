import { existsSync } from "node:fs";
import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api, apiPublic, baseUrl, LOGIN_HINT, sameApi, signupGone } from "../api.js";
import { clearSignedOut, clearSignup, readCredentials, readSignedOut, readSignup, removePrivate, signupExpired, signupPath, writePrivate, writeSignup } from "../config.js";
import type { Io } from "../main.js";
import { emit, printable, utc } from "../output.js";
import { teamBase } from "../team.js";
import { loginStart, loginWait } from "./auth.js";
import { renameCommand, renameTeam } from "./team.js";

/** The name the API gives a team opened by sign-up; a claim keeps it. */
const UNCLAIMED_NAME = "Unclaimed";

interface Team { slug: string; name?: string; plan: string; monitors: { current: number; limit: number | null }; claim_by?: string; delete_at?: string;
  /** Only in the answer to a claim, from an API whose claim cancels the token from sign-up. */
  signup_token?: { revoked: boolean; next: string } }

/** A person session stored for the API in use; one for another API is not used here (api.ts). */
const signedIn = (io: Io): boolean => {
  const c = readCredentials(io);
  return c !== null && sameApi(io, c.api_url);
};

export async function signup(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { "new-account": { type: "boolean" } }, allowPositionals: false });
  baseUrl(io);
  if (io.env.DALMATIAN_TOKEN) throw new DalmatianError("usage", "DALMATIAN_TOKEN is set, so there is already an account to use; unset it to sign up");
  // A session stored for another API does not count here; signing up leaves it as it is.
  if (signedIn(io)) throw new DalmatianError("usage", "you are signed in; sign up is for use without an account");
  // This machine was signed in before (the account may have no team): a second account only when asked for by name.
  const out = readSignedOut(io);
  if (out && sameApi(io, out.api_url) && !values["new-account"]) {
    throw new DalmatianError("usage", `${out.reason === "ended" ? "your session ended" : "you signed out"}; this machine was signed in before, so sign in with that account; `
      + `${LOGIN_HINT}. To open a second, separate account without a sign-in instead, run: dalmatian signup --new-account`);
  }
  const old = readSignup(io);
  // A file that is there but cannot be read may hold an account's only token, so it is not replaced either.
  if (!old && existsSync(signupPath(io))) {
    throw new DalmatianError("usage", `${signupPath(io)} exists but is not a readable sign-up; it may hold an account's token, so it is not replaced. Move it away to open a new account`);
  }
  // Another API's account may still be live there, so it is never replaced; the person decides.
  if (old && !sameApi(io, old.api_url)) {
    throw new DalmatianError("usage", `an unclaimed account (${old.team}) exists for another API, ${old.api_url}; if it is no longer wanted, remove ${signupPath(io)}`);
  }
  if (old && !signupExpired(old)) throw new DalmatianError("usage", `an unclaimed account already exists (${old.team}); claim it with: dalmatian claim`);
  // The token exists only in the response, so storing it is proven before the account is opened.
  try { writePrivate(io, "signup.check", ""); removePrivate(io, "signup.check"); } catch (e) {
    throw new DalmatianError("usage", `cannot store the account's token (${(e as Error).message}); no account was opened`);
  }
  let r: { team: Team; token: string };
  try { r = await apiPublic<{ team: Team; token: string }>(io, "POST", "/v1/signup"); } catch (e) {
    // An API that predates sign-up answers 404. To the caller that is sign-up being closed, so it has the same exit status.
    if (e instanceof DalmatianError && e.http?.status === 404) {
      throw new DalmatianError("rate_limited", `this API does not offer sign-up without an account (POST /v1/signup answered 404); ${LOGIN_HINT}`);
    }
    throw e;
  }
  writeSignup(io, { api_url: baseUrl(io), team: r.team.slug, token: r.token, ...(r.team.delete_at && { delete_at: r.team.delete_at }) });
  clearSignedOut(io, baseUrl(io));
  if (old) io.stderr("the earlier sign-up was past its deletion date; this is a new account\n");
  const t = r.team;
  emit(io, json, t, () => {
    const dates = [t.claim_by && `claim by ${utc(t.claim_by)}`, t.delete_at && `deleted ${utc(t.delete_at)}`].filter(Boolean).join(", ");
    return [t.slug, `${t.monitors.limit} monitors`, ...(dates ? [dates] : []), "an account with no monitor after 24 hours is deleted",
      "claim it with: dalmatian claim"].join("\n");
  });
}

export async function claim(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { start: { type: "boolean" }, wait: { type: "boolean" }, name: { type: "string" } }, allowPositionals: false });
  if (values.start && values.wait) throw new DalmatianError("usage", "use --start or --wait, not both");
  const name = values.name;
  if (name !== undefined && !name.trim()) throw new DalmatianError("usage", "--name needs a team name");
  const s = readSignup(io);
  if (!s) throw new DalmatianError("usage", "nothing to claim; dalmatian signup opens an account");
  if (!sameApi(io, s.api_url)) {
    throw new DalmatianError("usage", `the unclaimed account ${s.team} was opened on another API, ${s.api_url}; `
      + `to claim it, set DALMATIAN_API_URL to ${s.api_url} and run dalmatian claim again`);
  }
  if (!io.env.DALMATIAN_TOKEN && !signedIn(io)) {
    // Nothing is left to claim past delete_at, so no one is asked to sign in for it.
    if (!values.wait && signupExpired(s)) throw new DalmatianError("not_found", signupGone(io, s).message);
    // The device flow `login` runs; its "signed in" line is dropped so the output is the claim's alone.
    if (!values.wait) await loginStart(io, json);
    if (values.start) return;
    await loginWait({ ...io, stdout: () => {} }, json, "claim");
  }
  const t = await claimTeam(io, s);
  clearSignup(io);
  const cancelled = t.signup_token?.revoked === true
    ? "\nthe token from sign-up is cancelled; for CI or another agent, issue a new one: dalmatian token issue <name>" : "";
  const line = `claimed ${t.slug}: ${t.plan} plan, up to ${t.monitors.limit} monitors${cancelled}`;
  if (name === undefined) {
    // The API leaves a claimed team named as sign-up named it, so the person is shown how to name it.
    emit(io, json, t, () => line + (t.name === UNCLAIMED_NAME ? "\nname your team: dalmatian team rename <name>" : ""));
    return;
  }
  // Only a team claimed before has another name: --name is for naming a new team, so it keeps the one it has.
  const keeps = t.name !== undefined && t.name !== UNCLAIMED_NAME;
  if (keeps && t.name !== name) {
    io.stderr(`the team is already named ${printable(t.name!)}, so it was not renamed; to rename it, run: ${renameCommand(t.slug, name)}\n`);
  }
  // The claim has committed: a rename that fails keeps it, and says how to retry.
  let named: Team;
  try {
    named = keeps ? t : await renameTeam(io, teamBase(t.slug), name);
  } catch (e) {
    if (!(e instanceof DalmatianError)) throw e;
    if (!json) io.stdout(line + "\n");
    throw new DalmatianError(e.code, `claimed ${t.slug}, but naming it failed: ${e.message}; to retry, run: ${renameCommand(t.slug, name)}`, e.details);
  }
  emit(io, json, { ...named, ...(t.signup_token && { signup_token: t.signup_token }) },
    () => `claimed ${named.slug} (${printable(named.name ?? name)}): ${named.plan} plan, up to ${named.monitors.limit} monitors${cancelled}`);
}

/** Claim the stored sign-up's team for the signed-in person, and return it. */
async function claimTeam(io: Io, s: { team: string; token: string }): Promise<Team> {
  try {
    return await api<Team>(io, "POST", `/v1/teams/${encodeURIComponent(s.team)}/claim`, { body: { token: s.token } });
  } catch (e) {
    // The variable wins over any sign-in, so the API's "sign in as a person" cannot help while it is set.
    if (e instanceof DalmatianError && e.code === "validation_failed" && io.env.DALMATIAN_TOKEN) {
      throw new DalmatianError(e.code, `${e.message}; DALMATIAN_TOKEN is set, and the CLI uses it instead of a sign-in: unset DALMATIAN_TOKEN, then run dalmatian claim`, e.details);
    }
    if (!(e instanceof DalmatianError && e.http?.status === 404)) throw e;
    // The claim may have committed before an earlier run could clear the file: the team is then the person's.
    const mine = (await api<{ teams: Team[] }>(io, "GET", "/v1/me")).teams.find((t) => t.slug === s.team);
    if (!mine) {
      throw new DalmatianError("not_found", `the account ${s.team} was not found, was claimed by someone else, or has expired; dalmatian whoami shows your teams; the stored sign-up is kept`);
    }
    return mine;
  }
}
