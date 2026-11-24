import { parseArgs } from "node:util";
import { LookoutError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { teamPath } from "./info.js";

const opts = { team: { type: "string" }, file: { type: "string" } } as const;

export async function channel(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const { values } = parseArgs({ args: rest, options: opts, allowPositionals: false });
    const r = await api<{ channels: { name: string; type: string }[] }>(io, "GET", `${await teamPath(io, values)}/channels`);
    if (json) io.stdout(JSON.stringify(r) + "\n");
    else io.stdout(r.channels.length ? r.channels.map((c) => `${c.name.padEnd(20)}${c.type}`).join("\n") + "\n" : "no channels\n");
  } else if (sub === "add") {
    // No --secret option exists: parseArgs rejects it as unknown, so a secret never reaches argv or shell history.
    const { values, positionals } = parseArgs({ args: rest, options: { ...opts, type: { type: "string" } }, allowPositionals: true });
    if (positionals.length !== 1 || !values.type) throw new LookoutError("usage", "usage: lookout channel add <name> --type <type>");
    const name = positionals[0];
    const base = await teamPath(io, values);
    const secret = (await io.promptSecret(`Secret for ${name}`)).trim();
    if (!secret) throw new LookoutError("usage", "the secret is empty");
    const r = await api<{ name: string; type: string }>(io, "POST", `${base}/channels`, { body: { name, type: values.type, secret } });
    io.stdout(json ? JSON.stringify(r) + "\n" : `added channel ${r.name} (${r.type})\n`);
  } else if (sub === "remove") {
    const { values, positionals } = parseArgs({ args: rest, options: opts, allowPositionals: true });
    if (positionals.length !== 1) throw new LookoutError("usage", "usage: lookout channel remove <name>");
    await api<void>(io, "DELETE", `${await teamPath(io, values)}/channels/${encodeURIComponent(positionals[0])}`);
    io.stdout(json ? JSON.stringify({ removed: positionals[0] }) + "\n" : `removed channel ${positionals[0]}\n`);
  } else throw new LookoutError("usage", "usage: lookout channel list | add <name> --type <type> | remove <name>");
}
