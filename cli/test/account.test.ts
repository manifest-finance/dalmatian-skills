// `dalmatian account delete`: what it shows, what it needs before it sends DELETE /v1/me, and what it does with each answer.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { chmodSync, existsSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/errors.js";
import { readCredentials, readSignup, writeCredentials, writeSignup } from "../src/config.js";
import { personalSlug, type MockTeam } from "../../mock/server.js";
import { signStripe } from "../../mock/billing.js";
import { M, seed, setup, signIn, startStub, type Ctx } from "./helpers.js";

let ctx: Ctx;
let realFetch: typeof fetch;
let sent: { method: string; path: string; body?: any }[];
beforeEach(async () => {
  ctx = await setup();
  realFetch = globalThis.fetch;
  sent = [];
  globalThis.fetch = async (input, init) => {
    sent.push({ method: init?.method ?? "GET", path: new URL(String(input)).pathname, ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}) });
    return realFetch(input, init);
  };
});
afterEach(async () => { globalThis.fetch = realFetch; await ctx.close(); });

const EMAIL = "new@example.com", ID = personalSlug("user_3");
/** Signed in as new@example.com, alone in a personal team. */
function solo(extra: Partial<MockTeam> = {}): MockTeam {
  writeCredentials(ctx.io, { api_url: ctx.mock.url, token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "new-token", refresh_token: "" });
  return ctx.mock.state.teams[ID] = {
    slug: ID, name: "Personal", plan: "personal", members: [EMAIL], revision: 0, monitors: [], channels: [], limit: 10,
    alerts: [], backtest: {}, notRunning: {}, feedback: [], ...extra,
  };
}
/** Buys pro for the team, as a person paying on the hosted page does. Returns the subscription's id. */
async function subscribe(team = ID): Promise<string> {
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--team", team), 0, ctx.err());
  const s = [...ctx.mock.stripe.sessions.values()].at(-1)!;
  const sub = ctx.mock.stripe.complete(s.id);
  const raw = JSON.stringify({ id: "evt_1", type: "checkout.session.completed", data: { object: { id: s.id, subscription: sub, metadata: s.metadata } } });
  assert.equal(ctx.mock.stripeWebhook(raw, signStripe(ctx.mock.webhookSecret, raw)), 200);
  sent.length = 0;
  return sub;
}
const deletes = () => sent.filter((r) => r.method !== "GET");
const del = (...args: string[]) => ctx.dalmatian("account", "delete", ...args);
/** Nothing but reads reached the API, the team is still there and the sign-in is still stored. */
function untouched(what = "after the refusal"): void {
  assert.deepEqual(deletes(), [], what);
  assert.ok(ctx.mock.state.teams[ID], what);
  assert.ok(readCredentials(ctx.io), what);
}
/** Answers DELETE /v1/me in the mock's place; `after` lets the mock carry it out first. */
function answerDelete(reply: () => Response, after = false): void {
  const next = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    if (init?.method !== "DELETE") return next(input, init);
    if (after) await next(input, init);
    else sent.push({ method: "DELETE", path: "/v1/me" });
    return reply();
  };
}
const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const apiError = (status: number, code: string, message: string, details?: object) => () => json(status, { error: { code, message, ...(details && { details }) } });

test("a free account: --confirm with the email deletes it and forgets its sign-in", async () => {
  solo();
  assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
  assert.match(ctx.out(), /^Deleting the Dalmatian account new@example\.com \(account id u-[0-9a-f]{32}\) [^\n]*permanent and cannot be undone\.\n/);
  assert.match(ctx.out(), new RegExp(`Teams deleted, with their channels, tokens, invites, alert history and feedback:\n  ${ID} \\(Personal\\), 0 monitors\n`));
  assert.doesNotMatch(ctx.out(), /paid|refund|invoice|did not give an email/);
  assert.match(ctx.out(), /\ndeleted the account new@example\.com [^\n]*\nremoved its sign-in from this machine\n$/);
  assert.deepEqual(deletes(), [{ method: "DELETE", path: "/v1/me", body: { confirm: ID, cancel_subscription: false } }]);
  assert.equal(ctx.mock.state.teams[ID], undefined);
  assert.equal(readCredentials(ctx.io), null);
  // The person has no account now, so later commands do not say they were signed in before.
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /not signed in/);
});

test("--json prints one object, and the account id works as the confirmation", async () => {
  solo();
  assert.equal(await del("--confirm", ID, "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), {
    deleted: true, account: { email: EMAIL, id: ID }, teams_deleted: [ID], teams_left: [], subscriptions_canceled: [], signed_out: true,
  });
});

test("without --confirm and without a terminal it shows the account, sends no deletion and does not ask", async () => {
  solo();
  assert.equal(await del(), EXIT.confirmation_required);
  assert.match(ctx.out(), /Teams deleted/);
  assert.match(ctx.err(), /nothing was deleted: this needs a confirmation\. Only when the account's owner has seen this and clearly agrees, run: dalmatian account delete --confirm new@example\.com\n$/);
  untouched();
  // With --json it never asks, even at a terminal.
  ctx.io.prompt = async () => { throw new Error("asked"); };
  assert.equal(await del("--json"), EXIT.confirmation_required);
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.code, "confirmation_required");
  assert.deepEqual(error.details.preview, {
    account: { email: EMAIL, id: ID }, confirm: EMAIL,
    teams: [{ slug: ID, name: "Personal", effect: "delete", monitors: 0, blocked_by: [], subscription: null }],
  });
  untouched();
});

test("a --confirm that does not name the signed-in account is refused", async () => {
  solo();
  for (const wrong of ["", "yes", "dev@example.com", personalSlug("user_1")]) {
    assert.equal(await del("--confirm", wrong), EXIT.confirmation_required, wrong);
    assert.match(ctx.err(), /--confirm does not name the signed-in account, new@example\.com/);
    untouched(wrong);
  }
});

test("at a terminal the person types the account, after seeing what goes", async () => {
  solo();
  let shown = "", label = "";
  const answer = (typed: string) => { ctx.io.prompt = async (l) => { shown = ctx.out(); label = l; assert.deepEqual(deletes(), []); return typed; }; };
  for (const typed of ["", "y", "yes", "delete"]) {
    answer(typed);
    assert.equal(await del(), EXIT.confirmation_required, typed);
    assert.match(ctx.err(), /nothing was deleted: what you typed does not match/);
    untouched(typed);
  }
  answer(` ${EMAIL} `);
  assert.equal(await del(), 0, ctx.err());
  assert.equal(label, "\nTo delete this account, type new@example.com");
  assert.match(shown, /cannot be undone/);
  assert.equal(ctx.mock.state.teams[ID], undefined);
});

test("an account with no email is named by its id", async () => {
  solo();
  ctx.mock.state.users[EMAIL].email = "";
  ctx.mock.state.teams.acme.members.push(EMAIL);
  ctx.mock.state.teams.acme.monitors = [M("A"), M("B")];
  assert.equal(await del(), EXIT.confirmation_required);
  assert.match(ctx.out(), new RegExp(`^Deleting the Dalmatian account with account id ${ID} [^\n]*\nThe server did not give an email address for this account\. Check that it is yours by its teams: [^\n]*Acme Corp \\(2 monitors\\)[^\\n]*If you are not sure, delete nothing and sign in again with dalmatian login`));
  assert.match(ctx.out(), /by its teams: [^\n]*Personal \(0 monitors\)/);
  assert.match(ctx.err(), new RegExp(`--confirm ${ID}\n$`));
  // --json prints no preview text, so the message says it too.
  assert.equal(await del("--json"), EXIT.confirmation_required);
  assert.match(JSON.parse(ctx.out()).error.message, /The server did not give an email address for this account\. Check that it is yours by its teams: /);
  assert.equal(await del("--confirm", ""), EXIT.confirmation_required);
  untouched();
  assert.equal(await del("--confirm", ID), 0, ctx.err());
});

test("a paid plan needs its own flag, and the preview says it ends at once with no refund", async () => {
  solo();
  const sub = await subscribe();
  assert.equal(await del("--confirm", EMAIL), EXIT.subscription_active);
  assert.match(ctx.out(), /The paid plan pro is canceled at once, with no refund and no credit\. The current period would have run until \d{4}-\d\d-\d\d \d\d:\d\d UTC\.\n {4}An invoice that is still open stays open\. The card on file is no longer charged for it, but it can still be paid from its Stripe page, and paying it does not start the plan again\.\n {4}Stripe keeps the invoices and billing records\./);
  assert.match(ctx.err(), /ends the paid plan of u-[0-9a-f]+ at once, with no refund[^\n]*run: dalmatian account delete --confirm new@example\.com --cancel-subscription\. [^\n]*cancel it with dalmatian billing --team u-[0-9a-f]+ instead/);
  untouched();
  // The flag alone is not the confirmation.
  assert.equal(await del("--cancel-subscription", "--json"), EXIT.confirmation_required);
  untouched();
  assert.equal(ctx.mock.stripe.subscriptions.get(sub)!.status, "active");

  assert.equal(await del("--confirm", EMAIL, "--cancel-subscription"), 0, ctx.err());
  assert.deepEqual(deletes().map((r) => r.body), [{ confirm: ID, cancel_subscription: true }]);
  assert.equal(ctx.mock.stripe.subscriptions.get(sub)!.status, "canceled");
  assert.match(ctx.out(), /\ncanceled the paid plan of u-[0-9a-f]+, with no refund\n/);
});

test("an unpaid subscription still needs the flag; an ended one does not", async () => {
  solo();
  const sub = await subscribe();
  ctx.mock.state.teams[ID].billing!.owner_status = "unpaid";
  assert.equal(await del("--confirm", EMAIL), EXIT.subscription_active);
  untouched();
  ctx.mock.stripe.setStatus(sub, "canceled");
  ctx.mock.state.teams[ID].billing!.owner_status = "canceled";
  assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
});

test("a subscription only the API knows of is a 409 that says how to accept it, and the flag then reaches the API", async () => {
  solo();
  const sub = await subscribe();
  ctx.mock.state.teams[ID].billing!.owner_status = "canceled";   // recorded as ended, active in Stripe
  assert.equal(await del("--confirm", EMAIL, "--json"), EXIT.subscription_active);
  const { error } = JSON.parse(ctx.out());
  assert.deepEqual([error.details.teams, error.details.reason], [[ID], "nothing_deleted"]);
  assert.match(error.message, /--confirm new@example\.com --cancel-subscription/);
  assert.ok(readCredentials(ctx.io));
  assert.equal(await del("--confirm", EMAIL, "--cancel-subscription"), 0, ctx.err());
  assert.match(ctx.out(), /No paid plan was found\. With --cancel-subscription, one that Stripe still has/);
  assert.equal(ctx.mock.stripe.subscriptions.get(sub)!.status, "canceled");
});

test("monitors and an upgrade under way stop the deletion before it is sent, with the commands to run", async () => {
  solo({ monitors: [M("A"), M("B")] });
  assert.equal(await del("--confirm", EMAIL), EXIT.team_not_empty);
  assert.match(ctx.err(), /^error\[team_not_empty\]: nothing was deleted\. First do this, then run the command again:\n {2}- u-[0-9a-f]+ still has 2 monitors\. To remove every monitor, run dalmatian pull --team u-[^\n]*dalmatian apply --prune --team u-[0-9a-f]+\n$/);
  untouched();
  ctx.mock.state.teams[ID].monitors = [];
  assert.equal(await ctx.dalmatian("upgrade", "--plan", "pro", "--start", "--team", ID), 0, ctx.err());
  sent.length = 0;
  assert.equal(await del("--confirm", EMAIL, "--cancel-subscription", "--json"), EXIT.team_not_empty);
  const { error } = JSON.parse(ctx.out());
  assert.deepEqual(error.details.teams, [ID]);
  assert.deepEqual(error.details.preview.teams[0].blocked_by, ["upgrade_in_progress"]);
  assert.match(error.message, /dalmatian upgrade status --team u-/);
  untouched();
});

test("teams with other people: left when another person owns them, refused for the only owner", async () => {
  signIn(ctx);   // dev@example.com, who owns acme with ops@example.com
  assert.equal(await ctx.dalmatian("team", "create", "Harbor"), 0, ctx.err());
  ctx.mock.state.teams.harbor.members.push(EMAIL);
  ctx.mock.state.teams.harbor.roles![EMAIL] = { role: "member", label: null, added_at: "2026-12-01T00:00:00.000Z" };
  assert.equal(await ctx.dalmatian("team", "create", "Alone"), 0, ctx.err());
  ctx.mock.state.teams.alone.monitors = [M("A")];
  sent.length = 0;
  assert.equal(await del("--confirm", "dev@example.com"), EXIT.last_owner);
  // Every step at once, so the person does not find them one by one.
  assert.match(ctx.err(), /- you are the only owner of harbor, and other people are in it\.[^\n]*dalmatian team invite --role owner --team harbor\n {2}- alone still has 1 monitor\./);
  assert.deepEqual(deletes(), []);

  ctx.mock.state.teams.harbor.roles![EMAIL].role = "owner";
  ctx.mock.state.teams.alone.monitors = [];
  seed(ctx, [M("Kept")]);
  assert.equal(await del("--confirm", "dev@example.com", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.deepEqual([r.teams_deleted, r.teams_left], [["alone"], ["acme", "harbor"]]);
  assert.deepEqual(ctx.mock.state.teams.acme.members, ["ops@example.com"]);
  assert.equal(ctx.mock.state.teams.acme.monitors.length, 1);
});

test("the paid plan of a team the person leaves goes on, and the preview says whose card it charges", async () => {
  signIn(ctx);
  const sub = await subscribe("acme");
  assert.equal(await del("--confirm", "dev@example.com"), 0, ctx.err());
  assert.match(ctx.out(), /Teams you leave\.[^\n]*tokens you issued there keep working[^\n]*\n {2}acme \(Acme Corp\), 0 monitors\n {4}Its paid plan goes on and keeps charging the card on file\.[^\n]*dalmatian billing --team acme/);
  assert.equal(ctx.mock.stripe.subscriptions.get(sub)!.status, "active");
});

test("an organization is not another owner, and a team reached only through one does not change", async () => {
  solo();
  const others = [{ principal: "org:org_1", kind: "org", role: "owner", label: null, added_at: null }];
  const next = globalThis.fetch;
  let mine: object[] = [];
  globalThis.fetch = async (input, init) => String(input).endsWith("/members") ? json(200, { members: [...others, ...mine] }) : next(input, init);
  assert.equal(await del("--json"), EXIT.confirmation_required);
  assert.equal(JSON.parse(ctx.out()).error.details.preview.teams[0].effect, "unchanged");
  mine = [{ principal: "user:user_3", kind: "user", role: "owner", label: null, added_at: null }];
  assert.equal(await del("--json"), EXIT.last_owner);
  untouched();
});

test("a 503 from the API: nothing was deleted, the sign-in is kept and the message says to try later", async () => {
  solo();
  answerDelete(apiError(503, "internal", "account deletion is not configured on this deployment"));
  assert.equal(await del("--confirm", EMAIL, "--json"), EXIT.unavailable);
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.details.reason, "nothing_deleted");
  assert.match(error.message, /cannot be deleted right now, and this request deleted nothing \(account deletion is not configured on this deployment\)\.[^\n]*The stored sign-in is kept\. Later, run: dalmatian account delete --confirm new@example\.com$/);
  assert.ok(readCredentials(ctx.io));
});

test("a 500: the deletion may be half done, and the same command finishes it", async () => {
  solo();
  answerDelete(apiError(500, "internal", "internal error"));
  assert.equal(await del("--confirm", EMAIL, "--cancel-subscription", "--json"), EXIT.internal);
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.details.reason, "incomplete");
  assert.match(error.message, /stopped partway[^]*To finish it, run: dalmatian account delete --confirm new@example\.com --cancel-subscription$/);
  assert.ok(readCredentials(ctx.io));
});

test("a gateway's 503 or an unreadable answer is not read as nothing deleted", async () => {
  solo();
  for (const reply of [() => json(503, { message: "Service Unavailable" }), () => new Response("<html>", { status: 502 })]) {
    globalThis.fetch = realFetch;
    answerDelete(reply);
    await del("--confirm", EMAIL, "--json");
    const { error } = JSON.parse(ctx.out());
    assert.equal(error.details.reason, "outcome_unknown");
    assert.doesNotMatch(error.message, /nothing was deleted/);
    assert.ok(readCredentials(ctx.io));
  }
});

test("a connection lost after the API deleted the account: the sign-in is kept, and the same command confirms it", async () => {
  solo();
  answerDelete(() => { throw new TypeError("fetch failed"); }, true);
  assert.equal(await del("--confirm", EMAIL), EXIT.unavailable);
  assert.match(ctx.err(), /no clear answer[^\n]*may be deleted, partly or completely\. The stored sign-in is kept\. Sending the request twice is safe[^\n]*run: dalmatian account delete --confirm new@example\.com\. If that says your session ended, the account may already be gone: do not sign in only to check, because that can open a new account\n$/);
  assert.equal(ctx.mock.state.teams[ID], undefined);
  assert.ok(readCredentials(ctx.io));
  globalThis.fetch = realFetch;
  assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
  assert.equal(readCredentials(ctx.io), null);
});

test("the same command after a lost answer, once the session has ended: exit 10, and the stored sign-in goes", async () => {
  solo();
  answerDelete(() => { throw new TypeError("fetch failed"); }, true);
  assert.equal(await del("--confirm", EMAIL), EXIT.unavailable);
  globalThis.fetch = realFetch;
  writeCredentials(ctx.io, { ...readCredentials(ctx.io)!, access_token: "expired" });
  assert.equal(await del("--confirm", EMAIL), EXIT.unauthorized);
  assert.match(ctx.err(), /your session ended/);
  assert.equal(readCredentials(ctx.io), null);
});

test("after a deletion that stopped partway the API still lists the deleted personal team; the command goes on", async () => {
  solo();
  const teams = [{ slug: ID, name: "Personal", plan: "personal", role: "member", monitors: { current: 0, limit: 10 } }];
  const stub = await startStub((req, res) => {
    if (req.method === "DELETE") { res.writeHead(204).end(); return; }
    const [status, body] = req.url === "/v1/me" ? [200, { user: { id: "user_3", email: EMAIL }, teams }] : [404, { error: { code: "not_found", message: "team not found" } }];
    res.writeHead(status as number, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    writeCredentials(ctx.io, { api_url: stub.url, token_endpoint: `${stub.url}/oauth/token`, access_token: "t", refresh_token: "" });
    assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
    assert.deepEqual(deletes().map((r) => r.body.confirm), [ID]);
  } finally { await stub.close(); }
});

test("a server that drops the connection, and a read that fails before the deletion", async () => {
  solo();
  let drop = "DELETE";
  const stub = await startStub((req, res) => {
    if (req.method === drop || req.url!.endsWith(drop)) { req.socket.destroy(); return; }
    const body = req.url === "/v1/me" ? { user: { id: "user_3", email: EMAIL }, teams: [{ slug: ID, name: "Personal", plan: "personal", role: "owner", monitors: { current: 0, limit: 10 } }] }
      : req.url!.endsWith("/members") ? { members: [] } : { upgrade: null, plan: "personal", limit: 10, subscription: null };
    res.writeHead(200, { "content-type": "application/json" }).end(JSON.stringify(body));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    writeCredentials(ctx.io, { api_url: stub.url, token_endpoint: `${stub.url}/oauth/token`, access_token: "t", refresh_token: "" });
    assert.equal(await del("--confirm", EMAIL, "--json"), EXIT.unavailable);
    assert.equal(JSON.parse(ctx.out()).error.details.reason, "outcome_unknown");
    assert.ok(readCredentials(ctx.io));
    drop = "/upgrade"; sent.length = 0;
    assert.equal(await del("--confirm", EMAIL), EXIT.unavailable);
    assert.deepEqual(deletes(), [], "deleted without knowing what it affects");
  } finally { await stub.close(); }
});

test("409s and a 400 that only the API sees keep the sign-in and say nothing was deleted", async () => {
  solo();
  for (const [status, code, exit] of [[409, "last_owner", EXIT.last_owner], [409, "team_not_empty", EXIT.team_not_empty], [400, "confirmation_required", EXIT.confirmation_required]] as const) {
    globalThis.fetch = realFetch;
    answerDelete(apiError(status, code, "refused", code === "confirmation_required" ? undefined : { teams: ["harbor"] }));
    assert.equal(await del("--confirm", EMAIL, "--json"), exit, code);
    const { error } = JSON.parse(ctx.out());
    assert.equal(error.details.reason, "nothing_deleted", code);
    assert.match(error.message, /^nothing was deleted: [^]*run: dalmatian account delete$/, code);
    assert.ok(readCredentials(ctx.io), code);
  }
  globalThis.fetch = realFetch;
  answerDelete(apiError(404, "not_found", "no route DELETE /v1/me"));
  assert.equal(await del("--confirm", EMAIL), EXIT.not_found);
  assert.match(ctx.err(), /does not offer account deletion[^\n]*nothing was deleted/);
});

test("an unclaimed account and a team token are told what to do instead, and nothing is sent", async () => {
  assert.equal(await ctx.dalmatian("signup"), 0, ctx.err());
  sent.length = 0;
  assert.equal(await del("--confirm", "x"), EXIT.validation_failed);
  assert.match(ctx.err(), /nothing was deleted: a-[0-9a-f]{32} is an unclaimed account, which has no sign-in to delete\. Unless someone claims it, it is deleted by itself on \d{4}-\d\d-\d\d \d\d:\d\d UTC\.[^\n]*dalmatian claim/);
  assert.deepEqual(deletes(), []);
  assert.ok(readSignup(ctx.io));

  signIn(ctx);
  assert.equal(await ctx.dalmatian("token", "issue", "ci"), 0, ctx.err());
  ctx.io.env.DALMATIAN_TOKEN = ctx.out().trim();
  sent.length = 0;
  assert.equal(await del("--confirm", "dev@example.com"), EXIT.validation_failed);
  assert.match(ctx.err(), /DALMATIAN_TOKEN is a team token, and only a person can delete their own account\. Unset DALMATIAN_TOKEN/);
  assert.deepEqual(deletes(), []);
});

test("only the deleted account's credentials go: another account's sign-in and an unclaimed account stay", async () => {
  // DALMATIAN_TOKEN holds a person's own token, while the stored sign-in is someone else's.
  solo();
  signIn(ctx);
  ctx.io.env.DALMATIAN_TOKEN = "new-token";
  assert.equal(await del("--confirm", EMAIL, "--json"), 0, ctx.err());
  assert.equal(JSON.parse(ctx.out()).signed_out, false);
  assert.equal(readCredentials(ctx.io)!.access_token, "test-token");
  delete ctx.io.env.DALMATIAN_TOKEN;

  solo();
  writeSignup(ctx.io, { api_url: ctx.mock.url, team: "a-1", token: "t" });
  assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
  assert.match(ctx.out(), /the unclaimed account a-1 on this machine is a separate one and is kept\n$/);
  assert.ok(existsSync(join(ctx.configHome, "dalmatian", "signup.json")));

  // A sign-up file left behind by a claim names a team that is now deleted.
  solo();
  writeSignup(ctx.io, { api_url: ctx.mock.url, team: ID, token: "t" });
  assert.equal(await del("--confirm", EMAIL), 0, ctx.err());
  assert.equal(readSignup(ctx.io), null);
});

test("a stored sign-in that cannot be removed does not hide that the account is deleted", async () => {
  solo();
  const dir = join(ctx.configHome, "dalmatian");
  chmodSync(dir, 0o500);
  try {
    assert.equal(await del("--confirm", EMAIL, "--json"), EXIT.internal);
  } finally { chmodSync(dir, 0o700); }
  const { error } = JSON.parse(ctx.out());
  assert.equal(error.details.reason, "deleted");
  assert.match(error.message, /^the account is deleted, but what this machine stores for it could not be removed \([^\n]*credentials\.json/);
  assert.equal(ctx.mock.state.teams[ID], undefined);
});

test("usage errors, --help and the command's name in the usage headers", async () => {
  solo();
  for (const argv of [["account"], ["account", "close"], ["account", "delete", "extra"], ["account", "delete", "--yes"]]) {
    assert.equal(await ctx.dalmatian(...argv), EXIT.usage, argv.join(" "));
  }
  assert.equal(await del("--help"), 0);
  assert.match(ctx.out(), /account delete \[--confirm <account>\] \[--cancel-subscription\]/);
  assert.deepEqual(sent, []);
  await del("--confirm", EMAIL);
  assert.equal(ctx.mock.usage.at(-1)?.command, "account delete");
});
