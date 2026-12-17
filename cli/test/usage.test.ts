// Usage attribution (lookout-api ADR-0013, section 6): every API call names the client, the command and the skill.
import { test, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { CLIENT, commandName } from "../src/usage.js";
import { setup, signIn, type Ctx } from "./helpers.js";

let ctx: Ctx;
beforeEach(async () => { ctx = await setup(); signIn(ctx); });
afterEach(async () => { await ctx.close(); });

// Runs from dist/cli/test, so the repo root is three levels up.
const pkg = JSON.parse(readFileSync(fileURLToPath(new URL("../../../package.json", import.meta.url)), "utf8"));

test("the client is cli/<the package version>", () => {
  assert.equal(CLIENT, `cli/${pkg.version}`);
});

test("a command's name is the command and a known subcommand, never an argument", () => {
  assert.equal(commandName("plan", ["--team", "acme"]), "plan");
  assert.equal(commandName("token", ["issue", "github-actions"]), "token issue");
  assert.equal(commandName("team", ["join", "lki_secret"]), "team join");
  assert.equal(commandName("upgrade", ["--plan", "pro"]), "upgrade");
  assert.equal(commandName("upgrade", ["status", "--wait"]), "upgrade status");
  assert.equal(commandName("feedback", ["bug", "it broke"]), "feedback");
  assert.equal(commandName("channel", ["frobnicate"]), "channel");
});

test("every call carries the client and the command, and the skill from DALMATIAN_SKILL", async () => {
  assert.equal(await ctx.dalmatian("token", "issue", "ci"), 0, ctx.err());
  assert.deepEqual(ctx.mock.usage.at(-1), { method: "POST", template: "/v1/teams/{team}/tokens", client: CLIENT, command: "token issue" });

  ctx.io.env.DALMATIAN_SKILL = "dalmatian-monitor";
  assert.equal(await ctx.dalmatian("status", "--team", "acme"), 0, ctx.err());
  assert.deepEqual(ctx.mock.usage.at(-1), { method: "GET", template: "/v1/teams/{team}/status", client: CLIENT, command: "status", skill: "dalmatian-monitor" });
});

test("a malformed DALMATIAN_SKILL is left out, and the command still runs", async () => {
  ctx.io.env.DALMATIAN_SKILL = "Dalmatian Monitor\r\nx-evil: 1";
  assert.equal(await ctx.dalmatian("status", "--team", "acme"), 0, ctx.err());
  assert.equal(ctx.mock.usage.at(-1)?.skill, undefined);
  assert.equal(ctx.mock.usage.at(-1)?.command, "status");
});

test("no argument a person typed reaches the headers", async () => {
  assert.equal(await ctx.dalmatian("feedback", "bug", "the plan output is confusing", "--team", "acme"), 0, ctx.err());
  const seen = JSON.stringify(ctx.mock.usage.at(-1));
  assert.ok(!seen.includes("confusing") && !seen.includes("acme"), seen);
});
