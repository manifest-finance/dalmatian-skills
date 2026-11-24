import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/errors.js";
import { setup, signIn, loginViaDeviceFlow, startStub, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const dir = () => join(ctx.configHome, "lookout");
const credsPath = () => join(dir(), "credentials.json");
const pendingPath = () => join(dir(), "pending-login.json");
const mode = (p: string) => statSync(p).mode & 0o777;

test("login --start prints the code and URL and stores pending state", async () => {
  assert.equal(await ctx.lookout("login", "--start", "--json"), 0);
  const o = JSON.parse(ctx.out()); assert.match(o.user_code, /\w+/); assert.match(o.verification_uri_complete, /^http/);
  assert.equal(o.device_code, undefined);
  assert.equal(mode(pendingPath()), 0o600);
  assert.equal(JSON.parse(readFileSync(pendingPath(), "utf8")).api_url, ctx.mock.url);
});

test("login --start in text mode prints the code and URL", async () => {
  assert.equal(await ctx.lookout("login", "--start"), 0);
  assert.match(ctx.out(), /[0-9A-F]{4}-[0-9A-F]{4}/); assert.match(ctx.out(), /http:\/\/127\.0\.0\.1:\d+\/device\?user_code=/);
});

test("login --wait completes after approval and whoami works", async () => {
  await ctx.lookout("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.lookout("login", "--wait"), 0);
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.lookout("whoami"), 0); assert.match(ctx.out(), /acme.*0 of 10/);
  assert.match(ctx.out(), /dev@example\.com/);
});

test("login without flags starts and waits", async () => {
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); ctx.mock.approve(/([0-9A-F]{4}-[0-9A-F]{4})/.exec(ctx.out())![1]); };
  assert.equal(await ctx.lookout("login"), 0);
  assert.equal(await ctx.lookout("whoami"), 0);
});

test("whoami prints unlimited for a null limit", async () => {
  signIn(ctx); ctx.mock.state.teams.acme.limit = null;
  assert.equal(await ctx.lookout("whoami"), 0); assert.match(ctx.out(), /acme.*0 of unlimited/);
});

test("denied login is unauthorized and leaves no pending state", async () => {
  await ctx.lookout("login", "--start", "--json"); ctx.mock.deny(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.lookout("login", "--wait"), EXIT.unauthorized);
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.lookout("login", "--wait"), EXIT.usage);          // nothing pending
});

test("expired device code is unauthorized and clears pending state", async () => {
  await ctx.lookout("login", "--start", "--json"); ctx.mock.expireDevice(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.lookout("login", "--wait"), EXIT.unauthorized);
  assert.equal(existsSync(pendingPath()), false);
});

test("slow_down lengthens the interval and login still completes", async () => {
  await ctx.lookout("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  ctx.mock.slowDownNext();
  assert.equal(await ctx.lookout("login", "--wait"), 0);
  assert.deepEqual(ctx.sleeps, [6000]);
});

test("pending polls sleep the server interval", async () => {
  await ctx.lookout("login", "--start", "--json");
  const code = JSON.parse(ctx.out()).user_code;
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); if (ctx.sleeps.length === 2) ctx.mock.approve(code); };
  assert.equal(await ctx.lookout("login", "--wait"), 0);
  assert.deepEqual(ctx.sleeps, [1000, 1000]);
});

test("an unapproved login stops after expires_in/interval polls", async () => {
  await ctx.lookout("login", "--start", "--json");
  assert.equal(await ctx.lookout("login", "--wait"), EXIT.unauthorized);
  assert.equal(ctx.sleeps.length, 599);
  assert.equal(existsSync(pendingPath()), false);
});

test("a new --start replaces pending state", async () => {
  await ctx.lookout("login", "--start", "--json"); const a = JSON.parse(readFileSync(pendingPath(), "utf8")).device_code;
  await ctx.lookout("login", "--start", "--json"); const b = JSON.parse(readFileSync(pendingPath(), "utf8")).device_code;
  assert.notEqual(a, b);
});

test("pending login started against another API is not polled and is removed", async () => {
  await ctx.lookout("login", "--start", "--json");
  const stub = await startStub((_q, r) => { r.writeHead(500); r.end(); });
  try {
    ctx.io.env.LOOKOUT_API_URL = stub.url;
    assert.equal(await ctx.lookout("login", "--wait"), EXIT.usage);
    assert.equal(existsSync(pendingPath()), false);
  } finally { await stub.close(); }
});

test("a refreshed session keeps working after a second expiry", async () => {
  await loginViaDeviceFlow(ctx);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.lookout("whoami"), 0);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.lookout("whoami"), 0);
});

test("no token is ever printed during login", async () => {
  await ctx.lookout("login", "--start", "--json"); let all = ctx.out() + ctx.err();
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  await ctx.lookout("login", "--wait"); all += ctx.out() + ctx.err();
  await ctx.lookout("whoami"); all += ctx.out() + ctx.err();
  ctx.mock.expireAccessTokens(); await ctx.lookout("whoami", "--json"); all += ctx.out() + ctx.err();
  const creds = JSON.parse(readFileSync(credsPath(), "utf8"));
  assert.ok(creds.access_token && creds.refresh_token);
  assert.equal(all.includes(creds.access_token), false); assert.equal(all.includes(creds.refresh_token), false);
  assert.equal(all.includes("device_code"), false);
});

test("an expired access token is refreshed silently", async () => {
  await loginViaDeviceFlow(ctx); const before = JSON.parse(readFileSync(credsPath(), "utf8"));
  ctx.mock.expireAccessTokens();
  assert.equal(await ctx.lookout("whoami"), 0);
  assert.notEqual(JSON.parse(readFileSync(credsPath(), "utf8")).refresh_token, before.refresh_token);
  assert.equal(ctx.err(), "");
});

test("a failed refresh is unauthorized, says to log in, and clears credentials", async () => {
  await loginViaDeviceFlow(ctx); ctx.mock.revokeAllTokens();
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /lookout login/);
  assert.equal(existsSync(credsPath()), false);
});

test("logout clears credentials and pending state", async () => {
  await loginViaDeviceFlow(ctx); await ctx.lookout("login", "--start", "--json");
  assert.equal(await ctx.lookout("logout"), 0);
  assert.equal(existsSync(credsPath()), false); assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized);
});

test("LOOKOUT_TOKEN is used and no credentials file is written", async () => {
  ctx.io.env.LOOKOUT_TOKEN = "test-token";
  assert.equal(await ctx.lookout("whoami"), 0);
  assert.equal(existsSync(dir()), false);
});

test("LOOKOUT_TOKEN wins over stored credentials and is not refreshed", async () => {
  await loginViaDeviceFlow(ctx); const before = readFileSync(credsPath(), "utf8");
  ctx.io.env.LOOKOUT_TOKEN = "bad";
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized);
  assert.equal(readFileSync(credsPath(), "utf8"), before);
});

test("config directory is 0700 and credentials are 0600, also when the file already existed with wider modes", async () => {
  await loginViaDeviceFlow(ctx);
  assert.equal(mode(dir()), 0o700); assert.equal(mode(credsPath()), 0o600);
  chmodSync(dir(), 0o755); chmodSync(credsPath(), 0o644);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.lookout("whoami"), 0);   // rewrites credentials
  assert.equal(mode(dir()), 0o700); assert.equal(mode(credsPath()), 0o600);
  assert.deepEqual(readdirSync(dir()).sort(), ["credentials.json"]);            // no temp files left
});

test("an existing wide-mode config directory is tightened by login --start", async () => {
  mkdirSync(dir(), { recursive: true, mode: 0o755 }); chmodSync(dir(), 0o755);
  writeFileSync(pendingPath(), "{}", { mode: 0o644 }); chmodSync(pendingPath(), 0o644);
  await ctx.lookout("login", "--start", "--json");
  assert.equal(mode(dir()), 0o700); assert.equal(mode(pendingPath()), 0o600);
});

test("credentials for one API URL are never sent to another", async () => {
  await loginViaDeviceFlow(ctx);
  const other = await startStub((_q, r) => { r.writeHead(401, { "content-type": "application/json" }); r.end("{}"); });
  try {
    ctx.io.env.LOOKOUT_API_URL = other.url;
    assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized); assert.deepEqual(other.authHeaders, []);
    assert.match(ctx.err(), /different API/);
  } finally { await other.close(); }
});

test("a refresh is never sent to another origin either", async () => {
  await loginViaDeviceFlow(ctx);
  const bodies: string[] = [];
  const other = await startStub((q, r) => { q.on("data", (c) => bodies.push(String(c))); q.on("end", () => { r.writeHead(401); r.end(); }); });
  try {
    ctx.io.env.LOOKOUT_API_URL = other.url;
    await ctx.lookout("whoami");
    assert.deepEqual(bodies, []);
  } finally { await other.close(); }
});

test("an unknown server error code exits internal", async () => {
  const s = await startStub((_q, r) => { r.writeHead(400, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { code: "weird", message: "x" } })); });
  try {
    ctx.io.env.LOOKOUT_API_URL = s.url; ctx.io.env.LOOKOUT_TOKEN = "t";
    assert.equal(await ctx.lookout("whoami"), EXIT.internal);
  } finally { await s.close(); }
});

test("a known server error keeps its code, message and details", async () => {
  const s = await startStub((_q, r) => { r.writeHead(409, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { code: "plan_required", message: "pick a plan", details: { a: 1 } } })); });
  try {
    ctx.io.env.LOOKOUT_API_URL = s.url; ctx.io.env.LOOKOUT_TOKEN = "t";
    assert.equal(await ctx.lookout("whoami", "--json"), EXIT.plan_required);
    assert.deepEqual(JSON.parse(ctx.out()), { error: { code: "plan_required", message: "pick a plan", details: { a: 1 } } });
  } finally { await s.close(); }
});

test("a server that accepts the connection and never answers is unavailable", async () => {
  const s = await startStub(() => {});
  try {
    ctx.io.env.LOOKOUT_API_URL = s.url; ctx.io.env.LOOKOUT_TOKEN = "t"; ctx.io.timeoutMs = 100;
    assert.equal(await ctx.lookout("whoami"), EXIT.unavailable);
  } finally { await s.close(); }
});

test("a corrupt credentials file is treated as signed out", async () => {
  mkdirSync(dir(), { recursive: true }); writeFileSync(credsPath(), "{not json");
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /lookout login/);
  writeFileSync(credsPath(), JSON.stringify({ api_url: 1 }));
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized);
});

test("unreachable API is unavailable", async () => {
  ctx.io.env.LOOKOUT_API_URL = "http://127.0.0.1:1"; ctx.io.env.LOOKOUT_TOKEN = "t"; assert.equal(await ctx.lookout("whoami"), EXIT.unavailable);
});

test("a non-JSON response is unavailable", async () => {
  const s = await startStub((_q, r) => { r.writeHead(502, { "content-type": "text/html" }); r.end("<html>bad gateway</html>"); });
  try {
    ctx.io.env.LOOKOUT_API_URL = s.url; ctx.io.env.LOOKOUT_TOKEN = "t";
    assert.equal(await ctx.lookout("whoami"), EXIT.unavailable);
  } finally { await s.close(); }
});

test("unset LOOKOUT_API_URL is a usage error", async () => {
  delete ctx.io.env.LOOKOUT_API_URL; assert.equal(await ctx.lookout("whoami"), EXIT.usage); assert.match(ctx.err(), /LOOKOUT_API_URL/);
});

test("--json errors are the wire shape on stdout", async () => {
  assert.equal(await ctx.lookout("whoami", "--json"), EXIT.unauthorized);
  assert.equal(JSON.parse(ctx.out()).error.code, "unauthorized");
  assert.equal(ctx.err(), "");
});

test("text errors go to stderr as error[code]: message", async () => {
  assert.equal(await ctx.lookout("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /^error\[unauthorized\]: not signed in; run: lookout login\n$/);
});

test("unknown command, unknown flag and stray argument are usage errors", async () => {
  assert.equal(await ctx.lookout("nope"), EXIT.usage);
  assert.equal(await ctx.lookout("whoami", "--bogus"), EXIT.usage);
  assert.equal(await ctx.lookout("whoami", "extra"), EXIT.usage);
  assert.equal(await ctx.lookout("login", "--start", "--wait"), EXIT.usage);
});

test("--help and no arguments list the commands", async () => {
  assert.equal(await ctx.lookout(), 0); assert.match(ctx.out(), /login/); assert.match(ctx.out(), /whoami/);
  assert.equal(await ctx.lookout("--help"), 0); assert.match(ctx.out(), /logout/);
});
