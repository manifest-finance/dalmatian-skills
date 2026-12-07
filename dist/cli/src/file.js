import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { parse, stringify } from "yaml";
import { LookoutError } from "./errors.js";
export const filePath = (io, flag) => resolve(io.cwd, flag ?? "lookout.yaml");
const TEAM_SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** A team slug names a file (`lookout.<slug>.yaml`), so it must be a safe slug before it reaches the filesystem. */
export function assertTeamSlug(slug) {
    if (!TEAM_SLUG.test(slug))
        throw new LookoutError("usage", `not a team slug: ${JSON.stringify(slug)}`);
}
/** The file for team `slug` when no `--file` is given: always `lookout.<slug>.yaml`, never a bare `lookout.yaml`. */
export function teamFile(io, slug) {
    assertTeamSlug(slug);
    const path = filePath(io, `lookout.${slug}.yaml`);
    const existing = readFile(path);
    if (existing && existing.team !== slug)
        throw new LookoutError("usage", `${path} is team ${existing.team}, not ${slug}`);
    return path;
}
/** The monitor file a command acts on: an explicit `--file`, else the `--team`'s file, else `lookout.yaml`. */
export function monitorFilePath(io, values) {
    if (values.file !== undefined)
        return filePath(io, values.file);
    if (values.team !== undefined)
        return teamFile(io, values.team);
    return filePath(io);
}
const bad = (msg) => new LookoutError("validation_failed", msg);
const isObj = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
/** Null when the file is absent. Checks only what the CLI needs to proceed; the server judges the rest. */
export function readFile(path) {
    let text;
    try {
        text = readFileSync(path, "utf8");
    }
    catch (e) {
        if (e.code === "ENOENT")
            return null;
        throw e;
    }
    let doc;
    try {
        doc = parse(text);
    }
    catch (e) {
        throw bad(`${path} is not valid YAML: ${e.message.split("\n")[0]}`);
    }
    if (!isObj(doc))
        throw bad(`${path} must be a YAML mapping with team, revision and monitors`);
    if (typeof doc.team !== "string" || !doc.team)
        throw bad(`${path}: team must be a non-empty string`);
    if (!Array.isArray(doc.monitors))
        throw bad(`${path}: monitors must be a list`);
    const seen = new Set();
    doc.monitors.forEach((m, i) => {
        if (!isObj(m) || m.name === undefined || m.name === null || m.name === "")
            throw bad(`${path}: monitor #${i} has no name`);
        if (seen.has(String(m.name)))
            throw bad(`${path}: duplicate monitor name ${m.name}`);
        seen.add(String(m.name));
    });
    return doc;
}
/** Temp file + rename in the target's directory; follows a symlink so the link itself survives. */
export function writeFile(path, f) {
    const target = existsSync(path) ? realpathSync(path) : path;
    const body = `# Lookout monitors for team ${f.team}. The server is the source of truth; run "lookout pull" to refresh.\n`
        + stringify({ team: f.team, revision: f.revision, monitors: f.monitors });
    const tmp = join(dirname(target), `.lookout-${randomBytes(6).toString("hex")}.tmp`);
    mkdirSync(dirname(target), { recursive: true });
    try {
        writeFileSync(tmp, body);
        renameSync(tmp, target);
    }
    catch (e) {
        rmSync(tmp, { force: true });
        throw e;
    }
}
const sortedKeys = (v) => Array.isArray(v) ? v.map(sortedKeys)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v;
const canon = (v) => JSON.stringify(sortedKeys(v));
// Only a list of strings is sorted: sorting coerces entries to strings, which throws for {"toString": 1}. The server rejects the rest.
const sortSet = (v) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? [...v].sort() : v);
const lower = (v) => (typeof v === "string" ? v.toLowerCase() : v);
/** Same rules as the server's normal form; a test keeps the two equal. Unknown keys survive for the server to reject. */
export function normalise(m) {
    if (!isObj(m))
        return m;
    return {
        ...m,
        ...(typeof m.address === "string" ? { address: m.address.toLowerCase() } : {}),
        ...(Array.isArray(m.addresses) ? { addresses: sortSet(m.addresses.map(lower)) } : {}),
        ...(m.events === undefined ? {} : { events: sortSet(m.events) }),
        ...(m.functions === undefined ? {} : { functions: sortSet(m.functions) }),
        ...(isObj(m.transaction) ? { transaction: { ...m.transaction, status: m.transaction.status ?? "any", expression: m.transaction.expression ?? null } } : {}),
        channels: sortSet(m.channels),
        expression: m.expression === undefined ? null : m.expression,
        enabled: m.enabled === undefined ? true : m.enabled,
    };
}
/** Order-independent digest of the normalised monitors; tells a file left as written from one edited since. */
export const digest = (monitors) => createHash("sha256").update(JSON.stringify(monitors.map((m) => canon(normalise(m))).sort())).digest("hex");
/** What applying `local` to a server holding `remote` would do. */
export function diff(local, remote) {
    const cur = new Map(remote.map((m) => [m.name, normalise(m)]));
    const out = [];
    for (const m of local.map(normalise)) {
        const old = cur.get(m.name);
        if (!old) {
            out.push({ action: "create", name: m.name });
            continue;
        }
        const fields = [...new Set([...Object.keys(old), ...Object.keys(m)])]
            .filter((k) => canon(old[k]) !== canon(m[k]));
        if (fields.length)
            out.push({ action: "update", name: m.name, fields });
    }
    const kept = new Set(local.map((m) => m.name));
    for (const name of cur.keys())
        if (!kept.has(name))
            out.push({ action: "delete", name });
    return out;
}
