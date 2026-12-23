import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { writeCredentials } from "../src/config.js";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

/** Sign in as new@example.com, the seeded person who belongs to no team. */
const signInNew = (c: Ctx) => writeCredentials(c.io, { api_url: c.mock.url, token_endpoint: `${c.mock.url}/oauth/token`, access_token: "new-token", refresh_token: "" });

const NO_TEAM_TEXT = "you are in no team yet; create one with: dalmatian team create <name>, or ask a team owner for an invite code and run: dalmatian team join (it asks for the code)";

test("a person in no team is told how to create or join one, by whoami and by commands that need a team", async () => {
  signInNew(ctx);
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
  assert.equal(ctx.out(), `new@example.com\n${NO_TEAM_TEXT}\n`);
  // The JSON stays the API's answer, so a skill reads the empty list itself.
  assert.equal(await ctx.dalmatian("whoami", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).teams, []);
  for (const argv of [["pull"], ["status"], ["channel", "list"]]) {
    assert.equal(await ctx.dalmatian(...argv), EXIT.usage, argv.join(" "));
    assert.ok(ctx.err().includes(NO_TEAM_TEXT), argv.join(" "));
  }
});

test("several teams still ask for --team, listing them", async () => {
  signIn(ctx);
  assert.equal(await ctx.dalmatian("team", "create", "Second"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("status"), EXIT.usage);
  assert.match(ctx.err(), /choose a team with --team: acme, second/);
});

test("team create makes the caller the owner of a personal-plan team, and later commands find it", async () => {
  signInNew(ctx);
  assert.equal(await ctx.dalmatian("team", "create", "Harbor Labs"), 0, ctx.err());
  assert.match(ctx.out(), /^created team harbor-labs \(Harbor Labs\): you are its owner, plan personal, 0 of 10 monitors\n/);
  assert.match(ctx.out(), /next: add an alert channel in your terminal with dalmatian channel add <name> --type <type> --team harbor-labs\n$/);
  assert.equal(await ctx.dalmatian("status"), 0, ctx.err());
  assert.equal(ctx.out(), "no monitors\n");

  assert.equal(await ctx.dalmatian("team", "create", "Other", "--slug", "harbor-2", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), { slug: "harbor-2", name: "Other", plan: "personal", monitors: { current: 0, limit: 10 }, role: "owner" });
  // A taken slug is the server's validation failure.
  assert.equal(await ctx.dalmatian("team", "create", "Harbor Labs"), EXIT.validation_failed);
  assert.match(ctx.err(), /slug harbor-labs is taken/);
});

test("team invite prints the code alone on stdout; team join redeems it once", async () => {
  signIn(ctx);
  assert.equal(await ctx.dalmatian("team", "invite", "--team", "acme", "--label", "new@example.com"), 0, ctx.err());
  const code = ctx.out().trim();
  assert.match(code, /^lki_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/);
  assert.match(ctx.err(), /^invite [0-9a-f]{32} to team acme as member, expires \d{4}-/);
  assert.match(ctx.err(), /they run dalmatian team join and type it at the prompt/);
  assert.ok(!ctx.err().includes(code), "the notes repeat the code");

  signInNew(ctx);
  assert.equal(await ctx.dalmatian("team", "join", code), 0, ctx.err());
  assert.equal(ctx.out(), "joined team acme (Acme Corp) as member: plan personal, 0 of 10 monitors\n");
  assert.equal(await ctx.dalmatian("whoami", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()).teams.map((t: any) => [t.slug, t.role]), [["acme", "member"]]);

  // A member cannot invite; the owner check is the server's.
  assert.equal(await ctx.dalmatian("team", "invite"), EXIT.forbidden);
  assert.match(ctx.err(), /only an owner can invite people/);
});

test("team invite --json names the team and carries the code", async () => {
  signIn(ctx);
  assert.equal(await ctx.dalmatian("team", "invite", "--role", "owner", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.equal(r.team, "acme");
  assert.equal(r.role, "owner");
  assert.match(r.code, /^lki_/);
});

test("team join explains a spent or unknown code without echoing it", async () => {
  signIn(ctx);
  await ctx.dalmatian("team", "invite");
  const code = ctx.out().trim();
  signInNew(ctx);
  assert.equal(await ctx.dalmatian("team", "join", code), 0, ctx.err());
  // A second person cannot reuse it.
  writeCredentials(ctx.io, { api_url: ctx.mock.url, token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "other-token", refresh_token: "" });
  // ops@example.com is seeded into acme; take them out so the code is tried as a stranger's.
  ctx.mock.state.teams.acme.members = ctx.mock.state.teams.acme.members.filter((m) => m !== "ops@example.com");
  assert.equal(await ctx.dalmatian("team", "join", code), EXIT.not_found);
  assert.match(ctx.err(), /unknown, already used, revoked or expired; ask a team owner for a new one/);
  assert.ok(!ctx.err().includes(code) && !ctx.out().includes(code));
});

test("team join refuses what is not an invite code, such as a team token, and never sends or echoes it", async () => {
  signIn(ctx);
  await ctx.dalmatian("token", "issue", "ci");
  const tok = ctx.out().trim();
  const real = globalThis.fetch;
  const sent: string[] = [];
  globalThis.fetch = ((...a: Parameters<typeof fetch>) => { sent.push(String(a[0])); return real(...a); }) as typeof fetch;
  try {
    for (const arg of [tok, "hello", "lki_", "lki_a b"]) {
      assert.equal(await ctx.dalmatian("team", "join", arg), EXIT.usage, arg);
      assert.match(ctx.err(), /takes an invite code starting lki_/);
      assert.ok(!ctx.err().includes(arg) || arg === "lki_", "the argument is echoed");
    }
  } finally { globalThis.fetch = real; }
  assert.deepEqual(sent, [], "a refused value reached the network");
});

test("team join without a code asks for it at a hidden prompt", async () => {
  signIn(ctx);
  await ctx.dalmatian("team", "invite");
  const code = ctx.out().trim();
  signInNew(ctx);
  const labels: string[] = [];
  ctx.io.promptSecret = async (label) => { labels.push(label); return `  ${code}\n`; };
  assert.equal(await ctx.dalmatian("team", "join"), 0, ctx.err());
  assert.deepEqual(labels, ["Invite code"]);
  assert.match(ctx.out(), /^joined team acme/);
});

test("team rename renames the team and keeps its slug; --json prints the team", async () => {
  signIn(ctx);
  assert.equal(await ctx.dalmatian("team", "create", "Second"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("team", "rename", "Acme Labs", "--team", "acme"), 0, ctx.err());
  assert.equal(ctx.out(), "renamed team acme to Acme Labs\n");
  assert.equal(ctx.mock.state.teams.acme.name, "Acme Labs");
  assert.deepEqual(ctx.mock.usage.at(-1), { method: "PATCH", template: "/v1/teams/{team}", client: ctx.mock.usage.at(-1)!.client, command: "team rename" });
  assert.equal(await ctx.dalmatian("team", "rename", "Acme Two", "--team", "acme", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), { slug: "acme", name: "Acme Two", plan: "personal", monitors: { current: 0, limit: 10 }, role: "owner" });
});

test("team rename by a member who is not an owner shows the API's refusal", async () => {
  signIn(ctx);
  await ctx.dalmatian("team", "invite");
  const code = ctx.out().trim();
  signInNew(ctx);
  assert.equal(await ctx.dalmatian("team", "join", code), 0, ctx.err());
  assert.equal(await ctx.dalmatian("team", "rename", "Mine"), EXIT.forbidden);
  assert.match(ctx.err(), /only an owner can rename the team/);
  assert.equal(ctx.mock.state.teams.acme.name, "Acme Corp");
});

test("usage errors: no subcommand, no name, extra arguments", async () => {
  signIn(ctx);
  for (const argv of [["team"], ["team", "list"], ["team", "create"], ["team", "create", "a", "b"],
    ["team", "join", "lki_a", "lki_b"], ["team", "invite", "extra"], ["team", "rename"], ["team", "rename", "a", "b"]]) {
    assert.equal(await ctx.dalmatian(...argv), EXIT.usage, argv.join(" "));
  }
});

test("a team token cannot create or join teams", async () => {
  signIn(ctx);
  await ctx.dalmatian("token", "issue", "ci");
  const teamToken = ctx.out().trim();
  await ctx.dalmatian("team", "invite");
  const code = ctx.out().trim();
  ctx.io.env.DALMATIAN_TOKEN = teamToken;
  assert.equal(await ctx.dalmatian("team", "create", "x"), EXIT.validation_failed);
  assert.match(ctx.err(), /team tokens cannot create teams/);
  assert.equal(await ctx.dalmatian("team", "join", code), EXIT.validation_failed);
  assert.match(ctx.err(), /team tokens cannot accept invites/);
  // The refusal did not spend the code: a person can still redeem it.
  delete ctx.io.env.DALMATIAN_TOKEN;
  signInNew(ctx);
  assert.equal(await ctx.dalmatian("team", "join", code), 0, ctx.err());
});

test("get-started's delivery check: a pull into a new --file works while the team file has local edits", async () => {
  signIn(ctx);
  assert.equal(await ctx.dalmatian("pull", "--team", "acme"), 0, ctx.err());
  const edited = readFileSync(join(ctx.cwd, "dalmatian.acme.yaml"), "utf8").replace("monitors: []", "monitors:\n  - name: draft\n    network: ethereum_mainnet\n    address: \"0x0000000000000000000000000000000000000001\"\n    events: [\"event Upgraded(address indexed implementation)\"]\n    severity: HIGH\n    channels: [security]\n    enabled: true");
  writeFileSync(join(ctx.cwd, "dalmatian.acme.yaml"), edited);
  // The team file has an edit the server lacks, so a plain pull refuses (exit 15) and leaves it alone.
  assert.equal(await ctx.dalmatian("pull", "--team", "acme"), EXIT.local_changes);
  // A pull into a path in a new directory has nothing to compare with, so it writes.
  const tmp = mkdtempSync(join(ctx.cwd, "deliver-"));
  assert.equal(await ctx.dalmatian("pull", "--team", "acme", "--file", join(tmp, "dalmatian.acme.yaml")), 0, ctx.err());
  assert.match(ctx.out(), /^wrote .*dalmatian\.acme\.yaml \(revision \d+, 0 monitors\)\n$/);
  assert.equal(readFileSync(join(ctx.cwd, "dalmatian.acme.yaml"), "utf8"), edited, "the user's edits were touched");
});
