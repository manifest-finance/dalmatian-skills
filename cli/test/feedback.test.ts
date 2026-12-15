import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { EXIT } from "../src/errors.js";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

test("feedback sends the type, message and context, and prints the reference", async () => {
  assert.equal(await ctx.lookout("feedback", "bug", "apply", "hangs", "--monitor", "Bridge paused", "--command", "lookout apply"), 0, ctx.err());
  assert.match(ctx.out(), /^recorded bug [0-9a-f]{32} for the Dalmatian team; thank you\n$/);
  const [f] = ctx.mock.state.teams.acme.feedback!;
  assert.equal(f.type, "bug");
  assert.equal(f.message, "apply hangs");
  assert.deepEqual(f.context, { client: "lookout-cli", monitor: "Bridge paused", command: "lookout apply" });

  assert.equal(await ctx.lookout("feedback", "feature", "a pause command", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.equal(r.type, "feature");
  assert.equal(r.id, ctx.mock.state.teams.acme.feedback![1].id);
});

test("--help after the -- terminator is a message, not a request for help (review 6252783163)", async () => {
  assert.equal(await ctx.lookout("feedback", "bug", "--team", "acme", "--", "--help"), 0, ctx.err());
  assert.match(ctx.out(), /^recorded bug [0-9a-f]{32} /);
  assert.deepEqual(ctx.mock.state.teams.acme.feedback!.map((f) => f.message), ["--help"]);
  assert.equal(await ctx.lookout("feedback", "bug", "-h", "--", "x"), 0);   // before the terminator it is still help
  assert.match(ctx.out(), /^usage: lookout feedback /);
  assert.equal(ctx.mock.state.teams.acme.feedback!.length, 1);
});

test("feedback checks its arguments before sending", async () => {
  for (const argv of [["feedback"], ["feedback", "bug"], ["feedback", "praise", "nice"], ["feedback", "bug", "  "]]) {
    assert.equal(await ctx.lookout(...argv), EXIT.usage, argv.join(" "));
  }
  assert.equal(ctx.mock.state.teams.acme.feedback!.length, 0);
});

test("feedback that carries a secret is refused, and the error does not repeat it", async () => {
  const secret = "https://discord.com/api/webhooks/123456789/" + "a".repeat(60);
  assert.equal(await ctx.lookout("feedback", "bug", `my channel ${secret} gets nothing`), EXIT.validation_failed);
  assert.match(ctx.err(), /Discord webhook URL/);
  assert.ok(!ctx.err().includes(secret));
  assert.equal(ctx.mock.state.teams.acme.feedback!.length, 0);
});

test("feedback to a team the caller is not in is not found", async () => {
  assert.equal(await ctx.lookout("feedback", "bug", "x", "--team", "globex"), EXIT.not_found);
});

test("feedback gap records a feature gap", async () => {
  assert.equal(await ctx.lookout("feedback", "gap", "Wanted: absence alerts", "--json"), 0, ctx.err());
  const r = JSON.parse(ctx.out());
  assert.equal(r.type, "gap");
  const [f] = ctx.mock.state.teams.acme.feedback!;
  assert.equal(f.type, "gap");
  assert.equal(f.message, "Wanted: absence alerts");
  assert.deepEqual(f.context, { client: "lookout-cli" });
});

test("top-level help lists gap among the feedback types", async () => {
  assert.equal(await ctx.lookout("--help"), 0, ctx.err());
  assert.match(ctx.out(), /feedback <bug\|feature\|feedback\|gap> "<message>"/);
});
