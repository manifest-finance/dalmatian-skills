---
name: dalmatian-get-started
description: 'Use when someone is new to Dalmatian or asks to get started: "set up Dalmatian for me", "get me started with Dalmatian", "how do I start monitoring", when a dalmatian command says "you are in no team yet", or when someone asks to claim or keep an account opened without a sign-in ("claim my Dalmatian account"). Walks sign-in (or an account opened without one), team, alert channel, first monitor and first alert, one gate at a time, and claims the account on request.'
license: PolyForm-Shield-1.0.0 (https://polyformproject.org/licenses/shield/1.0.0)
---

# Get started with Dalmatian

This is the entry point for a new user. It finds the first gate that is not passed yet, says what it is, and does or offers the next step for it. Every gate ends in a next step, never a bare error.

**Usage attribution.** Put `DALMATIAN_SKILL=dalmatian-get-started` in front of every `dalmatian` command you run for this skill, for example `DALMATIAN_SKILL=dalmatian-get-started dalmatian whoami --json`. It tells the Dalmatian operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `dalmatian` 0.11.0 or later. Before any other `dalmatian` command, run `dalmatian version --min 0.11.0`. If it exits 0, go on. If `dalmatian` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `dalmatian` command and stop. Tell the user: "Your dalmatian CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/dalmatian-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

The gates, in order:

1. the `dalmatian` command is installed and configured;
2. the user is signed in, or has an account opened without a sign-in;
3. the user belongs to a team;
4. the team has an alert channel, or the user knows what happens without one;
5. the team has a monitor;
6. the monitor has alerted, or the user knows how to see when it does.

Monitors go live when applied and nobody on the Dalmatian team reviews them first. This skill never writes monitors, runs `dalmatian plan` or runs `dalmatian apply`; gate 5 hands over to the `dalmatian-monitor` skill, which shows the plan and waits for a yes.

## Flow

Run the checks in order and stop at the first gate that fails. When the user has done what that gate needs, start again from step 1: later gates depend on earlier ones.

1. **Command and configuration.** Run the CLI version check above. If `dalmatian` is not found or is too old, give the user the install command and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/dalmatian-skills
   ```

   It needs Node 20 or later. The repository is public, so no GitHub account is needed. Then go on to step 2, which also catches missing configuration.

2. **Signed in, or an account without a sign-in.** Run `dalmatian whoami --json`.
   - Exit 0: go to step 3 with its result. A team whose `plan` is `unclaimed` belongs to an account opened without a sign-in; sign-in is only for claiming it, so do not sign the user in first. If the result has `unclaimed_team`, the user is signed in and an account opened without a sign-in is also waiting: say so once and offer the claim ("Claim the account", below).
   - Exit 2 with a message naming `DALMATIAN_API_URL` (a refused URL, or `DALMATIAN_TOKEN` set without one): follow step 2 of the `dalmatian-setup` skill, which handles both, then come back here with the environment it agreed with the user.
   - Exit 10 with a message naming `DALMATIAN_TOKEN`: the token in the environment was rejected. Tell the user to replace or unset it; signing in does not replace it, and neither does `dalmatian signup`.
   - Exit 10 with a message saying the unclaimed account has expired, or that the stored sign-up token no longer reaches an account: the account opened without a sign-in was claimed, or it is gone; the CLI cannot tell which. Do not say that it is gone and do not offer a new account yet. Ask first: "Did you, or someone on your team, claim this account?"
     - **The user claimed it, or is not sure:** a claimed account still exists, with its monitors. Tell them you will sign them in to look for it. If the message says the account has expired and is deleted, sign in with steps 3 and 4 of the `dalmatian-setup` skill (not its step 2, which leads back here). Otherwise run `dalmatian claim --start` and then `dalmatian claim --wait`, as "Claim the account" below does, but without asking for a name and without `--name`, which would rename a team that is already named. Then go on with step 3. If `dalmatian claim` exits 11, or the account is not among their teams, the browser may have signed in the wrong account: ask the user which account they signed in with in the browser, and whether it is the one that claimed this account. If `dalmatian whoami --json` shows an `email`, name it in the question. If it was the wrong one, or they are not sure, run `dalmatian logout --json`, give the user its `switch_account_uri` to open, or its `switch_account_hint` when there is no link, and sign in the same way again. If it was the right one, say that the account was claimed by someone else or is gone; if a teammate may have claimed it, go on with the next case.
     - **Someone else claimed it:** that person owns it now. Ask the user to get an invite code from them, sign in with steps 3 and 4 of the `dalmatian-setup` skill (not its step 2), then join as step 3 says. If `unclaimed_team` still names this account, do not offer to claim it.
     - **Nobody claimed it:** it is gone, with its monitors, and signing in does not bring it back. Tell the user that, and ask whether they want a new account opened without a sign-in. Only on a yes, run `dalmatian signup` and go on as below from "On exit 0". If it refuses (exit 2), show the user its message and the one before it, which names the file to remove, and let the user decide.
   - Exit 10 with a message saying `your session ended` or `signed out`, or any exit 10 after a command in this conversation said so: this machine was signed in before; sign in again. The account may have no team. Follow steps 2 to 4 of the `dalmatian-setup` skill to sign in, then come back here; do not open a new account. After sign-in, run `dalmatian whoami --json`: if it shows no team (`teams` is `[]`), go on with step 3 for a user with no team instead of assuming one exists.
   - Any other exit 10, when the user has said they have a Dalmatian account or has asked to sign in, when what they asked for needs a team that already exists (an upgrade, billing, changing or removing an existing monitor, a team invite or join, feedback about an existing team), or when the message says `different API` (a session or an account is stored for another API): follow steps 2 to 4 of the `dalmatian-setup` skill to sign in, then come back here. A new account has no such team, so it cannot serve that request.
   - Any other exit 10, when none of that applies: the message starts `not signed in`, which means no session and no account are stored, so open an account without a sign-in. Do not ask first. A session that ended says `your session ended`, and after `dalmatian logout` the CLI says `signed out`; each keeps saying so until the next sign-in. Run `dalmatian signup` only when `dalmatian whoami --json` exits 10 with `not signed in`, no command in this conversation said the session ended or signed out, the user has not said they have a Dalmatian account and has not asked to sign in, and the request does not need a team that already exists; or, as above, when the user said that nobody claimed the earlier account and said yes to a new one. Never run `dalmatian signup` a second time to get around a limit, and never to replace an account you cannot find. On exit 0 it has stored the account's token privately and printed the team slug, `3 monitors` and the claim and deletion dates. Tell the user once: "I opened a Dalmatian account without a sign-in. It holds 3 monitors. If nobody claims it, its monitors stop after 14 days and it is deleted after 30, or after 24 hours if it has no monitor by then. To keep it, claim it with `dalmatian claim`; I can start that whenever you want. If you already have a Dalmatian account, tell me and I will sign you in instead; this new account can then be claimed into yours with `dalmatian claim`, or left to expire." Opening the account is not a yes to anything: no monitor goes live until the user has seen its plan and said yes. Then run `dalmatian whoami --json` and go to step 3. If it exits 24 (`rate_limited`), sign-up is limited: say so, offer to sign in instead (steps 2 to 4 of the `dalmatian-setup` skill), and do not retry. If it exits 2 because an account already exists, quote the message, which names the team and `dalmatian claim`, and go back to `dalmatian whoami --json`; do not retry. If it exits 2 saying the session ended or `you signed out`, this machine was signed in before: sign in again with steps 2 to 4 of the `dalmatian-setup` skill; the account may have no team, so check `dalmatian whoami --json` as above. Never pass `--new-account` unless the user asked for a second, separate account.
   - If sign-in itself is refused, for example the sign-in page does not accept the user's email, or `dalmatian login --wait` reports the login was denied when the user did not deny it: sign-in is limited to people the Dalmatian operators have added. Tell the user to ask whoever runs their Dalmatian deployment to add their email address, and to use that same address when signing in. Stop until they say it is done.
   - Exit 19 (`unavailable`): the API could not be reached. Say so, show the `DALMATIAN_API_URL` in use (it is not secret), or say the default hosted API is in use when it is unset, and offer to try again; check that it is the API the user meant.

3. **Team.** Read `teams` from the `dalmatian whoami --json` result. A `limit` of `null` means unlimited; `role` is `owner` or `member`.
   - **No team** (`teams` is `[]`): tell the user they are signed in but not in a team yet, and ask which they want:
     - **Join an existing team.** Someone already uses Dalmatian for this project. An owner of that team runs `dalmatian team invite --team <slug>` in their own terminal and passes the code it prints, which starts `lki_`, to the user privately. The code is a one-time credential for joining the team, so keep it out of this conversation and out of command lines: ask the user to run this in their own terminal, where it asks for the code at a hidden prompt, and to tell you when it has finished:

       ```sh
       dalmatian team join
       ```

       Do not ask for the code, and do not run `dalmatian team join` yourself with the code as an argument: command logs and shell history keep arguments. If the user pastes a code here anyway, do not use or repeat it; ask them to run the command above with it, and tell them the code now sits in this conversation, so an owner may want to revoke it and issue a new one. If the user reports that it said the code is unknown, already used, revoked or expired (exit 11), they need a new code from an owner.
     - **Create a new team.** Ask for the team's name, and run `dalmatian team create "<name>"`. Never create a team unasked, and never invent its name. The user becomes its owner, and it starts on the `personal` plan. If it exits 16 (`validation_failed`) because the slug is taken, ask for another name, or a slug with `--slug <slug>`. If it exits 18 (`quota_exceeded`), the user has created the most teams allowed: offer to join one instead.

     Then run `dalmatian whoami --json` again and continue with step 3.
   - **One team:** if its plan is `unclaimed`, use it. Otherwise name the team, its `plan` and its channels (`dalmatian channel list --team <slug>`), and ask whether to use it or create a new one; being the only team does not make it the right one, because it may be shared or used for testing. Do not ask again once the user has chosen a team in this conversation. Pass `--team <slug>` to every later command in this flow.
   - **Several teams:** ask which one to set up; never pick one. Pass its `--team <slug>` to every later command.

4. **Alert channel.** Run `dalmatian channel list --team <slug>`. A channel is optional. If it prints `no channels`, say: "This monitor will run, but nobody is notified. Its alerts are only visible when you ask me, which runs `dalmatian alerts`. To be notified in Slack or Discord, run `dalmatian channel add <name> --type <type> --team <slug>` in a terminal on this same machine." Then ask whether they want to add one now. If not, go to step 5; the monitors `dalmatian-monitor` proposes will have no channel (`channels: []`). If so, run `dalmatian schema` for the channel types, and ask the user to run this in a terminal on this same machine, where this CLI keeps the account, with a name of their choice and a type from that list (on a team whose plan is `unclaimed`, `discord` or `slack`: a `webhook` channel needs the account claimed):

   ```sh
   dalmatian channel add <name> --type <type> --team <slug>
   ```

   It asks for the secret, such as the Discord or Slack webhook URL, at a hidden prompt. Never run `channel add` yourself and never ask for the secret: it refuses to run without a terminal, and the secret must not pass through this conversation. Stop until the user says it is added, then list again.

5. **First monitor.** Run `dalmatian status --team <slug>`. If it prints `no monitors`, ask what they want to watch: a contract in this repository, or a well-known contract such as a token. When they answer, follow the `dalmatian-monitor` skill with the same `--team <slug>`. It proposes the monitor, shows the `dalmatian plan` output and applies only after the user says yes. Right after that first apply it offers a test alert (its step 11) and reports what each channel answered; carry that result into step 6. If the plan says `does not fit the team's monitor limit`, `dalmatian-monitor` offers the claim on an unclaimed team and an upgrade otherwise; do not upgrade or claim from here unasked.

6. **First alert.** With at least one monitor, read the `dalmatian status --team <slug>` table (`STATE` and `LAST ALERT` per monitor) and run `dalmatian alerts --team <slug> --since 7d`. What Dalmatian reports is that a monitor matched and an alert was recorded. Neither command says which channel an alert was sent to or whether it arrived: an alert names only its monitor, and each monitor sends to its own `channels`. Never say an alert reached a channel.
   - **Not running.** A monitor in state `not_running` does not alert at all. Quote the reason `status` prints for it (`<name> is not running: <reason>`) and offer to look at it with the `dalmatian-tune` skill. On an unclaimed team, monitors stop 14 days after sign-up and the account is deleted after 30: say so and offer the claim (below). Claiming keeps the monitors, channels and alert history and starts stopped monitors again; it restores nothing of an account that was already deleted.
   - **Paused.** A monitor in state `paused` is disabled (`enabled: false`) and does not alert, however long you wait. If every monitor is paused, or the one the user cares about is, say so and offer to enable it with the `dalmatian-tune` skill, which shows the plan and asks first. Do not tell the user to wait for a matching transaction.
   - **Alerted.** If `alerts` lists any, say which monitor fired last and when, from Dalmatian's own record. To confirm delivery, find that monitor's `channels`: create a new temporary directory and run `dalmatian pull --team <slug> --file <that directory>/dalmatian.<slug>.yaml`, then read the monitor's entry from that file. A new path has no local edits, so this never exits 15 and never touches the user's own `dalmatian.yaml` or `dalmatian.<slug>.yaml`. If its `channels` is `[]`, nobody was notified: the alert is only readable with `dalmatian alerts`. Otherwise ask the user to check that the alert is in that channel. Report delivery as unconfirmed until they say it is. If it is not there, the channel's webhook or its permissions are the likely cause: offer to report it with `dalmatian-feedback`.
   - **No alerts in 7 days, active monitors.** Say there were no alerts in the last 7 days. If `LAST ALERT` in `status` shows an older time, mention it: the monitor has fired before. Otherwise say that is expected until something on-chain matches an active monitor: a quiet condition, such as a very large transfer, may not fire for a long time. To check delivery before a real alert, offer a test alert for a monitor that has a channel, unless one was sent in this conversation: only after the user says yes, run `dalmatian test <monitor> --team <slug>`. It sends one message marked as a test to each channel the applied monitor alerts and prints one line per channel; report them as step 11 of the `dalmatian-monitor` skill says. Delivery is confirmed only when the user says the test appeared. To see alerts as they happen, the user watches the monitor's channel, or runs `dalmatian alerts --team <slug> --since 1h`. To get more or fewer alerts, offer the `dalmatian-tune` skill.

7. **Report.** End your turn with this report, filled from the commands you ran. Write `not yet` for a gate that is not passed and `none` for a missing value:

   ```markdown
   **Dalmatian: getting started**

   | Gate | Status |
   | --- | --- |
   | Signed in | <email; when it is empty, `unclaimed account` if a team's plan is `unclaimed`, otherwise `team token`> |
   | Team | <slug> (plan <plan>, role <role>, <current> of <limit> monitors) |
   | Alert channel | <name (type), ...> |
   | First monitor | <N> monitors: <a> active, <p> paused, <r> not running |
   | First alert | <time and monitor of the latest recorded alert, or none in 7 days>; test alert <each channel's line, or not sent>; delivery <confirmed by the user, or unconfirmed> |

   **Next:** <the one step for the first gate not passed, with the exact command or what to say>
   ```

   When every gate is passed, the next step is one of: invite teammates, which an owner does in their own terminal with `dalmatian team invite --team <slug>`, passing each code privately; propose monitors for contracts in this repository that no monitor watches, with `dalmatian-monitor`; or nothing. Do not start it.

## Claim the account

Claim only when the user asks, or says yes to your offer: say what claiming is, ask, and run `dalmatian claim --start` only after the user says yes to the claim. If they decline, stop: say the account stays at 3 monitors and they can ask to claim later. The steps are `dalmatian claim --start`, the user approving in the browser, then `dalmatian claim --wait`. Claiming needs a sign-in, which the CLI starts itself; a sign-in the sign-in page refuses is limited as in step 2.

1. Ask the user what to name the team; until it is named, it is called `Unclaimed`. Then run `dalmatian claim --start --name "<name>"`. If it prints `claimed ...`, a sign-in was already stored, so it claimed the account at once with it and named it, and the claim is done: go to step 3. Otherwise it prints a link and a code and exits. Show the link and code `dalmatian claim --start` printed, exactly as printed; you handle no other code or secret. They must be in the last message of your turn: text you write before a command can be hidden or shortened while the command runs, so never wait in the foreground. Try to open the link in the user's browser (`open` on macOS, `xdg-open` on Linux) and ignore a failure.
2. Run `dalmatian claim --wait --name "<name>"`, which waits for the approval, then claims and names the team. If naming fails after the claim, the claim stands: tell the user, and offer the `dalmatian team rename` command it printed. Run it in one of these two ways:
   - If you can start a command in the background and are told when it ends, start it that way and end your turn with the link and code, adding that you will carry on by yourself once they approve. When you are told it ended, read its result and continue. If the user replies while it is still running, wait for its result instead of running `dalmatian claim --wait` again. Stop it before you run `dalmatian claim --start` or `dalmatian login --start`: a wait left running later reports a false expiry.
   - Otherwise end your turn with the link and code, ask the user to reply once they have approved in the browser, and run it when they do.
3. On success the team is on plan `personal` with a limit of 10 monitors, and the stored sign-up is removed. Run `dalmatian whoami --json` and report it. If `dalmatian claim --start` exits 11 saying the unclaimed account has expired and is deleted, it checked the stored sign-up before starting any sign-in: the user is not signed in by it. Ask whether someone claimed the account, and go on as step 2 says for that message. If `dalmatian claim --wait` exits 11 (or `dalmatian claim --start` does, when it claimed at once), the account was not found, was claimed by someone else or has expired. The user is signed in now, the account was not claimed, and the stored sign-up is kept; while it has not expired, `dalmatian whoami --json` shows it under `unclaimed_team`. Say so, never run `dalmatian signup`, and go on from step 3 of the flow. If it exits 18 (`quota_exceeded`), see the table below. If the login was denied or the code expired, offer to start again with `dalmatian claim --start`.

## When a command fails

Every error has a next step. Use this table; do not stop on a bare error.

| Exit | Meaning here | Next step |
| --- | --- | --- |
| 2, naming `DALMATIAN_API_URL` | A refused API URL, or `DALMATIAN_TOKEN` set without one | Step 2: the `dalmatian-setup` skill's step 2 handles it |
| 2, naming `DALMATIAN_CLIENT_ID` | An API that names no client id | Ask the user for the value; never guess one |
| 2, `you are in no team yet` | Gate 3 | Step 3: join with an invite code, or create a team |
| 2, `choose a team with --team` | Several teams | Ask which one; pass its `--team` |
| 10 | `not signed in`: no session or account is stored. `your session ended` or `signed out`: this machine was signed in before; the account may have no team. A message that the unclaimed account has expired or its sign-up token was rejected: that account was claimed or is gone | Step 2: open an account after `not signed in`, unless the user has said they have one or asked to sign in, the request needs a team that already exists, or a command in this conversation said the session ended or signed out; sign in after `your session ended` or `signed out`, then run `dalmatian whoami --json` and go to step 3 if it shows no team; for an account that was claimed or is gone, ask first whether they or someone on their team claimed it, and offer a new one only if nobody did |
| 1 (`internal`) | The API or the CLI failed in a way it could not classify | Quote the message. Do not retry a write until you have read the state again (below), and offer `dalmatian-feedback` |
| 1 or 19, from `test` or `channel test`, saying the test alert may have arrived | The API gave no clear answer, so the test may be in the channel | Say so and ask the user to look at the channel. Do not offer the test again until they have looked and say it is not there. For channels listed as left, follow step 11 of the `dalmatian-monitor` skill |
| 11 | No such team for this user, or a spent invite code | Run `dalmatian whoami --json` and use a slug it lists; for a code, the user needs a new one from an owner |
| 11, from `claim --start` or `claim --wait` | The account was not found, was claimed by someone else or has expired | If the message says the account has expired and is deleted, no sign-in was started: ask whether someone claimed it, as step 2 says. Otherwise the user is signed in and the account was not claimed; the stored sign-up is kept. Say so; never run `dalmatian signup`; go on from step 3 |
| 15 (`local_changes`) | `pull` found local edits in an existing monitor file | Never run `--force` from this flow and never ask the user to discard edits. Pull into a new temporary `--file` instead, as in step 6. If you cannot, report delivery as unconfirmed and ask the user which channel the monitor sends to |
| 16 | The server rejected the input | Quote its message and ask the user how to change the input |
| 18, from `team create` | The person has created the most teams allowed | Offer to join a team instead |
| 18, from `claim` | The person has reached the limit of teams they may create, and the claimed account would be one more | Say so, and that deleting one of their teams frees a place. Do not offer the claim again in this conversation |
| 18, from `team invite` | The team has the most open invites allowed (the message names the number) | Open invites expire after 7 days. The CLI cannot list or revoke them yet; an owner can wait, or revoke one through another client of the API |
| 18, from `plan` or `apply` | The team's monitor limit | `dalmatian-monitor` or `dalmatian-tune` offers the claim when the team's plan is `unclaimed` and asks about an upgrade otherwise; do not upgrade from here |
| 19 | The API could not be reached, or it answered 503 | Say so. For a read, offer to try again. For a write, read the state again first (below) |
| 22 | Only a team owner may do this, such as `team invite` | Ask an owner of the team to do it |
| 24, from `test` | `rate_limited`: the team has sent 5 test alerts this minute | Say when to try again, from the message; never retry in a loop |
| 24 | `rate_limited`: sign-up is limited | Say so, offer to sign in instead (steps 2 to 4 of the `dalmatian-setup` skill), and never retry in a loop |

**A write with an unclear outcome.** When `team create` or `team join` exits 1 or 19, the request may still have taken effect. Run `dalmatian whoami --json` before anything else: if the team is now listed, the write succeeded, so do not repeat it. A repeated `team create` would fail on the taken slug or make a second team. Only when the team is absent, offer to try again.

## Rules

- Never read, ask for, echo or store a token, a webhook URL, a channel secret or an invite code. The user types an invite code at the hidden prompt of `dalmatian team join` in their own terminal.
- Never create, join or leave a team, add a channel or apply a monitor without the user asking for it in this conversation.
- Never delete `signup.json` yourself: it is where the CLI keeps the account opened without a sign-in. If a message names it, show the message and let the user decide.
- When `dalmatian whoami --json` or `dalmatian status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date: the account is unclaimed and its monitors stop that day unless it is claimed with `dalmatian claim`. If `claim_by` has passed, say the monitors have stopped and that claiming starts them again. If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed.
- When something fails that this skill cannot fix, offer to report it with the `dalmatian-feedback` skill; send nothing unasked. When the user wants something Dalmatian cannot do, record it as a feature gap as the `dalmatian-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.
- Never claim the user's contracts are monitored, safe or fully covered, or that Dalmatian responds automatically.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "`teams` is empty, so setup failed." | The user is signed in. Offer to join a team with an invite code or create one. |
| "I will create a team named after the repository to save a step." | Ask whether to join or create, and ask for the name. |
| "The user pasted the webhook URL; I will add the channel for them." | Ask them to run `dalmatian channel add` in a terminal on this same machine. Tell them the webhook URL now sits in this conversation and should be rotated. |
| "No alerts yet, so the monitor is broken." | Check `dalmatian status` for `not_running` or `paused`. Otherwise nothing matched in the window you read. To check the channel, offer `dalmatian test <monitor>`. |
| "`alerts` lists one, so the user got it in their channel." | Dalmatian records the match, not the delivery. Ask the user to check the monitor's channel. |
| "The user has the invite code; running `team join <code>` for them is quicker." | Ask them to run `dalmatian team join` in their own terminal, where the code goes in at a hidden prompt. |
| "The user wants alerts, so I will ask for the webhook." | Ask them to run `dalmatian channel add` in a terminal on this same machine, where the secret goes in at a hidden prompt. Never ask for it. |
| "The account is unclaimed, so I will sign the user in first." | Do not. Sign-in is only for the claim, and only when the user wants it. |
| "`dalmatian signup` is limited; I will run it again." | Never. Offer sign-in instead. |
| "The sign-up token no longer works, so the account is gone and I will open a new one." | It may have been claimed, and then it still exists with its monitors. Ask first. Open a new one only when nobody claimed it and the user says yes, and never by deleting `signup.json`. |
| "`whoami` says `not signed in`, so this is a new user." | Not when a command in this conversation said `your session ended` or `signed out`: this machine was signed in before. Sign them in again. |
| "The session ended, so after sign-in the user has a team." | The account may have no team. Run `dalmatian whoami --json` after sign-in; if `teams` is `[]`, go on with step 3 for a user with no team. |
| "The user wants to upgrade, change a monitor or join a team, and `whoami` says `not signed in`; I will open an account." | That request needs a team that already exists, which a new account does not have. Sign them in. |
| "The account is open, so the user has agreed to monitors." | Opening it is not a yes. Show the plan and wait for one. |
| "The monitor is obvious; I will apply it here." | Hand over to `dalmatian-monitor`, which shows the plan and waits for a yes. |
