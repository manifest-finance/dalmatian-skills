import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { DalmatianError } from "./errors.js";
import type { Command } from "./main.js";

// Runs from dist/cli/src/version.js, so package.json is three levels up.
export const VERSION: string = (() => {
  try {
    const v = JSON.parse(readFileSync(new URL("../../../package.json", import.meta.url), "utf8")).version;
    return typeof v === "string" ? v : "0.0.0";
  } catch { return "0.0.0"; }
})();

export const INSTALL = "npm install -g github:manifest-finance/dalmatian-skills";

// A minimum is a release, MAJOR.MINOR.PATCH with no pre-release or build suffix: package.json, its only source, is
// held to that by scripts/sync-version.mjs. Anything else is refused rather than guessed at.
const RELEASE = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
// The installed version may carry a SemVer pre-release and build suffix, written exactly as SemVer 2.0.0 allows.
const IDENT = "(?:0|[1-9]\\d*|\\d*[A-Za-z-][0-9A-Za-z-]*)";
const INSTALLED = new RegExp(`^(0|[1-9]\\d*)\\.(0|[1-9]\\d*)\\.(0|[1-9]\\d*)(-${IDENT}(?:\\.${IDENT})*)?(?:\\+[0-9A-Za-z-]+(?:\\.[0-9A-Za-z-]+)*)?$`);

/**
 * Whether the installed version is at least the minimum release, by SemVer precedence. It fails closed: an installed
 * version it cannot parse is too old, and so is a pre-release of the minimum itself (0.2.0-rc.1 precedes 0.2.0),
 * while a pre-release of a later version (0.3.0-rc.1) is newer. A malformed minimum is a usage error.
 */
export function atLeast(current: string, min: string): boolean {
  const m = RELEASE.exec(min);
  if (!m) throw new DalmatianError("usage", `not a release version: ${min} (expected <major>.<minor>.<patch>, such as 0.2.0)`);
  const c = INSTALLED.exec(current);
  if (!c) return false;
  const d = [1, 2, 3].map((i) => Number(c[i]) - Number(m[i])).find((x) => x !== 0) ?? 0;
  return d > 0 || (d === 0 && c[4] === undefined);
}

/**
 * The skills and this CLI ship from one repository but install separately (dalmatian-skills#31), so each skill runs
 * `dalmatian version --min <the version it was written for>` before driving the CLI. An older CLI fails here with the
 * reinstall command instead of failing later on a command or option it does not know.
 */
export function requireVersion(min: string, current: string = VERSION): void {
  if (!atLeast(current, min)) {
    throw new DalmatianError("usage",
      `this dalmatian CLI is ${current}, older than the ${min} these skills need: run \`${INSTALL}\`, then retry`,
      { version: current, min, install: INSTALL });
  }
}

export const version: Command = async (io, args, json) => {
  const { values, positionals } = parseArgs({ args, options: { min: { type: "string" } }, allowPositionals: true });
  if (positionals.length > 0) throw new DalmatianError("usage", `unexpected argument: ${positionals[0]}`);
  if (values.min !== undefined) requireVersion(values.min);
  io.stdout(json ? JSON.stringify({ version: VERSION }) + "\n" : `dalmatian ${VERSION}\n`);
};
