import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { DalmatianError, type ErrorCode } from "../errors.js";
import { api, sameApi, signupGone, signupInUse } from "../api.js";
import { clearCredentials, clearSignup, readCredentials, readSignup, signupExpired } from "../config.js";
import type { Io } from "../main.js";
import { emit, printable as p, utc } from "../output.js";
import { teamBase } from "../team.js";
import { shellArg } from "./sync.js";

// `dalmatian account delete`. It reads what the deletion would do, shows it, and sends DELETE /v1/me only after the
// person typed the account at a terminal or --confirm named it. The API makes the same checks again before it writes.

interface Team { slug: string; name: string; plan: string; monitors: { current: number }; delete_at?: string }
interface Me { user: { id: string; email: string }; teams: Team[] }
interface Member { principal: string; kind: "user" | "org"; role: "owner" | "member" }
interface Billing {
  upgrade: { state: string } | null;
  subscription?: { plan: string | null; status: string; current_period_end: string | null } | null;
}

type Blocker = "last_owner" | "monitors" | "upgrade_in_progress";
interface TeamEffect {
  slug: string; name: string;
  /** `unchanged`: the person reaches the team through an organization, so it is not theirs to delete or leave. */
  effect: "delete" | "leave" | "unchanged";
  monitors: number;
  /** A subscription Stripe may still bill; deleting the team cancels it. */
  subscription: { plan: string | null; status: string; current_period_end: string | null } | null;
  blocked_by: Blocker[];
}
interface Preview { account: { email: string; id: string }; confirm: string; teams: TeamEffect[] }

const USAGE = "usage: dalmatian account delete [--confirm <account>] [--cancel-subscription]";
/** The two statuses Stripe never moves a subscription out of. An unpaid or paused one can bill again. */
const ENDED = ["canceled", "incomplete_expired"];
const UPGRADING = ["reserving", "pending", "processing"];
const NOTHING = "nothing was deleted";

/**
 * The account's id: the slug of the person's personal team, which the API takes as the confirmation. It is derived as
 * the API derives it, because /v1/me lists that team only when it is stored or the person is in no other, and another
 * u- team in the list can be someone else's.
 */
const accountId = (userId: string): string => "u-" + createHash("sha256").update(userId, "utf8").digest("hex").slice(0, 32);

/** A read about one team, or null when the team is gone: an earlier deletion that stopped partway leaves such a team listed. */
async function readTeam<T>(io: Io, slug: string, path: string): Promise<T | null> {
  try {
    return await api<T>(io, "GET", `${teamBase(slug)}/${path}`);
  } catch (e) {
    if (e instanceof DalmatianError && e.http?.status === 404) return null;
    throw e;
  }
}

/** What the deletion would do, by the API's own rules. Reads only, one at a time: a session's refresh token works once. */
async function look(io: Io, me: Me): Promise<Preview> {
  const id = accountId(me.user.id), self = `user:${me.user.id}`;
  const teams: TeamEffect[] = [];
  for (const t of me.teams) {
    const members = (await readTeam<{ members: Member[] }>(io, t.slug, "members"))?.members;
    const billing = members && await readTeam<Billing>(io, t.slug, "upgrade");
    if (!members || !billing) continue;
    const others = members.filter((m) => m.principal !== self), mine = members.find((m) => m.principal === self);
    // A personal team that was never used has no members yet, and is the person's own.
    const effect = !mine && !(t.slug === id && !others.length) ? "unchanged" : others.length ? "leave" : "delete";
    const blocked_by: Blocker[] = [];
    if (effect === "leave" && mine?.role === "owner" && !others.some((m) => m.kind === "user" && m.role === "owner")) blocked_by.push("last_owner");
    if (effect === "delete" && t.monitors.current > 0) blocked_by.push("monitors");
    if (effect === "delete" && billing.upgrade && UPGRADING.includes(billing.upgrade.state)) blocked_by.push("upgrade_in_progress");
    const s = billing.subscription;
    teams.push({ slug: t.slug, name: t.name, effect, monitors: t.monitors.current, blocked_by,
      subscription: s && !ENDED.includes(s.status) ? { plan: s.plan, status: s.status, current_period_end: s.current_period_end } : null });
  }
  return { account: { email: me.user.email, id }, confirm: me.user.email || id, teams };
}

const who = (v: Preview): string => v.account.email ? `${p(v.account.email)} (account id ${v.account.id})` : `with account id ${v.account.id}`;
/** Said when /v1/me gives no email: an id tells a person nothing, so name what they can recognize the account by. */
const nameless = (v: Preview): string => "The server did not give an email address for this account. "
  + (v.teams.length ? `Check that it is yours by its teams: ${v.teams.map((t) => `${p(t.name)} (${monitorsText(t.monitors)})`).join(", ")}. ` : "It also has no teams to recognize it by. ")
  + "If you are not sure, delete nothing and sign in again with dalmatian login, which shows the email address when the sign-in service gives it.";
const monitorsText = (n: number): string => `${n} monitor${n === 1 ? "" : "s"}`;

/** The next step for each thing that stops the deletion. */
const NEXT: Record<Blocker, (t: TeamEffect) => string> = {
  last_owner: (t) => `you are the only owner of ${p(t.slug)}, and other people are in it. Invite someone who is not in it yet as an owner: `
    + `dalmatian team invite --role owner --team ${p(t.slug)}`,
  monitors: (t) => `${p(t.slug)} still has ${monitorsText(t.monitors)}. To remove every monitor, run dalmatian pull --team ${p(t.slug)}, set "monitors: []" in the `
    + `file it writes, then run dalmatian plan --team ${p(t.slug)} and dalmatian apply --prune --team ${p(t.slug)}`,
  upgrade_in_progress: (t) => `an upgrade of ${p(t.slug)} is under way. Let it finish or expire: dalmatian upgrade status --team ${p(t.slug)}`,
};

function describe(v: Preview, cancel: boolean): string {
  const lines = [`Deleting the Dalmatian account ${who(v)} removes its sign-in and what is listed here. It is permanent and cannot be undone.`,
    ...(v.account.email ? [] : [nameless(v)])];
  const list = (effect: TeamEffect["effect"], title: string, more: (t: TeamEffect) => string[]) => {
    const teams = v.teams.filter((t) => t.effect === effect);
    if (teams.length) lines.push("", title, ...teams.flatMap((t) => [`  ${p(t.slug)} (${p(t.name)}), ${monitorsText(t.monitors)}`, ...more(t).map((l) => `    ${l}`)]));
  };
  list("delete", "Teams deleted, with their channels, tokens, invites, alert history and feedback:", (t) => t.subscription
    ? [`The paid plan ${p(t.subscription.plan ?? "")} is canceled at once, with no refund and no credit.`
      + (t.subscription.current_period_end ? ` The current period would have run until ${utc(t.subscription.current_period_end)}.` : ""),
      "An invoice that is still open stays open. The card on file is no longer charged for it, but it can still be paid from its Stripe page, and paying it does not start the plan again.",
      "Stripe keeps the invoices and billing records."] : []);
  list("leave", "Teams you leave. They go on without you, and tokens you issued there keep working. Feedback you sent there is deleted:", (t) => t.subscription
    ? [`Its paid plan goes on and keeps charging the card on file. If that is your card, an owner can change it first: dalmatian billing --team ${p(t.slug)}`] : []);
  list("unchanged", "Teams that do not change, because you reach them through an organization:", () => []);
  if (cancel && !paid(v).length) {
    lines.push("", "No paid plan was found. With --cancel-subscription, one that Stripe still has for a deleted team is canceled at once, with no refund.");
  }
  return lines.join("\n");
}

/** The teams whose subscription the deletion cancels. */
const paid = (v: Preview): string[] => v.teams.filter((t) => t.effect === "delete" && t.subscription).map((t) => t.slug);

const command = (v: Preview, cancel: boolean): string =>
  `dalmatian account delete --confirm ${shellArg(p(v.confirm))}${cancel ? " --cancel-subscription" : ""}`;

const CANCEL_FIRST = (teams: string[], v: Preview): string => `deleting the account ends the paid plan of ${teams.map(p).join(", ")} at once, with no refund and no credit. `
  + `To accept that, run: ${command(v, true)}. To use the rest of a paid period, cancel it with ${teams.map((t) => `dalmatian billing --team ${p(t)}`).join(" and ")} instead, and delete the account after it ends`;

/** Why the deletion cannot go ahead as asked, or null. The code is the one the API would answer; the message lists every step. */
function refusal(v: Preview, cancel: boolean): DalmatianError | null {
  const by = (...b: Blocker[]) => v.teams.filter((t) => t.blocked_by.some((x) => b.includes(x)));
  const refuse = (code: ErrorCode, teams: string[], message: string) => new DalmatianError(code, `${NOTHING}${message}`, { teams, preview: v });
  const owner = by("last_owner"), notEmpty = by("monitors", "upgrade_in_progress");
  const steps = [". First do this, then run the command again:", ...v.teams.flatMap((t) => t.blocked_by.map((b) => NEXT[b](t)))].join("\n  - ");
  if (owner.length) return refuse("last_owner", owner.map((t) => t.slug), steps);
  else if (notEmpty.length) return refuse("team_not_empty", notEmpty.map((t) => t.slug), steps);
  else if (paid(v).length && !cancel) return refuse("subscription_active", paid(v), `: ${CANCEL_FIRST(paid(v), v)}`);
  else return null;
}

/** Only a person has an account to delete. The API refuses a token with 422; this says what to do instead. */
function notAPerson(io: Io, me: Me): DalmatianError {
  const s = signupInUse(io);
  if (!s) {
    return new DalmatianError("validation_failed", `${NOTHING}: DALMATIAN_TOKEN is a team token, and only a person can delete their own account. `
      + "Unset DALMATIAN_TOKEN, sign in with dalmatian login, then run dalmatian account delete");
  }
  const t = me.teams.find((x) => x.slug === s.team);
  if (!t) return signupGone(io, s);
  return new DalmatianError("validation_failed", `${NOTHING}: ${p(t.slug)} is an unclaimed account, which has no sign-in to delete. `
    + `Unless someone claims it, it is deleted by itself${t.delete_at ? ` on ${utc(t.delete_at)}` : ""}. To delete it sooner, claim it with dalmatian claim, then run `
    + "dalmatian account delete; that deletes the whole account you claim it with");
}

/** The answer to a refused, failed or lost DELETE: what is known to have happened, and the next step. */
function explain(e: DalmatianError, v: Preview, cancel: boolean): DalmatianError {
  const again = `run: ${command(v, cancel)}`;
  const fail = (message: string, reason: string) => new DalmatianError(e.code, message, { ...e.details, reason });
  const teams = Array.isArray(e.details?.teams) ? e.details.teams.map(String) : [];
  // The API's own 503 says this request wrote nothing, but not what an earlier one did whose answer was lost. The same
  // status from a gateway carries no such error, and proves nothing.
  if (e.http?.status === 503 && e.http.code === "internal") {
    return fail(`the account cannot be deleted right now, and this request deleted nothing (${p(e.message)}). If an earlier one got no clear answer, that one may have. `
      + `The stored sign-in is kept. Later, ${again}`, "nothing_deleted");
  } else if (e.http?.status === 500) {
    return fail(`the deletion stopped partway (${p(e.message)}): a team may already be deleted and a paid plan canceled. The stored sign-in is kept. To finish it, ${again}`, "incomplete");
  } else if (!e.http && (e.code === "unavailable" || e.code === "internal")) {
    return fail(`there was no clear answer (${p(e.message)}), so the account may be deleted, partly or completely. The stored sign-in is kept. `
      + `Sending the request twice is safe, so to finish it or confirm it, ${again}. If that says your session ended, the account may already be gone: `
      + "do not sign in only to check, because that can open a new account", "outcome_unknown");
  } else if (e.http?.status === 404) {
    return fail(`this API does not offer account deletion (DELETE /v1/me answered 404); ${NOTHING}`, "nothing_deleted");
  } else if (e.code === "subscription_active") {
    return fail(`${NOTHING}: ${CANCEL_FIRST(teams, v)}`, "nothing_deleted");
  } else if (e.code === "last_owner" || e.code === "team_not_empty") {
    return fail(`${NOTHING}: ${teams.map(p).join(", ")} changed since it was checked (${p(e.message)}). To see what to do first, run: dalmatian account delete`, "nothing_deleted");
  } else if (e.code === "confirmation_required") {
    return fail(`${NOTHING}: the signed-in account changed since it was checked. To start again, run: dalmatian account delete`, "nothing_deleted");
  } else {
    return e;
  }
}

/** Throws unless the person typed the account at a terminal, or --confirm names it. */
async function confirm(io: Io, v: Preview, given: string | undefined, cancel: boolean, json: boolean): Promise<void> {
  const names = (s: string) => [v.account.email, v.account.id].some((x) => x !== "" && x.toLowerCase() === s.trim().toLowerCase());
  const refuse = (message: string) => new DalmatianError("confirmation_required", `${NOTHING}: ${message}`, { preview: v });
  if (given !== undefined) {
    if (!names(given)) throw refuse(`--confirm does not name the signed-in account, ${who(v)}`);
  } else if (json || !io.prompt) {
    throw refuse(`this needs a confirmation. ${v.account.email ? "" : `${nameless(v)} `}Only when the account's owner has seen this and clearly agrees, run: ${command(v, cancel)}`);
  } else if (!names(await io.prompt(`\nTo delete this account, type ${p(v.confirm)}`))) {
    throw refuse("what you typed does not match");
  }
}

/** Forget what this machine stores for the deleted account, and nothing else. Returns whether it held the sign-in. */
function forget(io: Io, deleted: string[]): boolean {
  const s = readSignup(io), c = readCredentials(io);
  // DALMATIAN_TOKEN was used instead of the stored sign-in, which may be another account's.
  const mine = !io.env.DALMATIAN_TOKEN && c !== null && sameApi(io, c.api_url);
  try {
    // A claim that could not remove its file leaves the token of a team that is now deleted.
    if (s && sameApi(io, s.api_url) && deleted.includes(s.team)) clearSignup(io);
    if (mine) clearCredentials(io);
  } catch (e) {
    // The deletion itself worked, and a plain file error would hide that.
    throw new DalmatianError("internal", `the account is deleted, but what this machine stores for it could not be removed (${p((e as Error).message)}). Delete that file yourself`, { reason: "deleted" });
  }
  return mine;
}

export async function account(io: Io, args: string[], json: boolean): Promise<void> {
  const [sub, ...rest] = args;
  if (sub !== "delete") throw new DalmatianError("usage", USAGE);
  const { values } = parseArgs({ args: rest, options: { confirm: { type: "string" }, "cancel-subscription": { type: "boolean" } }, allowPositionals: false });
  const cancel = values["cancel-subscription"] === true;
  const me = await api<Me>(io, "GET", "/v1/me");
  if (me.user.id.startsWith("token:")) throw notAPerson(io, me);
  const v = await look(io, me);
  if (!json) io.stdout(describe(v, cancel) + "\n");
  const refused = refusal(v, cancel);
  if (refused) throw refused;
  await confirm(io, v, values.confirm, cancel, json);
  try {
    await api<void>(io, "DELETE", "/v1/me", { body: { confirm: v.account.id, cancel_subscription: cancel } });
  } catch (e) {
    throw e instanceof DalmatianError ? explain(e, v, cancel) : e;
  }
  const slugs = (effect: TeamEffect["effect"]) => v.teams.filter((t) => t.effect === effect).map((t) => t.slug);
  const signed_out = forget(io, slugs("delete"));
  const s = readSignup(io);
  const other = s && sameApi(io, s.api_url) && !signupExpired(s) ? s.team : null;
  emit(io, json, { deleted: true, account: v.account, teams_deleted: slugs("delete"), teams_left: slugs("leave"), subscriptions_canceled: paid(v), signed_out,
    ...(other && { unclaimed_team: { slug: other } }) }, () => [
    "", `deleted the account ${who(v)}`,
    ...(paid(v).length ? [`canceled the paid plan of ${paid(v).map(p).join(", ")}, with no refund`] : []),
    signed_out ? "removed its sign-in from this machine" : "the sign-in stored on this machine was not used and is kept; unset DALMATIAN_TOKEN, which belonged to the deleted account",
    ...(other ? [`the unclaimed account ${p(other)} on this machine is a separate one and is kept`] : []),
  ].join("\n"));
}
