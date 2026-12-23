import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { EXIT } from "../src/errors.js";
import { readFile } from "../src/file.js";
import { setup, signIn, seed, startStub, write, FILE, M, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

const team = () => ctx.mock.state.teams.acme;
const ago = (h: number) => new Date(Date.now() - h * 3600_000).toISOString();
const alert = (id: string, monitor: string, hours: number, tx: string) =>
  ({ id, monitor, severity: "HIGH" as const, at: ago(hours), network: "ethereum_mainnet", tx_hash: tx, summary: `summary ${id}` });

test("status lists monitors with active or paused state", async () => {
  seed(ctx, [M("A"), M("B", { enabled: false })]);
  team().alerts = [alert("1", "A", 1, "0xaaa"), alert("2", "A", 100, "0xbbb")];
  assert.equal(await ctx.dalmatian("status"), 0, ctx.err());
  assert.match(ctx.out(), /A\s+active\s+1\s+\d{4}-/);
  assert.match(ctx.out(), /B\s+paused\s+0\s+-/);
});

test("status prints the reason of a monitor that is not running", async () => {
  seed(ctx, [M("A"), M("B"), M("C", { enabled: false })]);
  team().notRunning = { B: "event Swept(uint256) conflicts with another declaration", C: "ignored while paused" };
  assert.equal(await ctx.dalmatian("status"), 0, ctx.err());
  assert.match(ctx.out(), /A\s+active\s+0\s+-/);
  assert.match(ctx.out(), /B\s+not_running\s+0\s+-/);
  assert.match(ctx.out(), /C\s+paused\s+0\s+-/);
  assert.match(ctx.out(), /^B is not running: event Swept\(uint256\) conflicts with another declaration$/m);
  assert.ok(!ctx.out().includes("ignored while paused"));
  assert.equal(await ctx.dalmatian("status", "--json"), 0);
  const b = JSON.parse(ctx.out()).monitors.find((m: { name: string }) => m.name === "B");
  assert.deepEqual([b.state, b.reason], ["not_running", "event Swept(uint256) conflicts with another declaration"]);
});

test("status without a reason still flags the monitor as not running", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ revision: 1, monitors: [{ name: "X", enabled: true, state: "not_running", last_alert_at: null, alerts_24h: 0 }] }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("status", "--team", "acme"), 0, ctx.err());
    assert.match(ctx.out(), /^X is not running: no reason given$/m);
  } finally { await stub.close(); }
});

test("status shows a pending monitor with its reason, or not compiled yet without one", async () => {
  seed(ctx, [M("A"), M("B"), M("C"), M("D", { enabled: false })]);
  team().pending = { B: "revision 1 is not compiled yet", C: "", D: "ignored while paused" };
  team().compiledAt = null;
  assert.equal(await ctx.dalmatian("status"), 0, ctx.err());
  assert.match(ctx.out(), /A\s+active\s+0\s+-/);
  assert.match(ctx.out(), /B\s+pending\s+0\s+-/);
  assert.match(ctx.out(), /C\s+pending\s+0\s+-/);
  assert.match(ctx.out(), /D\s+paused\s+0\s+-/);
  assert.match(ctx.out(), /^B is pending: revision 1 is not compiled yet$/m);
  assert.match(ctx.out(), /^C is pending: not compiled yet$/m);
  assert.ok(!ctx.out().includes("ignored while paused"));
  assert.ok(!ctx.out().includes("A is"));
});

test("status lists pending and not running lines in table order", async () => {
  seed(ctx, [M("A"), M("B")]);
  team().notRunning = { B: "bad expression" };
  team().pending = { A: "compiled, waiting for the engine to load it" };
  assert.equal(await ctx.dalmatian("status"), 0, ctx.err());
  assert.match(ctx.out(), /\n\nA is pending: compiled, waiting for the engine to load it\nB is not running: bad expression\n$/);
});

test("status --json keeps compiled_at and the pending state", async () => {
  seed(ctx, [M("A"), M("B")]);
  team().pending = { B: "revision 1 is not compiled yet" };
  team().compiledAt = "2026-12-21T18:42:00.000Z";
  assert.equal(await ctx.dalmatian("status", "--json"), 0, ctx.err());
  const [a, b] = JSON.parse(ctx.out()).monitors;
  assert.deepEqual([a.state, a.compiled_at, Object.hasOwn(a, "reason")], ["active", "2026-12-21T18:42:00.000Z", false]);
  assert.deepEqual([b.state, b.reason, b.compiled_at], ["pending", "revision 1 is not compiled yet", "2026-12-21T18:42:00.000Z"]);
});

test("status renders a response from an older server without pending or compiled_at", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ revision: 1, monitors: [{ name: "X", enabled: true, state: "active", last_alert_at: null, alerts_24h: 0 }] }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("status", "--team", "acme"), 0, ctx.err());
    assert.match(ctx.out(), /^X\s+active\s+0\s+-$/m);
    assert.ok(!ctx.out().includes("pending"));
    assert.equal(await ctx.dalmatian("status", "--team", "acme", "--json"), 0, ctx.err());
    assert.ok(!Object.hasOwn(JSON.parse(ctx.out()).monitors[0], "compiled_at"));
  } finally { await stub.close(); }
});

test("status --json prints the server response", async () => {
  seed(ctx, [M("A")]);
  assert.equal(await ctx.dalmatian("status", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).monitors[0].name, "A");
});

test("status uses the team in the file, and --team repeating it is fine", async () => {
  write(ctx, FILE(0));
  assert.equal(await ctx.dalmatian("status", "--json"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("status", "--team", "acme", "--json"), 0, ctx.err());
});

test("--team selects the team directly, ignoring a dalmatian.yaml for another team", async () => {
  ctx.mock.state.teams.globex.members.push("dev@example.com");   // the signed-in user
  ctx.mock.state.teams.globex.monitors = [M("G")];
  write(ctx, FILE(0));                                            // dalmatian.yaml for team acme
  assert.equal(await ctx.dalmatian("status", "--team", "globex", "--json"), 0, ctx.err());
  assert.equal(JSON.parse(ctx.out()).monitors[0].name, "G");
});

test("channel list --team uses the slug directly", async () => {
  ctx.mock.state.teams.globex.members.push("dev@example.com");
  write(ctx, FILE(0));                                  // dalmatian.yaml for team acme
  assert.equal(await ctx.dalmatian("channel", "list", "--team", "globex"), 0, ctx.err());
  assert.match(ctx.out(), /no channels/);               // globex has none; acme has "security"
});

test("pull --team resolves a per-team file, not the plain dalmatian.yaml", async () => {
  write(ctx, FILE(0));   // dalmatian.yaml for team acme
  assert.equal(await ctx.dalmatian("pull", "--team", "globex"), EXIT.not_found);
  assert.equal(readFile(join(ctx.cwd, "dalmatian.yaml"))!.team, "acme");   // untouched
});

test("status without a file uses --team", async () => {
  assert.equal(await ctx.dalmatian("status", "--team", "globex", "--json"), EXIT.not_found);
});

test("alerts filters by monitor and since", async () => {
  seed(ctx, [M("A"), M("B")]);
  team().alerts = [alert("1", "A", 1, "0xaaa"), alert("2", "B", 2, "0xbbb"), alert("3", "A", 100, "0xccc")];
  assert.equal(await ctx.dalmatian("alerts"), 0, ctx.err());
  assert.match(ctx.out(), /0xaaa/); assert.match(ctx.out(), /0xbbb/); assert.ok(!ctx.out().includes("0xccc"));
  assert.equal(await ctx.dalmatian("alerts", "--monitor", "A", "--since", "7d"), 0);
  assert.match(ctx.out(), /0xaaa/); assert.match(ctx.out(), /0xccc/); assert.ok(!ctx.out().includes("0xbbb"));
  assert.match(ctx.out(), /HIGH\s+A\s+summary 1/);
});

test("alerts with a bad duration is validation_failed", async () => {
  assert.equal(await ctx.dalmatian("alerts", "--since", "soon"), EXIT.validation_failed);
});

test("alerts with none says so", async () => {
  assert.equal(await ctx.dalmatian("alerts"), 0);
  assert.match(ctx.out(), /no alerts/);
});

test("schema prints every check and its parameters from the server", async () => {
  assert.equal(await ctx.dalmatian("schema"), 0, ctx.err());
  for (const w of ["frequency", "window_seconds", "rate_limit", "direction", "supply_change", "oracle_change", "depeg", "ethereum_mainnet", "discord",
    "name", "network", "address", "events", "expression", "check", "severity", "channels", "enabled",
    "eoa_approval", "never a call made through a Safe"]) assert.ok(ctx.out().includes(w), w);
  // As rows of their own: the other fields' descriptions mention these names too.
  for (const k of ["addresses", "functions", "transaction"]) assert.match(ctx.out(), new RegExp(`^  ${k} `, "m"), k);
});

test("schema output is built from the server response", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ version: 1, fields: { widget: "frobnicates the gizmo" }, networks: ["testnet_x"], severities: ["INFO"],
      channel_types: ["carrier_pigeon"], checks: { sparkle: { glitter: "amount of glitter" } } }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("schema"), 0, ctx.err());
    for (const w of ["widget", "frobnicates the gizmo", "testnet_x", "carrier_pigeon", "sparkle", "glitter", "amount of glitter"]) assert.ok(ctx.out().includes(w), w);
    assert.ok(!ctx.out().includes("ethereum_mainnet"));
  } finally { await stub.close(); }
});

test("channel list shows names and types, never secrets", async () => {
  assert.equal(await ctx.dalmatian("channel", "list"), 0);
  assert.match(ctx.out(), /security\s+discord/);
  assert.ok(!ctx.out().includes("hooks.example"));
});

test("channel add takes the secret from the prompt and never prints it", async () => {
  ctx.io.promptSecret = async () => "https://hooks.example/s3cret";
  assert.equal(await ctx.dalmatian("channel", "add", "ops", "--type", "slack"), 0, ctx.err());
  assert.ok(!(ctx.out() + ctx.err()).includes("s3cret"));
  assert.equal(await ctx.dalmatian("channel", "add", "ops2", "--type", "slack", "--json"), 0);
  assert.ok(!(ctx.out() + ctx.err()).includes("s3cret"));
  assert.equal(team().channels.find((c) => c.name === "ops")!.secret, "https://hooks.example/s3cret");
});

test("channel add shows a webhook's signing key, and none for other types", async () => {
  ctx.io.promptSecret = async () => "https://hooks.example/s3cret";
  assert.equal(await ctx.dalmatian("channel", "add", "siem", "--type", "webhook"), 0, ctx.err());
  assert.match(ctx.out(), /added channel siem \(webhook\)\nsigning key, shown only once: dwk_[\w-]{43}\n/);
  assert.equal(await ctx.dalmatian("channel", "add", "chat", "--type", "slack"), 0, ctx.err());
  assert.ok(ctx.out().endsWith("added channel chat (slack)\n"));
});

test("channel add rejects a secret passed as an argument", async () => {
  assert.equal(await ctx.dalmatian("channel", "add", "ops", "--type", "slack", "--secret", "x"), EXIT.usage);
  assert.ok(!team().channels.some((c) => c.name === "ops"));
});

test("channel add needs a name and a type", async () => {
  assert.equal(await ctx.dalmatian("channel", "add", "--type", "slack"), EXIT.usage);
  assert.equal(await ctx.dalmatian("channel", "add", "ops"), EXIT.usage);
});

test("channel add with an empty secret is a usage error", async () => {
  ctx.io.promptSecret = async () => "";
  assert.equal(await ctx.dalmatian("channel", "add", "ops", "--type", "slack"), EXIT.usage);
});

test("channel add with an unknown type is validation_failed", async () => {
  ctx.io.promptSecret = async () => "https://hooks.example/x";
  assert.equal(await ctx.dalmatian("channel", "add", "ops", "--type", "pager"), EXIT.validation_failed);
});

test("channel remove deletes a channel", async () => {
  assert.equal(await ctx.dalmatian("channel", "remove", "security"), 0, ctx.err());
  assert.equal(team().channels.length, 0);
});

test("channel remove refuses a name that would address another path, and sends nothing", async () => {
  const real = globalThis.fetch, sent: string[] = [];
  globalThis.fetch = ((...a: Parameters<typeof fetch>) => { sent.push(String(a[0])); return real(...a); }) as typeof fetch;
  try {
    for (const name of ["..", ".", ""]) {
      assert.equal(await ctx.dalmatian("channel", "remove", name), EXIT.usage, JSON.stringify(name));
      assert.match(ctx.err(), /not a valid name/);
    }
  } finally { globalThis.fetch = real; }
  assert.deepEqual(sent, []);
  assert.equal(team().channels.length, 1);
});

test("status, alerts, schema and channel output strip control characters from what the server sends", async () => {
  const bad = "evil\u001b[2J\r\nname\u009b1m", clean = "evil[2Jname1m";
  const replies: Record<string, object> = {
    status: { revision: 1, monitors: [{ name: bad, state: "not_running", reason: bad, alerts_24h: 0, last_alert_at: bad },
      { name: bad, state: "pending", reason: bad, alerts_24h: 0, last_alert_at: bad }] },
    alerts: { alerts: [{ at: bad, severity: bad, monitor: bad, summary: bad, tx_hash: bad }] },
    channels: { channels: [{ name: bad, type: bad }], name: bad, type: bad },
    schema: { version: 1, fields: { [bad]: bad }, networks: [bad], severities: [bad], channel_types: [bad], checks: { [bad]: { [bad]: bad } } },
  };
  const stub = await startStub((req, res) => {
    const key = new URL(req.url!, "http://x").pathname.split("/").pop()!;
    res.setHeader("content-type", "application/json"); res.end(JSON.stringify(replies[key]));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    ctx.io.promptSecret = async () => "s";
    for (const [argv, count, lines] of [
      [["status", "--team", "acme"], 8, 6], [["alerts", "--team", "acme"], 5, 1], [["channel", "list", "--team", "acme"], 2, 1],
      [["channel", "add", "x", "--type", "slack", "--team", "acme"], 2, 1], [["schema"], 8, 10],
    ] as [string[], number, number][]) {
      assert.equal(await ctx.dalmatian(...argv), 0, ctx.err());
      assert.doesNotMatch(ctx.out(), /[\u0000-\u0009\u000b-\u001f\u007f-\u009f]/, argv.join(" "));
      assert.equal(ctx.out().split(clean).length - 1, count, ctx.out());
      assert.equal(ctx.out().trimEnd().split("\n").length, lines, ctx.out());
    }
  } finally { await stub.close(); }
});

test("channel remove of a missing channel is not_found", async () => {
  assert.equal(await ctx.dalmatian("channel", "remove", "nope"), EXIT.not_found);
});

test("channel remove of a channel in use is validation_failed", async () => {
  seed(ctx, [M("A")]);
  assert.equal(await ctx.dalmatian("channel", "remove", "security"), EXIT.validation_failed);
  assert.equal(team().channels.length, 1);
});

test("channel with an unknown subcommand is a usage error", async () => {
  assert.equal(await ctx.dalmatian("channel", "frobnicate"), EXIT.usage);
  assert.equal(await ctx.dalmatian("channel"), EXIT.usage);
});

test("--help lists every command", async () => {
  assert.equal(await ctx.dalmatian("--help"), 0);
  for (const c of ["login", "logout", "whoami", "pull", "plan", "apply", "status", "alerts", "schema", "channel list", "channel add", "channel remove"]) assert.ok(ctx.out().includes(c), c);
});
