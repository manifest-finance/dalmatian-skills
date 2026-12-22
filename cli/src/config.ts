import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { sameService } from "./hosted.js";
import type { Io } from "./main.js";

export interface Credentials {
  api_url: string; token_endpoint: string; access_token: string; refresh_token: string;
  /** The client id the session was issued to; refresh sends the same one. Absent in credentials from older versions. */
  client_id?: string;
  /** The host of the provider's sign-in page, named when saying how to sign in as another account. */
  sign_in_host?: string;
}

export function configDir(io: Io): string {
  const xdg = io.env.XDG_CONFIG_HOME;
  const base = xdg ? xdg : join(io.env.HOME || homedir(), ".config"), dir = join(base, "dalmatian"), old = join(base, "lookout");
  // The command was `lookout` before 0.7.0: carry its session and sign-up over once, so nobody is signed out by the rename.
  if (!existsSync(dir) && existsSync(old)) try { renameSync(old, dir); } catch { /* unreadable: start fresh */ }
  return dir;
}

const file = (io: Io, name: string) => join(configDir(io), name);

/** Temp file + rename, so a reader never sees a partial file; modes are forced because mkdir/open modes do not apply to existing paths. */
export function writePrivate(io: Io, name: string, data: string): void {
  const target = file(io, name), dir = dirname(target);
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  chmodSync(configDir(io), 0o700);
  chmodSync(dir, 0o700);
  const tmp = join(dir, `.${basename(name)}.${randomBytes(6).toString("hex")}.tmp`);
  try {
    writeFileSync(tmp, data, { mode: 0o600 });
    chmodSync(tmp, 0o600);
    renameSync(tmp, target);
  } catch (e) {
    rmSync(tmp, { force: true });
    throw e;
  }
}

export function readPrivate(io: Io, name: string): unknown {
  try { return JSON.parse(readFileSync(file(io, name), "utf8")); } catch { return null; }
}

export function removePrivate(io: Io, name: string): void {
  rmSync(file(io, name), { force: true });
}

export function readCredentials(io: Io): Credentials | null {
  const c = readPrivate(io, "credentials.json") as Partial<Credentials> | null;
  if (!c || typeof c !== "object") return null;
  if (typeof c.api_url !== "string" || typeof c.token_endpoint !== "string" || typeof c.access_token !== "string"
    || typeof c.refresh_token !== "string" || (c.client_id !== undefined && typeof c.client_id !== "string")) return null;
  return c as Credentials;
}

export const writeCredentials = (io: Io, c: Credentials): void => writePrivate(io, "credentials.json", JSON.stringify(c));
export const clearCredentials = (io: Io): void => removePrivate(io, "credentials.json");

/**
 * Left when a person's session goes, by a failed refresh ("ended") or by `dalmatian logout`, so that later commands do
 * not take a person with an account for a new user. A sign-in or a sign-up removes it.
 */
export interface SignedOut { api_url: string; reason: "ended" | "logout" }

export function readSignedOut(io: Io): SignedOut | null {
  const m = readPrivate(io, "signed-out.json") as Partial<SignedOut> | null;
  if (!m || typeof m !== "object" || typeof m.api_url !== "string" || (m.reason !== "ended" && m.reason !== "logout")) return null;
  return m as SignedOut;
}
export const writeSignedOut = (io: Io, m: SignedOut): void => writePrivate(io, "signed-out.json", JSON.stringify(m));
/**
 * Removes the marker for this API only: signing in elsewhere says nothing about the account here. The hosted API's two
 * addresses are one API, so a marker left under either is removed by a sign-in at the other.
 */
export const clearSignedOut = (io: Io, apiUrl: string): void => {
  const m = readSignedOut(io);
  if (m && sameService(m.api_url, apiUrl)) removePrivate(io, "signed-out.json");
};

/** An unclaimed account opened by `dalmatian signup`; the token is the only way to claim it, so it never leaves this file. */
export interface Signup {
  api_url: string; team: string; token: string;
  /** When the team is deleted; absent in files written before it was stored, which count as not expired. */
  delete_at?: string;
}

/** Whether the team is the stored sign-up's. This, not the a- slug, tells an unclaimed team apart: a claimed team keeps its slug. */
export const isSignupTeam = (io: Io, team: string): boolean => readSignup(io)?.team === team;

export function readSignup(io: Io): Signup | null {
  const s = readPrivate(io, "signup.json") as Partial<Signup> | null;
  if (!s || typeof s !== "object" || typeof s.api_url !== "string" || typeof s.team !== "string" || typeof s.token !== "string"
    || (s.delete_at !== undefined && typeof s.delete_at !== "string")) return null;
  return s as Signup;
}

/** The team is gone at delete_at, so nothing remains to claim. The wall clock: delete_at is a calendar time. */
export const signupExpired = (s: Signup): boolean => s.delete_at !== undefined && Date.parse(s.delete_at) <= Date.now();
export const signupPath = (io: Io): string => file(io, "signup.json");
export const writeSignup = (io: Io, s: Signup): void => writePrivate(io, "signup.json", JSON.stringify(s));
export const clearSignup = (io: Io): void => removePrivate(io, "signup.json");
