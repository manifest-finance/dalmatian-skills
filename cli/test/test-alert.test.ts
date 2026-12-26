import { execFileSync } from "node:child_process";
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { noBacktest } from "../src/commands/sync.js";
import { writeCredentials } from "../src/config.js";
import { setup, signIn, seed, startStub, write, FILE, M, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

const acme = () => ctx.mock.state.teams.acme;
const addChannel = (name: string, testError?: string) =>
  acme().channels.push({ name, type: "slack", secret: `https://hooks.example/${name}`, ...(testError !== undefined ? { testError } : {}) });
/** Record `n` test sends this minute, as if already sent, so the team has 5 - n left. */
const spend = (n: number) => { acme().testSends = Array.from({ length: n }, () => ({ channel: "security", at: Date.now(), attempts: 1 })); };

test("channel test prints delivered, and --json is the API's result", async () => {
  assert.equal(await ctx.dalmatian("channel", "test", "security"), 0, ctx.err());
  assert.equal(ctx.out(), "delivered\n");
  assert.equal(await ctx.dalmatian("channel", "test", "security", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { delivered: true });
  assert.ok(ctx.mock.seen.has("POST /v1/teams/{team}/channels/{name}/test 200"));
  assert.equal(ctx.mock.usage.at(-1)!.command, "channel test");
});

test("channel test --monitor names the monitor in the send", async () => {
  seed(ctx, [M("A")]);
  assert.equal(await ctx.dalmatian("channel", "test", "security", "--monitor", "A"), 0, ctx.err());
  assert.deepEqual(acme().testSends!.map((s) => s.monitor), ["A"]);
});

test("channel test prints the destination's error when it was not delivered", async () => {
  acme().channels[0].testError = "discord POST 404 code 10015";
  assert.equal(await ctx.dalmatian("channel", "test", "security"), 0, ctx.err());
  assert.equal(ctx.out(), "not delivered: discord POST 404 code 10015\n");
  await ctx.dalmatian("channel", "test", "security", "--json");
  assert.deepEqual(JSON.parse(ctx.out()), { delivered: false, error: "discord POST 404 code 10015" });
});

test("channel test: an unknown channel or monitor exits 11, a monitor that does not alert the channel exits 16", async () => {
  assert.equal(await ctx.dalmatian("channel", "test", "ops"), EXIT.not_found);
  assert.match(ctx.err(), /channel ops not found/);
  assert.equal(await ctx.dalmatian("channel", "test", "security", "--monitor", "A"), EXIT.not_found);
  assert.match(ctx.err(), /monitor A not found/);
  addChannel("ops"); seed(ctx, [M("A", { channels: ["ops"] })]);
  assert.equal(await ctx.dalmatian("channel", "test", "security", "--monitor", "A"), EXIT.validation_failed);
  assert.match(ctx.err(), /monitor A does not alert channel security/);
  assert.equal(await ctx.dalmatian("channel", "test"), EXIT.usage);
  assert.match(ctx.err(), /usage: dalmatian channel test <name> \[--monitor <name>\]/);
});

test("channel test past the rate limit exits 24, says when to try again, and --json carries retry_after", async () => {
  spend(5);
  assert.equal(await ctx.dalmatian("channel", "test", "security"), EXIT.rate_limited);
  assert.match(ctx.err(), /^error\[rate_limited\]: a team can send at most 5 test alerts a minute; try again in \d+s\n$/);
  assert.equal(await ctx.dalmatian("channel", "test", "security", "--json"), EXIT.rate_limited);
  const e = JSON.parse(ctx.out()).error;
  assert.equal(e.code, "rate_limited");
  assert.ok(Number.isInteger(e.details.retry_after) && e.details.retry_after > 0 && e.details.retry_after <= 60, JSON.stringify(e));
});

test("channel test adds the Retry-After wait when the server's message does not say it", async () => {
  const stub = await startStub((req, res) => {
    if (req.url === "/v1/me") { res.writeHead(200, { "content-type": "application/json" }); res.end(JSON.stringify({ user: { id: "1", email: "a" }, teams: [{ slug: "acme" }] })); return; }
    res.writeHead(429, { "content-type": "application/json", "retry-after": "17" });
    res.end(JSON.stringify({ error: { code: "rate_limited", message: "slow down" } }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("channel", "test", "security", "--team", "acme"), EXIT.rate_limited);
    assert.equal(ctx.err(), "error[rate_limited]: slow down; try again in 17s\n");
    assert.equal(await ctx.dalmatian("channel", "test", "security", "--team", "acme", "--json"), EXIT.rate_limited);
    assert.deepEqual(JSON.parse(ctx.out()), { error: { code: "rate_limited", message: "slow down", details: { retry_after: 17 } } });
  } finally { await stub.close(); }
});

// The API keeps a monitor's channels sorted, so the lines come in that order.
test("test <monitor> sends one test to each channel the applied monitor alerts, one line per channel", async () => {
  addChannel("ops", "slack 404 no_service");
  seed(ctx, [M("A", { channels: ["security", "ops"] })]);
  assert.equal(await ctx.dalmatian("test", "A"), 0, ctx.err());
  assert.equal(ctx.out(), "ops: not delivered: slack 404 no_service\nsecurity: delivered\n");
  assert.deepEqual(acme().testSends!.map((s) => [s.channel, s.monitor]), [["ops", "A"], ["security", "A"]]);
  assert.equal(await ctx.dalmatian("test", "A", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { monitor: "A", channels: [
    { channel: "ops", status: "not_delivered", delivered: false, error: "slack 404 no_service" }, { channel: "security", status: "delivered", delivered: true }] });
  assert.equal(ctx.mock.usage.at(-1)!.command, "test");
});

test("test <monitor> reads the applied monitor, not the local file", async () => {
  addChannel("ops");
  seed(ctx, [M("A", { channels: ["security"] })]);
  write(ctx, FILE(1, M("A", { channels: ["ops"] })));
  assert.equal(await ctx.dalmatian("test", "A"), 0, ctx.err());
  assert.equal(ctx.out(), "security: delivered\n");
});

test("test <monitor>: unknown monitor exits 11, a monitor with no channels exits 16, no monitor name is usage", async () => {
  assert.equal(await ctx.dalmatian("test", "A"), EXIT.not_found);
  assert.match(ctx.err(), /monitor A is not applied on this team; run dalmatian status/);
  seed(ctx, [M("A", { channels: [] })]);
  assert.equal(await ctx.dalmatian("test", "A"), EXIT.validation_failed);
  assert.match(ctx.err(), /monitor A has no channels/);
  assert.equal(await ctx.dalmatian("test"), EXIT.usage);
  assert.equal(acme().testSends, undefined);
});

test("test <monitor> past the rate limit lists the channels it did not reach; refused at the first, it exits 24", async () => {
  addChannel("x"); addChannel("y");
  seed(ctx, [M("A", { channels: ["security", "x", "y"] })]);
  spend(4);
  assert.equal(await ctx.dalmatian("test", "A"), 0, ctx.err());
  const lines = ctx.out().trimEnd().split("\n");
  assert.deepEqual(lines.slice(0, 3), ["security: delivered", "x: not sent, rate limited", "y: not sent, rate limited"]);
  assert.match(lines[3], /^a team can send at most 5 test alerts a minute; try again in \d+s$/);
  assert.deepEqual(lines.slice(4), ["To send the tests that are left, run:", "  dalmatian channel test x --monitor A", "  dalmatian channel test y --monitor A"]);
  assert.equal(await ctx.dalmatian("test", "A"), EXIT.rate_limited);
  assert.equal(ctx.out(), "");
  assert.match(ctx.err(), /^error\[rate_limited\]: /);
});

test("test <monitor> --json lists unsent channels with error rate_limited and retry_after", async () => {
  addChannel("x");
  seed(ctx, [M("A", { channels: ["security", "x"] })]);
  spend(4);
  assert.equal(await ctx.dalmatian("test", "A", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.deepEqual(r.channels[0], { channel: "security", status: "delivered", delivered: true });
  const { message, ...x } = r.channels[1];
  assert.deepEqual(x, { channel: "x", status: "not_sent", delivered: false, error: "rate_limited", command: "dalmatian channel test x --monitor A" });
  assert.match(message, /^a team can send at most 5 test alerts a minute; try again in \d+s$/);
  assert.ok(Number.isInteger(r.retry_after) && r.retry_after > 0, JSON.stringify(r));
});

test("test <monitor> keeps the lines already sent when a later channel is refused, and goes on to the next", async () => {
  // pager is on the applied monitor but no longer on the team, as if removed mid-run.
  addChannel("ops");
  seed(ctx, [M("A", { channels: ["ops", "pager", "security"] })]);
  assert.equal(await ctx.dalmatian("test", "A"), 0, ctx.err());
  const lines = ctx.out().trimEnd().split("\n");
  assert.equal(lines.length, 3, ctx.out());
  assert.equal(lines[0], "ops: delivered");
  assert.match(lines[1], /^pager: not sent: channel pager not found/);
  assert.equal(lines[2], "security: delivered");
  assert.equal(await ctx.dalmatian("test", "A", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()).channels, [
    { channel: "ops", status: "delivered", delivered: true },
    { channel: "pager", status: "not_sent", delivered: false, error: "not_found", message: "channel pager not found" },
    { channel: "security", status: "delivered", delivered: true }]);
});

test("plan prints one test-alert line instead of a backtest line per monitor without one", async () => {
  const check = { check: { type: "frequency", window_seconds: 60, threshold: 3 } };
  write(ctx, FILE(0, M("A"), M("C", check), M("D", check)));
  assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());
  assert.doesNotMatch(ctx.out(), /backtest not available/);
  assert.match(ctx.out(), /A: would have fired 0 times in 30d/);
  assert.equal(ctx.out().split("\n").filter((l) => l === 'Backtest is not available yet. After apply, run "dalmatian test <monitor>" to send a test alert.').length, 1);
  write(ctx, FILE(0, M("C", check)), "other.yaml");
  assert.equal(await ctx.dalmatian("plan", "--file", "other.yaml"), 0, ctx.err());
  assert.ok(ctx.out().includes('run "dalmatian test <monitor> --file other.yaml" to send'), ctx.out());
});

test("plan prints no test-alert line when every changed monitor has a backtest", async () => {
  write(ctx, FILE(0, M("A")));
  assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());
  assert.ok(!ctx.out().includes(noBacktest("")));
});

test("a short 429 from the destination is retried by the API within the one request; a long one is not delivered", async () => {
  acme().channels[0].testWaits = [1];
  assert.equal(await ctx.dalmatian("channel", "test", "security"), 0, ctx.err());
  assert.equal(ctx.out(), "delivered\n");
  acme().channels[0].testWaits = [30];
  assert.equal(await ctx.dalmatian("channel", "test", "security"), 0, ctx.err());
  assert.equal(ctx.out(), "not delivered: discord POST 429\n");
  // The command sends one request each time and never repeats it.
  assert.deepEqual(acme().testSends!.map((x) => x.attempts), [2, 1]);
  assert.deepEqual(ctx.sleeps, []);
});

const LOOK = "; the test alert may have arrived, so look at the channel before you send another";
type Fault = "500" | "502 html" | "504 gateway" | "garbled" | "drop" | "hang" | "401" | "404";
/** An API whose monitor A alerts `names`, answering a test to a channel in `faults` badly. `posts` lists the tests asked for, in order. */
async function faulty(names: string[], faults: Record<string, Fault>, refresh: [number, unknown] = [400, { error: "invalid_grant" }]) {
  const posts: string[] = [];
  const stub = await startStub((req, res) => {
    const reply = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(typeof body === "string" ? body : JSON.stringify(body)); };
    if (req.url === "/oauth/token") return reply(...refresh);
    if (req.method === "GET") return reply(200, { team: "acme", revision: 1, monitors: [{ name: "A", channels: names }] });
    const name = /\/channels\/([^/]+)\/test$/.exec(req.url!)![1];
    posts.push(name);
    const f = faults[name];
    if (f === "500") return reply(500, { error: { code: "internal", message: "internal error" } });
    if (f === "502 html") return reply(502, "<html>bad gateway</html>");
    if (f === "504 gateway") return reply(504, { message: "Endpoint request timed out" });
    if (f === "garbled") return reply(200, "{");
    if (f === "drop") return void req.socket.destroy();
    if (f === "hang") return;
    if (f === "401") return reply(401, { error: { code: "unauthorized", message: "missing or invalid bearer token" } });
    if (f === "404") return reply(404, { error: { code: "not_found", message: `channel ${name} not found` } });
    return reply(200, { delivered: true });
  });
  ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
  return { ...stub, posts };
}
/** The one JSON document the command printed. */
const doc = () => { assert.equal(ctx.out().trimEnd().split("\n").length, 1, ctx.out()); return JSON.parse(ctx.out()); };

test("test <monitor> tells a test that may have arrived from one that was not sent, and goes on, in both outputs", async () => {
  const api = await faulty(["a", "b", "c", "d", "e"], { b: "500", c: "404", d: "drop" });
  try {
    assert.equal(await ctx.dalmatian("test", "A", "--team", "acme"), 0, ctx.err());
    assert.equal(ctx.out(), `a: delivered\nb: unconfirmed: internal error${LOOK}\nc: not sent: channel c not found\n`
      + `d: unconfirmed: cannot reach the API: network error${LOOK}\ne: delivered\n`);
    assert.deepEqual(api.posts, ["a", "b", "c", "d", "e"]);
    assert.equal(await ctx.dalmatian("test", "A", "--team", "acme", "--json"), 0, ctx.err());
    assert.deepEqual(doc(), { monitor: "A", channels: [
      { channel: "a", status: "delivered", delivered: true },
      { channel: "b", status: "unconfirmed", delivered: null, error: "internal", message: "internal error" },
      { channel: "c", status: "not_sent", delivered: false, error: "not_found", message: "channel c not found" },
      { channel: "d", status: "unconfirmed", delivered: null, error: "unavailable", message: "cannot reach the API: network error" },
      { channel: "e", status: "delivered", delivered: true },
    ] });
  } finally { await api.close(); }
});

test("test <monitor> stops when the sign-in no longer works partway: that channel and the rest are not sent", async () => {
  const ways: [string, [number, unknown] | undefined, string, string][] = [
    ["rejected DALMATIAN_TOKEN", undefined, "unauthorized", "the API rejected DALMATIAN_TOKEN; "],
    ["session ended", [400, { error: "invalid_grant" }], "unauthorized", "your session ended; "],
    ["refresh failed", [500, { error: "server_error" }], "unavailable", "the identity provider returned HTTP 500 for the refresh"],
  ];
  for (const [what, refresh, code, message] of ways) {
    const api = await faulty(["a", "b", "c"], { b: "401" }, refresh);
    const session = () => {
      if (!refresh) return;
      delete ctx.io.env.DALMATIAN_TOKEN;
      writeCredentials(ctx.io, { api_url: api.url, token_endpoint: `${api.url}/oauth/token`, access_token: "x", refresh_token: "r" });
    };
    try {
      session();
      assert.equal(await ctx.dalmatian("test", "A", "--team", "acme"), 0, ctx.err());
      const lines = ctx.out().trimEnd().split("\n");
      assert.deepEqual(lines.slice(0, 3), ["a: delivered", `b: not sent, ${code}`, `c: not sent, ${code}`], what);
      assert.ok(lines[3].startsWith(message), lines[3]);
      assert.deepEqual(lines.slice(4), ["To send the tests that are left, run:", "  dalmatian channel test b --monitor A --team acme", "  dalmatian channel test c --monitor A --team acme"]);
      assert.deepEqual(api.posts, ["a", "b"], what);
      session();
      assert.equal(await ctx.dalmatian("test", "A", "--team", "acme", "--json"), 0, ctx.err());
      const [a, ...rest] = doc().channels;
      assert.deepEqual(a, { channel: "a", status: "delivered", delivered: true });
      assert.deepEqual(rest.map(({ message: m, ...r }: any) => { assert.ok(m.startsWith(message), m); return r; }), ["b", "c"].map((channel) =>
        ({ channel, status: "not_sent", delivered: false, error: code, command: `dalmatian channel test ${channel} --monitor A --team acme` })));
    } finally { await api.close(); }
  }
});

test("no clear answer to the first send: the error says the test may have arrived and lists the channels not tried", async () => {
  const ways: [Fault, number, string, string][] = [
    ["500", EXIT.internal, "internal", "internal error"],
    ["504 gateway", EXIT.internal, "internal", "the API returned HTTP 504 with an unrecognised error"],
    ["502 html", EXIT.unavailable, "unavailable", "the API returned HTTP 502 with a non-JSON body"],
    ["garbled", EXIT.unavailable, "unavailable", "the API returned HTTP 200 with a non-JSON body"],
    ["drop", EXIT.unavailable, "unavailable", "cannot reach the API: network error"],
    ["hang", EXIT.unavailable, "unavailable", "cannot reach the API: request timed out"],
  ];
  for (const [fault, exit, code, message] of ways) {
    const api = await faulty(["a", "b", "c"], { a: fault });
    ctx.io.timeoutMs = fault === "hang" ? 200 : undefined;
    try {
      assert.equal(await ctx.dalmatian("test", "A", "--team", "acme"), exit, fault);
      assert.equal(ctx.out(), "");
      assert.equal(ctx.err(), `error[${code}]: a: ${message}${LOOK}\nTo send the tests that are left, run:\n`
        + "  dalmatian channel test b --monitor A --team acme\n  dalmatian channel test c --monitor A --team acme\n");
      assert.equal(await ctx.dalmatian("test", "A", "--team", "acme", "--json"), exit);
      assert.deepEqual(doc(), { error: { code, message: `a: ${message}${LOOK}`, details: { reason: "outcome_unknown", monitor: "A", channels: [
        { channel: "a", status: "unconfirmed", delivered: null, error: code, message },
        { channel: "b", status: "not_sent", delivered: false, command: "dalmatian channel test b --monitor A --team acme" },
        { channel: "c", status: "not_sent", delivered: false, command: "dalmatian channel test c --monitor A --team acme" }] } } });
      assert.equal(await ctx.dalmatian("channel", "test", "a", "--team", "acme"), exit);
      assert.equal(ctx.err(), `error[${code}]: ${message}${LOOK}\n`);
      assert.equal(await ctx.dalmatian("channel", "test", "a", "--team", "acme", "--json"), exit);
      assert.deepEqual(doc(), { error: { code, message: `${message}${LOOK}`, details: { reason: "outcome_unknown" } } });
      assert.deepEqual(api.posts, ["a", "a", "a", "a"], "one request per run, never repeated");
    } finally { await api.close(); }
  }
});

test("a first send that is refused, or a failure before it, does not say a test may have arrived", async () => {
  for (const [fault, exit] of [["401", EXIT.unauthorized], ["404", EXIT.not_found]] as const) {
    const api = await faulty(["a", "b"], { a: fault });
    try {
      for (const argv of [["test", "A"], ["channel", "test", "a"]]) {
        assert.equal(await ctx.dalmatian(...argv, "--team", "acme"), exit);
        assert.doesNotMatch(ctx.err(), /may have arrived/);
        assert.equal(await ctx.dalmatian(...argv, "--team", "acme", "--json"), exit);
        assert.equal(doc().error.details?.reason, undefined);
      }
    } finally { await api.close(); }
  }
  const down = await startStub((_req, res) => { res.writeHead(500, { "content-type": "application/json" }); res.end('{"error":{"code":"internal","message":"internal error"}}'); });
  try {
    ctx.io.env.DALMATIAN_API_URL = down.url;
    assert.equal(await ctx.dalmatian("test", "A", "--team", "acme"), EXIT.internal);   // the monitors could not be read
    assert.equal(ctx.err(), "error[internal]: internal error\n");
  } finally { await down.close(); }
});

test("a monitor with more than 5 channels: the printed commands reach the rest, and no channel gets a second test", async () => {
  const names = ["c1", "c2", "c3", "c4", "c5", "c6", "c7"], monitor = "Owner's $change";
  acme().channels = names.map((name) => ({ name, type: "slack", secret: `https://hooks.example/${name}` }));
  seed(ctx, [M(monitor, { channels: names })]);
  write(ctx, FILE(1), "my file.yaml");
  const argv = (command: string) => execFileSync("sh", ["-c", `dalmatian() { printf '%s\\n' "$@"; }; ${command}`], { encoding: "utf8" }).trimEnd().split("\n");
  assert.equal(await ctx.dalmatian("test", monitor, "--file", "my file.yaml"), 0, ctx.err());
  const lines = ctx.out().trimEnd().split("\n");
  const commands = lines.slice(lines.indexOf("To send the tests that are left, run:") + 1).map((l) => l.trim());
  assert.deepEqual(commands.map(argv), ["c6", "c7"].map((c) => ["channel", "test", c, "--monitor", monitor, "--file", "my file.yaml"]));
  const first = acme().testSends!;
  acme().testSends = [];   // the next minute
  for (const c of commands) assert.equal(await ctx.dalmatian(...argv(c)), 0, ctx.err());
  assert.deepEqual([...first, ...acme().testSends!].map((x) => [x.channel, x.monitor]), names.map((n) => [n, monitor]));
  acme().testSends = [];
  assert.equal(await ctx.dalmatian("test", monitor, "--file", "my file.yaml", "--json"), 0, ctx.err());
  assert.deepEqual(doc().channels.map((c: any) => c.command).filter(Boolean), commands);
});

test("the printed command works for a monitor whose name starts with a dash", async () => {
  addChannel("x");
  seed(ctx, [M("-A", { channels: ["security", "x"] })]);
  spend(4);
  assert.equal(await ctx.dalmatian("test", "--json", "--", "-A"), 0, ctx.err());
  const { command } = doc().channels[1];
  assert.equal(command, "dalmatian channel test x --monitor=-A");
  acme().testSends = [];
  assert.equal(await ctx.dalmatian(...command.split(" ").slice(1)), 0, ctx.err());
  assert.deepEqual(acme().testSends!.map((s) => [s.channel, s.monitor]), [["x", "-A"]]);
});

test("test and channel test with a --file that does not exist stop before any request", async () => {
  seed(ctx, [M("A")]);
  for (const argv of [["test", "A"], ["channel", "test", "security"]]) {
    for (const team of [[], ["--team", "acme"]]) {
      const before = ctx.mock.usage.length;
      assert.equal(await ctx.dalmatian(...argv, ...team, "--file", "missing.yaml"), EXIT.usage);
      assert.match(ctx.err(), /^error\[usage\]: .*missing\.yaml does not exist; no test alert was sent\n$/);
      assert.equal(await ctx.dalmatian(...argv, ...team, "--file", "missing.yaml", "--json"), EXIT.usage);
      assert.equal(doc().error.code, "usage");
      assert.equal(ctx.mock.usage.length, before);
    }
  }
  assert.equal(acme().testSends, undefined);
  // Without --file, a missing dalmatian.yaml still means your only team.
  assert.equal(await ctx.dalmatian("test", "A"), 0, ctx.err());
});

test("a rate limit without a Retry-After header keeps the API's message and adds no retry_after", async () => {
  const stub = await startStub((_req, res) => {
    res.writeHead(429, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: { code: "rate_limited", message: "at most 5 a minute; try again in 9s" } }));
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("channel", "test", "security", "--team", "acme"), EXIT.rate_limited);
    assert.equal(ctx.err(), "error[rate_limited]: at most 5 a minute; try again in 9s\n");
    await ctx.dalmatian("channel", "test", "security", "--team", "acme", "--json");
    assert.deepEqual(JSON.parse(ctx.out()), { error: { code: "rate_limited", message: "at most 5 a minute; try again in 9s" } });
  } finally { await stub.close(); }
});
