import { parseArgs } from "node:util";
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import { DalmatianError, EXIT } from "../errors.js";
import { api, baseUrl, isSignupTeam, sameApi } from "../api.js";
import { readPrivate, removePrivate, writePrivate } from "../config.js";
import { diff, digest, monitorFilePath, readFile, writeFile, type Change, type DalmatianFile, type Monitor } from "../file.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { resolveTeam, TEAM_OPTS, teamBase } from "../team.js";

interface Listing { team: string; revision: number; monitors: Monitor[] }
interface PlanResult {
  plan_id: string; base_revision: number; changes: Change[]; unchanged: number;
  backtest: { name: string; supported: boolean; matches: number | null }[];
  usage: { monitors: { current: number; after: number; limit: number | null } }; fits: boolean;
}

/** Quote `s` for a POSIX shell when it holds anything beyond safe characters, so a printed command runs as shown. */
export const shellArg = (s: string): string => /^[A-Za-z0-9_@%+=:,./-]+$/.test(s) ? s : `'${s.replace(/'/g, "'\\''")}'`;

/** The `--file`/`--team` suffix to echo in a printed recovery command, so a copied line targets the same file. */
export const teamTarget = (values: { team?: string; file?: string }): string =>
  values.file ? ` --file ${shellArg(values.file)}` : values.team ? ` --team ${values.team}` : "";

/** The plan's one line for the monitors the API cannot backtest; the test alert checks a channel after apply instead. */
export const noBacktest = (target: string): string =>
  `Backtest is not available yet. After apply, run "dalmatian test <monitor>${target}" to send a test alert.`;

/** One change on one line: a line break or escape sequence in a name must not alter the plan a person approves. */
const line = (c: Change) => c.action === "create" ? `+ create ${p(c.name)}` : c.action === "delete" ? `- delete ${p(c.name)}`
  : `~ update ${p(c.name)} (${(c.fields ?? []).map(p).join(", ")})`;

/** What a created or updated monitor does, under its plan line: the plan is what the user approves, so it says who is told. */
function detail(m: Monitor | undefined): string[] {
  if (!m) return [];
  const n = m.addresses?.length ?? 1;
  const where = `${n === 1 ? `contract ${m.addresses?.[0] ?? m.address}` : `${n} contracts`} on ${m.network}`;
  const channels = Array.isArray(m.channels) ? m.channels : [];
  const to = m.enabled === false ? "paused, no alerts" : channels.length ? `alerts to ${channels.join(", ")}` : "NO CHANNEL: nobody is notified";
  return [`    ${p(`${m.severity}, ${where}, ${to}`)}`];
}

/**
 * An internal error from apply leaves the change unconfirmed (the contract's monitor-apply 500): the server may have
 * stored it without queueing the compile, or stored nothing. The contract's recovery is to read the current set and
 * revision, then plan and apply the intended set at that revision; replaying the same apply is not reliable.
 * `target` is the apply's `--team`/`--file` suffix, carried into every printed command.
 */
function unconfirmedHint(details: Record<string, unknown> | undefined, target: string): string {
  const rev = details?.current_revision;
  const state = Number.isInteger(rev)
    ? `; revision ${rev} is stored, but its compile was not confirmed queued, so the engine may still run earlier rules`
    : "; the apply was not confirmed, and the server may or may not have stored it";
  return [
    state,
    "\nrecover:",
    `\n  1. run: dalmatian pull${target}`,
    "\n     If it exits 15 (local changes), the server's monitors differ from the file: another change landed, or yours was not stored.",
    ` Copy the file, run dalmatian pull --force${target} to get the current monitors and revision, then redo your edits from the copy.`,
    `\n  2. run: dalmatian plan${target}`,
    "\n     If it lists changes, check them and run the command on its last line (it adds --prune when the plan deletes).",
    ` If it says nothing to apply, run dalmatian apply${target} anyway: an apply that changes nothing re-queues the compile.`,
    "\nRunning the failed apply again on its own is not a reliable recovery.",
  ].join("");
}

/** Human-mode rewrites of server errors; `--json` keeps the server's message unchanged. `unconfirmed` marks apply. */
async function guarded<T>(json: boolean, fn: () => Promise<T>, target = "", unconfirmed = false): Promise<T> {
  try { return await fn(); } catch (e) {
    if (json || !(e instanceof DalmatianError)) throw e;
    if (e.code === "stale_revision") throw new DalmatianError(e.code, `${e.message}; run: dalmatian pull${target}`, e.details);
    if (e.code === "internal" && unconfirmed) throw new DalmatianError(e.code, `${e.message}${unconfirmedHint(e.details, target)}`, e.details);
    const errs = e.details?.errors;
    if (e.code === "validation_failed" && Array.isArray(errs) && errs.length) {
      throw new DalmatianError(e.code, errs.map((x: any) => [x.monitor, x.field, x.message].filter((s) => s).map((s) => p(String(s))).join(": ")).join("\n"), e.details);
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
const unedited = (io: Io, path: string, f: DalmatianFile) =>
  (readPrivate(io, stateName("synced", path)) as { monitors?: unknown } | null)?.monitors === digest(f.monitors);

function needFile(path: string, target: string): DalmatianFile {
  const f = readFile(path);
  if (!f) throw new DalmatianError("usage", `${path} does not exist; run: dalmatian pull${target}`);
  // plan and apply send the revision as the base of the change; pull does not need it and rewrites it.
  if (!Number.isInteger(f.revision) || f.revision < 0) throw new DalmatianError("validation_failed", `${path}: revision must be the integer written by dalmatian pull`);
  return f;
}

/** The file at a `--team`'s path must hold that team; the file name is a selector, its `team` is the truth. */
function assertFileTeam(path: string, file: DalmatianFile | null, team: string | undefined): void {
  if (team && file && file.team !== team) throw new DalmatianError("usage", `${path} is team ${file.team}, not ${team}`);
}

export async function pull(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, force: { type: "boolean" } }, allowPositionals: false });
  const path = monitorFilePath(io, values);
  const local = readFile(path);
  assertFileTeam(path, local, values.team);
  const slug = await resolveTeam(io, values.team, local?.team);
  const remote = await api<Listing>(io, "GET", `${teamBase(slug)}/monitors`);
  const changes = local ? diff(local.monitors, remote.monitors) : [];
  // A file unchanged since the last pull or apply is only stale: refresh it. Without a record, assume local edits.
  if (changes.length && !values.force && !unedited(io, path, local!)) {
    throw new DalmatianError("local_changes", `${path} differs from the server; use --force to overwrite it:\n${changes.map(line).join("\n")}`, { changes });
  }
  writeFile(path, { team: remote.team, revision: remote.revision, monitors: remote.monitors });
  recordSynced(io, path, remote.monitors);
  const updated = local ? diff(remote.monitors, local.monitors) : [];   // what this pull changed in the file
  const summary = { team: remote.team, revision: remote.revision, monitors: remote.monitors.length, up_to_date: !!local && !updated.length, changes: updated };
  const message = () => {
    if (!local) return `wrote ${path} (revision ${remote.revision}, ${remote.monitors.length} monitors)`;
    if (!updated.length) return "up to date";
    return `updated ${path} to revision ${remote.revision}:\n${updated.map(line).join("\n")}`;
  };
  emit(io, json, summary, message);
}

/** Exits 18 (quota_exceeded), after printing the plan, when the changes do not fit the monitor limit: apply would be refused. */
export async function plan(io: Io, args: string[], json: boolean): Promise<number> {
  const { values } = parseArgs({ args, options: { lookback: { type: "string" }, ...TEAM_OPTS }, allowPositionals: false });
  const target = teamTarget(values);
  const path = monitorFilePath(io, values);
  const f = needFile(path, target);
  assertFileTeam(path, f, values.team);
  const lookback = values.lookback ?? "30d";
  const r = await guarded(json, () => api<PlanResult>(io, "POST", `${teamBase(f.team)}/plan`,
    { body: { base_revision: f.revision, monitors: f.monitors, lookback } }), target);
  writePrivate(io, stateName("plans", path), JSON.stringify({ plan_id: r.plan_id, api_url: baseUrl(io) }));
  const next = () => {
    if (!r.changes.length) return "nothing to apply";
    // An unclaimed team cannot upgrade. Its stored sign-up tells it apart: a claimed team keeps its a- slug.
    if (!r.fits && isSignupTeam(io, f.team)) return "does not fit the team's monitor limit; to raise the limit, claim the account: dalmatian claim";
    if (!r.fits) return `does not fit the team's monitor limit; to raise the limit, see the plans with dalmatian plans, then run: dalmatian upgrade --plan <plan>${target}`;
    const prune = r.changes.some((c) => c.action === "delete") ? " --prune" : "";
    return `ready; run: dalmatian apply${target}${prune}`;
  };
  const byName = new Map(f.monitors.map((m) => [String(m.name), m]));
  // A monitor with no backtest gets no line of its own: one line for all of them points to the test alert instead.
  const tested = r.backtest.filter((b) => b.supported && b.matches !== null);
  emit(io, json, r, () => [...r.changes.flatMap((c) => [line(c), ...(c.action === "delete" ? [] : detail(byName.get(c.name)))]), `= ${r.unchanged} unchanged`,
    ...tested.map((b) => `${p(b.name)}: would have fired ${b.matches} times in ${lookback}`),
    ...(tested.length < r.backtest.length ? [noBacktest(target)] : []),
    `monitors: ${r.usage.monitors.current} -> ${r.usage.monitors.after} of ${r.usage.monitors.limit ?? "unlimited"}`,
    next()].join("\n"));
  return r.changes.length && !r.fits ? EXIT.quota_exceeded : 0;
}

export async function apply(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { prune: { type: "boolean" }, ...TEAM_OPTS }, allowPositionals: false });
  const target = teamTarget(values);
  const path = monitorFilePath(io, values);
  const f = needFile(path, target);
  assertFileTeam(path, f, values.team);
  const saved = readPrivate(io, stateName("plans", path)) as { plan_id?: unknown; api_url?: unknown } | null;
  if (!saved || typeof saved.plan_id !== "string" || typeof saved.api_url !== "string" || !sameApi(io, saved.api_url)) {
    throw new DalmatianError("plan_required", `no plan for this file against this API; run: dalmatian plan${target}`);
  }
  const r = await guarded(json, () => api<Listing>(io, "PUT", `${teamBase(f.team)}/monitors`,
    { headers: { "if-match": `"${f.revision}"` }, body: { plan_id: saved.plan_id, monitors: f.monitors, prune: values.prune === true } }), target, true);
  writeFile(path, { team: f.team, revision: r.revision, monitors: f.monitors });
  recordSynced(io, path, f.monitors);
  removePrivate(io, stateName("plans", path));
  emit(io, json, { applied: true, revision: r.revision },
    `applied; revision ${r.revision}\nrun "dalmatian status${target}" to confirm the monitors are compiled (pending until then)`);
}
