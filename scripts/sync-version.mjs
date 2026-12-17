#!/usr/bin/env node
// Stamps the package.json version into every place that must agree with it (dalmatian-skills#31):
//  - the CLI version guard in each skills/*/SKILL.md, between the cli-version-guard markers, so each skill requires
//    a CLI at least as new as the version it ships with;
//  - the plugin version in .claude-plugin/plugin.json and .claude-plugin/marketplace.json, and the extension version in
//    gemini-extension.json.
// package.json is the only place to change the version. `npm run compile` runs this script to write the files.
// With --check it writes nothing: it lists every file that differs from what it would write and exits 1, so
// `npm run check:dist` reports drift, committed or only in the working tree, without discarding local edits.
// Edit the guard text here, never in a SKILL.md.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const { version } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error(`package.json version ${version} is not <major>.<minor>.<patch>`);

const INSTALL = "npm install -g github:manifest-finance/dalmatian-skills";
const BEGIN = "<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->";
const END = "<!-- /cli-version-guard -->";
const block = `${BEGIN}
**CLI version.** These instructions assume \`dalmatian\` ${version} or later. Before any other \`dalmatian\` command, run \`dalmatian version --min ${version}\`. If it exits 0, go on. If \`dalmatian\` is not found, or this command fails for any reason (a CLI older than the check answers \`unknown command: version\`), run no other \`dalmatian\` command and stop. Tell the user: "Your dalmatian CLI is missing or older than these skills. Run \`${INSTALL}\` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
${END}`;

const check = process.argv.includes("--check");
const drifted = [];
const write = (path, next) => {
  if (readFileSync(path, "utf8") === next) {
    // already in sync
  } else if (check) {
    drifted.push(path.slice(root.length));
  } else {
    writeFileSync(path, next); console.log(`sync-version: updated ${path.slice(root.length)}`);
  }
};

const skillsDir = join(root, "skills");
for (const name of readdirSync(skillsDir)) {
  const path = join(skillsDir, name, "SKILL.md");
  const text = readFileSync(path, "utf8");
  const start = text.indexOf(BEGIN), end = text.indexOf(END);
  if (start === -1 || end === -1 || end < start) throw new Error(`${path} has no cli-version-guard block; add the two marker lines after its Usage attribution paragraph`);
  write(path, text.slice(0, start) + block + text.slice(end + END.length));
}

// A textual replacement keeps each file's own layout; there is exactly one version field per entry.
for (const file of [".claude-plugin/plugin.json", ".claude-plugin/marketplace.json", "gemini-extension.json"]) {
  const path = join(root, file);
  const text = readFileSync(path, "utf8");
  if (!/"version": "[^"]*"/.test(text)) throw new Error(`${path} has no "version" field`);
  write(path, text.replace(/"version": "[^"]*"/g, `"version": "${version}"`));
}

if (drifted.length > 0) {
  console.error(`sync-version: out of sync with package.json version ${version}:\n${drifted.map((p) => `  ${p}`).join("\n")}\nrun \`npm run compile\` and commit the result`);
  process.exitCode = 1;
}
