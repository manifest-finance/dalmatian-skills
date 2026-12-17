import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { startMock, type MockHandle } from "./server.js";

let mock: MockHandle;
beforeEach(async () => { mock = await startMock(); });
afterEach(async () => { await mock.close(); });

const GRANT = "urn:ietf:params:oauth:grant-type:device_code";
const json = (path: string, body: unknown) =>
  fetch(mock.url + path, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
const form = async (path: string, data: Record<string, string>) => {
  const res = await fetch(mock.url + path, { method: "POST", body: new URLSearchParams(data) });
  return { status: res.status, body: (await res.json()) as any };
};
const api = async (path: string) => (await fetch(mock.url + path, { headers: { authorization: "Bearer test-token" } })).json() as Promise<any>;

test("approving through the endpoint lets a pending device code exchange", async () => {
  const d = await form("/oauth/device", { client_id: "dalmatian-cli" });
  const grant = { grant_type: GRANT, device_code: d.body.device_code, client_id: "dalmatian-cli" };
  assert.equal((await form("/oauth/token", grant)).body.error, "authorization_pending");
  assert.equal((await json("/__mock/approve", { user_code: d.body.user_code })).status, 200);
  assert.ok((await form("/oauth/token", grant)).body.access_token);
});

test("approving an unknown user code is a 404", async () => {
  assert.equal((await json("/__mock/approve", { user_code: "NOPE-NOPE" })).status, 404);
});

test("seeding alerts makes them appear in the alert list", async () => {
  const alert = { id: "a1", monitor: "Mint", severity: "HIGH", at: new Date().toISOString(), network: "ethereum_mainnet", tx_hash: "0x" + "ab".repeat(32), summary: "mint" };
  assert.equal((await json("/__mock/seed", { team: "acme", alerts: [alert] })).status, 200);
  const list = await api("/v1/teams/acme/alerts");
  assert.deepEqual(list.alerts.map((a: any) => a.id), ["a1"]);
});

test("seeding monitors normalises them and bumps the revision", async () => {
  const before = (await api("/v1/teams/acme/monitors")).revision;
  const m = { name: "Bridge paused", network: "ethereum_mainnet", address: "0xABCDEFabcdefABCDEFabcdefABCDEFabcdefABCD", events: ["event Paused(address account)"], severity: "HIGH", channels: ["security"] };
  assert.equal((await json("/__mock/seed", { team: "acme", monitors: [m] })).status, 200);
  const got = await api("/v1/teams/acme/monitors");
  assert.equal(got.revision, before + 1);
  assert.equal(got.monitors[0].address, m.address.toLowerCase());
  assert.equal(got.monitors[0].enabled, true);
  assert.equal(got.monitors[0].expression, null);
});

test("seeding an unknown team is a 404", async () => {
  for (const team of ["nope", "constructor", "__proto__"]) {
    assert.equal((await json("/__mock/seed", { team, monitors: [] })).status, 404, team);
  }
});
