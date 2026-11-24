import { parseArgs } from "node:util";
import { api } from "../api.js";
import { filePath, readFile } from "../file.js";
import type { Io } from "../main.js";
import { resolveTeam } from "./sync.js";

/** The team of `--team`, else the file's, else the user's only team. */
export async function teamPath(io: Io, values: { team?: string; file?: string }): Promise<string> {
  const slug = await resolveTeam(io, values.team ?? readFile(filePath(io, values.file))?.team);
  return `/v1/teams/${encodeURIComponent(slug)}`;
}

const opts = { team: { type: "string" }, file: { type: "string" } } as const;
const table = (rows: string[][]) => {
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  return rows.map((r) => r.map((c, i) => i === r.length - 1 ? c : c.padEnd(w[i])).join("  ")).join("\n") + "\n";
};

export async function status(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: opts, allowPositionals: false });
  const r = await api<{ revision: number; monitors: { name: string; state: string; alerts_24h: number; last_alert_at: string | null }[] }>(
    io, "GET", `${await teamPath(io, values)}/status`);
  if (json) { io.stdout(JSON.stringify(r) + "\n"); return; }
  if (!r.monitors.length) { io.stdout("no monitors\n"); return; }
  io.stdout(table([["NAME", "STATE", "ALERTS 24H", "LAST ALERT"],
    ...r.monitors.map((m) => [m.name, m.state, String(m.alerts_24h), m.last_alert_at ?? "-"])]));
}

export async function alerts(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...opts, monitor: { type: "string" }, since: { type: "string" } }, allowPositionals: false });
  const q = new URLSearchParams({ since: values.since ?? "24h" });
  if (values.monitor) q.set("monitor", values.monitor);
  const r = await api<{ alerts: { at: string; severity: string; monitor: string; summary: string; tx_hash: string }[] }>(
    io, "GET", `${await teamPath(io, values)}/alerts?${q}`);
  if (json) { io.stdout(JSON.stringify(r) + "\n"); return; }
  if (!r.alerts.length) { io.stdout("no alerts\n"); return; }
  io.stdout(table(r.alerts.map((a) => [a.at, a.severity, a.monitor, a.summary, a.tx_hash])));
}

const FIELDS: [string, string][] = [
  ["name", "unique monitor name"],
  ["network", "network to watch; see the networks below"],
  ["address", "contract address to watch"],
  ["events", "list of event signatures, such as \"event Upgraded(address indexed implementation)\""],
  ["expression", "optional condition on the event arguments, or null"],
  ["check", "optional check over time; see the checks below"],
  ["severity", "INFO, HIGH or CRITICAL"],
  ["channels", "names of the channels that receive alerts"],
  ["enabled", "true to run the monitor, false to pause it"],
];

export async function schema(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: {}, allowPositionals: false });
  const s = await api<{ version: number; networks: string[]; severities: string[]; channel_types: string[]; checks: Record<string, Record<string, string>> }>(io, "GET", "/v1/schema");
  if (json) { io.stdout(JSON.stringify(s) + "\n"); return; }
  const out = ["lookout.yaml fields (per monitor):", ...FIELDS.map(([k, v]) => `  ${k.padEnd(11)}${v}`),
    "", `networks: ${s.networks.join(", ")}`, `severities: ${s.severities.join(", ")}`, `channel types: ${s.channel_types.join(", ")}`,
    "", "checks (set as check: { type: <name>, ... }):",
    ...Object.entries(s.checks).flatMap(([name, params]) => [`  ${name}`, ...Object.entries(params).map(([p, d]) => `    ${p.padEnd(16)}${d}`)])];
  io.stdout(out.join("\n") + "\n");
}
