import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync, mkdirSync, statSync, chmodSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { EXIT } from "../src/errors.js";
import { DEFAULT_API_URL } from "../src/api.js";
import { setup, signIn, loginViaDeviceFlow, startStub, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); });
afterEach(async () => { await ctx.close(); });

const dir = () => join(ctx.configHome, "dalmatian");
const credsPath = () => join(dir(), "credentials.json");
const pendingPath = () => join(dir(), "pending-login.json");
const mode = (p: string) => statSync(p).mode & 0o777;

test("login --start prints the code and URL and stores pending state", async () => {
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0);
  const o = JSON.parse(ctx.out()); assert.match(o.user_code, /\w+/); assert.match(o.verification_uri_complete, /^http/);
  assert.equal(o.device_code, undefined);
  assert.equal(mode(pendingPath()), 0o600);
  assert.equal(JSON.parse(readFileSync(pendingPath(), "utf8")).api_url, ctx.mock.url);
});

test("login --start in text mode prints the code and URL", async () => {
  assert.equal(await ctx.dalmatian("login", "--start"), 0);
  assert.match(ctx.out(), /[0-9A-F]{4}-[0-9A-F]{4}/); assert.match(ctx.out(), /http:\/\/127\.0\.0\.1:\d+\/device\?user_code=/);
});

// The device code lives 5 minutes, so login says when it runs out.
test("login --start says when the code expires, in minutes and as a UTC time, and --json carries expires_at", async () => {
  const before = Date.now();
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0, ctx.err());
  const o = JSON.parse(ctx.out());
  assert.ok(o.expires_in > 0);
  assert.match(o.expires_at, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  const at = Date.parse(o.expires_at);
  assert.ok(at >= before + o.expires_in * 1000 && at <= Date.now() + o.expires_in * 1000, o.expires_at);
  assert.equal(await ctx.dalmatian("login", "--start"), 0, ctx.err());
  const m = /\nand confirm the code [0-9A-F]{4}-[0-9A-F]{4}\nCode expires in (\d+) minutes? \(at (\d{4}-\d{2}-\d{2} \d{2}:\d{2}) UTC\)\n/.exec(ctx.out());
  assert.ok(m, ctx.out());
  assert.equal(Number(m[1]), Math.round(o.expires_in / 60));
  const at2 = Date.parse(`${m[2].replace(" ", "T")}:00Z`);
  assert.ok(Math.abs(at2 - (Date.now() + o.expires_in * 1000)) < 120_000, m[2]);
});

test("claim --start says when the code expires too, and an expired claim code names claim --start", async () => {
  assert.equal(await ctx.dalmatian("signup"), 0, ctx.err());
  assert.equal(await ctx.dalmatian("claim", "--start"), 0, ctx.err());
  assert.match(ctx.out(), /\nCode expires in \d+ minutes? \(at [^)]+ UTC\)\n/);
  assert.equal(await ctx.dalmatian("claim", "--start", "--json"), 0, ctx.err());
  const o = JSON.parse(ctx.out()); assert.match(o.expires_at, /Z$/);
  writeFileSync(pendingPath(), JSON.stringify({ ...JSON.parse(readFileSync(pendingPath(), "utf8")), expires_in: 300 }));
  ctx.mock.expireDevice(o.user_code);
  assert.equal(await ctx.dalmatian("claim", "--wait"), EXIT.unauthorized);
  assert.equal(ctx.err(), "error[unauthorized]: login code expired after 5 minutes before it was approved; run dalmatian claim --start for a new code\n");
});

test("an expired device code says it expired unapproved and how to get a new one", async () => {
  await ctx.dalmatian("login", "--start", "--json");
  writeFileSync(pendingPath(), JSON.stringify({ ...JSON.parse(readFileSync(pendingPath(), "utf8")), expires_in: 300 }));
  ctx.mock.expireDevice(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.unauthorized);
  assert.equal(ctx.err(), "error[unauthorized]: login code expired after 5 minutes before it was approved; run dalmatian login --start for a new code\n");
});

// The device page reuses the browser's sign-in, so login must say how to use another account.
const hint = (host: string) => `If the browser signs you in as the wrong account, open the device link in a private window, or clear that browser's cookies for ${host} first`;
const host = () => new URL(ctx.mock.url).host;

test("login --start with no session says how to choose another account, and prints no bare sign-out link", async () => {
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0);
  const o = JSON.parse(ctx.out());
  assert.equal(o.switch_account_uri, undefined); assert.equal(o.switch_account_hint, hint(host()));
  assert.equal(await ctx.dalmatian("login", "--start"), 0);
  assert.ok(ctx.out().endsWith(`\n${hint(host())}\n`), ctx.out());
  assert.equal(ctx.out().includes("/api/logout"), false);
});

test("login says which account signed in and how to change it", async () => {
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0);
  assert.equal(ctx.out(), "signed in as dev@example.com\nnot you? run: dalmatian logout, then open the link it prints before dalmatian login\n");
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { signed_in: true, email: "dev@example.com" });
});

const sidOf = (token: string): string => JSON.parse(Buffer.from(token.split(".")[1], "base64url").toString()).sid;
const endSession = (sid: string) => `${ctx.mock.url}/user_management/sessions/logout?session_id=${sid}`;

// The provider's documented logout URL ends the stored session and lands on the configured sign-out URI; a bare
// /api/logout has no session and lands on an error page instead, so the CLI never prints it.
test("logout prints the provider's logout URL for the stored session, never the token", async () => {
  await loginViaDeviceFlow(ctx);
  const { access_token } = JSON.parse(readFileSync(credsPath(), "utf8")); const sid = sidOf(access_token);
  assert.match(sid, /^session_/);
  assert.equal(await ctx.dalmatian("logout"), 0);
  assert.equal(ctx.out(), `signed out\nyour browser may still be signed in; to sign in as another account, open ${endSession(sid)} before dalmatian login\n`);
  assert.equal(ctx.out().includes(access_token), false);
  await loginViaDeviceFlow(ctx);
  const again = sidOf(JSON.parse(readFileSync(credsPath(), "utf8")).access_token);
  assert.equal(await ctx.dalmatian("logout", "--json"), 0);
  assert.deepEqual(JSON.parse(ctx.out()), { signed_out: true, switch_account_uri: endSession(again) });
});

test("login --start while signed in offers the provider's logout URL for the stored session", async () => {
  await loginViaDeviceFlow(ctx);
  const sid = sidOf(JSON.parse(readFileSync(credsPath(), "utf8")).access_token);
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).switch_account_uri, endSession(sid));
});

test("the session logout URL is built only for a WorkOS token endpoint", async () => {
  await loginViaDeviceFlow(ctx);
  const c = JSON.parse(readFileSync(credsPath(), "utf8")); const sid = sidOf(c.access_token);
  writeFileSync(credsPath(), JSON.stringify({ ...c, token_endpoint: "https://idp.example.com/oauth/token" }));
  assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0);
  assert.deepEqual([JSON.parse(ctx.out()).switch_account_uri, JSON.parse(ctx.out()).switch_account_hint], [undefined, hint(host())]);
  writeFileSync(credsPath(), JSON.stringify({ ...c, token_endpoint: "https://api.workos.com/user_management/authenticate" }));
  assert.equal(await ctx.dalmatian("logout", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).switch_account_uri, `https://api.workos.com/user_management/sessions/logout?session_id=${sid}`);
});

test("a stored token with no session id gets the hint, not a link", async () => {
  await loginViaDeviceFlow(ctx);
  const c = JSON.parse(readFileSync(credsPath(), "utf8"));
  for (const access_token of ["opaque", "a.!!!.b", `x.${Buffer.from(JSON.stringify({ sid: "a b" })).toString("base64url")}.y`]) {
    writeFileSync(credsPath(), JSON.stringify({ ...c, access_token }));
    assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0);
    const o = JSON.parse(ctx.out());
    assert.equal(o.switch_account_uri, undefined, access_token); assert.equal(o.switch_account_hint, hint(host()), access_token);
  }
  assert.equal(await ctx.dalmatian("logout"), 0);
  assert.equal(ctx.out(), `signed out\n${hint(host())}\n`);
  assert.equal(ctx.out().includes("/api/logout"), false);
});

test("a provider that names no user still signs in, and a session from an older CLI still logs out", async () => {
  const stub = await startStub((q, r) => {
    let raw = ""; q.on("data", (b) => { raw += b; }); q.on("end", () => {
      const send = (b: unknown) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify(b)); };
      if (q.url === "/.well-known/oauth-authorization-server") {
        send({ issuer: stub.url, device_authorization_endpoint: `${stub.url}/d`, token_endpoint: `${stub.url}/t`, client_id: "c" });
      } else if (q.url === "/d") send({ device_code: "dc", user_code: "AAAA-BBBB", verification_uri: `${stub.url}/device`, interval: 1, expires_in: 5 });
      else send({ access_token: "a", refresh_token: "r" });
    });
  });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    assert.equal(await ctx.dalmatian("login"), 0, ctx.err());
    assert.match(ctx.out(), /\nsigned in\n$/);
    writeFileSync(credsPath(), JSON.stringify({ api_url: stub.url, token_endpoint: `${stub.url}/t`, access_token: "a", refresh_token: "r" }));
    assert.equal(await ctx.dalmatian("logout"), 0);
    assert.equal(ctx.out(), `signed out\n${hint("the Dalmatian sign-in site")}\n`, "a session stored before the sign-in host was kept");
  } finally { await stub.close(); }
});

test("login --wait completes after approval and whoami works", async () => {
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), 0);
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.dalmatian("whoami"), 0); assert.match(ctx.out(), /acme.*0 of 10/);
  assert.match(ctx.out(), /dev@example\.com/);
});

test("login without flags starts and waits", async () => {
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); ctx.mock.approve(/([0-9A-F]{4}-[0-9A-F]{4})/.exec(ctx.out())![1]); };
  assert.equal(await ctx.dalmatian("login"), 0);
  assert.equal(await ctx.dalmatian("whoami"), 0);
});

test("whoami prints unlimited for a null limit", async () => {
  signIn(ctx); ctx.mock.state.teams.acme.limit = null;
  assert.equal(await ctx.dalmatian("whoami"), 0); assert.match(ctx.out(), /acme.*0 of unlimited/);
});

test("denied login is unauthorized and leaves no pending state", async () => {
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.deny(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.unauthorized);
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.usage);          // nothing pending
});

test("expired device code is unauthorized and clears pending state", async () => {
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.expireDevice(JSON.parse(ctx.out()).user_code);
  assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.unauthorized);
  assert.equal(existsSync(pendingPath()), false);
});

test("slow_down lengthens the interval and login still completes", async () => {
  await ctx.dalmatian("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  ctx.mock.slowDownNext();
  assert.equal(await ctx.dalmatian("login", "--wait"), 0);
  assert.deepEqual(ctx.sleeps, [6000]);
});

test("pending polls sleep the server interval", async () => {
  await ctx.dalmatian("login", "--start", "--json");
  const code = JSON.parse(ctx.out()).user_code;
  ctx.io.sleep = async (ms) => { ctx.sleeps.push(ms); if (ctx.sleeps.length === 2) ctx.mock.approve(code); };
  assert.equal(await ctx.dalmatian("login", "--wait"), 0);
  assert.deepEqual(ctx.sleeps, [1000, 1000]);
});

test("an unapproved login stops after expires_in/interval polls", async () => {
  await ctx.dalmatian("login", "--start", "--json");
  writeFileSync(pendingPath(), JSON.stringify({ ...JSON.parse(readFileSync(pendingPath(), "utf8")), expires_in: 5 }));   // interval is 1
  assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.unauthorized);
  assert.equal(ctx.sleeps.length, 4);   // 5 polls, and no sleep after the last
  assert.equal(existsSync(pendingPath()), false);
  assert.equal(ctx.err(), "error[unauthorized]: login code expired after 5 seconds before it was approved; run dalmatian login --start for a new code\n");
});

test("a new --start replaces pending state", async () => {
  await ctx.dalmatian("login", "--start", "--json"); const a = JSON.parse(readFileSync(pendingPath(), "utf8")).device_code;
  await ctx.dalmatian("login", "--start", "--json"); const b = JSON.parse(readFileSync(pendingPath(), "utf8")).device_code;
  assert.notEqual(a, b);
});

test("pending login started against another API is not polled and is removed", async () => {
  await ctx.dalmatian("login", "--start", "--json");
  const stub = await startStub((_q, r) => { r.writeHead(500); r.end(); });
  try {
    ctx.io.env.DALMATIAN_API_URL = stub.url;
    assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.usage);
    assert.equal(existsSync(pendingPath()), false);
  } finally { await stub.close(); }
});

test("a refreshed session keeps working after a second expiry", async () => {
  await loginViaDeviceFlow(ctx);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.dalmatian("whoami"), 0);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.dalmatian("whoami"), 0);
});

test("no token is ever printed during login", async () => {
  await ctx.dalmatian("login", "--start", "--json"); let all = ctx.out() + ctx.err();
  ctx.mock.approve(JSON.parse(ctx.out()).user_code);
  await ctx.dalmatian("login", "--wait"); all += ctx.out() + ctx.err();
  await ctx.dalmatian("whoami"); all += ctx.out() + ctx.err();
  ctx.mock.expireAccessTokens(); await ctx.dalmatian("whoami", "--json"); all += ctx.out() + ctx.err();
  const creds = JSON.parse(readFileSync(credsPath(), "utf8"));
  assert.ok(creds.access_token && creds.refresh_token);
  assert.equal(all.includes(creds.access_token), false); assert.equal(all.includes(creds.refresh_token), false);
  assert.equal(all.includes("device_code"), false);
});

test("an expired access token is refreshed silently", async () => {
  await loginViaDeviceFlow(ctx); const before = JSON.parse(readFileSync(credsPath(), "utf8"));
  ctx.mock.expireAccessTokens();
  assert.equal(await ctx.dalmatian("whoami"), 0);
  assert.notEqual(JSON.parse(readFileSync(credsPath(), "utf8")).refresh_token, before.refresh_token);
  assert.equal(ctx.err(), "");
});

const ENDED = "error[unauthorized]: your session ended; run: dalmatian login (agents: dalmatian login --start, then dalmatian login --wait)\n";
const SIGNED_OUT = "error[unauthorized]: signed out; run: dalmatian login (agents: dalmatian login --start, then dalmatian login --wait)\n";

test("a failed refresh is unauthorized, says the session ended and to log in, and clears credentials", async () => {
  await loginViaDeviceFlow(ctx); ctx.mock.revokeAllTokens();
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(ctx.err(), ENDED);
  assert.equal(existsSync(credsPath()), false);
  // The person has an account: every later command keeps saying so, never "not signed in", until a sign-in.
  for (const cmd of ["whoami", "status", "plans"]) {
    assert.equal(await ctx.dalmatian(cmd), EXIT.unauthorized, cmd);
    assert.equal(ctx.err(), ENDED, cmd);
  }
  await loginViaDeviceFlow(ctx);
  assert.equal(await ctx.dalmatian("whoami"), 0);
  await ctx.dalmatian("logout");
  ctx.io.env.DALMATIAN_API_URL = "http://127.0.0.1:9";
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /^error\[unauthorized\]: not signed in; /, "the marker is for the API the session was on");
});

test("logout clears credentials and pending state, and later commands say signed out, not not signed in", async () => {
  await loginViaDeviceFlow(ctx); await ctx.dalmatian("login", "--start", "--json");
  assert.equal(await ctx.dalmatian("logout"), 0);
  assert.equal(existsSync(credsPath()), false); assert.equal(existsSync(pendingPath()), false);
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(ctx.err(), SIGNED_OUT);
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(ctx.err(), SIGNED_OUT);
  await loginViaDeviceFlow(ctx);
  assert.equal(await ctx.dalmatian("whoami"), 0, "a sign-in clears it");
});

test("logout with no session stored leaves no marker", async () => {
  assert.equal(await ctx.dalmatian("logout"), 0);
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /^error\[unauthorized\]: not signed in; /);
});

test("signup refuses after an ended session or a logout unless --new-account is passed, which then clears the marker", async () => {
  await loginViaDeviceFlow(ctx); ctx.mock.revokeAllTokens();
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.equal(await ctx.dalmatian("signup"), EXIT.usage);
  assert.match(ctx.err(), /your session ended; this machine was signed in before, so sign in with that account; run: dalmatian login[^\n]*dalmatian signup --new-account/);
  assert.equal(existsSync(join(dir(), "signup.json")), false);
  assert.equal(await ctx.dalmatian("signup", "--new-account"), 0, ctx.err());
  assert.ok(existsSync(join(dir(), "signup.json")));
  assert.equal(await ctx.dalmatian("whoami"), 0, "the new account is used, and the marker is gone");

  const fresh = await setup();
  try {
    await loginViaDeviceFlow(fresh);
    assert.equal(await fresh.dalmatian("logout"), 0);
    assert.equal(await fresh.dalmatian("signup"), EXIT.usage);
    assert.match(fresh.err(), /you signed out; this machine was signed in before, so sign in with that account; /);
    assert.doesNotMatch(fresh.err(), /there is an account to sign in to/);
  } finally { await fresh.close(); }
});

test("DALMATIAN_TOKEN is used and no credentials file is written", async () => {
  ctx.io.env.DALMATIAN_TOKEN = "test-token";
  assert.equal(await ctx.dalmatian("whoami"), 0);
  assert.equal(existsSync(dir()), false);
});

test("DALMATIAN_TOKEN wins over stored credentials and is not refreshed", async () => {
  await loginViaDeviceFlow(ctx); const before = readFileSync(credsPath(), "utf8");
  ctx.io.env.DALMATIAN_TOKEN = "bad";
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /rejected DALMATIAN_TOKEN/);                       // signing in again would not help
  assert.equal(readFileSync(credsPath(), "utf8"), before);
});

test("config directory is 0700 and credentials are 0600, also when the file already existed with wider modes", async () => {
  await loginViaDeviceFlow(ctx);
  assert.equal(mode(dir()), 0o700); assert.equal(mode(credsPath()), 0o600);
  chmodSync(dir(), 0o755); chmodSync(credsPath(), 0o644);
  ctx.mock.expireAccessTokens(); assert.equal(await ctx.dalmatian("whoami"), 0);   // rewrites credentials
  assert.equal(mode(dir()), 0o700); assert.equal(mode(credsPath()), 0o600);
  assert.deepEqual(readdirSync(dir()).sort(), ["credentials.json"]);            // no temp files left
});

test("an existing wide-mode config directory is tightened by login --start", async () => {
  mkdirSync(dir(), { recursive: true, mode: 0o755 }); chmodSync(dir(), 0o755);
  writeFileSync(pendingPath(), "{}", { mode: 0o644 }); chmodSync(pendingPath(), 0o644);
  await ctx.dalmatian("login", "--start", "--json");
  assert.equal(mode(dir()), 0o700); assert.equal(mode(pendingPath()), 0o600);
});

test("credentials for one API URL are never sent to another", async () => {
  await loginViaDeviceFlow(ctx);
  const other = await startStub((_q, r) => { r.writeHead(401, { "content-type": "application/json" }); r.end("{}"); });
  try {
    ctx.io.env.DALMATIAN_API_URL = other.url;
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized); assert.deepEqual(other.authHeaders, []);
    assert.match(ctx.err(), /different API/);
  } finally { await other.close(); }
});

test("a refresh is never sent to another origin either", async () => {
  await loginViaDeviceFlow(ctx);
  const bodies: string[] = [];
  const other = await startStub((q, r) => { q.on("data", (c) => bodies.push(String(c))); q.on("end", () => { r.writeHead(401); r.end(); }); });
  try {
    ctx.io.env.DALMATIAN_API_URL = other.url; ctx.mock.seen.clear();
    await ctx.dalmatian("whoami");
    assert.deepEqual(bodies, []);
    assert.deepEqual([...ctx.mock.seen], []);          // nor to the token endpoint recorded at login
  } finally { await other.close(); }
});

test("an unknown server error code exits internal", async () => {
  const s = await startStub((_q, r) => { r.writeHead(400, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { code: "weird", message: "x" } })); });
  try {
    ctx.io.env.DALMATIAN_API_URL = s.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("whoami"), EXIT.internal);
  } finally { await s.close(); }
});

test("a known server error keeps its code, message and details", async () => {
  const s = await startStub((_q, r) => { r.writeHead(409, { "content-type": "application/json" }); r.end(JSON.stringify({ error: { code: "plan_required", message: "pick a plan", details: { a: 1 } } })); });
  try {
    ctx.io.env.DALMATIAN_API_URL = s.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("whoami", "--json"), EXIT.plan_required);
    assert.deepEqual(JSON.parse(ctx.out()), { error: { code: "plan_required", message: "pick a plan", details: { a: 1 } } });
  } finally { await s.close(); }
});

test("a server that accepts the connection and never answers is unavailable", async () => {
  const s = await startStub(() => {});
  try {
    ctx.io.env.DALMATIAN_API_URL = s.url; ctx.io.env.DALMATIAN_TOKEN = "t"; ctx.io.timeoutMs = 100;
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unavailable);
  } finally { await s.close(); }
});

test("a corrupt credentials file is treated as signed out", async () => {
  mkdirSync(dir(), { recursive: true }); writeFileSync(credsPath(), "{not json");
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /dalmatian login/);
  writeFileSync(credsPath(), JSON.stringify({ api_url: 1 }));
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
});

test("unreachable API is unavailable", async () => {
  ctx.io.env.DALMATIAN_API_URL = "http://127.0.0.1:1"; ctx.io.env.DALMATIAN_TOKEN = "t"; assert.equal(await ctx.dalmatian("whoami"), EXIT.unavailable);
});

test("a non-JSON response is unavailable", async () => {
  const s = await startStub((_q, r) => { r.writeHead(502, { "content-type": "text/html" }); r.end("<html>bad gateway</html>"); });
  try {
    ctx.io.env.DALMATIAN_API_URL = s.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unavailable);
  } finally { await s.close(); }
});

test("with neither DALMATIAN_API_URL nor DALMATIAN_CLIENT_ID set, whoami is signed out and login goes to the default API", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => { sent.push(String(u)); return new Response("{}", { status: 503 }); }) as typeof fetch;
  try {
    delete ctx.io.env.DALMATIAN_API_URL; delete ctx.io.env.DALMATIAN_CLIENT_ID;
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /not signed in/);
    assert.deepEqual(sent, []);
    assert.equal(await ctx.dalmatian("login", "--start"), EXIT.unavailable);
    assert.deepEqual(sent, [`${DEFAULT_API_URL}/.well-known/oauth-authorization-server`]);
    ctx.io.env.DALMATIAN_API_URL = "";                // an empty variable is unset, not a refused URL
    sent.length = 0; assert.equal(await ctx.dalmatian("login", "--start"), EXIT.unavailable);
    assert.deepEqual(sent, [`${DEFAULT_API_URL}/.well-known/oauth-authorization-server`]);
  } finally { globalThis.fetch = realFetch; }
});

test("DALMATIAN_TOKEN without DALMATIAN_API_URL is a usage error and is sent nowhere, the default API included", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => {
    sent.push(String(u));
    return new Response(JSON.stringify({ user: { id: "u", email: "dev@example.com" }, teams: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    signIn(ctx);                                     // a stored session does not change the answer
    ctx.io.env.DALMATIAN_TOKEN = "token-for-another-deployment";
    for (const url of [undefined, ""]) {
      if (url === undefined) delete ctx.io.env.DALMATIAN_API_URL; else ctx.io.env.DALMATIAN_API_URL = url;
      assert.equal(await ctx.dalmatian("whoami"), EXIT.usage); assert.match(ctx.err(), /DALMATIAN_TOKEN is set but DALMATIAN_API_URL is not/);
    }
    assert.deepEqual(sent, []);
    ctx.io.env.DALMATIAN_API_URL = DEFAULT_API_URL;    // named explicitly, the default URL is fine
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    assert.deepEqual(sent, [`${DEFAULT_API_URL}/v1/me`]);
  } finally { globalThis.fetch = realFetch; }
});

test("credentials from the default API are not used once DALMATIAN_API_URL points elsewhere", async () => {
  mkdirSync(dir(), { recursive: true });
  writeFileSync(credsPath(), JSON.stringify({ api_url: DEFAULT_API_URL, token_endpoint: `${ctx.mock.url}/oauth/token`, access_token: "test-token", refresh_token: "" }));
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /different API/);
});

test("--json errors are the wire shape on stdout", async () => {
  assert.equal(await ctx.dalmatian("whoami", "--json"), EXIT.unauthorized);
  assert.equal(JSON.parse(ctx.out()).error.code, "unauthorized");
  assert.equal(ctx.err(), "");
});

test("text errors go to stderr as error[code]: message", async () => {
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  assert.match(ctx.err(), /^error\[unauthorized\]: not signed in; run: dalmatian login \(agents: dalmatian login --start, then dalmatian login --wait\), or dalmatian signup to start without an account\n$/);
});

test("DALMATIAN_API_URL must be https, or http only on loopback; anything else is refused before any request", async () => {
  const sent: string[] = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = (async (u: string | URL) => {
    sent.push(String(u));
    return new Response(JSON.stringify({ user: { id: "u", email: "dev@example.com" }, teams: [] }), { status: 200 });
  }) as typeof fetch;
  try {
    ctx.io.env.DALMATIAN_TOKEN = "t";
    for (const url of ["https://api.dalmatian.invalid", "http://127.0.0.1:1", "http://localhost:1", "http://[::1]:1"]) {
      ctx.io.env.DALMATIAN_API_URL = url;
      assert.equal(await ctx.dalmatian("whoami"), 0, `${url}: ${ctx.err()}`);
    }
    assert.deepEqual(sent, ["https://api.dalmatian.invalid/v1/me", "http://127.0.0.1:1/v1/me", "http://localhost:1/v1/me", "http://[::1]:1/v1/me"]);
    sent.length = 0;
    for (const url of ["http://example.com", "http://dalmatian.example:8080/", "ftp://127.0.0.1", "not a url"]) {
      ctx.io.env.DALMATIAN_API_URL = url;
      assert.equal(await ctx.dalmatian("whoami"), EXIT.usage, url); assert.match(ctx.err(), /DALMATIAN_API_URL must be https/);
      assert.equal(await ctx.dalmatian("login", "--start"), EXIT.usage, url);
      delete ctx.io.env.DALMATIAN_TOKEN; signIn(ctx);
      assert.equal(await ctx.dalmatian("whoami"), EXIT.usage, url);
      ctx.io.env.DALMATIAN_TOKEN = "t";
    }
    assert.deepEqual(sent, []);
  } finally { globalThis.fetch = realFetch; }
});

for (const status of [500, 503])
  test(`a ${status} from the token endpoint while polling is unavailable and keeps the pending login`, async () => {
    await ctx.dalmatian("login", "--start", "--json"); const code = JSON.parse(ctx.out()).user_code;
    const pending = readFileSync(pendingPath(), "utf8");
    const idp = await startStub((_q, r) => { r.writeHead(status, { "content-type": "application/json" }); r.end(JSON.stringify({ error: "server_error" })); });
    try {
      writeFileSync(pendingPath(), JSON.stringify({ ...JSON.parse(pending), token_endpoint: `${idp.url}/oauth/token` }));
      assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.unavailable);
      assert.match(ctx.err(), /dalmatian login --wait/);
      assert.equal(existsSync(pendingPath()), true);
    } finally { await idp.close(); }
    writeFileSync(pendingPath(), pending); ctx.mock.approve(code);
    assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
  });

test("unknown command, unknown flag and stray argument are usage errors", async () => {
  assert.equal(await ctx.dalmatian("nope"), EXIT.usage);
  assert.equal(await ctx.dalmatian("whoami", "--bogus"), EXIT.usage);
  assert.equal(await ctx.dalmatian("whoami", "extra"), EXIT.usage);
  assert.equal(await ctx.dalmatian("login", "--start", "--wait"), EXIT.usage);
});

test("--help and no arguments list the commands", async () => {
  assert.equal(await ctx.dalmatian(), 0); assert.match(ctx.out(), /login/); assert.match(ctx.out(), /whoami/);
  assert.equal(await ctx.dalmatian("--help"), 0); assert.match(ctx.out(), /logout/);
});

// An API origin that serves its own discovery document and forwards everything else to the mock.
async function proxyTo(target: string, record: string[], discovery?: object) {
  return startStub(async (q, r) => {
    record.push(`${q.method} ${q.url}`);
    if (q.url === "/.well-known/oauth-authorization-server" && discovery) {
      r.writeHead(200, { "content-type": "application/json" }); return r.end(JSON.stringify(discovery));
    }
    const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer);
    const up = await fetch(target + q.url, {
      method: q.method, body: chunks.length ? Buffer.concat(chunks) : undefined,
      headers: { ...(q.headers.authorization ? { authorization: q.headers.authorization } : {}), ...(q.headers["content-type"] ? { "content-type": q.headers["content-type"] } : {}) },
    });
    r.writeHead(up.status, { "content-type": "application/json" }); r.end(await up.text());
  });
}

test("endpoints from a discovery document on other origins get the device poll and the refresh, /v1 stays on the API origin", async () => {
  const tokenSeen: string[] = [], apiSeen: string[] = [];
  const idp = await proxyTo(ctx.mock.url, tokenSeen);
  const doc = { device_authorization_endpoint: `${ctx.mock.url}/oauth/device`, token_endpoint: `${idp.url}/oauth/token` };
  const apiStub = await proxyTo(ctx.mock.url, apiSeen, doc);
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url;
    await ctx.dalmatian("login", "--start", "--json"); ctx.mock.approve(JSON.parse(ctx.out()).user_code);
    assert.equal(await ctx.dalmatian("login", "--wait"), 0);
    assert.deepEqual(tokenSeen, ["POST /oauth/token"]);
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).token_endpoint, doc.token_endpoint);
    ctx.mock.expireAccessTokens();
    assert.equal(await ctx.dalmatian("whoami"), 0);
    assert.deepEqual(tokenSeen, ["POST /oauth/token", "POST /oauth/token"]);
    assert.deepEqual(apiSeen.filter((x) => x.includes("/oauth/")), []);
    assert.ok(apiSeen.includes("GET /v1/me"));
    assert.deepEqual(idp.authHeaders, []);          // the access token never reaches the identity provider
    // Changing the API URL afterwards sends neither token anywhere.
    const before = tokenSeen.length, third: string[] = [];
    const other = await proxyTo(ctx.mock.url, third);
    try {
      ctx.io.env.DALMATIAN_API_URL = other.url;
      assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
      assert.deepEqual(third, []); assert.equal(tokenSeen.length, before);
    } finally { await other.close(); }
  } finally { await apiStub.close(); await idp.close(); }
});

test("a non-https, non-loopback discovered endpoint is refused", async () => {
  const bad = { device_authorization_endpoint: `${ctx.mock.url}/oauth/device`, token_endpoint: "http://idp.example.com/token" };
  const apiStub = await proxyTo(ctx.mock.url, [], bad);
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url;
    assert.equal(await ctx.dalmatian("login", "--start"), EXIT.unavailable);
    assert.equal(existsSync(pendingPath()), false);
  } finally { await apiStub.close(); }
});

test("a refresh answered with 503 is unavailable and keeps the credentials", async () => {
  await loginViaDeviceFlow(ctx);
  const idp = await startStub((_q, r) => { r.writeHead(503, { "content-type": "application/json" }); r.end(JSON.stringify({ error: "temporarily_unavailable" })); });
  try {
    const c = JSON.parse(readFileSync(credsPath(), "utf8")); c.token_endpoint = `${idp.url}/oauth/token`;
    writeFileSync(credsPath(), JSON.stringify(c));
    ctx.mock.expireAccessTokens();
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unavailable);
    assert.deepEqual(JSON.parse(readFileSync(credsPath(), "utf8")), c);
  } finally { await idp.close(); }
});

test("a refresh answered without a new refresh token keeps the current one", async () => {
  await loginViaDeviceFlow(ctx);
  const idp = await startStub((_q, r) => { r.writeHead(200, { "content-type": "application/json" }); r.end(JSON.stringify({ access_token: "test-token", expires_in: 60 })); });
  try {
    const c = { ...JSON.parse(readFileSync(credsPath(), "utf8")), access_token: "stale", token_endpoint: `${idp.url}/oauth/token` };
    writeFileSync(credsPath(), JSON.stringify(c));
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    const now = JSON.parse(readFileSync(credsPath(), "utf8"));
    assert.equal(now.access_token, "test-token"); assert.equal(now.refresh_token, c.refresh_token);
  } finally { await idp.close(); }
});

test("a refresh token already spent by another dalmatian process uses that process's session and does not clear it", async () => {
  await loginViaDeviceFlow(ctx);
  const c = JSON.parse(readFileSync(credsPath(), "utf8"));
  // By the time this process is refused, the other one has rotated the token and stored the result.
  const idp = await startStub((_q, r) => {
    writeFileSync(credsPath(), JSON.stringify({ ...c, access_token: "test-token", refresh_token: "rotated" }));
    r.writeHead(400, { "content-type": "application/json" }); r.end(JSON.stringify({ error: "invalid_grant" }));
  });
  try {
    writeFileSync(credsPath(), JSON.stringify({ ...c, access_token: "stale", token_endpoint: `${idp.url}/oauth/token` }));
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).refresh_token, "rotated");
  } finally { await idp.close(); }
});

test("login works with a provider that sends no verification_uri_complete and no refresh token", async () => {
  const idp = await startStub((q, r) => {
    r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify(q.url === "/device"
      ? { device_code: "dc", user_code: "WXYZ-1234", verification_uri: "https://idp.example/device", expires_in: 600, interval: 5 }
      : { access_token: "test-token", token_type: "Bearer", expires_in: 3600 }));
  });
  const apiStub = await proxyTo(ctx.mock.url, [], { device_authorization_endpoint: `${idp.url}/device`, token_endpoint: `${idp.url}/token` });
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url;
    assert.equal(await ctx.dalmatian("login"), 0, ctx.err());
    assert.match(ctx.out(), /Open https:\/\/idp\.example\/device\nand enter the code WXYZ-1234\n/);
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    ctx.mock.expireAccessTokens();                    // with no refresh token the session ends here
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized); assert.match(ctx.err(), /dalmatian login/);
    assert.equal(existsSync(credsPath()), false);
  } finally { await apiStub.close(); await idp.close(); }
});

test("a redirecting API is reported with its status and the token does not follow the redirect", async () => {
  const target = await startStub((_q, r) => { r.writeHead(200, { "content-type": "application/json" }); r.end("{}"); });
  const s = await startStub((_q, r) => { r.writeHead(301, { location: `${target.url}/v1/me` }); r.end(); });
  try {
    ctx.io.env.DALMATIAN_API_URL = s.url; ctx.io.env.DALMATIAN_TOKEN = "t";
    assert.equal(await ctx.dalmatian("whoami"), EXIT.unavailable); assert.match(ctx.err(), /HTTP 301/);
    assert.deepEqual(target.authHeaders, []);
  } finally { await s.close(); await target.close(); }
});

test("a malformed api_url or endpoint in the pending file is treated as nothing pending", async () => {
  await ctx.dalmatian("login", "--start", "--json");
  for (const patch of [{ api_url: "not a url" }, { token_endpoint: "nope" }, { token_endpoint: "http://idp.example.com/t" }]) {
    writeFileSync(pendingPath(), JSON.stringify({ ...JSON.parse(readFileSync(pendingPath(), "utf8")), ...patch }));
    assert.equal(await ctx.dalmatian("login", "--wait"), EXIT.usage);
    assert.equal(existsSync(pendingPath()), false);
    await ctx.dalmatian("login", "--start", "--json");
  }
});

test("login without DALMATIAN_CLIENT_ID uses the client id the mock's discovery document names", async () => {
  delete ctx.io.env.DALMATIAN_CLIENT_ID;
  await loginViaDeviceFlow(ctx);
  assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).client_id, "dalmatian-cli");
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
});

test("a discovery document without client_id and no DALMATIAN_CLIENT_ID is a usage error that names both and sends nothing to the provider", async () => {
  for (const extra of [{}, { client_id: "" }, { client_id: 7 }]) {
    const seen: string[] = [];
    const apiStub = await proxyTo(ctx.mock.url, seen, { device_authorization_endpoint: `${ctx.mock.url}/oauth/device`, token_endpoint: `${ctx.mock.url}/oauth/token`, ...extra });
    try {
      ctx.io.env.DALMATIAN_API_URL = apiStub.url; delete ctx.io.env.DALMATIAN_CLIENT_ID;
      ctx.mock.seen.clear();
      assert.equal(await ctx.dalmatian("login", "--start"), EXIT.usage, JSON.stringify(extra));
      assert.match(ctx.err(), /DALMATIAN_CLIENT_ID is not set/);
      assert.ok(ctx.err().includes(`${apiStub.url}/.well-known/oauth-authorization-server names no client_id`), ctx.err());
      assert.deepEqual(seen, ["GET /.well-known/oauth-authorization-server"]);
      assert.equal([...ctx.mock.seen].some((x) => x.includes("/oauth/")), false);
      assert.equal(existsSync(pendingPath()), false);
    } finally { await apiStub.close(); }
  }
});

// An identity provider that records the client_id of every request and answers like the mock's happy path.
async function clientIdpStub(ids: string[]) {
  return startStub(async (q, r) => {
    const chunks: Buffer[] = []; for await (const c of q) chunks.push(c as Buffer);
    ids.push(`${q.url} ${new URLSearchParams(Buffer.concat(chunks).toString()).get("client_id")}`);
    r.writeHead(200, { "content-type": "application/json" });
    r.end(JSON.stringify(q.url === "/device"
      ? { device_code: "dc", user_code: "WXYZ-1234", verification_uri: "https://idp.example/device", expires_in: 600, interval: 5 }
      : { access_token: "test-token", refresh_token: "rt", token_type: "Bearer" }));
  });
}

test("the configured client id goes to the device and token endpoints, and refresh keeps the id the session was issued to", async () => {
  const ids: string[] = [];
  const idp = await clientIdpStub(ids);
  const apiStub = await proxyTo(ctx.mock.url, [], { device_authorization_endpoint: `${idp.url}/device`, token_endpoint: `${idp.url}/token` });
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url; ctx.io.env.DALMATIAN_CLIENT_ID = "client_01ABC";
    assert.equal(await ctx.dalmatian("login"), 0, ctx.err());
    assert.deepEqual(ids, ["/device client_01ABC", "/token client_01ABC"]);
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).client_id, "client_01ABC");
    ctx.io.env.DALMATIAN_CLIENT_ID = "client_changed_later";
    writeFileSync(credsPath(), JSON.stringify({ ...JSON.parse(readFileSync(credsPath(), "utf8")), access_token: "stale" }));
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    assert.deepEqual(ids.at(-1), "/token client_01ABC");
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).client_id, "client_01ABC");
  } finally { await apiStub.close(); await idp.close(); }
});

test("without DALMATIAN_CLIENT_ID the discovered client id goes to the device and token endpoints and is kept for refresh", async () => {
  const ids: string[] = [];
  const idp = await clientIdpStub(ids);
  const apiStub = await proxyTo(ctx.mock.url, [], { device_authorization_endpoint: `${idp.url}/device`, token_endpoint: `${idp.url}/token`, client_id: "client_discovered" });
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url; delete ctx.io.env.DALMATIAN_CLIENT_ID;
    assert.equal(await ctx.dalmatian("login", "--start", "--json"), 0, ctx.err());
    assert.equal(JSON.parse(readFileSync(pendingPath(), "utf8")).client_id, "client_discovered");
    assert.equal(await ctx.dalmatian("login", "--wait"), 0, ctx.err());
    assert.deepEqual(ids, ["/device client_discovered", "/token client_discovered"]);
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).client_id, "client_discovered");
    writeFileSync(credsPath(), JSON.stringify({ ...JSON.parse(readFileSync(credsPath(), "utf8")), access_token: "stale" }));
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    assert.deepEqual(ids.at(-1), "/token client_discovered");
  } finally { await apiStub.close(); await idp.close(); }
});

test("DALMATIAN_CLIENT_ID wins over the client id the discovery document names", async () => {
  const ids: string[] = [];
  const idp = await clientIdpStub(ids);
  const apiStub = await proxyTo(ctx.mock.url, [], { device_authorization_endpoint: `${idp.url}/device`, token_endpoint: `${idp.url}/token`, client_id: "client_discovered" });
  try {
    ctx.io.env.DALMATIAN_API_URL = apiStub.url; ctx.io.env.DALMATIAN_CLIENT_ID = "client_from_env";
    assert.equal(await ctx.dalmatian("login"), 0, ctx.err());
    assert.deepEqual(ids, ["/device client_from_env", "/token client_from_env"]);
    assert.equal(JSON.parse(readFileSync(credsPath(), "utf8")).client_id, "client_from_env");
  } finally { await apiStub.close(); await idp.close(); }
});

test("credentials from before DALMATIAN_CLIENT_ID refresh with lookout-cli, the id they were issued to, even when it is unset", async () => {
  const ids: string[] = [];
  const idp = await clientIdpStub(ids);
  try {
    mkdirSync(dir(), { recursive: true });
    writeFileSync(credsPath(), JSON.stringify({ api_url: ctx.mock.url, token_endpoint: `${idp.url}/token`, access_token: "stale", refresh_token: "rt" }));
    delete ctx.io.env.DALMATIAN_CLIENT_ID;
    assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
    assert.deepEqual(ids, ["/token lookout-cli"]);
  } finally { await idp.close(); }
});
