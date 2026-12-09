// The skills are prose an agent follows, so these check that the rules review 6233469237 asked for are written down.
// They guard against a rule being dropped, not that an agent obeys it; the scenarios under scenarios/ do that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Runs from dist/cli/test, so the repo root is three levels up.
const skill = (name: string) => readFileSync(fileURLToPath(new URL(`../../../skills/${name}/SKILL.md`, import.meta.url)), "utf8");

test("lookout-upgrade keeps the caller's --file or --team and confirms the team when none is given", () => {
  const s = skill("lookout-upgrade");
  assert.match(s, /same `--file <path>` if it used one/);
  assert.match(s, /otherwise the same `--team <slug>`/);
  assert.match(s, /run `lookout whoami --json`; with more than one team, ask which one/);
  for (const other of ["lookout-monitor", "lookout-tune"]) assert.match(skill(other), /`lookout-upgrade` skill with the same `--team` or `--file`/, other);
});

test("lookout-upgrade separates billing being off from an unknown outcome, and never assumes payment", () => {
  const s = skill("lookout-upgrade");
  assert.match(s, /`billing_disabled`/);
  assert.match(s, /`outcome_unknown`[^\n]*Never say nothing was charged/);
  assert.match(s, /`processing` means Stripe has not yet confirmed the upgrade, not that it was paid/);
});

test("lookout-upgrade never shows a pending link past its deadline", () => {
  assert.match(skill("lookout-upgrade"), /If `link_expired` is `true`[^\n]*never show that link/);
});

test("lookout-upgrade does not promise plan changes through the Billing Portal", () => {
  const s = skill("lookout-upgrade");
  assert.doesNotMatch(s, /different plan/);
  assert.match(s, /The portal does not change plans/);
});

test("lookout-feedback confirms before sending and keeps secrets out", () => {
  const s = skill("lookout-feedback");
  assert.match(s, /send only after a yes/);
  assert.match(s, /the team it is sent from, the type, the message, and any `--monitor` or `--command` value/);
  assert.match(s, /Never put a token, webhook URL, private key/);
  assert.match(s, /Transaction hashes, contract addresses/);
  for (const other of ["lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune", "lookout-upgrade"]) {
    assert.match(skill(other), /offer to report it with the `lookout-feedback` skill; send nothing unasked/, other);
  }
});

test("lookout-get-started routes every gate to a next step and never acts unasked", () => {
  const s = skill("lookout-get-started");
  // Val's onboarding: signed in, then `teams: []` with no guidance.
  assert.match(s, /\*\*No team\*\* \(`teams` is `\[\]`\)/);
  assert.match(s, /`lookout team join <code>`/);
  assert.match(s, /`lookout team create "<name>"`. Never create a team unasked, and never invent its name/);
  assert.match(s, /never write it into a file, commit, memory or another service, and do not repeat it back/);
  assert.match(s, /Never run `channel add` yourself and never ask for the secret/);
  assert.match(s, /follow the `lookout-monitor` skill with the same `--team <slug>`/);
  assert.match(s, /never writes monitors, runs `lookout plan` or runs `lookout apply`/);
  assert.match(s, /There is no test alert/);
  for (const code of ["2, `you are in no team yet`", "10", "11", "18", "19", "22"]) assert.ok(s.includes(`| ${code} |`), `exit ${code}`);
});

test("the other skills hand a person in no team to lookout-get-started", () => {
  for (const other of ["lookout-monitor", "lookout-tune"]) {
    assert.match(skill(other), /exits 2 saying `you are in no team yet`, hand over to the `lookout-get-started` skill/, other);
  }
  assert.match(skill("lookout-setup"), /If `teams` is `\[\]`[^\n]*follow step 3 of the `lookout-get-started` skill/);
  assert.match(skill("lookout-upgrade"), /with none, hand over to the `lookout-get-started` skill/);
});
