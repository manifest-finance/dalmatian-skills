import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { execFileSync } from "node:child_process";
import { stringify } from "yaml";
import { EXIT } from "../src/errors.js";
import { shellArg } from "../src/commands/sync.js";
import { readFile, normalise, diff } from "../src/file.js";
import { normalise as serverNormalise, diff as serverDiff } from "../../mock/monitors.js";
import { setup, signIn, seed, write, startStub, FILE, M, type Ctx } from "./helpers.js";
import { writeCredentials } from "../src/config.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

const path = () => join(ctx.cwd, "dalmatian.yaml");
const plansDir = () => join(ctx.configHome, "dalmatian", "plans");
const server = () => ctx.mock.state.teams.acme;
const inBoth = () => ctx.mock.state.teams.globex.members.push("dev@example.com");
const globexFile = (revision: number, ...monitors: unknown[]) => stringify({ team: "globex", revision, monitors });

test("pull with no file writes the team's monitors and revision", async () => {
  await seed(ctx, [M("A")]); assert.equal(await ctx.dalmatian("pull"), 0, ctx.err());
  const f = readFile(path())!;
  assert.equal(f.team, "acme"); assert.equal(f.revision, 1); assert.equal(f.monitors[0].name, "A");
  assert.match(readFileSync(path(), "utf8"), /^# Dalmatian monitors for team acme\. The server is the source of truth; run "dalmatian pull" to refresh\.\n/);
});

test("pull with an equal file says up to date and refreshes the revision", async () => {
  await seed(ctx, [M("A")]); write(ctx, FILE(0, M("A", { address: "0x0000000000000000000000000000000000000001".toUpperCase().replace("0X", "0x") })));
  assert.equal(await ctx.dalmatian("pull"), 0); assert.match(ctx.out(), /up to date/);
  assert.equal(readFile(path())!.revision, 1);
});

test("plan then apply goes live and updates the file's revision", async () => {
  write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
  assert.match(ctx.out(), /\+ create A/); assert.match(ctx.out(), /monitors: 0 -> 1 of 10/);
  assert.match(ctx.out(), /would have fired 0 times in 30d/); assert.match(ctx.out(), /ready; run: dalmatian apply\n$/);
  assert.equal(await ctx.dalmatian("apply"), 0); assert.match(ctx.out(), /applied; revision 1/);
  assert.equal(server().monitors.length, 1);
  assert.equal(readFile(path())!.revision, 1);
  assert.deepEqual(readdirSync(plansDir()), []);
});

test("a name with control characters cannot add lines or escape sequences to plan or pull", async () => {
  const bad = "A\u001b[1A\u001b[2K\n= 0 unchanged\u009b";
  const real = globalThis.fetch;
  const reply = (body: object) => {
    globalThis.fetch = (async () => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } })) as typeof fetch;
  };
  const clean = (s: string) => assert.doesNotMatch(s, /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/);
  write(ctx, FILE(0, M("B")));
  try {
    reply({
      plan_id: "p", base_revision: 0, unchanged: 0, fits: true, usage: { monitors: { current: 1, after: 1, limit: 10 } },
      changes: [{ action: "delete", name: bad }, { action: "create", name: bad }, { action: "update", name: bad, fields: [bad] }],
      backtest: [{ name: bad, supported: true, matches: 1 }, { name: bad, supported: false, matches: null }],
    });
    assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());
    clean(ctx.out());
    assert.equal(ctx.out().trimEnd().split("\n").length, 8, ctx.out());   // 3 changes, unchanged, 2 backtests, usage, next step
    assert.match(ctx.out(), /^- delete A\[1A\[2K= 0 unchanged$/m);
    reply({ team: "acme", revision: 1, monitors: [M(bad)] });
    assert.equal(await ctx.dalmatian("pull"), EXIT.local_changes);
    clean(ctx.err());
    assert.equal(ctx.err().trimEnd().split("\n").length, 3, ctx.err());   // the message, then one line per change
  } finally { globalThis.fetch = real; }
});

test("a validation error's monitor, field and message each stay on their own line, without control characters", async () => {
  const bad = "x\u001b[2K\ny\u202ez";
  const real = globalThis.fetch;
  globalThis.fetch = (async () => new Response(JSON.stringify({ error: { code: "validation_failed", message: "invalid",
    details: { errors: [{ monitor: bad, field: bad, message: bad }, { monitor: "B", message: "second" }] } } }),
  { status: 422, headers: { "content-type": "application/json" } })) as typeof fetch;
  write(ctx, FILE(0, M("B")));
  try {
    assert.equal(await ctx.dalmatian("plan"), EXIT.validation_failed);
    assert.equal(ctx.err(), "error[validation_failed]: x[2Kyz: x[2Kyz: x[2Kyz\nB: second\n");
  } finally { globalThis.fetch = real; }
});

test("apply says to confirm the compile with status, and --json output is unchanged", async () => {
  write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
  assert.equal(await ctx.dalmatian("apply"), 0);
  assert.equal(ctx.out(), `applied; revision 1\nrun "dalmatian status" to confirm the monitors are compiled (pending until then)\n`);
  write(ctx, FILE(1, M("A"), M("B"))); assert.equal(await ctx.dalmatian("plan", "--file", "dalmatian.yaml"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("apply", "--file", "dalmatian.yaml"), 0, ctx.err());
  assert.match(ctx.out(), /\nrun "dalmatian status --file dalmatian\.yaml" to confirm/);
  write(ctx, FILE(2, M("A"), M("B"), M("C"))); assert.equal(await ctx.dalmatian("plan"), 0);
  assert.equal(await ctx.dalmatian("apply", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()), { applied: true, revision: 3 });
});

test("apply without a prior plan is plan_required", async () => {
  write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("apply"), EXIT.plan_required);
  assert.equal(server().monitors.length, 0);
});

test("plan and apply without a file are usage errors pointing at pull", async () => {
  assert.equal(await ctx.dalmatian("plan"), EXIT.usage); assert.match(ctx.err(), /dalmatian pull/);
  assert.equal(await ctx.dalmatian("apply"), EXIT.usage);
});

test("editing the file after plan makes apply plan_required", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan");
  write(ctx, FILE(0, M("A"), M("Sneaky")));
  assert.equal(await ctx.dalmatian("apply"), EXIT.plan_required);
  assert.equal(server().monitors.length, 0);
});

test("a plan made against another API URL is plan_required", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan");
  const p = join(plansDir(), readdirSync(plansDir())[0]);
  const saved = JSON.parse(readFileSync(p, "utf8")); saved.api_url = "http://127.0.0.1:1";
  writeFileSync(p, JSON.stringify(saved));
  assert.equal(await ctx.dalmatian("apply"), EXIT.plan_required); assert.equal(server().monitors.length, 0);
});

test("planning in a second directory does not disturb the first one's pending plan", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan");
  const first = ctx.cwd, second = join(ctx.cwd, "..", "other");
  mkdirSync(second, { recursive: true }); ctx.io.cwd = ctx.cwd = second;
  write(ctx, FILE(0, M("B"))); assert.equal(await ctx.dalmatian("plan"), 0);
  assert.equal(readdirSync(plansDir()).length, 2);
  ctx.io.cwd = ctx.cwd = first;
  assert.equal(await ctx.dalmatian("apply"), 0);
  assert.deepEqual(server().monitors.map((m) => m.name), ["A"]);
});

test("the same file reached through a symlinked path shares one pending plan", async () => {
  write(ctx, FILE(0, M("A")));
  symlinkSync(path(), join(ctx.cwd, "link.yaml"));
  assert.equal(await ctx.dalmatian("plan", "--file", join(ctx.cwd, "link.yaml")), 0);
  assert.match(ctx.out(), /ready; run: dalmatian apply --file .*link\.yaml\n$/);   // the hint names the planned file
  assert.equal(readdirSync(plansDir()).length, 1);
  assert.equal(await ctx.dalmatian("apply"), 0);
  assert.equal(server().monitors.length, 1);
});

test("a plan with no changes says there is nothing to apply", async () => {
  await seed(ctx, [M("A")]); write(ctx, FILE(1, M("A")));
  assert.equal(await ctx.dalmatian("plan"), 0);
  assert.match(ctx.out(), /= 1 unchanged\n/); assert.match(ctx.out(), /nothing to apply\n$/); assert.doesNotMatch(ctx.out(), /ready/);
});

test("apply twice is a no-op", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan"); await ctx.dalmatian("apply");
  assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /= 1 unchanged/);
  assert.equal(await ctx.dalmatian("apply"), 0);
  assert.equal(server().revision, 1); assert.equal(readFile(path())!.revision, 1);
});

test("a stale file is rejected and told to pull", async () => {
  write(ctx, FILE(0, M("A"))); await seed(ctx, [M("B")]);
  assert.equal(await ctx.dalmatian("plan"), EXIT.stale_revision); assert.match(ctx.err(), /dalmatian pull/);
  assert.equal(await ctx.dalmatian("plan", "--json"), EXIT.stale_revision);
  assert.doesNotMatch(JSON.parse(ctx.out()).error.message, /dalmatian pull/);
});

test("apply on a file made stale after plan is stale_revision and told to pull", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan"); await seed(ctx, [M("B")]);
  assert.equal(await ctx.dalmatian("apply"), EXIT.stale_revision); assert.match(ctx.err(), /dalmatian pull/);
});

test("pull refuses to overwrite local changes, shows them, and obeys --force", async () => {
  await seed(ctx, [M("A")]); write(ctx, FILE(1, M("A"), M("Mine")));
  assert.equal(await ctx.dalmatian("pull"), EXIT.local_changes); assert.match(ctx.err(), /Mine/);
  assert.equal(readFile(path())!.monitors.length, 2);
  assert.equal(await ctx.dalmatian("pull", "--json"), EXIT.local_changes);
  assert.deepEqual(JSON.parse(ctx.out()).error.details.changes, [{ action: "create", name: "Mine" }]);
  assert.equal(await ctx.dalmatian("pull", "--force"), 0);
  assert.equal(readFile(path())!.monitors.length, 1);
});

test("pull refreshes a stale file that has no local edits, without --force", async () => {
  await seed(ctx, [M("A")]); assert.equal(await ctx.dalmatian("pull"), 0);
  await seed(ctx, [M("A"), M("B")]);                      // another member applied a change
  assert.equal(await ctx.dalmatian("pull"), 0, ctx.err());
  assert.match(ctx.out(), /updated .* to revision 2/); assert.match(ctx.out(), /\+ create B/);
  const f = readFile(path())!; assert.equal(f.revision, 2); assert.deepEqual(f.monitors.map((m) => m.name), ["A", "B"]);
  assert.equal(await ctx.dalmatian("pull", "--json"), 0); assert.equal(JSON.parse(ctx.out()).up_to_date, true);
});

test("pull keeps a stale file that has local edits, and --force still overwrites it", async () => {
  await seed(ctx, [M("A")]); await ctx.dalmatian("pull");
  write(ctx, FILE(1, M("A"), M("Mine"))); const before = readFileSync(path(), "utf8");
  await seed(ctx, [M("A"), M("B")]);
  assert.equal(await ctx.dalmatian("pull"), EXIT.local_changes); assert.match(ctx.err(), /Mine/);
  assert.equal(readFileSync(path(), "utf8"), before);
  assert.equal(await ctx.dalmatian("pull", "--force"), 0);
  assert.deepEqual(readFile(path())!.monitors.map((m) => m.name), ["A", "B"]);
});

test("a stale file with no record of its last pull or apply behaves as before", async () => {
  await seed(ctx, [M("A")]); write(ctx, FILE(1, M("A")));
  await seed(ctx, [M("A"), M("B")]);
  assert.equal(await ctx.dalmatian("pull"), EXIT.local_changes); assert.match(ctx.err(), /- delete B/);
  assert.equal(readFile(path())!.monitors.length, 1);
});

test("after apply, a later stale pull refreshes without --force", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan"); assert.equal(await ctx.dalmatian("apply"), 0);
  await seed(ctx, [M("A"), M("B")]);
  assert.equal(await ctx.dalmatian("pull"), 0, ctx.err()); assert.match(ctx.out(), /updated .* to revision 2/);
  assert.deepEqual(readFile(path())!.monitors.map((m) => m.name), ["A", "B"]);
  assert.equal(readdirSync(join(ctx.configHome, "dalmatian", "synced")).length, 1);
});

test("a file removing a monitor needs --prune and names it", async () => {
  await seed(ctx, [M("A"), M("B")]); write(ctx, FILE(1, M("A")));
  await ctx.dalmatian("plan"); assert.match(ctx.out(), /- delete B/); assert.match(ctx.out(), /dalmatian apply --prune/);
  assert.equal(await ctx.dalmatian("apply"), EXIT.prune_required); assert.match(ctx.err(), /B/);
  assert.equal(server().monitors.length, 2);
  await ctx.dalmatian("plan"); assert.equal(await ctx.dalmatian("apply", "--prune"), 0);
  assert.deepEqual(server().monitors.map((m) => m.name), ["A"]);
});

// The dalmatian-tune skill relies on these two: a removal planned in a private --file keeps its own pending plan,
// and re-planning a shared file just before apply shows when another session replaced the approved plan.
test("a prune planned in a private --file is not replaced when another session re-plans dalmatian.yaml", async () => {
  await seed(ctx, [M("A"), M("B")]);
  const mine = write(ctx, FILE(1, M("A")), "dalmatian.private.yaml");
  assert.equal(await ctx.dalmatian("plan", "--file", mine), 0); assert.match(ctx.out(), /- delete B\n/);
  write(ctx, FILE(1, M("B"))); assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /- delete A\n/);
  assert.equal(await ctx.dalmatian("apply", "--prune", "--file", mine), 0);
  assert.deepEqual(server().monitors.map((m) => m.name), ["A"]);
});

test("re-planning a shared file after another session changed it shows a different plan", async () => {
  await seed(ctx, [M("A"), M("B")]);
  write(ctx, FILE(1, M("A"))); await ctx.dalmatian("plan"); const approved = ctx.out();
  write(ctx, FILE(1, M("B"))); await ctx.dalmatian("plan");      // another session sharing the file and login
  assert.equal(await ctx.dalmatian("plan"), 0);
  assert.notEqual(ctx.out(), approved); assert.match(ctx.out(), /- delete A\n/);
  assert.deepEqual(server().monitors.map((m) => m.name), ["A", "B"]);
});

test("over the limit: plan says it does not fit and apply is quota_exceeded", async () => {
  server().limit = 1; write(ctx, FILE(0, M("A"), M("B")));
  assert.equal(await ctx.dalmatian("plan", "--json"), EXIT.quota_exceeded);
  assert.equal(JSON.parse(ctx.out()).fits, false);
  assert.equal(await ctx.dalmatian("plan"), EXIT.quota_exceeded);
  assert.match(ctx.out(), /monitors: 0 -> 2 of 1/); assert.match(ctx.out(), /does not fit the team's monitor limit; to raise the limit, see the plans with dalmatian plans, then run: dalmatian upgrade --plan <plan>\n$/);
  assert.equal(await ctx.dalmatian("apply"), EXIT.quota_exceeded);
});

test("a plan shows each new monitor's severity, contracts and channels, and flags one that notifies nobody", async () => {
  const two = ["0x" + "1".repeat(40), "0x" + "2".repeat(40)];
  write(ctx, FILE(0, M("A", { channels: [], severity: "HIGH" }), M("B", { address: undefined, addresses: two, channels: [] }), M("C", { enabled: false })));
  assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());
  assert.match(ctx.out(), /\+ create A\n    HIGH, contract 0x[0-9a-fA-F]{40} on ethereum_mainnet, NO CHANNEL: nobody is notified\n/);
  assert.match(ctx.out(), /\+ create B\n    \w+, 2 contracts on ethereum_mainnet, NO CHANNEL/);
  assert.match(ctx.out(), /\+ create C\n    .*, paused, no alerts\n/);
});

test("an update lists its changed fields", async () => {
  await seed(ctx, [M("A")]); write(ctx, FILE(1, M("A", { severity: "CRITICAL", enabled: false })));
  await ctx.dalmatian("plan"); assert.match(ctx.out(), /~ update A \(.*severity.*\)/); assert.match(ctx.out(), /enabled/);
});

test("checksummed address and omitted defaults do not show as an update", async () => {
  await seed(ctx, [M("A", { address: "0x00000000000000000000000000000000000000ab" })]);
  const { expression, enabled, ...bare } = M("A", { address: "0x00000000000000000000000000000000000000AB" });
  write(ctx, FILE(1, bare));
  assert.equal(await ctx.dalmatian("plan"), 0);
  assert.match(ctx.out(), /= 1 unchanged/); assert.doesNotMatch(ctx.out(), /update/);
});

test("a file naming a team the caller is not in is not_found", async () => {
  write(ctx, FILE(0).replace("team: acme", "team: globex"));
  assert.equal(await ctx.dalmatian("plan"), EXIT.not_found);
});

test("an unsupported network exits with its own status", async () => {
  write(ctx, FILE(0, M("A", { network: "solana_mainnet" })));
  assert.equal(await ctx.dalmatian("plan"), EXIT.unsupported_network);
});

test("pull with several teams and no file needs --team", async () => {
  ctx.mock.state.teams.globex.members.push("dev@example.com");
  assert.equal(await ctx.dalmatian("pull"), EXIT.usage); assert.match(ctx.err(), /acme/); assert.match(ctx.err(), /globex/);
  assert.equal(await ctx.dalmatian("pull", "--team", "globex"), 0);
  assert.equal(readFile(join(ctx.cwd, "dalmatian.globex.yaml"))!.team, "globex");
  assert.equal(existsSync(join(ctx.cwd, "dalmatian.yaml")), false);
});

test("two teams pulled into one directory get a file each, dalmatian.yaml never written", async () => {
  inBoth();
  assert.equal(await ctx.dalmatian("pull", "--team", "acme"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("pull", "--team", "globex"), 0, ctx.err());
  assert.equal(readFile(join(ctx.cwd, "dalmatian.acme.yaml"))!.team, "acme");
  assert.equal(readFile(join(ctx.cwd, "dalmatian.globex.yaml"))!.team, "globex");
  assert.equal(existsSync(join(ctx.cwd, "dalmatian.yaml")), false);
});

test("a bare pull with one team still writes dalmatian.yaml", async () => {
  assert.equal(await ctx.dalmatian("pull"), 0, ctx.err());   // dev is in acme only
  assert.equal(readFile(join(ctx.cwd, "dalmatian.yaml"))!.team, "acme");
});

test("pull --team X ignores an existing dalmatian.yaml and writes dalmatian.X.yaml", async () => {
  inBoth(); write(ctx, FILE(0));   // a bare dalmatian.yaml for acme is present
  assert.equal(await ctx.dalmatian("pull", "--team", "globex"), 0, ctx.err());
  assert.equal(readFile(join(ctx.cwd, "dalmatian.globex.yaml"))!.team, "globex");
  assert.equal(readFile(join(ctx.cwd, "dalmatian.yaml"))!.team, "acme");   // untouched
});

test("plan --team acts on dalmatian.<team>.yaml", async () => {
  inBoth(); ctx.mock.state.teams.globex.channels.push({ name: "security", type: "discord", secret: "https://hooks.example/g" });
  write(ctx, globexFile(0, M("G")), "dalmatian.globex.yaml");
  assert.equal(await ctx.dalmatian("plan", "--team", "globex"), 0, ctx.err());
  assert.match(ctx.out(), /\+ create G/);
});

test("a dalmatian.<team>.yaml whose inside team differs is a usage error", async () => {
  write(ctx, FILE(0), "dalmatian.globex.yaml");   // FILE() is team acme
  assert.equal(await ctx.dalmatian("plan", "--team", "globex"), EXIT.usage);
});

test("--team with a --file whose inside team differs is a usage error", async () => {
  write(ctx, FILE(0), "other.yaml");            // team acme
  assert.equal(await ctx.dalmatian("plan", "--team", "globex", "--file", "other.yaml"), EXIT.usage);
});

test("a --team with path characters is refused before any filesystem or API touch", async () => {
  assert.equal(await ctx.dalmatian("pull", "--team", "../evil"), EXIT.usage);
  assert.equal(existsSync(join(ctx.cwd, "..", "evil.yaml")), false);
  const written = existsSync(ctx.cwd) ? readdirSync(ctx.cwd).filter((n) => n.startsWith("dalmatian")) : [];
  assert.deepEqual(written, []);
});

test("a --team plan prints recovery commands that keep --team", async () => {
  inBoth(); ctx.mock.state.teams.globex.channels.push({ name: "security", type: "discord", secret: "https://hooks.example/g" });
  write(ctx, globexFile(0, M("G")), "dalmatian.globex.yaml");
  await ctx.dalmatian("plan", "--team", "globex");
  assert.match(ctx.out(), /dalmatian apply --team globex/);
});

for (const [label, text] of [["invalid YAML", "team: [unclosed"], ["no team", "monitors: []"],
  ["monitors not a list", "team: acme\nrevision: 0\nmonitors: {}"],
  ["monitor without a name", "team: acme\nrevision: 0\nmonitors:\n  - network: ethereum_mainnet"],
  ["duplicate names", FILE(0, M("A"), M("A"))]] as const)
  test(`malformed file (${label}) is validation_failed without a stack trace`, async () => {
    write(ctx, text); assert.equal(await ctx.dalmatian("plan"), EXIT.validation_failed);
    assert.doesNotMatch(ctx.err(), /\n\s+at /);
    assert.equal(await ctx.dalmatian("pull"), EXIT.validation_failed);
  });

test("plan and apply refuse a file without an integer revision, and pull writes one", async () => {
  write(ctx, "team: acme\nmonitors: []\n");
  assert.equal(await ctx.dalmatian("plan"), EXIT.validation_failed); assert.match(ctx.err(), /revision/);
  assert.equal(await ctx.dalmatian("apply"), EXIT.validation_failed);
  assert.equal(await ctx.dalmatian("pull"), 0, ctx.err()); assert.equal(readFile(path())!.revision, 0);
});

test("server validation errors are shown per monitor and field", async () => {
  write(ctx, FILE(0, M("Bad", { severity: "LOUD" })));
  assert.equal(await ctx.dalmatian("plan"), EXIT.validation_failed);
  assert.match(ctx.err(), /Bad: severity: severity must be one of/);
});

test("plan --json is the server's PlanResult", async () => {
  write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan", "--json"), 0);
  const r = JSON.parse(ctx.out());
  assert.deepEqual(Object.keys(r).sort(), ["backtest", "base_revision", "changes", "fits", "plan_id", "unchanged", "usage"]);
  assert.deepEqual(r.changes, [{ action: "create", name: "A" }]);
});

test("a backtest-less monitor gets no line of its own; the plan points to the test alert", async () => {
  write(ctx, FILE(0, M("C", { check: { type: "frequency", window_seconds: 60, threshold: 3 } })));
  await ctx.dalmatian("plan");
  assert.doesNotMatch(ctx.out(), /C: /);
  assert.match(ctx.out(), /\nBacktest is not available yet\. After apply, run "dalmatian test <monitor>" to send a test alert\.\nmonitors: /);
});

test("plan --lookback is sent and echoed", async () => {
  write(ctx, FILE(0, M("A"))); await ctx.dalmatian("plan", "--lookback", "7d");
  assert.match(ctx.out(), /A: would have fired 0 times in 7d/);
});

test("the CLI's normalise matches the server's", () => {
  const samples = [
    M("A"), M("B", { address: "0xABCDEFabcdef0123456789ABCDEFabcdef012345", events: ["event Z()", "event A()"], channels: ["b", "a"] }),
    (({ expression, enabled, ...r }) => r)(M("C")), M("D", { check: { type: "frequency", threshold: 1, window_seconds: 5 }, extra: 1 }),
    (({ address, events, ...r }) => r)(M("E", { addresses: ["0xBB00000000000000000000000000000000000002", "0xaa00000000000000000000000000000000000001"],
      functions: ["function z()", "function a()"], transaction: { status: "failure" } })),
    M("F", { transaction: { expression: "value > 0" } }),
    M("G", { functions: ["function b()", { toString: 1 }], addresses: ["0xBB", 1] }),   // unsortable entries must not throw
  ];
  for (const m of samples) assert.deepEqual(normalise(m as any), serverNormalise(m));
});

test("the CLI's diff matches the server's", () => {
  const remote = [M("A"), M("B", { events: ["event A()", "event Z()"], channels: ["a", "b"] }), M("C"), M("Gone")];
  const local = [
    M("A"), M("B", { address: "0x0000000000000000000000000000000000000001".toUpperCase().replace("0X", "0x"), events: ["event Z()", "event A()"], channels: ["b", "a"] }),
    (({ expression, enabled, ...r }) => r)(M("C", { severity: "CRITICAL", check: { type: "frequency", threshold: 2, window_seconds: 60 } })),
    M("New"), M("Extra", { extra: 1 }),
  ];
  for (const [l, r] of [[local, remote], [remote, local], [local, []], [[], remote], [[], []]] as const) {
    // The server diffs its stored list against the request's list after normalising it.
    assert.deepEqual(diff(l as any, r as any), serverDiff(r as any, (l as any[]).map(serverNormalise)).changes);
  }
});

/**
 * A proxy in front of the mock whose monitor apply answers 500, as the API does when it cannot confirm the change
 * is live. With `store`, the apply reaches the mock first and the 500 carries the stored revision.
 */
async function failingApply(c: Ctx, opts: { store: boolean }) {
  const s = { failing: true };
  const stub = await startStub((q, r) => {
    const chunks: Buffer[] = [];
    q.on("data", (x) => chunks.push(x));
    q.on("end", async () => {
      const forward = () => fetch(c.mock.url + q.url, {
        method: q.method,
        headers: Object.fromEntries(["authorization", "content-type", "if-match"].filter((h) => q.headers[h]).map((h) => [h, String(q.headers[h])])),
        body: chunks.length ? Buffer.concat(chunks) : undefined,
      });
      if (s.failing && q.method === "PUT" && q.url === "/v1/teams/acme/monitors") {
        if (opts.store) await forward();
        const details = opts.store ? { current_revision: server().revision } : undefined;
        r.writeHead(500, { "content-type": "application/json" });
        r.end(JSON.stringify({ error: { code: "internal", message: "the compile trigger was not confirmed", ...(details && { details }) } }));
      } else {
        const res = await forward();
        r.writeHead(res.status, { "content-type": res.headers.get("content-type") ?? "application/json" });
        r.end(await res.text());
      }
    });
  });
  c.io.env.DALMATIAN_API_URL = stub.url;
  writeCredentials(c.io, { api_url: stub.url, token_endpoint: `${c.mock.url}/oauth/token`, access_token: "test-token", refresh_token: "" });
  return { stub, s };
}

/** The arguments a POSIX shell gives a printed command line, so tests run commands exactly as a user pasting them would. */
const shellWords = (cmd: string): string[] =>
  execFileSync("sh", ["-c", `printf '%s\\0' ${cmd}`], { encoding: "utf8" }).split("\0").slice(0, -1);

/** Run a printed `dalmatian ...` command line through the shell's word splitting. */
const runPrinted = (c: Ctx, cmd: string) => {
  const [bin, ...argv] = shellWords(cmd);
  assert.equal(bin, "dalmatian", cmd);
  return c.dalmatian(...argv);
};

/** Run the command on the last line of `dalmatian plan`'s output, as the recovery tells the user to. */
const planned = (c: Ctx) => {
  const m = /ready; run: (dalmatian .+)\n$/.exec(c.out());
  assert.ok(m, `plan did not end with a command:\n${c.out()}`);
  return runPrinted(c, m[1]);
};

/** Step 1's conflict path: keep a copy, pull --force, redo the edits (here: write `edited` at the pulled revision). */
async function forceAndRedo(c: Ctx, name: string, edited: (revision: number) => string, ...fileArgs: string[]) {
  assert.equal(await c.dalmatian("pull", ...fileArgs), EXIT.local_changes);
  assert.equal(await c.dalmatian("pull", "--force", ...fileArgs), 0);
  write(c, edited(readFile(join(c.cwd, name))!.revision), name);
}

test("an apply 500 with a stored revision prints the recovery, and following it re-queues the compile", async () => {
  const { stub, s } = await failingApply(ctx, { store: true });
  try {
    write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await ctx.dalmatian("apply"), EXIT.internal);
    assert.match(ctx.err(), /^error\[internal\]: the compile trigger was not confirmed; revision 1 is stored, but its compile was not confirmed queued/);
    assert.match(ctx.err(), /\nrecover:\n  1\. run: dalmatian pull\n {5}If it exits 15 .* run dalmatian pull --force to get the current monitors and revision, then redo your edits from the copy\.\n  2\. run: dalmatian plan\n {5}If it lists changes, .*the command on its last line .* If it says nothing to apply, run dalmatian apply anyway: an apply that changes nothing re-queues the compile\.\nRunning the failed apply again on its own is not a reliable recovery\.\n$/);
    assert.equal(readFile(path())!.revision, 0);            // the file is not marked applied
    s.failing = false;
    assert.equal(await ctx.dalmatian("pull"), 0); assert.match(ctx.out(), /up to date/);
    assert.equal(readFile(path())!.revision, 1);
    assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /nothing to apply/);
    assert.equal(await ctx.dalmatian("apply"), 0); assert.match(ctx.out(), /applied; revision 1/);
    assert.equal(server().revision, 1);
  } finally { await stub.close(); }
});

test("an apply 500 without details says the change may not be stored, and the recovery lands the edit", async () => {
  const { stub, s } = await failingApply(ctx, { store: false });
  try {
    write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await ctx.dalmatian("apply"), EXIT.internal);
    assert.match(ctx.err(), /; the apply was not confirmed, and the server may or may not have stored it\nrecover:\n/);
    s.failing = false;
    await forceAndRedo(ctx, "dalmatian.yaml", (rev) => FILE(rev, M("A")));
    assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /\+ create A/);
    assert.equal(await planned(ctx), 0); assert.match(ctx.out(), /applied; revision 1/);
    assert.deepEqual(server().monitors.map((m) => m.name), ["A"]);
  } finally { await stub.close(); }
});

test("after an unstored apply 500, a concurrent write is reconciled at the new revision instead of stalling at stale_revision", async () => {
  const { stub, s } = await failingApply(ctx, { store: false });
  try {
    write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await ctx.dalmatian("apply"), EXIT.internal);
    s.failing = false;
    seed(ctx, [M("B")]);                                    // another writer: revision 0 -> 1
    assert.equal(await ctx.dalmatian("plan"), EXIT.stale_revision);   // planning the kept file would stall here
    await forceAndRedo(ctx, "dalmatian.yaml", (rev) => FILE(rev, M("B"), M("A")));
    assert.equal(readFile(path())!.revision, 1);
    assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /\+ create A/);
    assert.equal(await planned(ctx), 0); assert.match(ctx.out(), /applied; revision 2/);
    assert.deepEqual(server().monitors.map((m) => m.name).sort(), ["A", "B"]);
  } finally { await stub.close(); }
});

test("after an unstored apply --prune 500, following the plan's command keeps the deletion confirmed", async () => {
  seed(ctx, [M("A"), M("B")]);
  const { stub, s } = await failingApply(ctx, { store: false });
  try {
    assert.equal(await ctx.dalmatian("pull"), 0);
    write(ctx, FILE(1, M("A")));                            // delete B
    assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await ctx.dalmatian("apply", "--prune"), EXIT.internal);
    assert.match(ctx.err(), /it adds --prune when the plan deletes/);
    s.failing = false;
    await forceAndRedo(ctx, "dalmatian.yaml", (rev) => FILE(rev, M("A")));
    assert.equal(await ctx.dalmatian("plan"), 0); assert.match(ctx.out(), /- delete B\n[\s\S]*ready; run: dalmatian apply --prune\n$/);
    assert.equal(await ctx.dalmatian("apply"), EXIT.prune_required);  // a bare apply, as the old hint said, stalls
    assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await planned(ctx), 0); assert.match(ctx.out(), /applied; revision 2/);
    assert.deepEqual(server().monitors.map((m) => m.name), ["A"]);
  } finally { await stub.close(); }
});

test("the recovery for apply --file names that file in every command, and following it works", async () => {
  const { stub, s } = await failingApply(ctx, { store: false });
  try {
    write(ctx, FILE(0, M("A")), "other.yaml");
    assert.equal(await ctx.dalmatian("plan", "--file", "other.yaml"), 0);
    assert.equal(await ctx.dalmatian("apply", "--file", "other.yaml"), EXIT.internal);
    const err = ctx.err();
    for (const cmd of ["run: dalmatian pull --file other.yaml\n", "run dalmatian pull --force --file other.yaml ", "run: dalmatian plan --file other.yaml\n", "run dalmatian apply --file other.yaml anyway"]) {
      assert.ok(err.includes(cmd), `missing "${cmd}" in:\n${err}`);
    }
    assert.doesNotMatch(err, /dalmatian (pull|plan|apply)(\n| anyway| to)/);   // no command without the file
    s.failing = false;
    await forceAndRedo(ctx, "other.yaml", (rev) => FILE(rev, M("A")), "--file", "other.yaml");
    assert.equal(await ctx.dalmatian("plan", "--file", "other.yaml"), 0); assert.match(ctx.out(), /ready; run: dalmatian apply --file other.yaml\n$/);
    assert.equal(await planned(ctx), 0); assert.match(ctx.out(), /applied; revision 1/);
    assert.equal(readFile(join(ctx.cwd, "other.yaml"))!.revision, 1);
  } finally { await stub.close(); }
});

test("the recovery quotes a --file with spaces, and every printed command runs as shown", async () => {
  const name = "team config.yaml";
  const { stub, s } = await failingApply(ctx, { store: false });
  try {
    write(ctx, FILE(0, M("A")), name);
    assert.equal(await ctx.dalmatian("plan", "--file", name), 0);
    assert.match(ctx.out(), /ready; run: dalmatian apply --file 'team config\.yaml'\n$/);
    assert.equal(await ctx.dalmatian("apply", "--file", name), EXIT.internal);
    const err = ctx.err();
    const pull = /1\. run: (dalmatian pull .+)\n/.exec(err)![1];
    const force = /run (dalmatian pull --force .+?) to get/.exec(err)![1];
    const plan = /2\. run: (dalmatian plan .+)\n/.exec(err)![1];
    const anyway = /run (dalmatian apply .+?) anyway/.exec(err)![1];
    for (const cmd of [pull, force, plan, anyway]) assert.ok(cmd.endsWith("--file 'team config.yaml'"), cmd);
    s.failing = false;
    assert.equal(await runPrinted(ctx, pull), EXIT.local_changes);
    assert.equal(await runPrinted(ctx, force), 0);
    write(ctx, FILE(readFile(join(ctx.cwd, name))!.revision, M("A")), name);   // redo the edit
    assert.equal(await runPrinted(ctx, plan), 0); assert.match(ctx.out(), /\+ create A/);
    assert.equal(await planned(ctx), 0); assert.match(ctx.out(), /applied; revision 1/);
    assert.equal(readFile(join(ctx.cwd, name))!.revision, 1);
    assert.deepEqual(shellWords(`dalmatian apply --file ${shellArg("it's here.yaml")}`), ["dalmatian", "apply", "--file", "it's here.yaml"]);
  } finally { await stub.close(); }
});

test("an apply 500 with --json keeps the server's error unchanged", async () => {
  const { stub } = await failingApply(ctx, { store: true });
  try {
    write(ctx, FILE(0, M("A"))); assert.equal(await ctx.dalmatian("plan"), 0);
    assert.equal(await ctx.dalmatian("apply", "--json"), EXIT.internal);
    assert.deepEqual(JSON.parse(ctx.out()), { error: { code: "internal", message: "the compile trigger was not confirmed", details: { current_revision: 1 } } });
  } finally { await stub.close(); }
});
