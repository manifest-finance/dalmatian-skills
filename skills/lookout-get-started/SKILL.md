---
name: lookout-get-started
description: 'Use when someone is new to Manifest Lookout or asks to get started: "set up Lookout for me", "get me started with Lookout", "how do I start monitoring", or when a lookout command says "you are in no team yet". Walks sign-in, team, alert channel, first monitor and first alert, one gate at a time.'
---

# Get started with Lookout

This is the entry point for a new user. It finds the first gate that is not passed yet, says what it is, and does or offers the next step for it. Every gate ends in a next step, never a bare error.

**Usage attribution.** Put `LOOKOUT_SKILL=lookout-get-started` in front of every `lookout` command you run for this skill, for example `LOOKOUT_SKILL=lookout-get-started lookout whoami --json`. It tells the Lookout operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `lookout` 0.6.0 or later. Before any other `lookout` command, run `lookout version --min 0.6.0`. If it exits 0, go on. If `lookout` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `lookout` command and stop. Tell the user: "Your lookout CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/lookout-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

The gates, in order:

1. the `lookout` command is installed and configured;
2. the user is signed in;
3. the user belongs to a team;
4. the team has an alert channel;
5. the team has a monitor;
6. the monitor has alerted, or the user knows how to see when it does.

Monitors go live when applied and nobody at Manifest reviews them first. This skill never writes monitors, runs `lookout plan` or runs `lookout apply`; gate 5 hands over to the `lookout-monitor` skill, which shows the plan and waits for a yes.

## Flow

Run the checks in order and stop at the first gate that fails. When the user has done what that gate needs, start again from step 1: later gates depend on earlier ones.

1. **Command and configuration.** Run the CLI version check above. If `lookout` is not found or is too old, give the user the install command and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/lookout-skills
   ```

   It needs Node 20 or later and read access to the repository. Then go on to step 2, which also catches missing configuration.

2. **Signed in.** Run `lookout whoami --json`.
   - Exit 0: go to step 3 with its result.
   - Exit 2 with a message naming `LOOKOUT_API_URL` (a refused URL, or `LOOKOUT_TOKEN` set without one): follow step 2 of the `lookout-setup` skill, which handles both, then come back here with the environment it agreed with the user.
   - Exit 10: follow steps 2 to 4 of the `lookout-setup` skill to sign in, then come back here. If it exits 10 with a message naming `LOOKOUT_TOKEN`, the token in the environment was rejected: tell the user to replace or unset it; signing in does not replace it.
   - If sign-in itself is refused, for example the sign-in page does not accept the user's email, or `lookout login --wait` reports the login was denied when the user did not deny it: sign-in is limited to people the Lookout operators have added. Tell the user to ask whoever runs their Lookout deployment to add their email address, and to use that same address when signing in. Stop until they say it is done.
   - Exit 19 (`unavailable`): the API could not be reached. Say so, show the `LOOKOUT_API_URL` in use (it is not secret), or say the default staging API is in use when it is unset, and offer to try again; check that it is the API the user meant.

3. **Team.** Read `teams` from the `lookout whoami --json` result. A `limit` of `null` means unlimited; `role` is `owner` or `member`.
   - **No team** (`teams` is `[]`): tell the user they are signed in but not in a team yet, and ask which they want:
     - **Join an existing team.** Someone already uses Lookout for this project. An owner of that team runs `lookout team invite --team <slug>` in their own terminal and passes the code it prints, which starts `lki_`, to the user privately. The code is a one-time credential for joining the team, so keep it out of this conversation and out of command lines: ask the user to run this in their own terminal, where it asks for the code at a hidden prompt, and to tell you when it has finished:

       ```sh
       lookout team join
       ```

       Do not ask for the code, and do not run `lookout team join` yourself with the code as an argument: command logs and shell history keep arguments. If the user pastes a code here anyway, do not use or repeat it; ask them to run the command above with it, and tell them the code now sits in this conversation, so an owner may want to revoke it and issue a new one. If the user reports that it said the code is unknown, already used, revoked or expired (exit 11), they need a new code from an owner. On staging, internal testers join the shared `e2e` team this way.
     - **Create a new team.** Ask for the team's name, and run `lookout team create "<name>"`. Never create a team unasked, and never invent its name. The user becomes its owner, and it starts on the `personal` plan. If it exits 16 (`validation_failed`) because the slug is taken, ask for another name, or a slug with `--slug <slug>`. If it exits 18 (`quota_exceeded`), the user has created the most teams allowed: offer to join one instead.

     Then run `lookout whoami --json` again and continue with step 3.
   - **One team:** use it. Pass `--team <slug>` to every later command in this flow.
   - **Several teams:** ask which one to set up; never pick one. Pass its `--team <slug>` to every later command.

4. **Alert channel.** Run `lookout channel list --team <slug>`. If it prints `no channels`, the user must add one, because a monitor needs somewhere to send its alerts. Run `lookout schema` for the channel types, and ask the user to run this in their own terminal, with a name of their choice and a type from that list:

   ```sh
   lookout channel add <name> --type <type> --team <slug>
   ```

   It asks for the secret, such as the Discord or Slack webhook URL, at a hidden prompt. Never run `channel add` yourself and never ask for the secret: it refuses to run without a terminal, and the secret must not pass through this conversation. Stop until the user says it is added, then list again.

5. **First monitor.** Run `lookout status --team <slug>`. If it prints `no monitors`, ask what they want to watch: a contract in this repository, or a well-known contract such as a token. When they answer, follow the `lookout-monitor` skill with the same `--team <slug>`. It proposes the monitor, shows the `lookout plan` output and applies only after the user says yes. If the plan says `does not fit the team's monitor limit`, `lookout-monitor` asks about an upgrade; do not upgrade from here.

6. **First alert.** With at least one monitor, read the `lookout status --team <slug>` table (`STATE` and `LAST ALERT` per monitor) and run `lookout alerts --team <slug> --since 7d`. What Lookout reports is that a monitor matched and an alert was recorded. Neither command says which channel an alert was sent to or whether it arrived: an alert names only its monitor, and each monitor sends to its own `channels`. Never say an alert reached a channel.
   - **Not running.** A monitor in state `not_running` does not alert at all. Quote the reason `status` prints for it (`<name> is not running: <reason>`) and offer to look at it with the `lookout-tune` skill.
   - **Paused.** A monitor in state `paused` is disabled (`enabled: false`) and does not alert, however long you wait. If every monitor is paused, or the one the user cares about is, say so and offer to enable it with the `lookout-tune` skill, which shows the plan and asks first. Do not tell the user to wait for a matching transaction.
   - **Alerted.** If `alerts` lists any, say which monitor fired last and when, from Lookout's own record. To confirm delivery, find that monitor's `channels`: create a new temporary directory and run `lookout pull --team <slug> --file <that directory>/lookout.<slug>.yaml`, then read the monitor's entry from that file. A new path has no local edits, so this never exits 15 and never touches the user's own `lookout.yaml` or `lookout.<slug>.yaml`. Ask the user to check that the alert is in that channel. Report delivery as unconfirmed until they say it is. If it is not there, the channel's webhook or its permissions are the likely cause: offer to report it with `lookout-feedback`.
   - **No alerts in 7 days, active monitors.** Say there were no alerts in the last 7 days. If `LAST ALERT` in `status` shows an older time, mention it: the monitor has fired before. Otherwise say that is expected until something on-chain matches an active monitor: a quiet condition, such as a very large transfer, may not fire for a long time. There is no test alert, so this flow cannot confirm delivery before a real alert. To see alerts as they happen, the user watches the monitor's channel, or runs `lookout alerts --team <slug> --since 1h`. To get more or fewer alerts, offer the `lookout-tune` skill.

7. **Report.** End your turn with this report, filled from the commands you ran. Write `not yet` for a gate that is not passed and `none` for a missing value:

   ```markdown
   **Lookout: getting started**

   | Gate | Status |
   | --- | --- |
   | Signed in | <email, or `team token` when it is empty> |
   | Team | <slug> (plan <plan>, role <role>, <current> of <limit> monitors) |
   | Alert channel | <name (type), ...> |
   | First monitor | <N> monitors: <a> active, <p> paused, <r> not running |
   | First alert | <time and monitor of the latest recorded alert, or none in 7 days>; delivery <confirmed by the user, or unconfirmed> |

   **Next:** <the one step for the first gate not passed, with the exact command or what to say>
   ```

   When every gate is passed, the next step is one of: invite teammates, which an owner does in their own terminal with `lookout team invite --team <slug>`, passing each code privately; propose monitors for contracts in this repository that no monitor watches, with `lookout-monitor`; or nothing. Do not start it.

## When a command fails

Every error has a next step. Use this table; do not stop on a bare error.

| Exit | Meaning here | Next step |
| --- | --- | --- |
| 2, naming `LOOKOUT_API_URL` | A refused API URL, or `LOOKOUT_TOKEN` set without one | Step 2: the `lookout-setup` skill's step 2 handles it |
| 2, naming `LOOKOUT_CLIENT_ID` | An API that names no client id | Ask the user for the value; never guess one |
| 2, `you are in no team yet` | Gate 3 | Step 3: join with an invite code, or create a team |
| 2, `choose a team with --team` | Several teams | Ask which one; pass its `--team` |
| 10 | Not signed in, or the session ended | Step 2 |
| 1 (`internal`) | The API or the CLI failed in a way it could not classify | Quote the message. Do not retry a write until you have read the state again (below), and offer `lookout-feedback` |
| 11 | No such team for this user, or a spent invite code | Run `lookout whoami --json` and use a slug it lists; for a code, the user needs a new one from an owner |
| 15 (`local_changes`) | `pull` found local edits in an existing monitor file | Never run `--force` from this flow and never ask the user to discard edits. Pull into a new temporary `--file` instead, as in step 6. If you cannot, report delivery as unconfirmed and ask the user which channel the monitor sends to |
| 16 | The server rejected the input | Quote its message and ask the user how to change the input |
| 18, from `team create` | The person has created the most teams allowed | Offer to join a team instead |
| 18, from `team invite` | The team has the most open invites allowed (the message names the number) | Open invites expire after 7 days. The CLI cannot list or revoke them yet; an owner can wait, or revoke one through another client of the API |
| 18, from `plan` or `apply` | The team's monitor limit | `lookout-monitor` or `lookout-tune` asks about an upgrade; do not upgrade from here |
| 19 | The API could not be reached, or it answered 503 | Say so. For a read, offer to try again. For a write, read the state again first (below) |
| 22 | Only a team owner may do this, such as `team invite` | Ask an owner of the team to do it |

**A write with an unclear outcome.** When `team create` or `team join` exits 1 or 19, the request may still have taken effect. Run `lookout whoami --json` before anything else: if the team is now listed, the write succeeded, so do not repeat it. A repeated `team create` would fail on the taken slug or make a second team. Only when the team is absent, offer to try again.

## Rules

- Never read, ask for, echo or store a token, a webhook URL, a channel secret or an invite code. The user types an invite code at the hidden prompt of `lookout team join` in their own terminal.
- Never create, join or leave a team, add a channel or apply a monitor without the user asking for it in this conversation.
- When something fails that this skill cannot fix, offer to report it with the `lookout-feedback` skill; send nothing unasked. When the user wants something Lookout cannot do, record it as a feature gap as the `lookout-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.
- Never claim the user's contracts are monitored, safe or fully covered, or that Lookout responds automatically.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "`teams` is empty, so setup failed." | The user is signed in. Offer to join a team with an invite code or create one. |
| "I will create a team named after the repository to save a step." | Ask whether to join or create, and ask for the name. |
| "The user pasted the webhook URL; I will add the channel for them." | Ask them to run `lookout channel add` in their own terminal. Tell them the webhook URL now sits in this conversation and should be rotated. |
| "No alerts yet, so the monitor is broken." | Check `lookout status` for `not_running` or `paused`. Otherwise nothing matched in the window you read; there is no test alert. |
| "`alerts` lists one, so the user got it in their channel." | Lookout records the match, not the delivery. Ask the user to check the monitor's channel. |
| "The user has the invite code; running `team join <code>` for them is quicker." | Ask them to run `lookout team join` in their own terminal, where the code goes in at a hidden prompt. |
| "The monitor is obvious; I will apply it here." | Hand over to `lookout-monitor`, which shows the plan and waits for a yes. |
