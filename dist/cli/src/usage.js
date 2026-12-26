import { VERSION } from "./version.js";
/**
 * Usage attribution: three optional headers on every API call, so the API can count
 * which commands and skills are used. They carry the command's name only, never its arguments, flags or results; the
 * API keeps a value only when it is in its own allowlist.
 */
export const CLIENT = `cli/${VERSION}`;
/** Commands whose first argument picks a subcommand; the subcommand is part of the command's name. */
const SUBCOMMANDS = {
    channel: ["list", "add", "remove", "test"],
    token: ["list", "issue", "revoke"],
    team: ["create", "join", "invite", "rename"],
    upgrade: ["status"],
    billing: ["status"],
    account: ["delete"],
};
/** `token issue`, `upgrade status`, `plan`: the command and a known subcommand, never anything else the caller typed. */
export function commandName(name, rest) {
    const sub = rest[0];
    const known = Object.hasOwn(SUBCOMMANDS, name) && sub !== undefined && SUBCOMMANDS[name].includes(sub);
    return known ? `${name} ${sub}` : name;
}
/** A skill name as the skills spell it; anything else is left out rather than sent. */
const SKILL = /^[a-z][a-z0-9-]{0,63}$/;
export function usageHeaders(name, rest, env) {
    const skill = env.DALMATIAN_SKILL;
    return {
        "dalmatian-client": CLIENT,
        "dalmatian-command": commandName(name, rest),
        ...(skill !== undefined && SKILL.test(skill) ? { "dalmatian-skill": skill } : {}),
    };
}
