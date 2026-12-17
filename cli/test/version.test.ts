// dalmatian-skills#31: the skills and the CLI install separately, so each skill checks the CLI is at least the version
// it ships with before driving it. These cover both sides of that guard and that every skill pins the same minimum,
// taken from package.json.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { EXIT } from "../src/errors.js";
import { run, type Io } from "../src/main.js";
import { atLeast, INSTALL, requireVersion, VERSION } from "../src/version.js";

// Runs from dist/cli/test, so the repo root is three levels up.
const root = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const pkg = JSON.parse(readFileSync(join(root, "package.json"), "utf8")) as { version: string };
const bin = join(root, "dist", "cli", "src", "bin.js");

async function dalmatian(...argv: string[]) {
  let stdout = "", stderr = "";
  // No DALMATIAN_API_URL or credentials: the check must work before setup, and makes no request.
  const io: Io = {
    stdout: (s) => { stdout += s; }, stderr: (s) => { stderr += s; }, env: {}, cwd: root,
    promptSecret: async () => { throw new Error("no prompt"); }, sleep: async () => {},
  };
  const code = await run(argv, io);
  return { code, stdout, stderr };
}

test("the CLI reports the package.json version", async () => {
  assert.equal(VERSION, pkg.version);
  const r = await dalmatian("version");
  assert.equal(r.code, 0); assert.equal(r.stdout, `dalmatian ${pkg.version}\n`);
  assert.deepEqual(JSON.parse((await dalmatian("version", "--json")).stdout), { version: pkg.version });
  assert.equal((await dalmatian("--version")).stdout, `dalmatian ${pkg.version}\n`);
});

test("the current CLI passes the guard at its own version and at an older minimum", async () => {
  for (const min of [pkg.version, "0.1.0", "0.0.1"]) {
    const r = await dalmatian("version", "--min", min);
    assert.equal(r.code, 0, `${min}: ${r.stderr}`); assert.equal(r.stderr, "");
  }
});

test("a CLI older than the skills' minimum fails with the reinstall command", async () => {
  const [major] = pkg.version.split(".").map(Number);
  const r = await dalmatian("version", "--min", `${major + 1}.0.0`);
  assert.equal(r.code, EXIT.usage);
  assert.match(r.stderr, new RegExp(`older than the ${major + 1}\\.0\\.0 these skills need`));
  assert.ok(r.stderr.includes(INSTALL), r.stderr);
  assert.equal(r.stdout, "");
  // The same check against an older installed version, such as the Dec 7 0.1.0 build, with the current minimum.
  assert.throws(() => requireVersion(pkg.version, "0.1.0"), (e: Error) =>
    e.message === `this dalmatian CLI is 0.1.0, older than the ${pkg.version} these skills need: run \`${INSTALL}\`, then retry`);
  assert.doesNotThrow(() => requireVersion("0.2.0", "0.2.0"));
  assert.doesNotThrow(() => requireVersion("0.2.0", "0.10.0"));   // numeric, not string, order
});

test("the guard's JSON error names the versions and the install command", async () => {
  const r = await dalmatian("version", "--min", "999.0.0", "--json");
  assert.equal(r.code, EXIT.usage);
  assert.deepEqual(JSON.parse(r.stdout).error.details, { version: pkg.version, min: "999.0.0", install: INSTALL });
});

test("a malformed minimum is a usage error, not a pass", async () => {
  // Review 6272339149: `0.2.0-` was accepted. A minimum is a plain release; pre-release or build suffixes are refused too.
  for (const min of ["latest", "1.2", "", "0.2.0-", "0.2.0-rc.1", "0.2.0+build", "01.2.0", "0.2.0.1", " 0.2.0"]) {
    const r = await dalmatian("version", "--min", min);
    assert.equal(r.code, EXIT.usage, JSON.stringify(min)); assert.match(r.stderr, /not a release version/);
  }
});

test("the comparison follows SemVer precedence and fails closed on what it cannot parse", () => {
  // Review 6272339149: a pre-release of the minimum precedes it, so it is too old.
  for (const v of ["0.2.0-rc.1", "0.2.0-alpha", "0.2.0-0", "0.2.0-rc.1+build.5"]) assert.equal(atLeast(v, "0.2.0"), false, v);
  // A pre-release of a later version, and build metadata on the minimum itself, are new enough.
  for (const v of ["0.3.0-rc.1", "1.0.0-beta", "0.2.0+build.5", "0.2.1", "0.10.0", "1.0.0"]) assert.equal(atLeast(v, "0.2.0"), true, v);
  // Older releases, and anything that is not a well-formed SemVer version, are too old.
  for (const v of ["0.1.0", "0.1.9", "0.2.0-", "0.2.0-rc..1", "0.2.0-01", "0.2.0+", "0.2", "02.0.0", "v0.2.0", "0.2.0 ", "", "0.0.0", "unknown"]) {
    assert.equal(atLeast(v, "0.2.0"), false, JSON.stringify(v));
  }
  assert.throws(() => requireVersion("0.2.0", "0.2.0-rc.1"), /this dalmatian CLI is 0\.2\.0-rc\.1, older than the 0\.2\.0/);
  assert.throws(() => requireVersion("0.2.0", "garbage"), /older than the 0\.2\.0 these skills need/);
});

test("the installed binary runs the guard", () => {
  const ok = spawnSync("node", [bin, "version", "--min", pkg.version], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(ok.status, 0, ok.stderr); assert.equal(ok.stdout, `dalmatian ${pkg.version}\n`);
  const old = spawnSync("node", [bin, "version", "--min", "999.0.0"], { encoding: "utf8", env: { PATH: process.env.PATH } });
  assert.equal(old.status, EXIT.usage); assert.ok(old.stderr.includes(INSTALL), old.stderr);
});

test("every skill runs the guard first, pinned to the package.json version", () => {
  const skills = readdirSync(join(root, "skills"));
  assert.ok(skills.length >= 6, skills.join(", "));
  const blocks = new Set<string>();
  for (const name of skills) {
    const s = readFileSync(join(root, "skills", name, "SKILL.md"), "utf8");
    const block = /<!-- cli-version-guard:[^\n]*-->\n([\s\S]*?)\n<!-- \/cli-version-guard -->/.exec(s);
    assert.ok(block, `${name} has no cli-version-guard block`);
    blocks.add(block[1]);
    assert.ok(block[1].includes(`run \`dalmatian version --min ${pkg.version}\``), name);
    assert.ok(block[1].includes(`Run \`${INSTALL}\``), name);
    assert.match(block[1], /run no other `dalmatian` command and stop/, name);
    assert.match(block[1], /Do not work around it/, name);
    // The guard comes before the first command the skill runs.
    const firstCommand = s.search(/\n\d+\. \*\*/);
    assert.ok(firstCommand === -1 || block.index < firstCommand, `${name}: the guard must precede the flow`);
  }
  assert.equal(blocks.size, 1, "every skill carries the same generated guard");
});

test("the plugin manifests carry the package.json version", () => {
  const plugin = JSON.parse(readFileSync(join(root, ".claude-plugin", "plugin.json"), "utf8"));
  const market = JSON.parse(readFileSync(join(root, ".claude-plugin", "marketplace.json"), "utf8"));
  assert.equal(plugin.version, pkg.version);
  for (const p of market.plugins) assert.equal(p.version, pkg.version, p.name);
});

// Review 6272339149: check:dist used to run the writing sync, which repaired drift in the working tree and passed.
// `--check` must report drift and leave the file as it was.
test("sync-version --check reports a drifted guard and keeps the local edit", () => {
  const tmp = mkdtempSync(join(tmpdir(), "dalmatian-sync-"));
  try {
    for (const dir of ["package.json", "skills", ".claude-plugin", "gemini-extension.json", "scripts"]) cpSync(join(root, dir), join(tmp, dir), { recursive: true });
    const script = join(tmp, "scripts", "sync-version.mjs");
    const clean = spawnSync("node", [script, "--check"], { encoding: "utf8" });
    assert.equal(clean.status, 0, clean.stderr); assert.equal(clean.stdout + clean.stderr, "");

    const skillPath = join(tmp, "skills", "dalmatian-tune", "SKILL.md");
    const drifted = readFileSync(skillPath, "utf8").replaceAll(`--min ${pkg.version}`, "--min 0.1.0");
    writeFileSync(skillPath, drifted);
    const plugin = join(tmp, ".claude-plugin", "plugin.json");
    writeFileSync(plugin, readFileSync(plugin, "utf8").replace(`"version": "${pkg.version}"`, `"version": "0.0.9"`));
    const extension = join(tmp, "gemini-extension.json");
    writeFileSync(extension, readFileSync(extension, "utf8").replace(`"version": "${pkg.version}"`, `"version": "0.0.9"`));
    const r = spawnSync("node", [script, "--check"], { encoding: "utf8" });
    assert.equal(r.status, 1);
    assert.match(r.stderr, /skills\/dalmatian-tune\/SKILL\.md/); assert.match(r.stderr, /\.claude-plugin\/plugin\.json/); assert.match(r.stderr, /gemini-extension\.json/);
    assert.doesNotMatch(r.stderr, /dalmatian-monitor/);
    assert.equal(readFileSync(skillPath, "utf8"), drifted, "--check must not rewrite the file");

    // Without --check the same script repairs it, as `npm run compile` does.
    assert.equal(spawnSync("node", [script], { encoding: "utf8" }).status, 0);
    assert.equal(spawnSync("node", [script, "--check"], { encoding: "utf8" }).status, 0);
  } finally { rmSync(tmp, { recursive: true, force: true }); }
});
