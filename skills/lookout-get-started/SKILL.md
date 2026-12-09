---
name: lookout-get-started
description: 'Use when someone is new to Manifest Lookout or asks to get started: "set up Lookout for me", "get me started with Lookout", "how do I start monitoring", or when a lookout command says "you are in no team yet". Walks sign-in, team, alert channel, first monitor and first alert, one gate at a time.'
---

# Get started with Lookout

This is the entry point for a new user. It finds the first gate that is not passed yet, says what it is, and does or offers the next step for it. Every gate ends in a next step, never a bare error.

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

1. **Command and configuration.** Run `lookout --help`. If `lookout` is not found, give the user the install command and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/lookout-skills
   ```

   It needs Node 20 or later and read access to the repository. Then go on to step 2, which also catches missing configuration.

2. **Signed in.** Run `lookout whoami --json`.
   - Exit 0: go to step 3 with its result.
   - Exit 2 with a message naming `LOOKOUT_API_URL`: ask the user for the API URL and set it for every later `lookout` command. Never guess one. Internal testers find the staging values in the README's "Staging quick start" of the lookout-skills repository.
   - Exit 10: follow steps 2 to 4 of the `lookout-setup` skill to sign in, then come back here. If it exits 10 with a message naming `LOOKOUT_TOKEN`, the token in the environment was rejected: tell the user to replace or unset it; signing in does not replace it.
   - If sign-in itself is refused, for example the sign-in page does not accept the user's email, or `lookout login --wait` reports the login was denied when the user did not deny it: sign-in is limited to people the Lookout operators have added. Tell the user to ask whoever runs their Lookout deployment to add their email address, and to use that same address when signing in. Stop until they say it is done.
   - Exit 19 (`unavailable`): the API could not be reached. Say so, show the `LOOKOUT_API_URL` in use (it is not secret), and offer to try again; check that it is the URL the user meant.

3. **Team.** Read `teams` from the `lookout whoami --json` result. A `limit` of `null` means unlimited; `role` is `owner` or `member`.
   - **No team** (`teams` is `[]`): tell the user they are signed in but not in a team yet, and ask which they want:
     - **Join an existing team.** Someone already uses Lookout for this project. An owner of that team runs `lookout team invite --team <slug>` and gives them the code it prints, which starts `lki_`. When the user gives you the code, run `lookout team join <code>`. The code works once; never write it into a file, commit, memory or another service, and do not repeat it back. If it exits 11 (`not_found`), the code is unknown, already used, revoked or expired: ask for a new one. On staging, internal testers join the shared `e2e` team this way.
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

6. **First alert.** With at least one monitor, read the `lookout status --team <slug>` table and run `lookout alerts --team <slug> --since 7d`.
   - A monitor in state `not_running` does not alert at all. Quote the reason `status` prints for it (`<name> is not running: <reason>`) and offer to look at it with the `lookout-tune` skill.
   - If there are alerts, say which monitor fired last and when, and that the same alert went to the channel in step 4.
   - If there are none, say that is expected until something on-chain matches a monitor: a quiet condition, such as a very large transfer, may not fire for a long time. There is no test alert. To see alerts as they happen, the user watches the channel from step 4, or runs `lookout alerts --team <slug> --since 1h`. To get more or fewer alerts, offer the `lookout-tune` skill.

7. **Report.** End your turn with this report, filled from the commands you ran. Write `not yet` for a gate that is not passed and `none` for a missing value:

   ```markdown
   **Lookout: getting started**

   | Gate | Status |
   | --- | --- |
   | Signed in | <email, or `team token` when it is empty> |
   | Team | <slug> (plan <plan>, role <role>, <current> of <limit> monitors) |
   | Alert channel | <name (type), ...> |
   | First monitor | <N> monitors: <a> active, <p> paused, <r> not running |
   | First alert | <time and monitor of the latest alert, or none yet> |

   **Next:** <the one step for the first gate not passed, with the exact command or what to say>
   ```

   When every gate is passed, the next step is one of: invite teammates with `lookout team invite --team <slug>` (owners only); propose monitors for contracts in this repository that no monitor watches, with `lookout-monitor`; or nothing. Do not start it.

## When a command fails

Every error has a next step. Use this table; do not stop on a bare error.

| Exit | Meaning here | Next step |
| --- | --- | --- |
| 2, naming `LOOKOUT_API_URL` or `LOOKOUT_CLIENT_ID` | Configuration missing | Ask the user for the value; never guess one |
| 2, `you are in no team yet` | Gate 3 | Step 3: join with an invite code, or create a team |
| 2, `choose a team with --team` | Several teams | Ask which one; pass its `--team` |
| 10 | Not signed in, or the session ended | Step 2 |
| 11 | No such team for this user, or a spent invite code | Run `lookout whoami --json` and use a slug it lists; for a code, ask for a new one |
| 16 | The server rejected the input | Quote its message and ask the user how to change the input |
| 18 | A limit is reached: the team's monitors, or the teams a person may create | Monitors: `lookout-monitor` asks about an upgrade. Teams: join one instead |
| 19 | The API could not be reached | Say so and offer to try again |
| 22 | Only a team owner may do this, such as `team invite` | Ask an owner of the team to do it |

## Rules

- Never read, ask for, echo or store a token, a webhook URL or a channel secret. An invite code is used once with `lookout team join` and never repeated or stored.
- Never create, join or leave a team, add a channel or apply a monitor without the user asking for it in this conversation.
- When something fails that this skill cannot fix, or the user wants something Lookout cannot do, offer to report it with the `lookout-feedback` skill; send nothing unasked.
- Never claim the user's contracts are monitored, safe or fully covered, or that Lookout responds automatically.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "`teams` is empty, so setup failed." | The user is signed in. Offer to join a team with an invite code or create one. |
| "I will create a team named after the repository to save a step." | Ask whether to join or create, and ask for the name. |
| "The user pasted the webhook URL; I will add the channel for them." | Ask them to run `lookout channel add` in their own terminal. Tell them the webhook URL now sits in this conversation and should be rotated. |
| "No alerts yet, so the monitor is broken." | Check `lookout status` for `not_running`. Otherwise nothing matched yet; there is no test alert. |
| "The monitor is obvious; I will apply it here." | Hand over to `lookout-monitor`, which shows the plan and waits for a yes. |
