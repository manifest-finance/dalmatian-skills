import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { writeCredentials } from "../src/config.js";
import { EXIT } from "../src/errors.js";
import { setup, signIn, startStub, write, M, type Ctx } from "./helpers.js";
import { stringify } from "yaml";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const signupPath = () => join(ctx.configHome, "dalmatian", "signup.json");
const stored = () => JSON.parse(readFileSync(signupPath(), "utf8")) as { api_url: string; team: string; token: string; delete_at?: string };
/** The command's output must carry neither the sign-up token nor a bearer header. */
const noSecret = (token: string) => {
  const all = ctx.out() + ctx.err();
  assert.ok(!all.includes(token), "token printed");
  assert.doesNotMatch(all, /lkt_|Bearer/);
};
const run = async (...argv: string[]) => {
  const code = await ctx.dalmatian(...argv);
  if (existsSync(signupPath())) noSecret(stored().token);
  return code;
};

const TEAMMATE = "If someone on your team did, ask them for an invite code, then run dalmatian login and dalmatian team join. ";
/** What a command prints when the stored sign-up token is refused before the account's deletion date. */
const refused = (team: string) => `error[unauthorized]: the stored sign-up token no longer reaches an account: ${team} was claimed, has expired or was deleted. `
  + "If you claimed it, it still exists with its monitors: run dalmatian claim again to get back to it. " + TEAMMATE
  + `Only if nobody claimed it, remove ${signupPath()} and run dalmatian signup to open a new account\n`;
/** The same past the deletion date, which `dalmatian signup` replaces and `dalmatian claim` refuses. */
const expired = (team: string, code = "unauthorized") => `error[${code}]: the unclaimed account ${team} has expired and is deleted, with its monitors, unless it was claimed. `
  + "If you claimed it, run dalmatian login. " + TEAMMATE + "Only if nobody claimed it, run dalmatian signup to open a new account\n";
const CANCELLED = "the token from sign-up is cancelled; for CI or another agent, issue a new one: dalmatian token issue <name>\n";

test("signup opens an account, prints no token and stores it privately", async () => {
  assert.equal(await run("signup"), 0);
  const s = stored();
  assert.match(s.team, /^a-[0-9a-f]{32}$/);
  assert.match(s.token, /^lkt_/);
  assert.equal(statSync(signupPath()).mode & 0o777, 0o600);
  assert.ok(ctx.out().includes(s.team));
  assert.match(ctx.out(), /3 monitors/);
  assert.match(ctx.out(), /claim it with: dalmatian claim/);
  assert.match(ctx.out(), /\nclaim by \d{4}-\d\d-\d\d \d\d:\d\d UTC, deleted \d{4}-\d\d-\d\d \d\d:\d\d UTC\n/);
  assert.ok(ctx.out().includes(`deleted ${s.delete_at!.slice(0, 16).replace("T", " ")} UTC`));
  assert.match(ctx.out(), /\nan account with no monitor after 24 hours is deleted\nclaim it with: dalmatian claim\n$/);
});

test("signup --json prints the team only", async () => {
  assert.equal(await run("signup", "--json"), 0);
  const o = JSON.parse(ctx.out());
  assert.equal(o.slug, stored().team);
  assert.equal(o.token, undefined);
  assert.equal(o.team, undefined);
});

test("an unclaimed account works for whoami, plan, apply and alerts", async () => {
  await run("signup");
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), /^unclaimed account\n/);
  assert.match(ctx.out(), new RegExp(`\\n${stored().team}  unclaimed  0 of 3 monitors  claim by \\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d UTC\\n$`));
  write(ctx, stringify({ team: stored().team, revision: 0, monitors: [M("a", { channels: [] })] }));
  assert.equal(await run("plan"), 0, ctx.err());
  assert.equal(await run("apply"), 0, ctx.err());
  assert.equal(await run("alerts"), 0);
  assert.equal(await run("whoami", "--json"), 0);
});

test("status shows the unclaimed line with the days left, and claim_by in --json", async () => {
  await run("signup");
  assert.equal(await run("status"), 0);
  assert.match(ctx.out(), /^unclaimed, 14 days left \(claim by \d{4}-\d\d-\d\d \d\d:\d\d UTC\): dalmatian claim\nno monitors/);
  assert.equal(await run("status", "--json"), 0);
  assert.match(JSON.parse(ctx.out()).claim_by, /^\d{4}-/);
  assert.equal(JSON.parse(ctx.out()).delete_at, stored().delete_at);
});

test("status reads the deadlines for the stored unclaimed account only: a claimed team costs no second request", async () => {
  await run("signup");
  const { team } = stored();
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  const before = ctx.mock.usage.length;
  assert.equal(await run("status", "--team", team), 0, ctx.err());
  assert.deepEqual(ctx.mock.usage.slice(before).map((u) => u.template), ["/v1/teams/{team}/status"]);
});

test("upgrade on an unclaimed account says to claim, with no plans hint", async () => {
  await run("signup");
  assert.equal(await run("upgrade", "--plan", "pro", "--start"), EXIT.validation_failed);
  assert.match(ctx.err(), /dalmatian claim/);
  assert.doesNotMatch(ctx.err(), /dalmatian plans/);
});

test("an API without the sign-up route answers 404: signup exits 24 and says to sign in", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "not_found", message: "no route POST /v1/signup" } }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    assert.equal(await ctx.dalmatian("signup"), EXIT.rate_limited);
    assert.match(ctx.err(), /does not offer sign-up without an account[^\n]*run: dalmatian login/);
    assert.equal(existsSync(signupPath()), false);
  } finally { await stub.close(); }
});

test("a signup.json that cannot be read is not replaced: signup refuses, names the file and opens no account", async () => {
  mkdirSync(join(ctx.configHome, "dalmatian"), { recursive: true });
  writeFileSync(signupPath(), "{ not json");
  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
  assert.ok(ctx.err().includes(signupPath()), ctx.err());
  assert.equal(readFileSync(signupPath(), "utf8"), "{ not json");
  assert.equal(Object.values(ctx.mock.state.teams).some((t) => t.plan === "unclaimed"), false);
});

test("signup opens no account when the token could not be stored", async () => {
  // A configuration directory under a regular file cannot be created, whoever runs the test.
  const blocker = join(ctx.configHome, "..", "blocker");
  writeFileSync(blocker, "");
  ctx.io.env.XDG_CONFIG_HOME = join(blocker, "config");
  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
  assert.match(ctx.err(), /cannot store the account's token[^\n]*no account was opened/);
  assert.equal(Object.values(ctx.mock.state.teams).some((t) => t.plan === "unclaimed"), false);
});

test("logout names the kept account as whoami does, and offers no claim for a sign-up past delete_at", async () => {
  await run("signup");
  const s = stored();
  assert.equal(await run("logout", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).unclaimed_team, { slug: s.team });
  writeFileSync(signupPath(), JSON.stringify({ ...s, delete_at: new Date(Date.now() - 1000).toISOString() }));
  assert.equal(await run("logout"), 0);
  assert.equal(ctx.out(), "signed out\n");
});

test("a second signup is refused and leaves signup.json alone", async () => {
  await run("signup");
  const before = readFileSync(signupPath(), "utf8");
  assert.equal(await run("signup"), EXIT.usage);
  assert.ok(ctx.err().includes(stored().team));
  assert.match(ctx.err(), /dalmatian claim/);
  assert.equal(readFileSync(signupPath(), "utf8"), before);
});

test("signup is refused with a person session or DALMATIAN_TOKEN", async () => {
  signIn(ctx);
  assert.equal(await run("signup"), EXIT.usage);
  assert.equal(existsSync(signupPath()), false);
  const fresh = await setup();
  try {
    fresh.io.env.DALMATIAN_TOKEN = "lkt_envtoken";
    assert.equal(await fresh.dalmatian("signup"), EXIT.usage);
    assert.doesNotMatch(fresh.out() + fresh.err(), /lkt_envtoken/);
  } finally { await fresh.close(); }
});

test("the sixth signup from one address is rate_limited with exit 24, and prints no secret", async () => {
  // Each sign-up gets its own configuration directory, under the test's root so that close() removes it.
  for (let i = 0; i < 5; i++) {
    ctx.io.env.XDG_CONFIG_HOME = join(ctx.configHome, `n${i}`);
    assert.equal(await ctx.dalmatian("signup"), 0);
  }
  ctx.io.env.XDG_CONFIG_HOME = join(ctx.configHome, "n5");
  assert.equal(await ctx.dalmatian("signup"), 24);
  assert.equal(EXIT.rate_limited, 24);
  assert.match(ctx.err(), /rate_limited/);
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer/);
  assert.equal(await ctx.dalmatian("signup", "--json"), 24);
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer/);
});

test("claim with no sign-up is a usage error", async () => {
  assert.equal(await run("claim"), EXIT.usage);
  assert.match(ctx.err(), /nothing to claim/);
});

test("claim --start prints the code and link; claim --wait then claims through the device flow", async () => {
  await run("signup");
  const { team } = stored();
  assert.equal(await run("claim", "--start", "--json"), 0);
  const d = JSON.parse(ctx.out());
  assert.match(d.verification_uri_complete, /^http/);
  assert.ok(existsSync(signupPath()));
  ctx.mock.approve(d.user_code);
  assert.equal(await run("claim", "--wait"), 0, ctx.err());
  assert.match(ctx.out(), new RegExp(`claimed ${team}: personal plan, up to 10 monitors`));
  assert.equal(existsSync(signupPath()), false);
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), new RegExp(`${team}.* 10 monitors`));
});

test("bare claim starts the device flow, waits and claims", async () => {
  await run("signup");
  const { team } = stored();
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); ctx.mock.approve(/([0-9A-F]{4}-[0-9A-F]{4})/.exec(ctx.out())![1]); };
  assert.equal(await run("claim"), 0, ctx.err());
  assert.ok(ctx.out().includes(`claimed ${team}`));
  assert.equal(existsSync(signupPath()), false);
});

test("with a person session whoami names the waiting account, and claim claims directly", async () => {
  await run("signup");
  const { team } = stored();
  signIn(ctx);
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), new RegExp(`an unclaimed account ${team} is waiting: dalmatian claim`));
  assert.equal(await run("claim"), 0, ctx.err());
  assert.equal(existsSync(signupPath()), false);
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), new RegExp(`${team}.* 10 monitors`));
  assert.doesNotMatch(ctx.out(), /is waiting/);
  assert.equal(await run("claim"), EXIT.usage);
});

test("claim without --name says how to name a team still called Unclaimed", async () => {
  await run("signup");
  const { team } = stored();
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  assert.equal(ctx.out(), `claimed ${team}: personal plan, up to 10 monitors\n${CANCELLED}name your team: dalmatian team rename <name>\n`);
});

test("claim --name claims, then renames the team as its new owner", async () => {
  await run("signup");
  const { team } = stored();
  signIn(ctx);
  const before = ctx.mock.usage.length;
  assert.equal(await run("claim", "--name", "Harbor Labs"), 0, ctx.err());
  assert.equal(ctx.out(), `claimed ${team} (Harbor Labs): personal plan, up to 10 monitors\n${CANCELLED}`);
  assert.deepEqual(ctx.mock.usage.slice(before).map((u) => `${u.method} ${u.template}`), ["POST /v1/teams/{team}/claim", "PATCH /v1/teams/{team}"]);
  assert.equal(ctx.mock.state.teams[team].name, "Harbor Labs");
  assert.equal(existsSync(signupPath()), false);
});

test("claim --wait --name names the team after the device flow; --json prints the named team", async () => {
  await run("signup");
  const { team } = stored();
  assert.equal(await run("claim", "--start", "--name", "Harbor Labs", "--json"), 0);
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(ctx.mock.state.teams[team].name, "Unclaimed");
  assert.equal(await run("claim", "--wait", "--name", "Harbor Labs", "--json"), 0, ctx.err());
  const t = JSON.parse(ctx.out());
  assert.equal(t.slug, team);
  assert.equal(t.name, "Harbor Labs");
  assert.equal(t.plan, "personal");
  assert.equal(t.signup_token.revoked, true, "the claim's answer is kept beside the named team");
});

test("claim --name keeps the claim when the rename fails, prints the retry command and exits non-zero", async () => {
  await run("signup");
  const { team } = stored();
  signIn(ctx);
  const name = "x".repeat(65);
  assert.equal(await run("claim", "--name", name), EXIT.validation_failed);
  assert.equal(ctx.out(), `claimed ${team}: personal plan, up to 10 monitors\n${CANCELLED}`);
  assert.ok(ctx.err().includes(`claimed ${team}, but naming it failed: name must be 1 to 64 printable characters; to retry, run: dalmatian team rename '${name}' --team ${team}`), ctx.err());
  assert.equal(ctx.mock.state.teams[team].plan, "personal");
  assert.equal(ctx.mock.state.teams[team].name, "Unclaimed");
  assert.equal(existsSync(signupPath()), false);
  // The retry it names works.
  assert.equal(await run("team", "rename", "Harbor Labs", "--team", team), 0, ctx.err());
  assert.equal(ctx.mock.state.teams[team].name, "Harbor Labs");
});

test("claim --name with an empty name is a usage error and claims nothing", async () => {
  await run("signup");
  signIn(ctx);
  assert.equal(await run("claim", "--name", " "), EXIT.usage);
  assert.ok(existsSync(signupPath()));
});

test("a claim the API answers 404 keeps signup.json and says so", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, token: "lkt_wrong_secret" }));
  signIn(ctx);
  assert.equal(await ctx.dalmatian("claim"), EXIT.not_found);
  assert.match(ctx.err(), /was not found, was claimed by someone else, or has expired; dalmatian whoami shows your teams/);
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer|test-token/);
  assert.equal(stored().team, s.team);
  assert.equal(await ctx.dalmatian("claim", "--json"), EXIT.not_found);
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer|test-token/);
});

test("a claim whose answer was lost: after logout, status says the account may be claimed, and claim gets back to it", async () => {
  await run("signup");
  const before = readFileSync(signupPath(), "utf8");
  const { team } = stored();
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  writeFileSync(signupPath(), before);   // the answer never arrived, so the CLI kept the file; a copy on another machine is the same
  assert.equal(await run("logout"), 0);
  assert.equal(await run("status"), EXIT.unauthorized);
  assert.equal(ctx.err(), refused(team));
  // What the message says to run: the account is found, nothing is claimed twice and the file goes.
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); ctx.mock.approve(/([0-9A-F]{4}-[0-9A-F]{4})/.exec(ctx.out())![1]); };
  assert.equal(await run("claim"), 0, ctx.err());
  assert.match(ctx.out(), new RegExp(`claimed ${team}: personal plan, up to 10 monitors\nname your team`));
  assert.equal(existsSync(signupPath()), false);
  assert.equal(await run("status", "--team", team), 0, ctx.err());
});

test("an account a teammate claimed: the message leads to an invite, and joining with it reaches the account", async () => {
  await run("signup");
  const copy = readFileSync(signupPath(), "utf8");
  const { team } = stored();
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  assert.equal(await run("team", "invite", "--team", team), 0, ctx.err());
  const code = /lki_\S+/.exec(ctx.out())![0];
  await run("logout");
  // The other machine: a copy of the sign-up, and a person who is not the one who claimed it.
  writeFileSync(signupPath(), copy);
  assert.equal(await run("status"), EXIT.unauthorized);
  assert.equal(ctx.err(), refused(team));
  writeCredentials(ctx.io, { api_url: ctx.mock.url, token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "new-token", refresh_token: "" });
  assert.equal(await run("team", "join", code), 0, ctx.err());
  assert.equal(await run("status", "--team", team), 0, ctx.err());
});

test("claim says nothing of the sign-up token when the API does not say that it is cancelled", async () => {
  const team = { slug: "a-" + "3".repeat(32), name: "Unclaimed", plan: "personal", monitors: { current: 0, limit: 10 }, role: "owner" };
  const stub = await startStub((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify(team)); });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    for (const [argv, out] of [
      [["claim"], `claimed ${team.slug}: personal plan, up to 10 monitors\nname your team: dalmatian team rename <name>\n`],
      [["claim", "--json"], JSON.stringify(team) + "\n"],
      [["claim", "--name", "Unclaimed", "--json"], JSON.stringify(team) + "\n"],
    ] as const) {
      writeCredentials(ctx.io, { api_url: stub.url, token_endpoint: `${stub.url}/oauth/token`, access_token: "test-token", refresh_token: "" });
      writeFileSync(signupPath(), JSON.stringify({ api_url: stub.url, team: team.slug, token: "lkt_old_secret" }));
      assert.equal(await ctx.dalmatian(...argv), 0, ctx.err());
      assert.equal(ctx.out(), out, argv.join(" "));
    }
  } finally { await stub.close(); }
});

test("logout keeps signup.json and says so", async () => {
  await run("signup");
  signIn(ctx);
  assert.equal(await run("logout"), 0);
  assert.ok(existsSync(signupPath()));
  assert.match(ctx.out(), /unclaimed account .* is kept/);
});

test("a sign-up for a different API is never sent here; claim names that API and how to reach it", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, api_url: "http://127.0.0.1:9" }));
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /different API/);
  assert.equal(await ctx.dalmatian("claim"), EXIT.usage);
  assert.ok(ctx.err().includes(`the unclaimed account ${s.team} was opened on another API, http://127.0.0.1:9; to claim it, set DALMATIAN_API_URL to http://127.0.0.1:9 and run dalmatian claim again`), ctx.err());
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer/);
});

test("signed out with nothing stored, the hint names dalmatian signup", async () => {
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /dalmatian signup to start without an account/);
});

test("DALMATIAN_TOKEN and stored credentials both win over a stored sign-up", async () => {
  await run("signup");
  ctx.io.env.DALMATIAN_TOKEN = "test-token";
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), /^dev@example\.com\n/);
  delete ctx.io.env.DALMATIAN_TOKEN;
  signIn(ctx);
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), /^dev@example\.com\n/);
});

test("a rejected sign-up token keeps signup.json, exits 10, says the account was claimed or is gone and names the file signup needs removed", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, token: "lkt_rejected_secret" }));
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(ctx.err(), refused(s.team));
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer/);
  assert.equal(stored().team, s.team);
  // The file has to go first, as the message says: signup refuses while it is there.
  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
});

test("a rejected sign-up token whose delete_at has passed says dalmatian signup opens a new account, and it does", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, token: "lkt_rejected_secret", delete_at: new Date(Date.now() - 1000).toISOString() }));
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(ctx.err(), expired(s.team));
  assert.equal(await run("signup"), 0, ctx.err());
  assert.notEqual(stored().team, s.team);
});

test("a stored sign-up past delete_at is not sent: the same expired message, and no request carries it", async () => {
  const stub = await startStub((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ user: { id: "token:x", email: "" }, teams: [] })); });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    mkdirSync(join(ctx.configHome, "dalmatian"), { recursive: true });
    writeFileSync(signupPath(), JSON.stringify({ api_url: stub.url, team: "a-" + "1".repeat(32), token: "lkt_expired_secret", delete_at: new Date(Date.now() - 1000).toISOString() }));
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
    assert.equal(ctx.err(), expired("a-" + "1".repeat(32)));
    assert.doesNotMatch(ctx.out(), /dalmatian team create|you are in no team/);
    assert.deepEqual(stub.authHeaders, []);
  } finally { await stub.close(); }
});

test("whoami --json with a person session shows the waiting account as unclaimed_team, never its token", async () => {
  await run("signup");
  const s = stored();
  signIn(ctx);
  assert.equal(await run("whoami", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).unclaimed_team, { slug: s.team, delete_at: s.delete_at });
  const { delete_at, ...older } = s;
  writeFileSync(signupPath(), JSON.stringify(older));
  assert.equal(await run("whoami", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).unclaimed_team, { slug: s.team }, "a file without delete_at");
});

/** A claimed account whose signup.json is still there, as after a lost answer or on a second machine, and its owner signed in. */
async function leftover(): Promise<string> {
  await run("signup");
  const file = readFileSync(signupPath(), "utf8");
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  writeFileSync(signupPath(), file);
  return stored().team;
}

test("whoami does not show an account as waiting when it is one of the person's teams, and leaves signup.json alone", async () => {
  const team = await leftover();
  const file = readFileSync(signupPath(), "utf8");
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), new RegExp(`${team}  personal  0 of 10 monitors`));
  assert.doesNotMatch(ctx.out(), /is waiting|dalmatian claim/);
  assert.equal(await run("whoami", "--json"), 0);
  const me = JSON.parse(ctx.out());
  assert.ok(me.teams.some((t: { slug: string }) => t.slug === team));
  assert.equal("unclaimed_team" in me, false);
  assert.equal(readFileSync(signupPath(), "utf8"), file);
});

test("claim --name names a claimed team that is still Unclaimed, and does not rename one that has a name", async () => {
  const team = await leftover();
  const file = readFileSync(signupPath(), "utf8");
  assert.equal(await run("claim", "--name", "Harbor Labs"), 0, ctx.err());
  assert.equal(ctx.mock.state.teams[team].name, "Harbor Labs");
  const line = `claimed ${team} (Harbor Labs): personal plan, up to 10 monitors\n`;
  for (const [name, notice] of [
    ["Other Name", `the team is already named Harbor Labs, so it was not renamed; to rename it, run: dalmatian team rename 'Other Name' --team ${team}\n`],
    ["Harbor Labs", ""],
  ]) {
    writeFileSync(signupPath(), file);
    assert.equal(await run("claim", "--name", name), 0, ctx.err());
    assert.deepEqual([ctx.out(), ctx.err()], [line, notice]);
    assert.equal(ctx.mock.state.teams[team].name, "Harbor Labs");
    assert.equal(existsSync(signupPath()), false);
  }
  writeFileSync(signupPath(), file);
  assert.equal(await run("claim", "--name", "Other Name", "--json"), 0, ctx.err());
  assert.equal(JSON.parse(ctx.out()).name, "Harbor Labs");
});

test("a claimed team over its limit is pointed at an upgrade, not at a claim, while signup.json is still there", async () => {
  const team = await leftover();
  ctx.mock.state.teams[team].limit = 1;
  write(ctx, stringify({ team, revision: 0, monitors: ["a", "b"].map((n) => M(n, { channels: [] })) }));
  assert.equal(await run("plan"), EXIT.quota_exceeded);
  assert.match(ctx.out(), /does not fit the team's monitor limit; to raise the limit, see the plans with dalmatian plans/);
  assert.doesNotMatch(ctx.out(), /dalmatian claim/);
});

test("whoami shows no waiting account for an expired sign-up, one for another API, or a sign-up token's own call", async () => {
  await run("signup");
  const s = stored();
  assert.equal(await run("whoami", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).unclaimed_team, undefined, "the caller is the sign-up token itself");
  signIn(ctx);
  const files = { expired: { ...s, delete_at: new Date(Date.now() - 1000).toISOString() }, "another API": { ...s, api_url: "http://127.0.0.1:9" } };
  for (const [label, file] of Object.entries(files)) {
    writeFileSync(signupPath(), JSON.stringify(file));
    assert.equal(await run("whoami", "--json"), 0);
    assert.equal(JSON.parse(ctx.out()).unclaimed_team, undefined, label);
    assert.equal(await run("whoami"), 0);
    assert.doesNotMatch(ctx.out(), /is waiting/, label);
  }
});

test("a person whose email is empty still sees the waiting account, in text and in --json", async () => {
  await run("signup");
  const s = stored();
  signIn(ctx);
  ctx.mock.state.users["dev@example.com"].email = "";
  assert.equal(await run("whoami", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).unclaimed_team.slug, s.team);
  assert.equal(await run("whoami"), 0);
  assert.match(ctx.out(), new RegExp(`an unclaimed account ${s.team} is waiting: dalmatian claim`));
});

test("a session stored for another API does not block signup here, and the sign-up is then used", async () => {
  mkdirSync(join(ctx.configHome, "dalmatian"), { recursive: true });
  const creds = join(ctx.configHome, "dalmatian", "credentials.json");
  const other = JSON.stringify({ api_url: "http://127.0.0.1:9", token_endpoint: "http://127.0.0.1:9/oauth/token", access_token: "other-api-token", refresh_token: "" });
  writeFileSync(creds, other);
  assert.equal(await run("signup"), 0, ctx.err());
  assert.equal(readFileSync(creds, "utf8"), other, "the other API's session is untouched");
  assert.equal(await run("whoami"), 0, ctx.err());
  assert.match(ctx.out(), new RegExp(`^unclaimed account\n${stored().team}  unclaimed`));
});

test("claim --wait with no login in progress names dalmatian claim --start, not dalmatian login", async () => {
  await run("signup");
  assert.equal(await run("claim", "--wait"), EXIT.usage);
  assert.equal(ctx.err(), "error[usage]: no login in progress; run: dalmatian claim --start\n");
});

test("a plan that does not fit an unclaimed team's limit points at dalmatian claim, not an upgrade", async () => {
  await run("signup");
  const team = stored().team;
  write(ctx, stringify({ team, revision: 0, monitors: ["a", "b", "c", "d"].map((n) => M(n, { channels: [] })) }));
  assert.equal(await run("plan"), EXIT.quota_exceeded, ctx.err());
  assert.match(ctx.out(), /does not fit the team's monitor limit; to raise the limit, claim the account: dalmatian claim\n$/);
  assert.doesNotMatch(ctx.out(), /dalmatian upgrade/);
});

test("signup text omits claim by and deleted when the API sends neither", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(201, { "content-type": "application/json" });
    res.end(JSON.stringify({ team: { slug: "a-" + "1".repeat(32), name: "Unclaimed", plan: "unclaimed", monitors: { current: 0, limit: 3 }, role: "member" }, token: "lkt_stub" }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    assert.equal(await ctx.dalmatian("signup"), 0);
    assert.doesNotMatch(ctx.out(), /undefined|claim by/);
    assert.match(ctx.out(), /3 monitors\nan account with no monitor after 24 hours is deleted\nclaim it with: dalmatian claim/);
  } finally { await stub.close(); }
});

test("a claim that already committed is recognised: signup.json is cleared and claim exits 0", async () => {
  await run("signup");
  const saved = readFileSync(signupPath(), "utf8");
  signIn(ctx);
  assert.equal(await run("claim"), 0, ctx.err());
  assert.equal(existsSync(signupPath()), false);
  writeFileSync(signupPath(), saved);
  assert.equal(await run("claim"), 0, ctx.err());
  assert.match(ctx.out(), new RegExp(`claimed ${JSON.parse(saved).team}`));
  assert.equal(existsSync(signupPath()), false);
});

test("a sign-up past delete_at is replaced by signup, with a one-line notice and no waiting line", async () => {
  await run("signup");
  const old = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...old, delete_at: new Date(Date.now() - 1000).toISOString() }));
  signIn(ctx);
  assert.equal(await run("whoami"), 0);
  assert.doesNotMatch(ctx.out(), /is waiting/);
  await ctx.dalmatian("logout");
  // After a logout signup asks for --new-account: the person has an account to sign in to.
  assert.equal(await run("signup", "--new-account"), 0, ctx.err());
  assert.match(ctx.out() + ctx.err(), /the earlier sign-up was past its deletion date; this is a new account/);
  assert.notEqual(stored().team, old.team);
  assert.ok(!ctx.out().includes(old.team));
  assert.ok(stored().delete_at);
});

test("a sign-up file without delete_at counts as not expired", async () => {
  await run("signup");
  const { delete_at, ...old } = JSON.parse(readFileSync(signupPath(), "utf8"));
  writeFileSync(signupPath(), JSON.stringify(old));
  assert.equal(await run("signup"), EXIT.usage);
});

test("a sign-up stored for another API is refused, naming that API and the file, never the token", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, api_url: "http://127.0.0.1:9", delete_at: new Date(Date.now() - 1000).toISOString() }));
  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
  assert.ok(ctx.err().includes("http://127.0.0.1:9"));
  assert.ok(ctx.err().includes(signupPath()));
  assert.doesNotMatch(ctx.out() + ctx.err(), /lkt_|Bearer/);
  assert.equal(stored().team, s.team);
});

test("status past claim_by says the monitors have stopped, not 0 days left", async () => {
  await run("signup");
  ctx.mock.state.teams[stored().team].claimBy = Date.now() - 60_000;
  assert.equal(await run("status"), 0, ctx.err());
  assert.match(ctx.out(), /^unclaimed: the monitors stopped at \d{4}-\d\d-\d\d \d\d:\d\d UTC; claim the account to start them again: dalmatian claim\nno monitors/);
  assert.doesNotMatch(ctx.out(), /days left/);
});

test("upgrade with no plan and billing status on an unclaimed account point at dalmatian claim, never at upgrade --plan", async () => {
  await run("signup");
  const before = ctx.mock.usage.length;
  assert.equal(await run("upgrade"), EXIT.usage);
  assert.match(ctx.err(), /no upgrade was started: an unclaimed account cannot upgrade; claim it first with: dalmatian claim/);
  assert.doesNotMatch(ctx.out() + ctx.err(), /--plan/);
  assert.deepEqual(ctx.mock.usage.slice(before), [], "nothing is read: no plan can be bought");
  for (const argv of [["billing", "status"], ["upgrade", "status"]]) {
    assert.equal(await run(...argv), 0, ctx.err());
    assert.match(ctx.out(), /plan unclaimed, 3 monitors\nno upgrade has been started; an unclaimed account cannot upgrade; claim it first with: dalmatian claim\n$/, argv.join(" "));
    assert.doesNotMatch(ctx.out(), /--plan/);
  }
});

test("claim with DALMATIAN_TOKEN set to a team token names the variable, which signing in cannot get past", async () => {
  await run("signup");
  ctx.io.env.DALMATIAN_TOKEN = stored().token;
  assert.equal(await run("claim"), EXIT.validation_failed);
  assert.match(ctx.err(), /DALMATIAN_TOKEN is set, and the CLI uses it instead of a sign-in: unset DALMATIAN_TOKEN, then run dalmatian claim\n$/);
  assert.ok(existsSync(signupPath()));
});

test("claim checks a stored sign-up past delete_at before any sign-in starts: exit 11 with the expired message", async () => {
  await run("signup");
  const s = stored();
  writeFileSync(signupPath(), JSON.stringify({ ...s, delete_at: new Date(Date.now() - 1000).toISOString() }));
  for (const argv of [["claim"], ["claim", "--start"]]) {
    assert.equal(await run(...argv), EXIT.not_found, argv.join(" "));
    assert.equal(ctx.err(), expired(s.team, "not_found"));
  }
  assert.equal(existsSync(join(ctx.configHome, "dalmatian", "pending-login.json")), false);
  assert.equal([...ctx.mock.seen].some((x) => x.includes("/oauth/device")), false, "no device flow was started");
});

test("a sign-up token that reaches no team says the same in whoami, status and team resolution", async () => {
  const stub = await startStub((_req, res) => { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ user: { id: "token:x", email: "" }, teams: [] })); });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    mkdirSync(join(ctx.configHome, "dalmatian"), { recursive: true });
    const team = "a-" + "2".repeat(32);
    writeFileSync(signupPath(), JSON.stringify({ api_url: stub.url, team, token: "lkt_gone_secret", delete_at: new Date(Date.now() + 86_400_000).toISOString() }));
    for (const cmd of ["whoami", "status", "alerts"]) {
      assert.equal(await ctx.dalmatian(cmd), EXIT.unauthorized, cmd);
      assert.equal(ctx.err(), refused(team), cmd);
      assert.doesNotMatch(ctx.out() + ctx.err(), /team create|no team|lkt_/, cmd);
    }
  } finally { await stub.close(); }
});

test("an account stored by the lookout command is carried over, and a dalmatian directory is never overwritten", async () => {
  assert.equal(await run("signup"), 0);
  const team = stored().team;
  renameSync(join(ctx.configHome, "dalmatian"), join(ctx.configHome, "lookout"));
  assert.equal(await run("whoami", "--json"), 0);
  assert.equal(stored().team, team);
  assert.ok(!existsSync(join(ctx.configHome, "lookout")));
  mkdirSync(join(ctx.configHome, "lookout"));
  writeFileSync(join(ctx.configHome, "lookout", "signup.json"), "{}");
  assert.equal(await run("whoami", "--json"), 0);
  assert.equal(stored().team, team);
});
