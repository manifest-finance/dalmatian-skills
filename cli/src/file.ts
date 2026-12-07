import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createHash, randomBytes } from "node:crypto";
import { parse, stringify } from "yaml";
import { LookoutError } from "./errors.js";
import type { Io } from "./main.js";

export type Severity = "INFO" | "HIGH" | "CRITICAL";
/** One of six tagged shapes; the CLI passes it through unchanged. */
export type Check = { type: string; [k: string]: unknown };
export interface Monitor {
  name: string; network: string; address?: string; addresses?: string[]; events?: string[]; functions?: string[];
  transaction?: { status?: string; expression?: string | null };
  expression: string | null; check?: Check; severity: Severity;
  channels: string[]; enabled: boolean;
}
export interface LookoutFile { team: string; revision: number; monitors: Monitor[] }
export interface Change { action: "create" | "update" | "delete"; name: string; fields?: string[] }

export const filePath = (io: Io, flag?: string): string => resolve(io.cwd, flag ?? "lookout.yaml");

const TEAM_SLUG = /^[a-z0-9][a-z0-9-]*$/;
/** A team slug names a file (`lookout.<slug>.yaml`), so it must be a safe slug before it reaches the filesystem. */
export function assertTeamSlug(slug: string): void {
  if (!TEAM_SLUG.test(slug)) throw new LookoutError("usage", `not a team slug: ${JSON.stringify(slug)}`);
}

/** The file for team `slug` when no `--file` is given: always `lookout.<slug>.yaml`, never a bare `lookout.yaml`. */
export function teamFile(io: Io, slug: string): string {
  assertTeamSlug(slug);
  const path = filePath(io, `lookout.${slug}.yaml`);
  const existing = readFile(path);
  if (existing && existing.team !== slug) throw new LookoutError("usage", `${path} is team ${existing.team}, not ${slug}`);
  return path;
}

/** The monitor file a command acts on: an explicit `--file`, else the `--team`'s file, else `lookout.yaml`. */
export function monitorFilePath(io: Io, values: { team?: string; file?: string }): string {
  if (values.file !== undefined) return filePath(io, values.file);
  if (values.team !== undefined) return teamFile(io, values.team);
  return filePath(io);
}

const bad = (msg: string) => new LookoutError("validation_failed", msg);
const isObj = (v: unknown): v is Record<string, any> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Null when the file is absent. Checks only what the CLI needs to proceed; the server judges the rest. */
export function readFile(path: string): LookoutFile | null {
  let text: string;
  try { text = readFileSync(path, "utf8"); } catch (e) {
    if ((e as { code?: string }).code === "ENOENT") return null;
    throw e;
  }
  let doc: unknown;
  try { doc = parse(text); } catch (e) { throw bad(`${path} is not valid YAML: ${(e as Error).message.split("\n")[0]}`); }
  if (!isObj(doc)) throw bad(`${path} must be a YAML mapping with team, revision and monitors`);
  if (typeof doc.team !== "string" || !doc.team) throw bad(`${path}: team must be a non-empty string`);
  if (!Array.isArray(doc.monitors)) throw bad(`${path}: monitors must be a list`);
  const seen = new Set<string>();
  doc.monitors.forEach((m, i) => {
    if (!isObj(m) || m.name === undefined || m.name === null || m.name === "") throw bad(`${path}: monitor #${i} has no name`);
    if (seen.has(String(m.name))) throw bad(`${path}: duplicate monitor name ${m.name}`);
    seen.add(String(m.name));
  });
  return doc as unknown as LookoutFile;
}

/** Temp file + rename in the target's directory; follows a symlink so the link itself survives. */
export function writeFile(path: string, f: LookoutFile): void {
  const target = existsSync(path) ? realpathSync(path) : path;
  const body = `# Lookout monitors for team ${f.team}. The server is the source of truth; run "lookout pull" to refresh.\n`
    + stringify({ team: f.team, revision: f.revision, monitors: f.monitors });
  const tmp = join(dirname(target), `.lookout-${randomBytes(6).toString("hex")}.tmp`);
  mkdirSync(dirname(target), { recursive: true });
  try { writeFileSync(tmp, body); renameSync(tmp, target); } catch (e) { rmSync(tmp, { force: true }); throw e; }
}

const sortedKeys = (v: unknown): unknown =>
  Array.isArray(v) ? v.map(sortedKeys)
    : isObj(v) ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortedKeys(v[k])])) : v;
const canon = (v: unknown) => JSON.stringify(sortedKeys(v));
// Only a list of strings is sorted: sorting coerces entries to strings, which throws for {"toString": 1}. The server rejects the rest.
const sortSet = (v: unknown) => (Array.isArray(v) && v.every((x) => typeof x === "string") ? [...v].sort() : v);
const lower = (v: unknown) => (typeof v === "string" ? v.toLowerCase() : v);

/** Same rules as the server's normal form; a test keeps the two equal. Unknown keys survive for the server to reject. */
export function normalise(m: Monitor): Monitor {
  if (!isObj(m)) return m;
  return {
    ...m,
    ...(typeof m.address === "string" ? { address: m.address.toLowerCase() } : {}),
    ...(Array.isArray(m.addresses) ? { addresses: sortSet(m.addresses.map(lower)) as string[] } : {}),
    ...(m.events === undefined ? {} : { events: sortSet(m.events) as string[] }),
    ...(m.functions === undefined ? {} : { functions: sortSet(m.functions) as string[] }),
    ...(isObj(m.transaction) ? { transaction: { ...m.transaction, status: m.transaction.status ?? "any", expression: m.transaction.expression ?? null } } : {}),
    channels: sortSet(m.channels) as string[],
    expression: m.expression === undefined ? null : m.expression,
    enabled: m.enabled === undefined ? true : m.enabled,
  };
}

/** Order-independent digest of the normalised monitors; tells a file left as written from one edited since. */
export const digest = (monitors: Monitor[]): string =>
  createHash("sha256").update(JSON.stringify(monitors.map((m) => canon(normalise(m))).sort())).digest("hex");

/** What applying `local` to a server holding `remote` would do. */
export function diff(local: Monitor[], remote: Monitor[]): Change[] {
  const cur = new Map(remote.map((m) => [m.name, normalise(m)]));
  const out: Change[] = [];
  for (const m of local.map(normalise)) {
    const old = cur.get(m.name);
    if (!old) { out.push({ action: "create", name: m.name }); continue; }
    const fields = [...new Set([...Object.keys(old), ...Object.keys(m)])]
      .filter((k) => canon((old as any)[k]) !== canon((m as any)[k]));
    if (fields.length) out.push({ action: "update", name: m.name, fields });
  }
  const kept = new Set(local.map((m) => m.name));
  for (const name of cur.keys()) if (!kept.has(name)) out.push({ action: "delete", name });
  return out;
}
