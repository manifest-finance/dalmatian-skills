import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";

interface TeamSummary { slug: string; name: string; plan: string; role: string; monitors: { current: number; limit: number | null } }
interface InviteIssued { id: string; role: string; label: string | null; expires_at: string; code: string }

const USAGE = "usage: dalmatian team create <name> [--slug <slug>] | join [<code>] | invite [--role owner|member] [--label <text>] | rename <name> [--team <slug>]";
const RENAME_USAGE = "usage: dalmatian team rename <name> [--team <slug>]";
/** An invite code is lki_<id>_<secret>. Only the prefix is checked here; the API decides whether it is open. */
const INVITE_CODE = /^lki_[A-Za-z0-9_-]+$/;
const INVITE_GONE = "that invite code is unknown, already used, revoked or expired; ask a team owner for a new one (dalmatian team invite)";

const usage = (t: TeamSummary) => `${t.monitors.current} of ${t.monitors.limit ?? "unlimited"} monitors`;

/** Rename a team; the slug does not change. The API allows it to owners only. */
export const renameTeam = (io: Io, path: string, name: string): Promise<TeamSummary> =>
  api<TeamSummary>(io, "PATCH", path, { body: { name } });

/** The `team rename` command for a team and name, quoted for a POSIX shell, to show as a retry hint. */
export const renameCommand = (slug: string, name: string): string =>
  `dalmatian team rename '${p(name).replace(/'/g, "'\\''")}' --team ${p(slug)}`;

export async function team(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "create") {
    const { values, positionals } = parseArgs({ args: rest, options: { slug: { type: "string" } }, allowPositionals: true });
    if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian team create <name> [--slug <slug>]");
    const body: { name: string; slug?: string } = { name: positionals[0] };
    if (values.slug !== undefined) body.slug = values.slug;
    const t = await api<TeamSummary>(io, "POST", "/v1/teams", { body });
    emit(io, json, t, `created team ${p(t.slug)} (${p(t.name)}): you are its ${p(t.role)}, plan ${p(t.plan)}, ${usage(t)}\n`
      + `next: add an alert channel in your terminal with dalmatian channel add <name> --type <type> --team ${p(t.slug)}`);
  } else if (sub === "join") {
    const { positionals } = parseArgs({ args: rest, options: {}, allowPositionals: true });
    if (positionals.length > 1) throw new DalmatianError("usage", "usage: dalmatian team join [<code>]");
    const code = (positionals[0] ?? await io.promptSecret("Invite code")).trim();
    // A fixed message: whatever was pasted, such as a team token, is never sent or echoed.
    if (!INVITE_CODE.test(code)) throw new DalmatianError("usage", "dalmatian team join takes an invite code starting lki_, as printed by dalmatian team invite");
    let t: TeamSummary;
    try {
      t = await api<TeamSummary>(io, "POST", "/v1/invites/accept", { body: { code } });
    } catch (e) {
      if (e instanceof DalmatianError && e.code === "not_found") throw new DalmatianError("not_found", INVITE_GONE);
      throw e;
    }
    emit(io, json, t, `joined team ${p(t.slug)} (${p(t.name)}) as ${p(t.role)}: plan ${p(t.plan)}, ${usage(t)}`);
  } else if (sub === "invite") {
    const { values, positionals } = parseArgs({
      args: rest, options: { ...TEAM_OPTS, role: { type: "string" }, label: { type: "string" } }, allowPositionals: true,
    });
    if (positionals.length) throw new DalmatianError("usage", "usage: dalmatian team invite [--role owner|member] [--label <text>]");
    const body: { role?: string; label?: string } = {};
    if (values.role !== undefined) body.role = values.role;
    if (values.label !== undefined) body.label = values.label;
    const path = await teamPath(io, values);
    const r = await api<InviteIssued>(io, "POST", `${path}/invites`, { body });
    const slug = decodeURIComponent(path.slice(path.lastIndexOf("/") + 1));
    if (json) io.stdout(JSON.stringify({ team: slug, ...r }) + "\n");
    else {
      // The code alone goes to stdout, like a token, so it can be passed on; the notes go to stderr and never repeat it.
      io.stdout(r.code + "\n");
      io.stderr(`invite ${p(r.id)} to team ${p(slug)} as ${p(r.role)}, expires ${p(r.expires_at)}\n`
        + "It works once and is not shown again. Pass it privately to one person; they run dalmatian team join and type it at the prompt.\n");
    }
  } else if (sub === "rename") {
    const { values, positionals } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: true });
    if (positionals.length !== 1) throw new DalmatianError("usage", RENAME_USAGE);
    const t = await renameTeam(io, await teamPath(io, values), positionals[0]);
    emit(io, json, t, `renamed team ${p(t.slug)} to ${p(t.name)}`);
  } else throw new DalmatianError("usage", USAGE);
}
