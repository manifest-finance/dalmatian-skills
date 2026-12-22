import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { pathSegment, TEAM_OPTS, teamPath } from "../team.js";

export async function channel(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const { values } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: false });
    const r = await api<{ channels: { name: string; type: string }[] }>(io, "GET", `${await teamPath(io, values)}/channels`);
    emit(io, json, r, () => r.channels.length ? r.channels.map((c) => `${p(c.name).padEnd(19)} ${p(c.type)}`).join("\n") : "no channels");
  } else if (sub === "add") {
    // No --secret option exists: parseArgs rejects it as unknown, so a secret never reaches argv or shell history.
    const { values, positionals } = parseArgs({ args: rest, options: { ...TEAM_OPTS, type: { type: "string" } }, allowPositionals: true });
    if (positionals.length !== 1 || !values.type) throw new DalmatianError("usage", "usage: dalmatian channel add <name> --type <type>");
    const name = positionals[0];
    const base = await teamPath(io, values);
    const secret = (await io.promptSecret(`Secret for ${name}`)).trim();
    if (!secret) throw new DalmatianError("usage", "the secret is empty");
    const r = await api<{ name: string; type: string; signing_key?: string }>(io, "POST", `${base}/channels`, { body: { name, type: values.type, secret } });
    emit(io, json, r, `added channel ${p(r.name)} (${p(r.type)})${r.signing_key
      ? `\nsigning key, shown only once: ${p(r.signing_key)}\nKeep it with your receiver to check that a request came from Dalmatian. Do not paste it in a chat.` : ""}`);
  } else if (sub === "remove") {
    const { values, positionals } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: true });
    if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian channel remove <name>");
    const name = pathSegment(positionals[0]);   // before teamPath, which may already send a request
    await api<void>(io, "DELETE", `${await teamPath(io, values)}/channels/${name}`);
    emit(io, json, { removed: positionals[0] }, `removed channel ${positionals[0]}`);
  } else throw new DalmatianError("usage", "usage: dalmatian channel list | add <name> --type <type> | remove <name>");
}
