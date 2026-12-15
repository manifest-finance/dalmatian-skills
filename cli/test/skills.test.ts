// The skills are prose an agent follows, so these check that the rules review 6233469237 asked for are written down.
// They guard against a rule being dropped, not that an agent obeys it; the scenarios under scenarios/ do that.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { atLeast } from "../src/version.js";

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

test("lookout-upgrade presents the plans and gets a yes to one before any checkout (lookout-api#102)", () => {
  const s = skill("lookout-upgrade");
  assert.match(s, /Run `lookout plans --json`\. Show the user every plan whose `purchasable` is `true`/);
  assert.match(s, /a `null` price means this deployment cannot price the plan yet: say "price not available", never guess one/);
  assert.match(s, /Go on only after the user says yes to that plan in this conversation\. Their earlier yes to upgrading is not this yes/);
  assert.match(s, /Run `lookout upgrade --plan <plan> --start --json` with the plan the user confirmed/);
  assert.match(s, /Never run `lookout upgrade` without `--plan`/);
  assert.match(s, /`plans_unavailable`: the CLI could not read the plans to check the one you passed, so no upgrade was started/);
  assert.doesNotMatch(s, /which buys `pro`, the only paid plan/);
});

test("lookout-upgrade never shows a pending link past its deadline", () => {
  assert.match(skill("lookout-upgrade"), /If `link_expired` is `true`[^\n]*never show that link/);
});

test("lookout-upgrade answers billing questions without starting an upgrade, and never promises renewal (lookout-api #71)", () => {
  const s = skill("lookout-upgrade");
  assert.match(s, /^description: '[^\n]*manage billing: cancel the subscription, change the card, see invoices or receipts, a failed payment/m);
  assert.match(s, /\*\*Billing questions, not an upgrade\.\*\*[^\n]*do not start an upgrade[^\n]*`lookout billing status --json`/);
  assert.match(s, /`current_period_end` is when the paid period ends, not a promise of renewal/);
  assert.match(s, /`past_due` means a renewal payment failed/);
  assert.match(s, /Never cancel or change anything yourself/);
  assert.doesNotMatch(s, /Billing is off on staging/);
  // Review 6252783163: the billing-question path reports the subscription, an omitted field is not "no subscription",
  // a 500 is not claimed to be setup alone, and a team token's next step works while LOOKOUT_TOKEN is set.
  assert.match(s, /\*\*Billing questions, not an upgrade\.\*\*[^\n]*report the team, its `plan` and `limit` and its `subscription` as step 8 says/);
  assert.match(s, /no `subscription` key at all means this deployment's API predates the field[^\n]*never that the team has no subscription/);
  assert.match(s, /the same answer when the deployment's portal is not set up and when a call to Stripe failed, so do not say which/);
  assert.doesNotMatch(s, /the portal is not set up on this deployment; say so and stop/);
  assert.match(s, /in a shell where `LOOKOUT_TOKEN` is not set, signed in with `lookout login`/);
  assert.match(s, /the team's past invoices stay in the portal/);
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
    const o = skill(other);
    assert.match(o, /When something fails that this skill cannot fix, offer to report it with the `lookout-feedback` skill; send nothing unasked\./, other);
    assert.match(o, /When the user wants something Dalmatian cannot do, record it as a feature gap as the `lookout-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line\./, other);
    assert.doesNotMatch(o, /or the user wants something Dalmatian cannot do, offer to report it/, other);
  }
});

test("lookout-feedback records a feature gap without asking, once, and tells the user (feature gaps design 2026-12-10)", () => {
  const s = skill("lookout-feedback");
  assert.match(s, /^description: '[^\n]*the user asked for something Dalmatian cannot do/m);
  assert.match(s, /^## Feature gaps$/m);
  assert.match(s, /lookout feedback gap "<message>"/);
  for (const line of ["Wanted: ", "Why not: ", "Offered instead: ", "Skill: "]) assert.ok(s.includes(line), line);
  assert.match(s, /Record it without asking/);
  assert.match(s, /I've noted this for the Dalmatian team as a missing feature\./);
  assert.match(s, /Once per request/);
  assert.match(s, /Not a gap:/);
  assert.match(s, /the first team `lookout whoami --json` lists/);
  assert.match(s, /A denied permission prompt is a no/);
  assert.match(s, /never push sign-in only to record a gap/);
  assert.match(s, /Never paste the conversation/);
  // Final review: an explicit refusal holds; a declined bug-report offer does not stop a gap.
  assert.match(s, /If the user asks you not to send anything to the Dalmatian team, record no gap for the rest of the conversation\./);
  assert.doesNotMatch(s, /The user said no to reporting it, so I will not record the gap/);
  // `lookout feedback gap` first shipped in 0.5.0: an older CLI passes the guard and then refuses the type.
  const min = /lookout version --min (\d+\.\d+\.\d+)/.exec(s)![1];
  assert.ok(atLeast(min, "0.5.0"), `the skill's CLI guard asks for ${min}, older than the first CLI with feedback gap`);
});

test("lookout-get-started routes every gate to a next step and never acts unasked", () => {
  const s = skill("lookout-get-started");
  // Val's onboarding: signed in, then `teams: []` with no guidance.
  assert.match(s, /\*\*No team\*\* \(`teams` is `\[\]`\)/);
  assert.match(s, /```sh\n {7}lookout team join\n {7}```/);
  assert.match(s, /do not run `lookout team join` yourself with the code as an argument/);
  assert.match(s, /`lookout team create "<name>"`. Never create a team unasked, and never invent its name/);
  assert.match(s, /Never read, ask for, echo or store a token, a webhook URL, a channel secret or an invite code/);
  // Alerts record a match, not a delivery; paused monitors never fire.
  assert.match(s, /Never say an alert reached a channel/);
  assert.match(s, /Report delivery as unconfirmed until they say it is/);
  assert.match(s, /\*\*Paused\.\*\*[^\n]*Do not tell the user to wait for a matching transaction/);
  assert.match(s, /No alerts in 7 days, active monitors/);
  assert.match(s, /\| 18, from `team invite` \|/);
  assert.match(s, /run `lookout pull --team <slug> --file <that directory>\/lookout\.<slug>\.yaml`/);
  assert.match(s, /\| 15 \(`local_changes`\) \|[^\n]*Never run `--force` from this flow and never ask the user to discard edits/);
  assert.match(s, /\*\*A write with an unclear outcome\.\*\*[^\n]*Run `lookout whoami --json` before anything else/);
  assert.match(s, /Never run `channel add` yourself and never ask for the secret/);
  assert.match(s, /follow the `lookout-monitor` skill with the same `--team <slug>`/);
  assert.match(s, /never writes monitors, runs `lookout plan` or runs `lookout apply`/);
  assert.match(s, /There is no test alert/);
  for (const code of ["1 (`internal`)", "2, `you are in no team yet`", "10", "11", "18, from `team create`", "18, from `plan` or `apply`", "19", "22"]) assert.ok(s.includes(`| ${code} |`), `exit ${code}`);
});

test("the other skills hand a person in no team to lookout-get-started", () => {
  for (const other of ["lookout-monitor", "lookout-tune"]) {
    assert.match(skill(other), /exits 2 saying `you are in no team yet`, hand over to the `lookout-get-started` skill/, other);
  }
  assert.match(skill("lookout-setup"), /If `teams` is `\[\]`[^\n]*follow step 3 of the `lookout-get-started` skill/);
  assert.match(skill("lookout-upgrade"), /with none, hand over to the `lookout-get-started` skill/);
});

test("every skill attributes its commands with LOOKOUT_SKILL set to its own name (lookout-api ADR-0013)", () => {
  for (const name of ["lookout-feedback", "lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune", "lookout-upgrade"]) {
    assert.match(skill(name), new RegExp(`Put \`LOOKOUT_SKILL=${name}\` in front of every \`lookout\` command`), name);
  }
});

test("lookout-get-started opens an account without a sign-in only under the opening rule, and says what it costs", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /Run `lookout signup` only when `lookout whoami --json` exits 10 with `not signed in`, no command in this conversation said the session ended or signed out, the user has not said they have a Dalmatian account and has not asked to sign in, and the request does not need a team that already exists/);
  assert.match(s, /Never run `lookout signup` a second time to get around a limit, and never to replace an account you cannot find/);
  assert.match(s, /I opened a Dalmatian account without a sign-in\. It holds 3 monitors\. If nobody claims it, its monitors stop after 14 days and it is deleted after 30, or after 24 hours if it has no monitor by then\. To keep it, claim it with `lookout claim`; I can start that whenever you want\./);
  assert.match(s, /Opening the account is not a yes to anything: no monitor goes live until the user has seen its plan and said yes/);
  assert.match(s, /`lookout claim --start`[^\n]*`lookout claim --wait`/);
  assert.match(s, /Show the link and code `lookout claim --start` printed, exactly as printed; you handle no other code or secret/);
  assert.match(s, /Claim only when the user asks, or says yes to your offer/);
  // An ended session has its own message (final review B15): that user is signed in, not given a new account.
  assert.doesNotMatch(s, /cannot tell them apart|covers both a new user and a person whose session ended/);
  assert.match(s, /Exit 10 with a message saying `your session ended` or `signed out`, or any exit 10 after a command in this conversation said so: the user had an account\.[^\n]*do not open a new account/);
  assert.match(s, /\| 10 \|[^\n]*`your session ended` or `signed out`: the user had an account[^\n]*sign in after `your session ended` or `signed out`/);
  assert.match(s, /If you already have a Dalmatian account, tell me and I will sign you in instead; this new account can then be claimed into yours with `lookout claim`, or left to expire\./);
  assert.ok(s.includes("| 24 |"), "exit 24");
  assert.match(s, /\| 24 \|[^\n]*`rate_limited`[^\n]*sign in[^\n]*never retry in a loop/i);
  assert.match(s, /The user wants alerts, so I will ask for the webhook/);
  assert.match(s, /The account is unclaimed, so I will sign the user in first/);
});

test("lookout-get-started and lookout-monitor make a channel optional and say what that costs", () => {
  for (const name of ["lookout-get-started", "lookout-monitor"]) {
    const s = skill(name);
    assert.match(s, /This monitor will run, but nobody is notified\. Its alerts are only visible when you ask me, which runs `lookout alerts`\. To be notified in Slack or Discord, run `lookout channel add <name> --type <type> --team <slug>` in a terminal on this same machine\./, name);
    assert.match(s, /Never run `channel add` yourself|never create one yourself/, name);
  }
  const m = skill("lookout-monitor");
  assert.match(m, /`channels: \[\]`/);
  assert.match(m, /ask which channel each severity goes to only when the team has at least one; with none, go straight to the no-channel text/);
  for (const name of ["lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune"]) {
    const s = skill(name);
    assert.doesNotMatch(s, /a monitor needs somewhere to send its alerts/, name);
    assert.doesNotMatch(s, /must add (a|one|an alert) channel|user must add one/i, name);
  }
  const readme = readFileSync(fileURLToPath(new URL("../../../README.md", import.meta.url)), "utf8");
  assert.doesNotMatch(readme, /in a team, an alert channel, a first monitor/);
  assert.doesNotMatch(readme, /asks you to add a channel/);
  assert.match(readme, /a channel is offered, not required/);
});

test("a plan refused at the limit on an unclaimed team offers the claim, not an upgrade", () => {
  for (const name of ["lookout-monitor", "lookout-tune", "lookout-upgrade"]) {
    const s = skill(name);
    assert.match(s, /`unclaimed`/, name);
    assert.match(s, /`lookout claim --start`[^\n]*`lookout claim --wait`/, name);
    assert.match(s, /limit is 10/, name);
    assert.match(s, /Show the link and code `lookout claim --start` printed, exactly as printed; you handle no other code or secret/, name);
    assert.match(s, /run `lookout claim --start` only after the user says yes to the claim/, name);
    assert.match(s, /A request to upgrade is a yes to upgrading, not to claiming: say the claim comes first and ask/, name);
    assert.match(s, /If the user declines the claim, stop: say the account stays at 3 monitors and they can ask to claim later\. Never offer an upgrade on an unclaimed team/, name);
  }
  assert.match(skill("lookout-upgrade"), /do not start a checkout/);
});

test("every skill mentions a claim deadline within 3 days, once per conversation, with the date", () => {
  for (const name of ["lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune", "lookout-upgrade", "lookout-feedback"]) {
    assert.match(skill(name), /When `lookout whoami --json` or `lookout status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date/, name);
  }
});

test("the deadline rule covers a claim date that has passed and an account about to be deleted", () => {
  for (const name of ["lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune", "lookout-upgrade", "lookout-feedback"]) {
    const s = skill(name);
    assert.match(s, /If `claim_by` has passed, say the monitors have stopped and that claiming starts them again/, name);
    assert.match(s, /If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed/, name);
  }
});

test("lookout-setup does not sign in to revive an expired unclaimed account", () => {
  assert.match(skill("lookout-setup"), /the stored sign-up token no longer reaches an account, that account is gone and signing in does not revive it: follow step 2 of the `lookout-get-started` skill, which tells the user and offers a new account/);
});

// Final review of the agent-signup branch, items B1 to B16 (skills side).
test("a gone unclaimed account is told to the user and a new one offered; signup.json is never deleted by the agent (B1, B13)", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /Exit 10 with a message saying the unclaimed account has expired, or that the stored sign-up token no longer reaches an account: the account opened without a sign-in is gone, with its monitors[^\n]*ask whether they want a new account opened without a sign-in\. Only on a yes, run `lookout signup`/);
  assert.match(s, /If it refuses \(exit 2\), show the user its message and the one before it, which names the file to remove, and let the user decide/);
  assert.match(s, /Never delete `signup\.json` yourself: it is where the CLI keeps the account opened without a sign-in\. If a message names it, show the message and let the user decide\./);
  assert.match(s, /\| 10 \|[^\n]*for a gone account, tell the user and offer a new one \|/);
  assert.doesNotMatch(s, /`lookout signup` is limited or the account is gone; I will run it again/);
});

test("whoami --json's unclaimed_team leads to a claim offer behind the same yes (B2)", () => {
  assert.match(skill("lookout-get-started"), /If the result has `unclaimed_team`, the user is signed in and an account opened without a sign-in is also waiting: say so once and offer the claim/);
  assert.match(skill("lookout-setup"), /If the result has `unclaimed_team`, an account opened without a sign-in is also waiting: say so once and offer the claim[^\n]*run `lookout claim --start` only after the user says yes to the claim/);
});

test("claiming on request has a way in: the get-started description names it (B3)", () => {
  assert.match(skill("lookout-get-started"), /^description: '[^\n]*asks to claim or keep an account opened without a sign-in/m);
});

test("one rule for exit 10: lookout-setup sends a new user to get-started step 2 and signs in an ended session (B4, B15)", () => {
  const s = skill("lookout-setup");
  assert.match(s, /Any other exit 10: if the user has said they have a Dalmatian account or asked to sign in, or the request that brought you here needs a team that already exists \([^)]*\), sign in with step 3; a new account has no such team\. Otherwise go to step 2 of the `lookout-get-started` skill, which opens an account without a sign-in, then come back to step 5 here\./);
  assert.match(s, /If it exits 10 with a message saying `your session ended` or `signed out`, or a command in this conversation exited 10 saying so, the user had an account: sign in with step 3/);
});

// Wave 2 of the agent-signup branch, items W1, W2, W5 and W6 (skills side).
test("a request that needs a team that already exists leads to sign-in, never to a new account (W5b)", () => {
  const needs = /an upgrade, billing, changing or removing an existing monitor, a team invite or join, feedback about an existing team/;
  for (const name of ["lookout-setup", "lookout-get-started"]) assert.match(skill(name), needs, name);
  assert.match(skill("lookout-get-started"), /when what they asked for needs a team that already exists \([^)]*\)[^\n]*follow steps 2 to 4 of the `lookout-setup` skill to sign in/);
  assert.match(skill("lookout-get-started"), /The user wants to upgrade, change a monitor or join a team, and `whoami` says `not signed in`; I will open an account\." \| That request needs a team that already exists/);
  for (const name of ["lookout-upgrade", "lookout-feedback"]) {
    assert.match(skill(name), /hand over to the `lookout-setup` skill[^\n]*tell it the request needs a team that already exists[^\n]*the user signs in, and no new account is opened/, name);
  }
});

test("an ended session or a logout is an account to sign in to; --new-account only on the user's request (W5a)", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /A session that ended says `your session ended`, and after `lookout logout` the CLI says `signed out`; each keeps saying so until the next sign-in/);
  assert.doesNotMatch(s, /after that the CLI has forgotten it/);
  assert.match(s, /Never pass `--new-account` unless the user asked for a second, separate account/);
});

test("an unclaimed account is offered Discord and Slack channels only (W1)", () => {
  for (const name of ["lookout-get-started", "lookout-setup"]) {
    assert.match(skill(name), /on a team whose plan is `unclaimed`, `discord` or `slack`: a `webhook` channel needs the account claimed/, name);
  }
});

test("a claim of an expired sign-up stops before any sign-in, and the skill does not say the user is signed in then (W6)", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /If `lookout claim --start` exits 11 saying the unclaimed account has expired and is deleted, it checked the stored sign-up before starting any sign-in: the user is not signed in by it/);
  assert.match(s, /\| 11, from `claim --start` or `claim --wait` \|[^\n]*If the message says the account has expired and is deleted, no sign-in was started/);
});

test("lookout-monitor says a monitor has no channel in its proposal, not in the plan (B5)", () => {
  const m = skill("lookout-monitor");
  assert.doesNotMatch(m, /plan the user approves shows `channels: \[\]`/);
  assert.match(m, /state in the proposal, for each such monitor, that it has no channel: `lookout plan` prints only `\+ create <name>`, not the channels/);
});

test("the upgrade-is-not-a-claim sentence sits in the unclaimed branch (B6)", () => {
  for (const name of ["lookout-monitor", "lookout-tune"]) {
    assert.match(skill(name), /If its plan is `unclaimed`[^\n]*A request to upgrade is a yes to upgrading, not to claiming: say the claim comes first and ask\.[^\n]*If the plan is not `unclaimed`, tell the user the limit and ask whether they want to upgrade the team's plan\. Never upgrade or claim unasked\./, name);
  }
});

test("get-started says what a claim keeps and restarts (B7) and matches the CLI's output (B9)", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /Claiming keeps the monitors, channels and alert history and starts stopped monitors again; it restores nothing of an account that was already deleted\./);
  assert.doesNotMatch(s, /do not promise what claiming restores|0 of 3 monitors|already tied to a signed-in person/);
  assert.match(s, /printed the team slug, `3 monitors` and the claim and deletion dates/);
  assert.match(s, /If it prints `claimed \.\.\.`, a sign-in was already stored, so it claimed the account at once with it/);
  assert.match(s, /\| Signed in \| <email; when it is empty, `unclaimed account` if a team's plan is `unclaimed`, otherwise `team token`> \|/);
  const readme = readFileSync(fileURLToPath(new URL("../../../README.md", import.meta.url)), "utf8");
  assert.doesNotMatch(readme, /0 of 3 monitors/);
});

test("a failed claim says what is true, names its command, and the claim's exit 18 has a row (B10)", () => {
  const s = skill("lookout-get-started");
  assert.match(s, /If `lookout claim --wait` exits 11 \(or `lookout claim --start` does, when it claimed at once\)[^\n]*The user is signed in now, the account was not claimed, and the stored sign-up is kept; while it has not expired, `lookout whoami --json` shows it under `unclaimed_team`/);
  assert.match(s, /\| 18, from `claim` \| The person has reached the limit of teams they may create[^\n]*deleting one of their teams frees a place\. Do not offer the claim again in this conversation \|/);
  assert.doesNotMatch(s, /ask whether (they have|the user has) (a Dalmatian account|an account) to sign in with/);
});

test("an unclaimed team is proposed no function monitors, and the README says so (B11)", () => {
  assert.match(skill("lookout-monitor"), /On a team whose plan is `unclaimed`[^\n]*propose only event and transaction monitors: the API refuses `functions` until the account is claimed\. If watching function calls is what the user needs, say it needs the account claimed and offer the claim/);
  const readme = readFileSync(fileURLToPath(new URL("../../../README.md", import.meta.url)), "utf8");
  assert.match(readme, /it cannot watch function calls \(plan and apply refuse a monitor with `functions`\)/);
});

test("an unclaimed account's user adds a channel in a terminal on this same machine (B16)", () => {
  for (const name of ["lookout-get-started", "lookout-setup", "lookout-monitor", "lookout-tune"]) {
    const s = skill(name);
    assert.match(s, /in a terminal on this same machine/, name);
    assert.doesNotMatch(s, /`lookout channel add[^`]*` in (your|their) own terminal|channel in their own terminal|`lookout channel add` in their own terminal/, name);
  }
});
