---
name: dalmatian-tune
description: 'Use when existing Dalmatian monitors need changing: too many or too few alerts, silencing or pausing a monitor, changing a threshold, severity or channel, or removing monitors.'
license: PolyForm-Shield-1.0.0 (https://polyformproject.org/licenses/shield/1.0.0)
---

# Dalmatian tuning

A change goes live when `dalmatian apply` runs; nobody on the Dalmatian team reviews it first. The user is the only review, so they read the `dalmatian plan` output itself and say yes before you apply.

**Usage attribution.** Put `DALMATIAN_SKILL=dalmatian-tune` in front of every `dalmatian` command you run for this skill, for example `DALMATIAN_SKILL=dalmatian-tune dalmatian whoami --json`. It tells the Dalmatian operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `dalmatian` 0.8.0 or later. Before any other `dalmatian` command, run `dalmatian version --min 0.8.0`. If it exits 0, go on. If `dalmatian` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `dalmatian` command and stop. Tell the user: "Your dalmatian CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/dalmatian-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

## Flow

1. **Reconcile.** If no monitor file is present, run `dalmatian pull`; if it exits 2 asking for `--team`, ask the user which team, never pick one; if it exits 2 saying `you are in no team yet`, hand over to the `dalmatian-get-started` skill, which offers to join or create a team. Once a team is named, pass that `--team <slug>` to the non-private `dalmatian` commands in this flow (`pull`, `plan`, `apply`, `status`, `alerts`); it acts on `dalmatian.<slug>.yaml`, and with a single team and no `--team` the file is `dalmatian.yaml`. The removal/rename private-file workflow (step 5) instead passes `--file`, which overrides the convention. Otherwise run `dalmatian plan`; if it lists changes, ask the user what to do with those unapplied edits. On exit 12 run `dalmatian pull`; ask before `--force`, which discards local edits. If `dalmatian` is not found, any command exits 10 (`unauthorized`), or a command exits 2 with a message naming `DALMATIAN_API_URL`, stop and hand over to the `dalmatian-setup` skill.
2. **Read.** Run `dalmatian status` and `dalmatian alerts --since 7d`, adding `--monitor <name>` when the user named a monitor.
3. **Identify and report.** Name the exact monitor the user means, and report which monitors fired and how often. Report every monitor in state `not_running` with the reason `dalmatian status` prints for it (`<name> is not running: <reason>`): it is enabled but the control plane rejected it or could not compile it, so it does not alert at all. If the monitor the user means is `not_running`, its reason, not its threshold, explains the missing alerts: do not loosen its expression or threshold under step 4. Propose a change only when the reason names something concrete in that monitor's own entry and fixing it is within what the user asked; the change touches that monitor alone and goes through steps 5 to 7 with a fresh yes. If the reason is missing, generic, names another team's declaration, or needs a change the user did not ask for, report it as a blocker and stop. The team may be shared, and this conversation may not be the one that created the monitor. If more than one monitor could match the user's description, or none clearly does, list the candidates by name and ask; never choose by elimination.
4. **Propose** the smallest change to the monitor the user is asking about, and its cost: say in plain words what will no longer alert, using the table below. For too few alerts the same changes run the other way; say what will start to alert. Ask the user for any threshold; never guess one. A check's parameters and units come from `dalmatian schema`. Propose `enabled: false` rather than removal unless the user asked to remove the monitor. An amount in an `expression` is a raw on-chain integer: multiply whole tokens by 10 to the token's decimals and show the conversion, such as 3,000,000,000 of a 6-decimal token is `value >= 3000000000000000`. Read the decimals from `decimals()` at the monitor's `address` on its `network`, or at each of its `addresses`, because one `expression` covers them all: if their decimals differ, say that one threshold cannot fit them and ask what to do; read them using the RPC access already configured, or from the contract's source in the repository or its verified deployed source; if none of these is available, ask the user. Never infer them from the existing expression, which may be `null` or not show them. The `value` in a `transaction.expression` is the network's native coin, not a token: take its decimals from the network's own documentation, never from `decimals()` at a watched address.

   | Change | What no longer alerts |
   | --- | --- |
   | Narrow the `expression` | Events and function calls that no longer match the condition |
   | Narrow `transaction.expression` | Transactions that no longer match it, whatever event or call they carry |
   | Remove an entry from `events` or `functions` | Every occurrence of that event or call. If no event or function would be left, propose `enabled: false` or removal instead: a monitor left with only its `transaction` block matches every such transaction |
   | Remove an entry from `addresses` | Everything at that contract. A monitor left with one contract takes `address` in place of `addresses` |
   | Add a `check` | Each event on its own; the monitor alerts only when the check's condition is met. The check decides which event the monitor watches (`dalmatian-monitor/patterns.md`, Checks) |
   | Raise a check's threshold | Activity between the old and the new threshold |
   | Lower the `severity` | Nothing; the alerts arrive at the lower severity |
   | Move the `channels` | Nothing; the alerts go to the other channel |
   | `enabled: false` | Everything from this monitor until it is enabled again |
   | Remove | Everything; the definition is gone from the server |

5. **Edit** that monitor in the team's monitor file in place and nothing else; never rewrite the whole file. This is the only Dalmatian skill that removes or renames monitors; `dalmatian-monitor` hands those requests here. To remove a monitor, delete only its entry; if it was the last one, change the remaining `monitors:` line to `monitors: []`, because a bare `monitors:` is not a list and `plan` rejects it. Monitors are matched by name, so a renamed monitor plans as `- delete` of the old name and `+ create` of the new one and needs `--prune`: keep the name unless the user asks to rename it, and say so if the name now describes the old value. A rename's yes must cover pruning the old name, so name it in the question. Keep the monitor's `reason` unless the change makes it wrong; then rewrite it in the same edit, in one line and in double quotes, because every alert from the monitor shows it.

   For a removal or a rename, which prune, work in a private file so no other session can replace the plan the user approves: run `dalmatian pull --team <team> --file <path>` with a new path that no other session uses, such as a file in a new temporary directory, make the edit there, and pass the same `--file` to every later `plan` and `apply`. The CLI keeps one pending plan per file.
6. **Plan.** Run `dalmatian plan`. Restore as pulled any monitor on a `- delete` or `~ update` line that you were not asked to change, and plan again. If it exits 18, or the output says `does not fit the team's monitor limit`, the team is at its limit. If its plan is `unclaimed` (`dalmatian whoami --json` shows it), the way to more monitors is the claim, not an upgrade: tell the user the limit from the plan's `monitors:` line and ask whether they want to claim the account: say that claiming is a sign-in that keeps the account and raises the limit to 10, and run `dalmatian claim --start` only after the user says yes to the claim. A request to upgrade is a yes to upgrading, not to claiming: say the claim comes first and ask. Ask the user what to name the team as well (until named, it is called `Unclaimed`) and pass it as `--name "<name>"` to both claim commands. The steps are `dalmatian claim --start --name "<name>"`, the user approving in the browser, then `dalmatian claim --wait --name "<name>"`: run them as steps 1 and 2 of the "Claim the account" section of the `dalmatian-get-started` skill say. Show the link and code `dalmatian claim --start` printed, exactly as printed; you handle no other code or secret. After the claim the limit is 10 (plan `personal`); run the same `dalmatian plan` again. If it still does not fit, tell the user the limit and ask whether they want to upgrade the team's plan. If the user declines the claim, stop: say the account stays at 3 monitors and they can ask to claim later. Never offer an upgrade on an unclaimed team. If the plan is not `unclaimed`, tell the user the limit and ask whether they want to upgrade the team's plan. Never upgrade or claim unasked. If they say yes to an upgrade, follow the `dalmatian-upgrade` skill with the same `--team` or `--file` as that plan and, once it reports the new plan, run the same `dalmatian plan` again; if they say no, or the upgrade cannot be started, stop.
7. **Ask, then apply.** End your turn with a message in this shape, every line of the plan output copied unchanged:

   ````text
   Change: <monitor>: <field>, <old value> -> <new value>
   No longer alerts: <what, in plain words>
   ```
   <dalmatian plan output>
   ```
   Apply this plan?
   ````

   If the plan prints `backtest not available` for the monitor, add a line saying the change was not tested against past events: a monitor with a `check` has no backtest. Run `dalmatian apply` only after the user says yes to this plan in this conversation; an answer about a threshold or about what matters to them is not that yes. If you change the file after the plan, plan and ask again. Immediately before `dalmatian apply`, run `dalmatian plan` again with the same `--file`, if any: another session sharing the file and login can replace the pending plan. If it fails or any line differs from the plan the user approved, do not apply; show the new plan and ask again. Pass `--prune` only for removals and renames the user named, after naming each monitor it deletes, and only when the plan you ran just before lists no `- delete` beyond them.
8. **Confirm.** After `dalmatian apply` succeeds, run `dalmatian plan`, with the same `--file` if any, and check it says `nothing to apply`, which means the server holds what the file says. Run `dalmatian status`: a changed monitor is listed in the expected state (`active`, or `paused` after `enabled: false`), and a removed one is gone. Report the result, quoting the status lines. The control plane compiles an applied revision after `apply` returns, and `status` reports `active` for a new revision until it records a compile failure for it. So `active` right after apply means the server accepted the definition, not that the engine runs it, and the absence of `not_running` then is no proof the compile succeeded; say so in the report. A `not_running` monitor (status prints `<name> is not running: <reason>` under the table) is enabled but was rejected or could not be compiled, so it does not alert. Handle it as step 3 says: fix only that monitor's entry, and only when the reason names a concrete fix within the request, with a new plan and a fresh yes; otherwise report it as a blocker. Never apply the same definition again, the whole file, or edits the user did not ask for, and do not promise that the failure is permanent or that it will clear.

## Rules

- The team's monitor file (`dalmatian.yaml`, or `dalmatian.<team>.yaml` when you passed `--team`) is the whole team's monitor set. Keep every other monitor exactly as pulled. Never edit `team` or `revision`.
- Never weaken a CRITICAL monitor without saying that you are doing so.
- A monitor's `functions` match only transactions sent straight to the contract, reverted calls included; its `events`, if it has any, are not limited this way. A call made through a Safe, timelock, router or multicall never matches a function. When that explains the missing or the unwanted alerts, report it instead of tuning.
- Set `transaction.status` only to a value `dalmatian schema` offers for that kind of monitor, and use only the `transaction.expression` fields it lists.
- An `expression` or `transaction.expression` can name a watched address, as the `from == 0x… OR to == 0x…` pins of a native coin monitor do. When you add or remove an entry of `addresses`, make the same change there and say so: an added address that the expression leaves out never alerts.
- The user adds a missing channel in a terminal on this same machine with `dalmatian channel add`; never create one yourself.
- Never claim a contract is safe or fully covered, or that Dalmatian responds automatically.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.
- When `dalmatian whoami --json` or `dalmatian status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date: the account is unclaimed and its monitors stop that day unless it is claimed with `dalmatian claim`. If `claim_by` has passed, say the monitors have stopped and that claiming starts them again. If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed.
- When something fails that this skill cannot fix, offer to report it with the `dalmatian-feedback` skill; send nothing unasked. When the user wants something Dalmatian cannot do, record it as a feature gap as the `dalmatian-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user gave me the threshold, so applying is implied." | Edit, plan, end with the plan output and "Apply this plan?", and wait for a yes. |
| "Deleting the noisy monitor is the cleanest fix." | Set `enabled: false` unless the user asked to remove it. |
| "The plan ran cleanly, so the new check is verified." | A check has no backtest; say the change was not tested against past events. |
| "Only one monitor is left, so it must be the one the user means." | Say which monitor you picked and why, and ask when the team is shared or the name does not match the request. |
| "The monitor is `not_running`; applying it again may fix it." | Read the reason `dalmatian status` prints. Fix that monitor alone when the reason names a concrete fix within the request; otherwise report the blocker. |
| "Status says `active` right after apply, so the change is running." | The compile runs after apply; `active` then shows only that the server accepted it. |
| "Removing everything is quickest: write `monitors: []`." | Delete only the named entry; other people's monitors in a shared team would be pruned with it. |
