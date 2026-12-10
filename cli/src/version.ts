import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { LookoutError } from "./errors.js";
import type { Command } from "./main.js";

// Runs from dist/cli/src/version.js, so package.json is three levels up.
export const VERSION: string = (() => {
  try {
    const v = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch { return "0.0.0"; }
})();

export const INSTALL = "npm install -g github:manifest-finance/lookout-skills";

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:[-+].*)?$/;

/** Compares the major, minor and patch numbers of two versions: negative, zero or positive. A pre-release tag is ignored. */
export function compareVersions(a: string, b: string): number {
  const pa = SEMVER.exec(a), pb = SEMVER.exec(b);
  if (!pa || !pb) throw new LookoutError("usage", `not a version: ${pa ? b : a} (expected <major>.<minor>.<patch>)`);
  return [1, 2, 3].map((i) => Number(pa[i]) - Number(pb[i])).find((d) => d !== 0) ?? 0;
}

/**
 * The skills and this CLI ship from one repository but install separately (lookout-skills#31), so each skill runs
 * `lookout version --min <the version it was written for>` before driving the CLI. An older CLI fails here with the
 * reinstall command instead of failing later on a command or option it does not know.
 */
export function requireVersion(min: string, current: string = VERSION): void {
  if (compareVersions(current, min) < 0) {
    throw new LookoutError("usage",
      `this lookout CLI is ${current}, older than the ${min} these skills need: run \`${INSTALL}\`, then retry`,
      { version: current, min, install: INSTALL });
  }
}

export const version: Command = async (io, args, json) => {
  const { values, positionals } = parseArgs({ args, options: { min: { type: "string" } }, allowPositionals: true });
  if (positionals.length > 0) throw new LookoutError("usage", `unexpected argument: ${positionals[0]}`);
  if (values.min !== undefined) requireVersion(values.min);
  io.stdout(json ? JSON.stringify({ version: VERSION }) + "\n" : `lookout ${VERSION}\n`);
};
