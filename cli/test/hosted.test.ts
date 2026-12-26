// The hosted API answers at its official address (DEFAULT_API_URL) and at the AWS address older CLIs used by default
// (LEGACY_API_URL). What those CLIs stored under the AWS address must keep working once the default changes.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/errors.js";
import { DEFAULT_API_URL, LEGACY_API_URL } from "../src/api.js";
import { sameService } from "../src/hosted.js";
import { setup, write, FILE, M, type Ctx } from "./helpers.js";

let ctx: Ctx;
let sent: string[];
const realFetch = globalThis.fetch;
const HOSTED = [DEFAULT_API_URL, LEGACY_API_URL];

beforeEach(async () => {
  ctx = await setup();
  sent = [];
  // Both hosted addresses reach the local mock, as both reach the one deployment in production. Each URL is recorded
  // before it is rewritten, so tests can see which address the CLI chose.
  globalThis.fetch = (async (u: string | URL, init?: RequestInit) => {
    const url = String(u);
    sent.push(url);
    const host = HOSTED.find((h) => url.startsWith(h));
    return realFetch(host ? ctx.mock.url + url.slice(host.length) : url, init);
  }) as typeof fetch;
});
afterEach(async () => { globalThis.fetch = realFetch; await ctx.close(); });

const dir = () => join(ctx.configHome, "dalmatian");
const credsPath = () => join(dir(), "credentials.json");
const signupPath = () => join(dir(), "signup.json");
const pendingPath = () => join(dir(), "pending-login.json");
const markerPath = () => join(dir(), "signed-out.json");
const readJson = (p: string) => JSON.parse(readFileSync(p, "utf8"));
const writeJson = (p: string, v: unknown) => { mkdirSync(dir(), { recursive: true }); writeFileSync(p, JSON.stringify(v)); };
const useDefault = () => { delete ctx.io.env.DALMATIAN_API_URL; };
/** Rewrite a stored file's api_url, as if a CLI pointed at `url` had written it. */
const storedAt = (p: string, url: string) => writeJson(p, { ...readJson(p), api_url: url });

test("the default is the official address", () => {
  assert.equal(DEFAULT_API_URL, "https://api.usedalmatian.com");
});

test("the two hosted addresses are one service; any other origin is not", () => {
  assert.ok(sameService(DEFAULT_API_URL, LEGACY_API_URL));
  assert.ok(sameService(`${LEGACY_API_URL}/`, DEFAULT_API_URL));
  assert.ok(sameService(LEGACY_API_URL, LEGACY_API_URL));
  // The same origin written differently: case, the default port, userinfo with no other change.
  for (const same of ["HTTPS://API.USEDALMATIAN.COM", "https://api.usedalmatian.com:443", "https://user" + ":pass@api.usedalmatian.com",
    "HTTPS://AZWQGJRQH4.EXECUTE-API.US-EAST-2.AMAZONAWS.COM:443"]) {
    assert.ok(sameService(same, DEFAULT_API_URL), same);
    assert.ok(sameService(same, LEGACY_API_URL), same);
  }
  // The path is not part of the service: the AWS API has one stage, $default, so every path reaches the one deployment.
  assert.ok(sameService(`${LEGACY_API_URL}/staging`, DEFAULT_API_URL));
  for (const other of ["https://api.usedalmatian.com:8443", "http://api.usedalmatian.com", "https://usedalmatian.com",
    "https://api.usedalmatian.com.example.com",
    "https://api.usedalmatian.com.", "https://api.usedalmatian.com@evil.com", "https://evil.com#@api.usedalmatian.com",
    "https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com@evil.com", "https://abcdefghij.execute-api.us-east-2.amazonaws.com",
    "https://azwqgjrqh4.execute-api.us-west-2.amazonaws.com", "http://127.0.0.1:9", "not a url"]) {
    assert.equal(sameService(other, DEFAULT_API_URL), false, other);
    assert.equal(sameService(other, LEGACY_API_URL), false, other);
  }
  assert.equal(sameService("not a url", "not a url"), false);
});

test("with no DALMATIAN_API_URL, requests go to the official address", async () => {
  useDefault();
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0, ctx.err());
  assert.equal(sent[0], `${DEFAULT_API_URL}/.well-known/oauth-authorization-server`);
  assert.equal(readJson(pendingPath()).api_url, DEFAULT_API_URL);
});

test("a session stored under the AWS address is used at the official address, and refreshes there", async () => {
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL;
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  assert.equal(readJson(credsPath()).api_url, LEGACY_API_URL);

  useDefault(); sent = [];
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
  assert.match(ctx.out(), /dev@example\.com/);
  assert.deepEqual(sent, [`${DEFAULT_API_URL}/v1/me`]);

  ctx.mock.expireAccessTokens();
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
  assert.equal(ctx.err(), "");
  assert.ok(existsSync(credsPath()));
});

test("a session stored under the official address is used when DALMATIAN_API_URL names the AWS address", async () => {
  useDefault();
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL; sent = [];
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
  assert.deepEqual(sent, [`${LEGACY_API_URL}/v1/me`]);
});

test("a session stored for another origin is still refused at the official address", async () => {
  writeJson(credsPath(), { api_url: "https://abcdefghij.execute-api.us-east-2.amazonaws.com", token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "test-token", refresh_token: "" });
  useDefault();
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /signed in to a different API/);
  assert.deepEqual(sent, []);
});

test("a login started at the AWS address finishes at the official address", async () => {
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL;
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0, ctx.err());
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  useDefault();
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
});

test("a sign-up stored under the AWS address is used, refused as a duplicate, and claimed at the official address", async () => {
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL;
  assert.equal(await ctx.dalmatian("signup"), 0, ctx.err());
  const { team, api_url } = readJson(signupPath());
  assert.equal(api_url, LEGACY_API_URL);

  useDefault(); sent = [];
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
  assert.ok(ctx.out().includes(team), ctx.out());
  assert.deepEqual(sent, [`${DEFAULT_API_URL}/v1/me`]);

  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
  assert.match(ctx.err(), /an unclaimed account already exists/);
  assert.doesNotMatch(ctx.err(), /another API/);

  assert.equal(await ctx.dalmatian("claim", "--start", "--json"), 0, ctx.err());
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("claim", "--wait"), 0, ctx.err());
  assert.ok(ctx.out().includes(`claimed ${team}`), ctx.out());
  assert.equal(existsSync(signupPath()), false);
});

test("a sign-up stored for another origin is still not sent to the official address", async () => {
  assert.equal(await ctx.dalmatian("signup"), 0, ctx.err());
  storedAt(signupPath(), "https://abcdefghij.execute-api.us-east-2.amazonaws.com");
  useDefault(); sent = [];
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /signed up on a different API/);
  assert.equal(await ctx.dalmatian("claim"), EXIT.usage);
  assert.match(ctx.err(), /opened on another API/);
  assert.deepEqual(sent, []);
});

for (const [from, to] of [[LEGACY_API_URL, DEFAULT_API_URL], [DEFAULT_API_URL, LEGACY_API_URL]]) {
  test(`a signed-out marker left at ${from} is read at ${to}, and a sign-in there removes it`, async () => {
    writeJson(markerPath(), { api_url: from, reason: "logout" });
    ctx.io.env.DALMATIAN_API_URL = to;
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
    assert.match(ctx.err(), /error\[unauthorized\]: signed out;/);
    assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
    assert.match(ctx.err(), /you signed out; this machine was signed in before, so sign in with that account/);

    await ctx.dalmatian("login", "--start", "--json");
    ctx.mock.approve(JSON.parse(ctx.out()).user_code);
    assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
    assert.equal(existsSync(markerPath()), false);
  });
}

test("a signed-out marker for another origin is neither read nor removed at the official address", async () => {
  const other = { api_url: "https://abcdefghij.execute-api.us-east-2.amazonaws.com", reason: "ended" };
  writeJson(markerPath(), other);
  useDefault();
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /not signed in/);
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  assert.deepEqual(readJson(markerPath()), other);
});

test("a plan made at the AWS address is applied at the official address", async () => {
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL;
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  write(ctx, FILE(0, M("A")));
  assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());

  useDefault(); sent = [];
  assert.equal(await ctx.dalmatian("apply"), 0, ctx.err());
  assert.deepEqual(ctx.mock.state.teams.acme.monitors.map((m) => m.name), ["A"]);
  assert.ok(sent.every((u) => u.startsWith(DEFAULT_API_URL)), sent.join(" "));
});

test("a plan made for another origin is not applied at the official address", async () => {
  ctx.io.env.DALMATIAN_API_URL = LEGACY_API_URL;
  await ctx.dalmatian("login", "--start", "--json");
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  write(ctx, FILE(0, M("A")));
  assert.equal(await ctx.dalmatian("plan"), 0, ctx.err());
  const plans = join(dir(), "plans");
  const p = join(plans, readdirSync(plans)[0]);
  storedAt(p, "https://abcdefghij.execute-api.us-east-2.amazonaws.com");

  useDefault();
  assert.equal(await ctx.dalmatian("apply"), EXIT.plan_required);
  assert.equal(ctx.mock.state.teams.acme.monitors.length, 0);
});
