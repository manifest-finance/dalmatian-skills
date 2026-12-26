import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { noBacktest } from "../src/commands/sync.js";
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
    { channel: "ops", delivered: false, error: "slack 404 no_service" }, { channel: "security", delivered: true }] });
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
  assert.equal(lines.length, 4);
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
  assert.deepEqual(r.channels, [{ channel: "security", delivered: true }, { channel: "x", delivered: false, error: "rate_limited" }]);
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
    { channel: "ops", delivered: true }, { channel: "pager", delivered: false, error: "not_found" }, { channel: "security", delivered: true }]);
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

test("test <monitor> says unconfirmed, not unsent, when the API fails partway, and goes on", async () => {
  let sent = 0;
  const stub = await startStub((req, res) => {
    const reply = (status: number, body: unknown) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
    if (req.method === "GET") return reply(200, { team: "acme", revision: 1, monitors: [{ name: "A", channels: ["a", "b", "c"] }] });
    sent += 1;
    return sent === 2 ? reply(500, { error: { code: "internal", message: "internal error" } }) : reply(200, { delivered: true });
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("test", "A", "--team", "acme"), 0, ctx.err());
    assert.equal(ctx.out(), "a: delivered\nb: unconfirmed: internal error\nc: delivered\n");
    assert.equal(sent, 3);
  } finally { await stub.close(); }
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
