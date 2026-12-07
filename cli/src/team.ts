import { LookoutError } from "./errors.js";
import { api } from "./api.js";
import { assertTeamSlug, filePath, readFile } from "./file.js";
import type { Io } from "./main.js";

/** The `--team` and `--file` options shared by the commands that act on one team. */
export const TEAM_OPTS = { team: { type: "string" }, file: { type: "string" } } as const;

/** The API path prefix of a team. */
export const teamBase = (slug: string): string => `/v1/teams/${encodeURIComponent(slug)}`;

/** The file's team; `--team` may only repeat it. With no file: `--team`, else the user's only team. */
export async function resolveTeam(io: Io, flag?: string, fileTeam?: string): Promise<string> {
  if (fileTeam) {
    if (flag && flag !== fileTeam) throw new LookoutError("usage", `--team ${flag} differs from the team in the file (${fileTeam})`);
    return fileTeam;
  }
  if (flag) return flag;
  const me = await api<{ teams: { slug: string }[] }>(io, "GET", "/v1/me");
  if (me.teams.length !== 1) throw new LookoutError("usage", `choose a team with --team: ${me.teams.map((t) => t.slug).join(", ") || "(you are in no team)"}`);
  return me.teams[0].slug;
}

/** The path prefix for the team named by the `--team` and `--file` values. A `--team` alone names the team directly. */
export async function teamPath(io: Io, values: { team?: string; file?: string }): Promise<string> {
  if (values.team !== undefined) assertTeamSlug(values.team);
  if (values.team && !values.file) return teamBase(values.team);
  return teamBase(await resolveTeam(io, values.team, readFile(filePath(io, values.file))?.team));
}
