import { chmodSync, existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join } from "node:path";
import { randomBytes } from "node:crypto";
import { sameService } from "./hosted.js";
export function configDir(io) {
    const xdg = io.env.XDG_CONFIG_HOME;
    const base = xdg ? xdg : join(io.env.HOME || homedir(), ".config"), dir = join(base, "dalmatian"), old = join(base, "lookout");
    // The command was `lookout` before 0.7.0: carry its session and sign-up over once, so nobody is signed out by the rename.
    if (!existsSync(dir) && existsSync(old))
        try {
            renameSync(old, dir);
        }
        catch { /* unreadable: start fresh */ }
    return dir;
}
const file = (io, name) => join(configDir(io), name);
/** Temp file + rename, so a reader never sees a partial file; modes are forced because mkdir/open modes do not apply to existing paths. */
export function writePrivate(io, name, data) {
    const target = file(io, name), dir = dirname(target);
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    chmodSync(configDir(io), 0o700);
    chmodSync(dir, 0o700);
    const tmp = join(dir, `.${basename(name)}.${randomBytes(6).toString("hex")}.tmp`);
    try {
        writeFileSync(tmp, data, { mode: 0o600 });
        chmodSync(tmp, 0o600);
        renameSync(tmp, target);
    }
    catch (e) {
        rmSync(tmp, { force: true });
        throw e;
    }
}
export function readPrivate(io, name) {
    try {
        return JSON.parse(readFileSync(file(io, name), "utf8"));
    }
    catch {
        return null;
    }
}
export function removePrivate(io, name) {
    rmSync(file(io, name), { force: true });
}
export function readCredentials(io) {
    const c = readPrivate(io, "credentials.json");
    if (!c || typeof c !== "object")
        return null;
    if (typeof c.api_url !== "string" || typeof c.token_endpoint !== "string" || typeof c.access_token !== "string"
        || typeof c.refresh_token !== "string" || (c.client_id !== undefined && typeof c.client_id !== "string"))
        return null;
    return c;
}
export const writeCredentials = (io, c) => writePrivate(io, "credentials.json", JSON.stringify(c));
export const clearCredentials = (io) => removePrivate(io, "credentials.json");
export function readSignedOut(io) {
    const m = readPrivate(io, "signed-out.json");
    if (!m || typeof m !== "object" || typeof m.api_url !== "string" || (m.reason !== "ended" && m.reason !== "logout"))
        return null;
    return m;
}
export const writeSignedOut = (io, m) => writePrivate(io, "signed-out.json", JSON.stringify(m));
/**
 * Removes the marker for this API only: signing in elsewhere says nothing about the account here. The hosted API's two
 * addresses are one API, so a marker left under either is removed by a sign-in at the other.
 */
export const clearSignedOut = (io, apiUrl) => {
    const m = readSignedOut(io);
    if (m && sameService(m.api_url, apiUrl))
        removePrivate(io, "signed-out.json");
};
/** Whether the team is the stored sign-up's. This, not the a- slug, tells an unclaimed team apart: a claimed team keeps its slug. */
export const isSignupTeam = (io, team) => readSignup(io)?.team === team;
export function readSignup(io) {
    const s = readPrivate(io, "signup.json");
    if (!s || typeof s !== "object" || typeof s.api_url !== "string" || typeof s.team !== "string" || typeof s.token !== "string"
        || (s.delete_at !== undefined && typeof s.delete_at !== "string"))
        return null;
    return s;
}
/** The team is gone at delete_at, so nothing remains to claim. The wall clock: delete_at is a calendar time. */
export const signupExpired = (s) => s.delete_at !== undefined && Date.parse(s.delete_at) <= Date.now();
export const signupPath = (io) => file(io, "signup.json");
export const writeSignup = (io, s) => writePrivate(io, "signup.json", JSON.stringify(s));
export const clearSignup = (io) => removePrivate(io, "signup.json");
