import { parseArgs } from "node:util";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";

const table = (rows: string[][]) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => i === r.length - 1 ? c : c.padEnd(w[i])).join("  ")).join("\n");
};

export async function status(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: false });
  const r = await api<{ revision: number; monitors: { name: string; state: string; reason?: string; alerts_24h: number; last_alert_at: string | null }[] }>(
    io, "GET", `${await teamPath(io, values)}/status`);
  emit(io, json, r, () => {
    if (!r.monitors.length) return "no monitors";
    const rows = table([["NAME", "STATE", "ALERTS 24H", "LAST ALERT"],
      ...r.monitors.map((m) => [m.name, m.state, String(m.alerts_24h), m.last_alert_at ?? "-"])]);
    // not_running: enabled, but the control plane left it out of the engine's rules; the reason says what to fix.
    const down = r.monitors.filter((m) => m.state === "not_running")
      .map((m) => `${m.name} is not running: ${m.reason?.trim() || "no reason given"}`);
    return down.length ? [rows, "", ...down].join("\n") : rows;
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
  emit(io, json, s, () => ["lookout.yaml fields (per monitor):", ...Object.entries(s.fields).map(([k, v]) => `  ${k.padEnd(12)}${v}`),
    "", `networks: ${s.networks.join(", ")}`, `severities: ${s.severities.join(", ")}`, `channel types: ${s.channel_types.join(", ")}`,
    "", "checks (set as check: { type: <name>, ... }):",
    ...Object.entries(s.checks).flatMap(([name, params]) => [`  ${name}`, ...Object.entries(params).map(([p, d]) => `    ${p.padEnd(16)}${d}`)])].join("\n"));
}
