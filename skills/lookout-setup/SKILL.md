---
name: lookout-setup
description: Use on first use of Dalmatian (formerly Lookout) in a repository, when the lookout command is missing, or when any lookout command fails with "unauthorized" (exit status 10) or with a message naming LOOKOUT_API_URL (exit status 2). For a new user's guided walkthrough to a first monitor, use lookout-get-started.
---

# Dalmatian setup

Monitors go live when applied and nobody at Manifest reviews them first, so setup never writes monitors or runs `lookout plan` or `lookout apply`. Monitors are chosen with the `lookout-monitor` skill, which asks the user before applying.

**Usage attribution.** Put `LOOKOUT_SKILL=lookout-setup` in front of every `lookout` command you run for this skill, for example `LOOKOUT_SKILL=lookout-setup lookout whoami --json`. It tells the Dalmatian operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `lookout` 0.6.0 or later. Before any other `lookout` command, run `lookout version --min 0.6.0`. If it exits 0, go on. If `lookout` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `lookout` command and stop. Tell the user: "Your lookout CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/lookout-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

If another Dalmatian skill sent you here because a command exited 10, or exited 2 naming `LOOKOUT_API_URL`, stop as soon as `lookout whoami` or `lookout login --wait` succeeds, go back to that skill and rerun the command that failed, keeping every change that step 2 agreed with the user: a `LOOKOUT_API_URL` set, or `LOOKOUT_TOKEN`, `LOOKOUT_API_URL` or both removed (`env -u ...`).

## Flow

1. **CLI.** Run the CLI version check above. If `lookout` is not found or is too old, give the user this command (it needs Node 20 or later) and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/lookout-skills
   ```

2. **Signed in?** Run `lookout whoami`. If it succeeds, go to step 5. `lookout` needs no configuration: it uses the staging API unless `LOOKOUT_API_URL` is set. If it exits 2 with a message naming `LOOKOUT_API_URL`, show the user the message, never guess a URL, and handle it by what the message says:
   - `LOOKOUT_TOKEN is set but LOOKOUT_API_URL is not`: the environment holds a bearer token, and the CLI never sends one to the default API. Signing in does not help while the token is set, so ask the user which they want. Either they give the URL of the API that issued the token: set `LOOKOUT_API_URL` to it for every later `lookout` command and run step 2 again. Or they agree to stop using the token: only with that consent, run every later `lookout` command without it (`env -u LOOKOUT_TOKEN lookout ...`), which uses the staging API and a device login, and run step 2 again. Never drop the token without their consent; if they want neither, stop.
   - `LOOKOUT_API_URL must be https ...`: the variable is set to a URL the CLI refuses, and the CLI checks it before anything else, so it must be corrected or removed. Ask for a corrected URL, or whether to drop it and use the default staging API, and run every later `lookout` command with their answer: the corrected `LOOKOUT_API_URL`, or `env -u LOOKOUT_API_URL lookout ...`. If `LOOKOUT_TOKEN` is also set, the default API never receives it, so the staging choice means dropping both: only with the user's consent to stop using the token, run every later `lookout` command as `env -u LOOKOUT_TOKEN -u LOOKOUT_API_URL lookout ...`, which uses a device login. Then run step 2 again.

   If it exits 10 with a message naming `LOOKOUT_TOKEN`, tell the user that the token in their environment was rejected and stop: signing in does not replace it. If it exits 10 with a message saying the unclaimed account has expired, or that the stored sign-up token no longer reaches an account, that account is gone and signing in does not revive it: follow step 2 of the `lookout-get-started` skill, which tells the user and offers a new account. If it exits 10 with a message saying `your session ended` or `signed out`, or a command in this conversation exited 10 saying so, the user had an account: sign in with step 3. If it exits 10 with a message saying `different API`, a session or an account is stored for another API: sign in with step 3. Any other exit 10: if the user has said they have a Dalmatian account or asked to sign in, or the request that brought you here needs a team that already exists (an upgrade, billing, changing or removing an existing monitor, a team invite or join, feedback about an existing team), sign in with step 3; a new account has no such team. Otherwise go to step 2 of the `lookout-get-started` skill, which opens an account without a sign-in, then come back to step 5 here. A team whose plan is `unclaimed` belongs to an account opened without a sign-in; it is signed in enough for the steps below, and sign-in is only for claiming it (`lookout-get-started`).
3. **Start the login.** Run `lookout login --start --json`. Do not run plain `lookout login`: it waits for the confirmation before you can show the code. The CLI takes the client id from the API. If it exits 2 with a message naming `LOOKOUT_CLIENT_ID`, the API names no client id (a deployment from before it did): ask the user for the value, never guess one, set `LOOKOUT_CLIENT_ID` for every later `lookout` command and run step 3 again. Call the URL to open `verification_uri_complete`, or `verification_uri` when that is absent.
4. **Show the code and wait.** The user must see the URL and the code in the last message of your turn; text you write before a command can be hidden or shortened while the command runs, so never wait in the foreground. Try to open the URL in the user's browser (`open` on macOS, `xdg-open` on Linux) and ignore a failure. Then:
   - If you can start a command in the background and are told when it ends, start `lookout login --wait` that way and end your turn with the message below, adding that you will carry on by yourself once they confirm. When you are told it ended, read its result and continue.
   - Otherwise end your turn with the message below, ask the user to reply once they have confirmed, and run `lookout login --wait` when they do.

   ```text
   Open: <URL>
   Code: <user_code>
   ```

   `lookout login --wait` returns as soon as the user confirms, or fails when the code expires. If it fails, tell the user what its message says, such as denied or expired, and offer to start again from step 3. If the sign-in page did not accept the user's email, or the login was denied when the user did not deny it, sign-in is limited to people the Dalmatian operators have added: tell the user to ask whoever runs their Dalmatian deployment to add their email address, and stop.
5. **Team.** Run `lookout whoami --json`. Its `teams` list gives each team's `slug`, `plan` and monitor usage, where a `limit` of `null` means unlimited; read them from there, because the plain output has no column headings and a plan name is easily taken for a second team. If the result has `unclaimed_team`, an account opened without a sign-in is also waiting: say so once and offer the claim, as the "Claim the account" section of the `lookout-get-started` skill does; run `lookout claim --start` only after the user says yes to the claim. If it lists several teams and there is no `lookout.yaml`, ask which team; never pick one. If `teams` is `[]`, the user is signed in but in no team yet, and every later step would fail: follow step 3 of the `lookout-get-started` skill, which offers to join a team with an invite code or create one, then run step 5 again. Never create or join a team unasked.
6. **Pull.** Run `lookout pull`, with `--team <slug>` if you asked in step 5. With `--team`, this writes `lookout.<slug>.yaml`; pass the same `--team` to the `channel` and `status` commands in steps 7 and 8 so they act on that team. If it exits 15 (`local_changes`), show the user the differences it lists and ask before running `lookout pull --force`, which overwrites their local edits. If they decline, keep the file, tell them it differs from the server, and go on to step 7.
7. **Channels.** Run `lookout channel list` (with the same `--team` as step 6). If it prints `no channels`, ask the user to run `lookout channel add <name> --type <type>` in a terminal on this same machine, where this CLI keeps the account, with a channel type from `lookout schema` (on a team whose plan is `unclaimed`, `discord` or `slack`: a `webhook` channel needs the account claimed), then wait for them and list again. A channel is optional: if the user does not want one now, go on, and `lookout-monitor` says what that means. Never run `channel add` yourself: it prompts for the secret and refuses to run without a terminal.
8. **Where things stand.** Run `lookout status` (with the same `--team` as step 6). If the team has no monitors, skip the rest of this step. Otherwise look in the repository's deployment files, and in the latest broadcast log of each network, for deployed contract addresses and note which of them no monitor in the pulled file watches. A monitor watches a contract when its `network` is the contract's and its `address` or `addresses` holds the contract's address; compare addresses without regard to letter case, because the server stores them in lower case. Only match addresses: do not read ABIs, choose monitors or run `lookout plan` here.
9. **Report.** End your turn with this report. Fill every row from the commands you ran; write `none` for a missing value, never leave a row out.

   ```markdown
   **Dalmatian is ready**

   | | |
   | --- | --- |
   | Signed in | <email from step 5; when it is empty, `unclaimed account` if a team's plan is `unclaimed`, otherwise `team token`> |
   | Team | <slug> (plan <plan>) |
   | Monitors | <N> of <M> used: <a> active, <p> paused, <r> not running |
   | Last alert | <time and monitor from `lookout status`, or none> |
   | Channels | <name (type), ...> |
   | Monitor file | <the file pull wrote, e.g. lookout.yaml or lookout.<slug>.yaml>: <pulled, or kept with local edits>, <K> monitors |

   **Next**
   1. <the most useful next step, with what to say or run>
   ```

   Under `Next`, list at most three steps, most urgent first, of these kinds only:
   - something only the user can do, such as adding a channel they did not add in step 7, with the exact command;
   - local edits in the pulled monitor file that `lookout pull` reported and the user kept: offer to review them;
   - a monitor that is not running: offer to look at why with the `lookout-tune` skill;
   - contracts in this repository that no monitor watches, by name and address: offer to propose monitors for them with the `lookout-monitor` skill;
   - the team uses every monitor its plan allows (`current` equals `limit` in step 5): say so, and offer an upgrade with the `lookout-upgrade` skill, which offers the claim first when the plan is `unclaimed`;
   - when none of these apply and the team has no monitors, offer to choose monitors with `lookout-monitor`.

   Offer a skill only when it is available; otherwise name the monitor or the contracts without the offer. If no step applies, write `none` under `Next`. Do not start any of the steps.

   If you keep notes or memory across sessions and they say what the user was last doing with Dalmatian in this repository, add one line `Last time: <what>` above `Next`; never guess it.

   Add nothing else to the report: no list of the monitors, and no remarks on monitors for contracts outside this repository, which belong to the team and are not stale.

## Rules

- Never read, ask for or echo a token or webhook URL; the CLI stores credentials itself.
- When `lookout whoami --json` or `lookout status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date: the account is unclaimed and its monitors stop that day unless it is claimed with `lookout claim`. If `claim_by` has passed, say the monitors have stopped and that claiming starts them again. If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed.
- Never claim the repository is monitored, safe or fully covered, or that Dalmatian responds automatically.
- When something fails that this skill cannot fix, offer to report it with the `lookout-feedback` skill; send nothing unasked. When the user wants something Dalmatian cannot do, record it as a feature gap as the `lookout-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user asked to set up Dalmatian, so writing and applying monitors is part of it." | End with the report in step 9. Monitors are chosen in `lookout-monitor`, which shows the plan and waits for a yes. |
