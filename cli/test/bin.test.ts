import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT } from "../src/errors.js";
import { setup, signIn, type Ctx } from "./helpers.js";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const bin = join(root, "dist", "cli", "src", "bin.js");

// The mock lives in this process, so the child must not block it: run asynchronously.
const runBin = (ctx: Ctx, args: string[], o: { token?: string; cwd?: string; stdin?: string; stopEarly?: boolean } = {}) =>
  new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
    const env = { PATH: process.env.PATH, XDG_CONFIG_HOME: ctx.configHome, DALMATIAN_API_URL: ctx.mock.url, DALMATIAN_CLIENT_ID: "dalmatian-cli", ...(o.token ? { DALMATIAN_TOKEN: o.token } : {}) };
    const p = spawn("node", [bin, ...args], { env, cwd: o.cwd });
    let stdout = "", stderr = "";
    p.stdout.setEncoding("utf8").on("data", (d) => { stdout += d; if (o.stopEarly) p.stdout.destroy(); });   // like `| head -c`
    p.stderr.setEncoding("utf8").on("data", (d) => { stderr += d; });
    p.on("close", (status) => ok({ status, stdout, stderr }));
    if (o.stdin !== undefined) p.stdin.end(o.stdin);
  });

test("the binary prints help and exits 0", () => {
  const r = spawnSync("node", [bin, "--help"], { encoding: "utf8" });
  assert.equal(r.status, 0);
  assert.match(r.stdout, /channel add/);
});

test("in a fresh shell with no DALMATIAN_* variables, whoami is signed out (exit 10), not a usage error", () => {
  const configHome = mkdtempSync(join(tmpdir(), "dalmatian-fresh-"));
  try {
    // whoami with no credentials fails before any request, so this reaches no network.
    const r = spawnSync("node", [bin, "whoami"], { encoding: "utf8", env: { PATH: process.env.PATH, XDG_CONFIG_HOME: configHome } });
    assert.equal(r.status, EXIT.unauthorized, r.stderr);
    assert.match(r.stderr, /not signed in/);
  } finally { rmSync(configHome, { recursive: true, force: true }); }
});

test("channel add from a non-terminal refuses and asks the user to run it", async () => {
  const ctx = await setup(); signIn(ctx);
  try {
    const r = await runBin(ctx, ["channel", "add", "ops", "--type", "slack"], { stdin: "secret\n" });
    assert.equal(r.status, EXIT.usage); assert.match(r.stderr, /yourself in a terminal/);
    assert.ok(!r.stderr.includes("secret\n"));
    assert.ok(!ctx.mock.state.teams.acme.channels.some((c) => c.name === "ops"));
  } finally { await ctx.close(); }
});

test("--json output read through a pipe is complete, and a reader that stops early ends it quietly", async () => {
  const ctx = await setup();
  try {
    const n = 1000, summary = "x".repeat(300);
    ctx.mock.state.teams.acme.alerts = Array.from({ length: n }, (_, i) => ({
      id: String(i), monitor: "A", severity: "HIGH" as const, at: new Date(Date.now() - i * 60_000).toISOString(),
      network: "ethereum_mainnet", tx_hash: `0x${i.toString(16).padStart(64, "0")}`, summary,
    }));
    mkdirSync(ctx.cwd, { recursive: true });
    const dalmatian = (stopEarly: boolean) => runBin(ctx, ["alerts", "--team", "acme", "--since", "7d", "--json"], { token: "test-token", cwd: ctx.cwd, stopEarly });
    const r = await dalmatian(false);
    assert.equal(r.status, 0, r.stderr);
    assert.ok(r.stdout.length > 200_000, `only ${r.stdout.length} bytes`);
    assert.deepEqual(JSON.parse(r.stdout).alerts.map((a: { id: string }) => a.id), Array.from({ length: n }, (_, i) => String(i)));
    const early = await dalmatian(true);
    assert.equal(early.status, 0, early.stderr); assert.equal(early.stderr, "");
  } finally { await ctx.close(); }
});

test("the packed tarball installs and runs", { timeout: 300_000 }, () => {
  const tmp = mkdtempSync(join(tmpdir(), "dalmatian-pack-"));
  try {
    const packDir = join(tmp, "pack"), installDir = join(tmp, "install");
    for (const d of [packDir, installDir]) mkdirSync(d);
    const pack = spawnSync("npm", ["pack", "--pack-destination", packDir, "--silent"], { cwd: root, encoding: "utf8" });
    assert.equal(pack.status, 0, `npm pack failed: ${pack.stderr}`);
    const tgz = readdirSync(packDir).filter((f) => f.endsWith(".tgz"));
    assert.equal(tgz.length, 1, "expected one tarball");
    const init = spawnSync("npm", ["init", "-y"], { cwd: installDir, encoding: "utf8" });
    assert.equal(init.status, 0, `npm init failed: ${init.stderr}`);
    const inst = spawnSync("npm", ["install", "--no-audit", "--no-fund", join(packDir, tgz[0])], { cwd: installDir, encoding: "utf8" });
    assert.equal(inst.status, 0, `npm install of the tarball failed (the registry must be reachable for the yaml dependency): ${inst.stderr}`);
    const installed = join(installDir, "node_modules", ".bin", "dalmatian");
    assert.ok(existsSync(installed), "dalmatian bin was not linked");
    const r = spawnSync(installed, ["--help"], { encoding: "utf8" });
    assert.equal(r.status, 0, r.stderr);
    assert.match(r.stdout, /channel add/);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
