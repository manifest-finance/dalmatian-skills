import { readFileSync } from "node:fs";

/**
 * Usage attribution (lookout-api ADR-0013, section 6): three optional headers on every API call, so the API can count
 * which commands and skills are used. They carry the command's name only, never its arguments, flags or results; the
 * API keeps a value only when it is in its own allowlist.
 */

// Runs from dist/cli/src/usage.js, so package.json is three levels up.
const VERSION = (() => {
  try {
    const v = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch { return "0.0.0"; }
})();

export const CLIENT = `cli/${VERSION}`;

/** Commands whose first argument picks a subcommand; the subcommand is part of the command's name. */
const SUBCOMMANDS: Record<string, readonly string[]> = {
  channel: ["list", "add", "remove"],
  token: ["list", "issue", "revoke"],
  team: ["create", "join", "invite"],
  upgrade: ["status"],
  billing: ["status"],
};

/** `token issue`, `upgrade status`, `plan`: the command and a known subcommand, never anything else the caller typed. */
export function commandName(name: string, rest: string[]): string {
  const sub = rest[0];
  const known = Object.hasOwn(SUBCOMMANDS, name) && sub !== undefined && SUBCOMMANDS[name].includes(sub);
  return known ? `${name} ${sub}` : name;
}

/** A skill name as the skills spell it; anything else is left out rather than sent. */
const SKILL = /^[a-z][a-z0-9-]{0,63}$/;

export function usageHeaders(name: string, rest: string[], env: Record<string, string | undefined>): Record<string, string> {
  const skill = env.LOOKOUT_SKILL;
  return {
    "lookout-client": CLIENT,
    "lookout-command": commandName(name, rest),
    ...(skill !== undefined && SKILL.test(skill) ? { "lookout-skill": skill } : {}),
  };
}
