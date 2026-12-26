import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { pathSegment, TEAM_OPTS, teamPath } from "../team.js";

/** What the channel's destination answered a test alert: delivered, or why not, as the API classified it. */
interface TestResult { delivered: boolean; error?: string }

const outcome = (r: TestResult): string => r.delivered ? "delivered" : `not delivered: ${p(r.error ?? "") || "no reason given"}`;

/**
 * Send one test alert to channel `name` of the team at `base`, naming `monitor` in it when given. A rate_limited answer
 * gains retry_after, in seconds from its Retry-After header, in its details; in human mode its message also says when
 * to try again, unless the server's message already does.
 */
async function sendTest(io: Io, base: string, name: string, monitor: string | undefined, json: boolean): Promise<TestResult> {
  try {
    return await api<TestResult>(io, "POST", `${base}/channels/${pathSegment(name)}/test`, monitor === undefined ? {} : { body: { monitor } });
  } catch (e) {
    if (!(e instanceof DalmatianError) || e.code !== "rate_limited" || !/^\d+$/.test(e.http?.retryAfter ?? "")) throw e;
    const wait = Number(e.http!.retryAfter);
    const said = json || e.message.includes(`${wait}s`);
    const err = new DalmatianError(e.code, said ? e.message : `${e.message}; try again in ${wait}s`, { ...e.details, retry_after: wait });
    err.http = e.http;
    throw err;
  }
}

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
  } else if (sub === "test") {
    const { values, positionals } = parseArgs({ args: rest, options: { ...TEAM_OPTS, monitor: { type: "string" } }, allowPositionals: true });
    if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian channel test <name> [--monitor <name>]");
    const r = await sendTest(io, await teamPath(io, values), positionals[0], values.monitor, json);
    emit(io, json, r, () => outcome(r));
  } else throw new DalmatianError("usage", "usage: dalmatian channel list | add <name> --type <type> | remove <name> | test <name> [--monitor <name>]");
}

/**
 * `dalmatian test <monitor>`: one test alert to each channel the applied monitor alerts, one line per channel. When the
 * team's test sends run out partway, the channels not reached are listed as not sent; another failure after the first
 * send is that channel's line and the rest are still sent; when the first send fails, the error is the command's.
 */
export async function testAlert(io: Io, args: string[], json: boolean): Promise<void> {
  const { values, positionals } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: true });
  if (positionals.length !== 1) throw new DalmatianError("usage", "usage: dalmatian test <monitor>");
  const monitor = positionals[0];
  const base = await teamPath(io, values);
  // The applied monitor's channels: a test reaches what a real alert would, not the local file's unapplied edits.
  const listing = await api<{ monitors: { name: string; channels: string[] }[] }>(io, "GET", `${base}/monitors`);
  const m = listing.monitors.find((x) => x.name === monitor);
  if (!m) throw new DalmatianError("not_found", `monitor ${monitor} is not applied on this team; run dalmatian status to list its monitors`);
  if (!m.channels.length) {
    throw new DalmatianError("validation_failed", `monitor ${monitor} has no channels, so its alerts notify nobody; they are only visible with dalmatian alerts`);
  }
  const channels: ({ channel: string } & TestResult)[] = [];
  const lines: string[] = [];
  let limited: DalmatianError | undefined;
  for (const name of m.channels) {
    if (!limited) {
      try {
        const r = await sendTest(io, base, name, monitor, json);
        channels.push({ channel: name, ...r });
        lines.push(`${p(name)}: ${outcome(r)}`);
        continue;
      } catch (e) {
        if (!(e instanceof DalmatianError) || !channels.length) throw e;
        // After the first send, another failure (a channel removed mid-run, say) is that channel's line, so the
        // lines already sent are still printed. A refusal sent nothing. With no answer, or a 5xx, the test may have gone out.
        if (e.code !== "rate_limited") {
          channels.push({ channel: name, delivered: false, error: e.code });
          lines.push(`${p(name)}: ${e.http && e.http.status < 500 ? "not sent" : "unconfirmed"}: ${p(e.message)}`);
          continue;
        }
        limited = e;
      }
    }
    channels.push({ channel: name, delivered: false, error: "rate_limited" });
    lines.push(`${p(name)}: not sent, rate limited`);
  }
  const wait = limited?.details?.retry_after;
  const text = () => lines.concat(limited ? [p(limited.message)] : []).join("\n");
  emit(io, json, { monitor, channels, ...(typeof wait === "number" ? { retry_after: wait } : {}) }, text);
}
