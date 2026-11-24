import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { LookoutError } from "../errors.js";
import { api, baseUrl } from "../api.js";
import { readPrivate, removePrivate, writePrivate } from "../config.js";
import { diff, digest, filePath, readFile, writeFile, type Change, type LookoutFile, type Monitor } from "../file.js";
import type { Io } from "../main.js";

interface Listing { team: string; revision: number; monitors: Monitor[] }
interface PlanResult {
  plan_id: string; base_revision: number; changes: Change[]; unchanged: number;
  backtest: { name: string; supported: boolean; matches: number | null }[];
  usage: { monitors: { current: number; after: number; limit: number | null } }; fits: boolean;
}

const line = (c: Change) => c.action === "create" ? `+ create ${c.name}` : c.action === "delete" ? `- delete ${c.name}`
  : `~ update ${c.name} (${(c.fields ?? []).join(", ")})`;

const team = (f: LookoutFile) => encodeURIComponent(f.team);

/** Human-mode rewrites of server errors; `--json` keeps the server's message unchanged. */
async function guarded<T>(json: boolean, fn: () => Promise<T>): Promise<T> {
  try { return await fn(); } catch (e) {
    if (json || !(e instanceof LookoutError)) throw e;
    if (e.code === "stale_revision") throw new LookoutError(e.code, `${e.message}; run: lookout pull`, e.details);
    const errs = e.details?.errors;
    if (e.code === "validation_failed" && Array.isArray(errs) && errs.length) {
      throw new LookoutError(e.code, errs.map((x: any) => [x.monitor, x.field, x.message].filter((s) => s).join(": ")).join("\n"), e.details);
    }
    throw e;
  }
}

/** Per-file state in the config directory, keyed by the file's real path so a symlink shares it. */
function stateName(kind: "plans" | "synced", path: string): string {
  return `${kind}/${createHash("sha256").update(realpathSync(path)).digest("hex")}.json`;
}

/** Records what pull or apply wrote, so a later pull can tell a stale file from one with local edits. */
const recordSynced = (io: Io, path: string, monitors: Monitor[]) =>
  writePrivate(io, stateName("synced", path), JSON.stringify({ monitors: digest(monitors) }));
const unedited = (io: Io, path: string, f: LookoutFile) =>
  (readPrivate(io, stateName("synced", path)) as { monitors?: unknown } | null)?.monitors === digest(f.monitors);

function needFile(path: string): LookoutFile {
  const f = readFile(path);
  if (!f) throw new LookoutError("usage", `${path} does not exist; run: lookout pull`);
  return f;
}

/** The file's team; `--team` may only repeat it. With no file: `--team`, else the user's only team. */
export async function resolveTeam(io: Io, flag?: string, fileTeam?: string): Promise<string> {
  if (fileTeam) {
    if (flag && flag !== fileTeam) throw new LookoutError("usage", `--team ${flag} differs from the team in the file (${fileTeam})`);
    return fileTeam;
  }
  if (flag) return flag;
  const me = await api<{ teams: { slug: string }[] }>(io, "GET", "/v1/me");
  if (me.teams.length !== 1) throw new LookoutError("usage", `choose a team with --team: ${me.teams.map((t) => t.slug).join(", ") || "(you are in no team)"}`);
  return me.teams[0].slug;
}

export async function pull(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { team: { type: "string" }, force: { type: "boolean" }, file: { type: "string" } }, allowPositionals: false });
  const path = filePath(io, values.file);
  const local = readFile(path);
  const slug = await resolveTeam(io, values.team, local?.team);
  const remote = await api<Listing>(io, "GET", `/v1/teams/${encodeURIComponent(slug)}/monitors`);
  const changes = local ? diff(local.monitors, remote.monitors) : [];
  // A file unchanged since the last pull or apply is only stale: refresh it. Without a record, assume local edits.
  if (changes.length && !values.force && !unedited(io, path, local!)) {
    throw new LookoutError("local_changes", `${path} differs from the server; use --force to overwrite it:\n${changes.map(line).join("\n")}`, { changes });
  }
  writeFile(path, { team: remote.team, revision: remote.revision, monitors: remote.monitors });
  recordSynced(io, path, remote.monitors);
  const updated = local ? diff(remote.monitors, local.monitors) : [];   // what this pull changed in the file
  io.stdout(json ? JSON.stringify({ team: remote.team, revision: remote.revision, monitors: remote.monitors.length, up_to_date: !!local && !updated.length, changes: updated }) + "\n"
    : !local ? `wrote ${path} (revision ${remote.revision}, ${remote.monitors.length} monitors)\n`
    : !updated.length ? "up to date\n" : `updated ${path} to revision ${remote.revision}:\n${updated.map(line).join("\n")}\n`);
}

export async function plan(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { lookback: { type: "string" }, file: { type: "string" } }, allowPositionals: false });
  const path = filePath(io, values.file);
  const f = needFile(path);
  const lookback = values.lookback ?? "30d";
  const r = await guarded(json, () => api<PlanResult>(io, "POST", `/v1/teams/${team(f)}/plan`,
    { body: { base_revision: f.revision, monitors: f.monitors, lookback } }));
  writePrivate(io, stateName("plans", path), JSON.stringify({ plan_id: r.plan_id, api_url: baseUrl(io) }));
  if (json) { io.stdout(JSON.stringify(r) + "\n"); return; }
  const u = r.usage.monitors;
  const out = [...r.changes.map(line), `= ${r.unchanged} unchanged`,
    ...r.backtest.map((b) => b.supported && b.matches !== null ? `${b.name}: would have fired ${b.matches} times in ${lookback}` : `${b.name}: backtest not available`),
    `monitors: ${u.current} -> ${u.after} of ${u.limit ?? "unlimited"}`,
    !r.changes.length ? "nothing to apply" : r.fits ? `ready; run: lookout apply${r.changes.some((c) => c.action === "delete") ? " --prune" : ""}` : "does not fit the team's monitor limit"];
  io.stdout(out.join("\n") + "\n");
}

export async function apply(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { prune: { type: "boolean" }, file: { type: "string" } }, allowPositionals: false });
  const path = filePath(io, values.file);
  const f = needFile(path);
  const saved = readPrivate(io, stateName("plans", path)) as { plan_id?: unknown; api_url?: unknown } | null;
  if (!saved || typeof saved.plan_id !== "string" || saved.api_url !== baseUrl(io)) {
    throw new LookoutError("plan_required", "no plan for this file against this API; run: lookout plan");
  }
  const r = await guarded(json, () => api<Listing>(io, "PUT", `/v1/teams/${team(f)}/monitors`,
    { headers: { "if-match": `"${f.revision}"` }, body: { plan_id: saved.plan_id, monitors: f.monitors, prune: values.prune === true } }));
  writeFile(path, { team: f.team, revision: r.revision, monitors: f.monitors });
  recordSynced(io, path, f.monitors);
  removePrivate(io, stateName("plans", path));
  io.stdout(json ? JSON.stringify({ applied: true, revision: r.revision }) + "\n" : `applied; revision ${r.revision}\n`);
}
