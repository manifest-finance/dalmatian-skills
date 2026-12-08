import { parseArgs } from "node:util";
import { LookoutError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { TEAM_OPTS, teamPath } from "../team.js";
import { teamTarget } from "./sync.js";

// Paid-plan upgrades (lookout-api ADR-0009, "Skill flow"). The person pays on a Stripe-hosted page; the CLI only
// prints the link and follows the attempt, so no card data reaches Lookout, the CLI or an agent.

type State = "reserving" | "pending" | "processing" | "complete" | "failed" | "expired" | "abandoned" | "duplicate";
interface Upgrade { upgrade_id: string; plan: string; url: string | null; expires_at: string | null; state: State }
interface UpgradeStatus { upgrade: Upgrade | null; plan: string; limit: number | null }

const TERMINAL: State[] = ["complete", "failed", "expired", "abandoned", "duplicate"];
/** The plan `lookout upgrade` buys when `--plan` is not given: the only paid plan in the catalogue. */
export const DEFAULT_PLAN = "pro";
/** Follow the attempt every 5 seconds for at most 15 minutes, as ADR-0009 specifies. */
export const POLL_MS = 5000;
export const POLLS = 180;
/** upgrade_in_progress for a reservation still being made answers Retry-After: 2; ask again this many times. */
const RESERVING_RETRIES = 3;
const RESERVING_WAIT_MS = 2000;

const USAGE = "usage: lookout upgrade [--plan <plan>] [--start] | upgrade status [--wait]";

const at = (iso: string | null) => iso === null ? "an unknown time" : `${p(iso).slice(0, 16).replace("T", " ")} UTC`;
const limitText = (limit: number | null) => limit === null ? "unlimited monitors" : `${p(String(limit))} monitors`;

/** The link, in the words ADR-0009 gives for it. */
const linkText = (u: Upgrade) => [
  `Open this link on any device to approve the upgrade to ${p(u.plan)}:`,
  `  ${p(u.url ?? "")}`,
  "Payment is handled by Stripe. Lookout and this agent never see your card.",
  `The link expires at ${at(u.expires_at)}.`,
].join("\n");

/** Where the attempt stands and what to run next. `team` is the team's plan and limit, when the response has them. */
function stateText(u: Upgrade, t: string, team?: { plan: string; limit: number | null }): string {
  const plan = p(u.plan);
  const again = `run: lookout upgrade${t}`, follow = `run: lookout upgrade status${t} --wait`;
  switch (u.state) {
    case "reserving": return `the upgrade to ${plan} is starting; ${follow}`;
    case "pending": return `waiting for payment of the upgrade to ${plan}; the link expires at ${at(u.expires_at)}:\n`
      + `  ${p(u.url ?? "")}\nthen ${follow}`;
    case "processing": return `Stripe is confirming the payment for the upgrade to ${plan}; ${follow}`;
    case "complete": return team ? `upgraded: the team is on plan ${p(team.plan)} with ${limitText(team.limit)}` : `upgraded to ${plan}`;
    case "failed": return `the upgrade to ${plan} failed: the subscription ended before it became active, so the plan did not `
      + `change; to try again, ${again}`;
    case "expired": return `the checkout link for ${plan} expired before it was paid, so nothing was charged; for a new link, ${again}`;
    case "abandoned": return `the upgrade to ${plan} was abandoned before a checkout link existed, so nothing was charged; `
      + `to try again, ${again}`;
    case "duplicate": return "this payment duplicated a subscription the team already had: it is being canceled and refunded"
      + (team ? `, and the team keeps plan ${p(team.plan)}` : "");
    default: return `the upgrade is ${p(String(u.state))}; run: lookout upgrade status${t}`;
  }
}

/** The team's plan and limit, then where its upgrade stands. */
function describe(s: UpgradeStatus, t: string, waited: boolean): string {
  const head = `plan: ${p(s.plan)}, ${limitText(s.limit)}`;
  const u = s.upgrade;
  if (!u) return `${head}\nno upgrade has been started; to start one, run: lookout upgrade${t}`;
  const timedOut = waited && !TERMINAL.includes(u.state) ? `\nstill ${p(String(u.state))} after 15 minutes` : "";
  return `${head}\n${stateText(u, t, s)}${timedOut}`;
}

/** Poll GET /upgrade until the attempt is terminal, or POLLS polls. Text mode reports each new state on stderr. */
async function follow(io: Io, base: string, json: boolean): Promise<UpgradeStatus> {
  let seen: State | null = null;
  let s: UpgradeStatus | undefined;
  for (let i = 0; i < POLLS; i++) {
    s = await api<UpgradeStatus>(io, "GET", `${base}/upgrade`);
    const state = s.upgrade?.state;
    if (!state || TERMINAL.includes(state)) return s;
    if (!json && state !== seen) {
      io.stderr(state === "processing" ? "Stripe is confirming the payment...\n" : `waiting for the upgrade (${p(String(state))})...\n`);
      seen = state;
    }
    if (i < POLLS - 1) await io.sleep(POLL_MS);
  }
  return s!;
}

/** The API's refusals, with the next step a person or an agent can take. */
function explain(e: LookoutError, t: string): LookoutError {
  const state = e.details?.state;
  if (e.code === "already_subscribed") {
    return new LookoutError(e.code, `the team already has a paid subscription; to change or cancel it, run: lookout billing${t}`, e.details);
  }
  if (e.code === "upgrade_in_progress") {
    const what = state === "processing" ? "an upgrade is already paid and Stripe is confirming it"
      : state === "pending" ? "the team's checkout link was just paid"
      : "another upgrade for this team is starting";
    return new LookoutError(e.code, `${what}; run: lookout upgrade status${t} --wait`, e.details);
  }
  if (e.code === "unavailable") {
    return new LookoutError(e.code, `upgrades cannot be started right now (${e.message || "the API is unavailable"}); `
      + "nothing was charged and the plan is unchanged; try again later", e.details);
  }
  return e;
}

async function start(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, plan: { type: "string" }, start: { type: "boolean" } }, allowPositionals: false });
  const plan = values.plan ?? DEFAULT_PLAN;
  if (!plan.trim()) throw new LookoutError("usage", "--plan needs a plan name, such as pro");
  const base = await teamPath(io, values);
  const t = teamTarget(values);
  let u: Upgrade | undefined;
  for (let i = 0; !u; i++) {
    try {
      u = await api<Upgrade>(io, "POST", `${base}/upgrade`, { body: { plan } });
    } catch (e) {
      if (!(e instanceof LookoutError)) throw e;
      if (e.code === "upgrade_in_progress" && e.details?.state === "reserving" && i < RESERVING_RETRIES) {
        await io.sleep(RESERVING_WAIT_MS);
        continue;
      }
      throw explain(e, t);
    }
  }
  const attempt = u;
  // A webhook can move the attempt before the route stores its Checkout response; then there may be no link to show.
  emit(io, json, attempt, () => attempt.state !== "pending" ? stateText(attempt, t)
    : linkText(attempt) + (values.start ? `\nTo follow the payment, run: lookout upgrade status${t} --wait` : ""));
  if (values.start) return;
  const s = await follow(io, base, json);
  emit(io, json, s, () => describe(s, t, true));
}

async function status(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: { ...TEAM_OPTS, wait: { type: "boolean" } }, allowPositionals: false });
  const base = await teamPath(io, values);
  const s = values.wait ? await follow(io, base, json) : await api<UpgradeStatus>(io, "GET", `${base}/upgrade`);
  emit(io, json, s, () => describe(s, teamTarget(values), values.wait === true));
}

export async function upgrade(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub === "status") await status(io, rest, json);
  else if (sub === undefined || sub.startsWith("-")) await start(io, args, json);
  else throw new LookoutError("usage", USAGE);
}

/** POST /billing-portal: a person's link to cancel, change the card or see invoices. Team tokens are refused. */
export async function billing(io: Io, args: string[], json: boolean): Promise<void> {
  const { values } = parseArgs({ args, options: TEAM_OPTS, allowPositionals: false });
  const r = await api<{ url: string }>(io, "POST", `${await teamPath(io, values)}/billing-portal`);
  emit(io, json, r, () => [
    "Open this link to manage the team's subscription: cancel it, change the card or see invoices.",
    `  ${p(r.url)}`,
    "It opens the team's Stripe billing account, so keep it to yourself.",
  ].join("\n"));
}
