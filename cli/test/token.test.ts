import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

const TOKEN = /^lkt_[0-9a-f]{32}_[A-Za-z0-9_-]{43}$/;

test("token issue prints only the token on stdout, and the notes on stderr", async () => {
  assert.equal(await ctx.dalmatian("token", "issue", "github-actions", "--expires-in-days", "30"), 0, ctx.err());
  const value = ctx.out().trim();
  assert.match(value, TOKEN);
  assert.match(ctx.err(), /issued token github-actions \(id [0-9a-f]{32}\)/);
  assert.match(ctx.err(), /not shown again/);
  assert.ok(!ctx.err().includes(value));

  // The issued token works as DALMATIAN_TOKEN, for its team.
  ctx.io.env.DALMATIAN_TOKEN = value;
  assert.equal(await ctx.dalmatian("whoami", "--json"), 0, ctx.err());
  assert.deepEqual(JSON.parse(ctx.out()).teams.map((t: any) => t.slug), ["acme"]);
});

test("token issue --json prints the whole response once", async () => {
  assert.equal(await ctx.dalmatian("token", "issue", "ci", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.match(r.token, TOKEN);
  assert.equal(r.name, "ci");
  assert.equal(r.created_by, "user_1");
});

test("token list shows ids, names and expiry, never the token", async () => {
  assert.equal(await ctx.dalmatian("token", "list"), 0);
  assert.equal(ctx.out(), "no tokens\n");
  await ctx.dalmatian("token", "issue", "ci");
  const value = ctx.out().trim();
  assert.equal(await ctx.dalmatian("token", "list"), 0);
  assert.match(ctx.out(), /^[0-9a-f]{32}  ci\s+expires \d{4}-\d{2}-\d{2}  by user_1\n$/);
  assert.ok(!ctx.out().includes(value));
  assert.equal(await ctx.dalmatian("token", "list", "--json"), 0);
  assert.equal(JSON.parse(ctx.out()).tokens.length, 1);
});

test("token revoke stops the token at once; an unknown id is not found", async () => {
  await ctx.dalmatian("token", "issue", "ci", "--json");
  const { id, token } = JSON.parse(ctx.out());
  assert.equal(await ctx.dalmatian("token", "revoke", id), 0, ctx.err());
  assert.equal(ctx.out(), `revoked token ${id}\n`);
  ctx.io.env.DALMATIAN_TOKEN = token;
  assert.equal(await ctx.dalmatian("whoami"), EXIT.unauthorized);
  delete ctx.io.env.DALMATIAN_TOKEN;
  assert.equal(await ctx.dalmatian("token", "revoke", id), EXIT.not_found);
});

test("a team token cannot manage tokens", async () => {
  await ctx.dalmatian("token", "issue", "ci", "--json");
  ctx.io.env.DALMATIAN_TOKEN = JSON.parse(ctx.out()).token;
  assert.equal(await ctx.dalmatian("token", "list"), EXIT.validation_failed);
  assert.match(ctx.err(), /team tokens cannot/);
});

test("usage errors: no subcommand, no name, a bad --expires-in-days", async () => {
  for (const argv of [["token"], ["token", "issue"], ["token", "issue", "a", "b"], ["token", "revoke"],
    ["token", "issue", "ci", "--expires-in-days", "0"], ["token", "issue", "ci", "--expires-in-days", "1.5"]]) {
    assert.equal(await ctx.dalmatian(...argv), EXIT.usage, argv.join(" "));
  }
  // The server keeps the range: 366 days is a validation failure.
  assert.equal(await ctx.dalmatian("token", "issue", "ci", "--expires-in-days", "366"), EXIT.validation_failed);
});

test("token list strips control characters from what the server sends", async () => {
  await ctx.dalmatian("token", "issue", "ci", "--json");
  const id = JSON.parse(ctx.out()).id;
  // The API refuses such a name, so rewrite the response to stand in for a hostile or broken server.
  const real = globalThis.fetch;
  globalThis.fetch = (async (...a: Parameters<typeof fetch>) => {
    const res = await real(...a);
    if (!String(a[0]).endsWith("/tokens")) return res;
    const body = await res.json() as any;
    body.tokens[0].name = "evil\u001b]52;c;aGk=\u0007name";
    return new Response(JSON.stringify(body), { status: res.status, headers: { "content-type": "application/json" } });
  }) as typeof fetch;
  try {
    assert.equal(await ctx.dalmatian("token", "list"), 0, ctx.err());
  } finally { globalThis.fetch = real; }
  assert.ok(!/[\u0000-\u001f\u007f-\u009f]/.test(ctx.out().replace(/\n$/, "")));
  assert.match(ctx.out(), new RegExp(`^${id}  evil\\]52;c;aGk=name`));
});

test("token revoke refuses a value that is not a token id, and never prints it", async () => {
  await ctx.dalmatian("token", "issue", "ci", "--json");
  const { id, token } = JSON.parse(ctx.out());
  for (const arg of [token, id.toUpperCase(), id.slice(1), `${id}x`, "../me", "..", "."]) {
    assert.equal(await ctx.dalmatian("token", "revoke", arg), EXIT.usage, arg);
    assert.match(ctx.err(), /32-character hex id/);
    assert.ok(!ctx.err().includes(arg) && !ctx.out().includes(arg), "the argument is echoed");
  }
  // The token was not revoked by any of those.
  ctx.io.env.DALMATIAN_TOKEN = token;
  assert.equal(await ctx.dalmatian("whoami"), 0, ctx.err());
});
