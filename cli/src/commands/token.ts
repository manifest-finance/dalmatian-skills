import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { pathSegment, TEAM_OPTS, teamPath } from "../team.js";

interface TokenView { id: string; name: string; created_by: string; created_at: string; expires_at: string }

const TOKEN_ID = /^[0-9a-f]{32}$/;
const USAGE = "usage: dalmatian token list | issue <name> [--expires-in-days <n>] | revoke <id>";

export async function token(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "list") {
    const { values } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: false });
    const r = await api<{ tokens: TokenView[] }>(io, "GET", `${await teamPath(io, values)}/tokens`);
    emit(io, json, r, () => r.tokens.length
      ? r.tokens.map((t) => `${p(t.id)}  ${p(t.name).padEnd(20)} expires ${p(t.expires_at.slice(0, 10))}  by ${p(t.created_by)}`).join("\n")
      : "no tokens");
  } else if (sub === "issue") {
    const { values, positionals } = parseArgs({
      args: rest, options: { ...TEAM_OPTS, "expires-in-days": { type: "string" } }, allowPositionals: true,
    });
    if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian token issue <name> [--expires-in-days <n>]");
    const body: { name: string; expires_in_days?: number } = { name: positionals[0] };
    const days = values["expires-in-days"];
    if (days !== undefined) {
      if (!/^[1-9][0-9]*$/.test(days)) throw new DalmatianError("usage", "--expires-in-days must be a whole number of days");
      body.expires_in_days = Number(days);
    }
    const r = await api<TokenView & { token: string }>(io, "POST", `${await teamPath(io, values)}/tokens`, { body });
    if (json) io.stdout(JSON.stringify(r) + "\n");
    else {
      // The token alone goes to stdout, so it can be piped into a secret store; the notes go to stderr.
      io.stdout(r.token + "\n");
      io.stderr(`issued token ${p(r.name)} (id ${p(r.id)}), expires ${p(r.expires_at)}\n`
        + "Store it now: it is not shown again. Use it as DALMATIAN_TOKEN; revoke it with dalmatian token revoke <id>.\n");
    }
  } else if (sub === "revoke") {
    const { values, positionals } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: true });
    if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian token revoke <id>");
    // Check the shape locally with a fixed message: a pasted token value must never be sent or echoed.
    if (!TOKEN_ID.test(positionals[0])) {
      throw new DalmatianError("usage", "dalmatian token revoke takes the 32-character hex id from dalmatian token list, not the token");
    }
    await api<void>(io, "DELETE", `${await teamPath(io, values)}/tokens/${pathSegment(positionals[0])}`);
    emit(io, json, { revoked: positionals[0] }, `revoked token ${positionals[0]}`);
  } else throw new DalmatianError("usage", USAGE);
}
