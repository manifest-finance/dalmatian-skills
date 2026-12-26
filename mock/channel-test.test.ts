import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle, type Monitor } from "./server.js";
import { assertMatchesContract } from "./contract.js";

let mock: MockHandle;
let clock = Date.UTC(2026, 11, 21, 12, 0, 10);   // 10 s into a minute
beforeEach(async () => { clock = Date.UTC(2026, 11, 21, 12, 0, 10); mock = await startMock({ now: () => clock }); });
afterEach(async () => { await mock.close(); });

const TEST = "/v1/teams/{team}/channels/{name}/test";
async function send(channel: string, body?: unknown, o: { team?: string; raw?: string } = {}) {
  const res = await fetch(`${mock.url}/v1/teams/${o.team ?? "acme"}/channels/${encodeURIComponent(channel)}/test`, {
    method: "POST",
    headers: { authorization: "Bearer test-token", ...(body !== undefined || o.raw ? { "content-type": "application/json" } : {}) },
    body: o.raw ?? (body !== undefined ? JSON.stringify(body) : undefined),
  });
  const text = await res.text();
  const json = text ? JSON.parse(text) : undefined;
  assertMatchesContract("POST", TEST, res.status, json);
  return { status: res.status, body: json, retryAfter: res.headers.get("retry-after") };
}
const monitor = (name: string, channels: string[]) => ({
  name, network: "ethereum_mainnet", address: "0x0000000000000000000000000000000000000001",
  events: ["event Upgraded(address indexed implementation)"], expression: null, severity: "HIGH", channels, enabled: true,
}) as Monitor;

test("a test alert to a channel is delivered, with or without a body, and recorded as no alert", async () => {
  assert.deepEqual((await send("security")).body, { delivered: true });
  mock.state.teams.acme.monitors = [monitor("A", ["security"])];
  assert.deepEqual((await send("security", { monitor: "A" })).body, { delivered: true });
  assert.deepEqual(mock.state.teams.acme.testSends!.map((s) => [s.channel, s.monitor]), [["security", undefined], ["security", "A"]]);
  assert.deepEqual(mock.state.teams.acme.alerts, []);
});

test("a destination that refuses comes back as a 200 with delivered false and its error", async () => {
  mock.state.teams.acme.channels[0].testError = "discord POST 404 code 10015";
  const r = await send("security");
  assert.equal(r.status, 200);
  assert.deepEqual(r.body, { delivered: false, error: "discord POST 404 code 10015" });
});

test("a short 429 is tried once more in the same request and counts as one send; a longer or second one is not delivered", async () => {
  const ch = mock.state.teams.acme.channels[0];
  ch.testWaits = [2];
  assert.deepEqual((await send("security")).body, { delivered: true });
  ch.testWaits = [2.1];
  assert.deepEqual((await send("security")).body, { delivered: false, error: "discord POST 429" });
  ch.testWaits = [1, 1];
  assert.deepEqual((await send("security")).body, { delivered: false, error: "discord POST 429" });
  ch.testWaits = [1];
  ch.testError = "discord POST 404 code 10015";
  assert.deepEqual((await send("security")).body, { delivered: false, error: "discord POST 404 code 10015" });
  assert.deepEqual(mock.state.teams.acme.testSends!.map((s) => s.attempts), [2, 1, 2, 2]);
});

test("an unknown team, channel or monitor is 404; a monitor that does not alert the channel is 422", async () => {
  assert.equal((await send("security", undefined, { team: "nope" })).status, 404);
  assert.equal((await send("ops")).body.error.message, "channel ops not found");
  assert.equal((await send("security", { monitor: "A" })).body.error.message, "monitor A not found");
  mock.state.teams.acme.monitors = [monitor("A", [])];
  const r = await send("security", { monitor: "A" });
  assert.deepEqual([r.status, r.body.error.code, r.body.error.message], [422, "validation_failed", "monitor A does not alert channel security"]);
  assert.equal((await send("security", { monitor: "" })).status, 422);
  for (const body of [{ other: 1 }, [], null, "ops"]) assert.equal((await send("security", body)).status, 422, JSON.stringify(body));
  assert.equal(mock.state.teams.acme.testSends, undefined);
});

test("the sixth test alert in a minute is 429 rate_limited with Retry-After; the next minute starts over", async () => {
  for (let i = 0; i < 5; i++) assert.equal((await send("security")).status, 200);
  const r = await send("security");
  assert.deepEqual([r.status, r.body.error.code, r.retryAfter], [429, "rate_limited", "50"]);
  assert.match(r.body.error.message, /try again in 50s/);
  clock += 50_000;
  assert.equal((await send("security")).status, 200);
});
