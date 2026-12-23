import { parseArgs } from "node:util";
import { api } from "../api.js";
import { isSignupTeam } from "../config.js";
import type { Io } from "../main.js";
import { emit, printable, utc } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";

/** Aligned columns. Cells come from the server, so each is made printable before its width is measured. */
const table = (cells: string[][]) => {
  const rows = cells.map((r) => r.map(printable));
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => i === r.length - 1 ? c : c.padEnd(w[i])).join("  ")).join("\n");
};

export async function status(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: false });
  const path = await teamPath(io, values);
  const r = await api<{ revision: number; claim_by?: string; delete_at?: string; monitors: { name: string; state: string; reason?: string; compiled_at?: string | null; alerts_24h: number; last_alert_at: string | null }[] }>(
    io, "GET", `${path}/status`);
  // The status route does not carry the deadlines. The stored sign-up tells an unclaimed team apart: a claimed team
  // keeps its a- slug, and must not cost a second request for good.
  const slug = decodeURIComponent(path.split("/").pop()!);
  if (isSignupTeam(io, slug)) {
    const mine = (await api<{ teams: { slug: string; claim_by?: string; delete_at?: string }[] }>(io, "GET", "/v1/me")).teams.find((t) => t.slug === slug);
    if (mine?.claim_by) r.claim_by = mine.claim_by;
    if (mine?.delete_at) r.delete_at = mine.delete_at;
  }
  const left = r.claim_by ? Date.parse(r.claim_by) - Date.now() : 0;
  const unclaimed = !r.claim_by ? ""
    : left <= 0 ? `unclaimed: the monitors stopped at ${utc(r.claim_by)}; claim the account to start them again: dalmatian claim\n`
      : `unclaimed, ${Math.ceil(left / 86_400_000)} days left (claim by ${utc(r.claim_by)}): dalmatian claim\n`;
  emit(io, json, r, () => {
    if (!r.monitors.length) return unclaimed + "no monitors";
    const rows = table([["NAME", "STATE", "ALERTS 24H", "LAST ALERT"],
      ...r.monitors.map((m) => [m.name, m.state, String(m.alerts_24h), m.last_alert_at ?? "-"])]);
    // not_running: enabled, but the control plane left it out of the engine's rules; the reason says what to fix.
    // pending: enabled, but its revision is not compiled yet or the engine has not loaded it; the reason says which.
    const down = r.monitors.flatMap((m) =>
      m.state === "not_running" ? [`${printable(m.name)} is not running: ${printable(m.reason ?? "").trim() || "no reason given"}`]
        : m.state === "pending" ? [`${printable(m.name)} is pending: ${printable(m.reason ?? "").trim() || "not compiled yet"}`] : []);
    return unclaimed + (down.length ? [rows, "", ...down].join("\n") : rows);
  });
}

export async function alerts(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, monitor: { type: "string" }, since: { type: "string" } }, allowPositionals: false });
  const q = new URLSearchParams({ since: values.since ?? "24h" });
  if (values.monitor) q.set("monitor", values.monitor);
  const r = await api<{ alerts: { at: string; severity: string; monitor: string; summary: string; tx_hash: string }[] }>(
    io, "GET", `${await teamPath(io, values)}/alerts?${q}`);
  emit(io, json, r, () => !r.alerts.length ? "no alerts" : table(r.alerts.map((a) => [a.at, a.severity, a.monitor, a.summary, a.tx_hash])));
}

export async function schema(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: {}, allowPositionals: false });
  const s = await api<{ version: number; fields: Record<string, string>; networks: string[]; severities: string[]; channel_types: string[]; checks: Record<string, Record<string, string>> }>(io, "GET", "/v1/schema");
  const list = (xs: string[]) => xs.map(printable).join(", ");
  const entry = (indent: string, width: number, [k, v]: [string, string]) => `${indent}${printable(k).padEnd(width)}${printable(v)}`;
  emit(io, json, s, () => ["dalmatian.yaml fields (per monitor):", ...Object.entries(s.fields).map((e) => entry("  ", 12, e)),
    "", `networks: ${list(s.networks)}`, `severities: ${list(s.severities)}`, `channel types: ${list(s.channel_types)}`,
    "", "checks (set as check: { type: <name>, ... }):",
    ...Object.entries(s.checks).flatMap(([name, params]) => [`  ${printable(name)}`, ...Object.entries(params).map((e) => entry("    ", 16, e))])].join("\n"));
}
