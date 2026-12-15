import { parseArgs } from "node:util";
import { LookoutError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";

export const FEEDBACK_TYPES = ["bug", "feature", "feedback", "gap"];
const USAGE = `usage: lookout feedback <${FEEDBACK_TYPES.join("|")}> "<message>" [--monitor <name>] [--command "<command>"]`;

/** Sends a bug report, feature request or feedback to the Dalmatian team, or records a feature gap (lookout-api ADR-0014). */
export async function feedback(io: Io, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseArgs({
    args, options: { ...TEAM_OPTS, monitor: { type: "string" }, command: { type: "string" } }, allowPositionals: true,
  });
  const [type, ...words] = positionals;
  if (!type || !FEEDBACK_TYPES.includes(type) || words.length === 0) throw new LookoutError("usage", USAGE);
  const message = words.join(" ");
  if (!message.trim()) throw new LookoutError("usage", "the message is empty");
  const context: Record<string, string> = { client: "lookout-cli" };
  if (values.monitor !== undefined) context.monitor = values.monitor;
  if (values.command !== undefined) context.command = values.command;
  const r = await api<{ id: string; type: string; created_at: string }>(
    io, "POST", `${await teamPath(io, values)}/feedback`, { body: { type, message, context } },
  );
  emit(io, json, r, `recorded ${p(r.type)} ${p(r.id)} for the Dalmatian team; thank you`);
}
