import { DalmatianError } from "./errors.js";
import { api, signupGone, signupInUse } from "./api.js";
import { assertTeamSlug, filePath, readFile } from "./file.js";
import type { Io } from "./main.js";

/** What to do when the signed-in person belongs to no team yet. */
export const NO_TEAM = "you are in no team yet; create one with: dalmatian team create <name>, "
  + "or ask a team owner for an invite code and run: dalmatian team join (it asks for the code)";

/** The `--team` and `--file` options shared by the commands that act on one team. */
export const TEAM_OPTS = { team: { type: "string" }, file: { type: "string" } } as const;

/**
 * A value as one segment of an API path. Encoding leaves `.` and `..` as they are, and URL parsing then resolves them
 * to a shorter path, so `.../channels/..` would address the team itself. Refuse them, and an empty value, here.
 */
export function pathSegment(value: string): string {
  if (value === "" || value === "." || value === "..") throw new DalmatianError("usage", `not a valid name: ${JSON.stringify(value)}`);
  return encodeURIComponent(value);
}

/** The API path prefix of a team. */
export const teamBase = (slug: string): string => `/v1/teams/${pathSegment(slug)}`;

/** The file's team; `--team` may only repeat it. With no file: `--team`, else the user's only team. */
export async function resolveTeam(io: Io, flag?: string, fileTeam?: string): Promise<string> {
  if (fileTeam) {
    if (flag && flag !== fileTeam) throw new DalmatianError("usage", `--team ${flag} differs from the team in the file (${fileTeam})`);
    return fileTeam;
  }
  if (flag) return flag;
  const me = await api<{ teams: { slug: string }[] }>(io, "GET", "/v1/me");
  if (!me.teams.length) {
    // The stored sign-up's token reaches no team: its account is gone, and creating a team cannot help.
    const s = signupInUse(io);
    throw s ? signupGone(io, s) : new DalmatianError("usage", NO_TEAM);
  }
  if (me.teams.length !== 1) throw new DalmatianError("usage", `choose a team with --team: ${me.teams.map((t) => t.slug).join(", ")}`);
  return me.teams[0].slug;
}

/** The path prefix for the team named by the `--team` and `--file` values. */
export async function teamPath(io: Io, values: { team?: string; file?: string }): Promise<string> {
  if (values.team !== undefined) assertTeamSlug(values.team);
  if (values.team && !values.file) return teamBase(values.team);
  return teamBase(await resolveTeam(io, values.team, readFile(filePath(io, values.file))?.team));
}
