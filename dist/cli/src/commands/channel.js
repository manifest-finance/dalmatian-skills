import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import { emit, printable as p } from "../output.js";
import { filePath, readFile } from "../file.js";
import { pathSegment, TEAM_OPTS, teamPath } from "../team.js";
import { shellArg, teamTarget } from "./sync.js";
const outcome = (r) => r.delivered ? "delivered" : `not delivered: ${p(r.error ?? "") || "no reason given"}`;
const LOOK_FIRST = "the test alert may have arrived, so look at the channel before you send another";
const LEFT = "To send the tests that are left, run:";
/** The error of a send that got no clear answer. Its reason is the one `upgrade` and `account delete` use for this. */
const unconfirmed = (e, message, details) => new DalmatianError(e.code, message, { ...e.details, reason: "outcome_unknown", ...details });
/** The team's path for a test send. A `--file` that is not there is an error: the test would go to another team's channel. */
async function testPath(io, values) {
    if (values.file !== undefined) {
        const path = filePath(io, values.file);
        if (!readFile(path))
            throw new DalmatianError("usage", `${path} does not exist; no test alert was sent`);
    }
    return teamPath(io, values);
}
/**
 * Send one test alert to channel `name` of the team at `base`, naming `monitor` in it when given. A rate_limited answer
 * gains retry_after, in seconds from its Retry-After header, in its details; in human mode its message also says when
 * to try again, unless the server's message already does.
 */
async function sendTest(io, base, name, monitor, json) {
    try {
        return await api(io, "POST", `${base}/channels/${pathSegment(name)}/test`, monitor === undefined ? {} : { body: { monitor } });
    }
    catch (e) {
        if (!(e instanceof DalmatianError) || e.code !== "rate_limited" || !/^\d+$/.test(e.http?.retryAfter ?? ""))
            throw e;
        const wait = Number(e.http.retryAfter);
        const said = json || e.message.includes(`${wait}s`);
        const err = new DalmatianError(e.code, said ? e.message : `${e.message}; try again in ${wait}s`, { ...e.details, retry_after: wait });
        err.http = e.http;
        throw err;
    }
}
export async function channel(io, args, json) {
    const [sub, ...rest] = args;
    if (sub === "list") {
        const { values } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: false });
        const r = await api(io, "GET", `${await teamPath(io, values)}/channels`);
        emit(io, json, r, () => r.channels.length ? r.channels.map((c) => `${p(c.name).padEnd(19)} ${p(c.type)}`).join("\n") : "no channels");
    }
    else if (sub === "add") {
        // No --secret option exists: parseArgs rejects it as unknown, so a secret never reaches argv or shell history.
        const { values, positionals } = parseArgs({ args: rest, options: { ...TEAM_OPTS, type: { type: "string" } }, allowPositionals: true });
        if (positionals.length !== 1 || !values.type)
            throw new DalmatianError("usage", "usage: dalmatian channel add <name> --type <type>");
        const name = positionals[0];
        const base = await teamPath(io, values);
        const secret = (await io.promptSecret(`Secret for ${name}`)).trim();
        if (!secret)
            throw new DalmatianError("usage", "the secret is empty");
        const r = await api(io, "POST", `${base}/channels`, { body: { name, type: values.type, secret } });
        emit(io, json, r, `added channel ${p(r.name)} (${p(r.type)})${r.signing_key
            ? `\nsigning key, shown only once: ${p(r.signing_key)}\nKeep it with your receiver to check that a request came from Dalmatian. Do not paste it in a chat.` : ""}`);
    }
    else if (sub === "remove") {
        const { values, positionals } = parseArgs({ args: rest, options: TEAM_OPTS, allowPositionals: true });
        if (positionals.length !== 1)
            throw new DalmatianError("usage", "usage: dalmatian channel remove <name>");
        const name = pathSegment(positionals[0]); // before teamPath, which may already send a request
        await api(io, "DELETE", `${await teamPath(io, values)}/channels/${name}`);
        emit(io, json, { removed: positionals[0] }, `removed channel ${positionals[0]}`);
    }
    else if (sub === "test") {
        const { values, positionals } = parseArgs({ args: rest, options: { ...TEAM_OPTS, monitor: { type: "string" } }, allowPositionals: true });
        if (positionals.length !== 1)
            throw new DalmatianError("usage", "usage: dalmatian channel test <name> [--monitor <name>]");
        const base = await testPath(io, values);
        let r;
        try {
            r = await sendTest(io, base, positionals[0], values.monitor, json);
        }
        catch (e) {
            throw e instanceof DalmatianError && e.outcomeUnknown ? unconfirmed(e, `${e.message || "no clear answer"}; ${LOOK_FIRST}`) : e;
        }
        emit(io, json, r, () => outcome(r));
    }
    else
        throw new DalmatianError("usage", "usage: dalmatian channel list | add <name> --type <type> | remove <name> | test <name> [--monitor <name>]");
}
/**
 * `dalmatian test <monitor>`: one test alert to each channel the applied monitor alerts, one line per channel. When the
 * first send fails, the error is the command's. After it, a failure is that channel's line and the rest are still sent,
 * except when they could not be sent either: the team's test sends ran out, or the sign-in no longer works. Then the run
 * stops, and the output gives the command for each channel it did not get to, since a new run would start over.
 */
export async function testAlert(io, args, json) {
    const { values, positionals } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: true });
    if (positionals.length !== 1)
        throw new DalmatianError("usage", "usage: dalmatian test <monitor>");
    const monitor = positionals[0];
    const base = await testPath(io, values);
    // The applied monitor's channels: a test reaches what a real alert would, not the local file's unapplied edits.
    const listing = await api(io, "GET", `${base}/monitors`);
    const m = listing.monitors.find((x) => x.name === monitor);
    if (!m)
        throw new DalmatianError("not_found", `monitor ${monitor} is not applied on this team; run dalmatian status to list its monitors`);
    if (!m.channels.length) {
        throw new DalmatianError("validation_failed", `monitor ${monitor} has no channels, so its alerts notify nobody; they are only visible with dalmatian alerts`);
    }
    // `=` keeps a monitor name that starts with a dash from being read as an option.
    const named = `--monitor${monitor.startsWith("-") ? "=" : " "}${shellArg(monitor)}${teamTarget(values)}`;
    const command = (name) => `dalmatian channel test ${shellArg(name)} ${named}`;
    const channels = [];
    const lines = [];
    let stop;
    for (const [i, name] of m.channels.entries()) {
        if (!stop) {
            try {
                const r = await sendTest(io, base, name, monitor, json);
                channels.push({ channel: name, status: r.delivered ? "delivered" : "not_delivered", ...r });
                lines.push(`${p(name)}: ${outcome(r)}`);
                continue;
            }
            catch (e) {
                if (!(e instanceof DalmatianError))
                    throw e;
                const failure = (status) => ({ channel: name, status, delivered: status === "unconfirmed" ? null : false, error: e.code, message: e.message });
                if (e.outcomeUnknown) {
                    const text = `${e.message || "no clear answer"}; ${LOOK_FIRST}`;
                    if (!i) {
                        const left = m.channels.slice(1);
                        throw unconfirmed(e, `${p(name)}: ${text}${json || !left.length ? "" : `\n${LEFT}${left.map((c) => `\n  ${command(c)}`).join("")}`}`, {
                            monitor, channels: [failure("unconfirmed"),
                                ...left.map((c) => ({ channel: c, status: "not_sent", delivered: false, command: command(c) }))]
                        });
                    }
                    channels.push(failure("unconfirmed"));
                    lines.push(`${p(name)}: unconfirmed: ${p(text)}`);
                    continue;
                }
                if (!i)
                    throw e;
                // The API refused this channel (one removed mid-run, say), which says nothing about the next. Without an answer
                // from the API (e.http) the request never got to it: the sign-in failed.
                if (e.http && e.code !== "rate_limited" && e.code !== "unauthorized") {
                    channels.push(failure("not_sent"));
                    lines.push(`${p(name)}: not sent: ${p(e.message)}`);
                    continue;
                }
                stop = e;
            }
        }
        channels.push({ channel: name, status: "not_sent", delivered: false, error: stop.code, message: stop.message, command: command(name) });
        lines.push(`${p(name)}: not sent, ${stop.code.replace("_", " ")}`);
    }
    const wait = stop?.details?.retry_after;
    const text = () => [...lines, ...(stop ? [p(stop.message), LEFT, ...channels.flatMap((c) => c.command ? [`  ${p(c.command)}`] : [])] : [])].join("\n");
    emit(io, json, { monitor, channels, ...(typeof wait === "number" ? { retry_after: wait } : {}) }, text);
}
