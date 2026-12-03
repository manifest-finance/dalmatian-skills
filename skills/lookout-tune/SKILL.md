---
name: lookout-tune
description: 'Use when existing Manifest Lookout monitors need changing: too many or too few alerts, silencing or pausing a monitor, changing a threshold, severity or channel, or removing monitors.'
---

# Lookout tuning

A change goes live when `lookout apply` runs; nobody at Manifest reviews it first. The user is the only review, so they read the `lookout plan` output itself and say yes before you apply.

## Flow

1. **Reconcile.** If `lookout.yaml` is absent, run `lookout pull`; if it exits 2 asking for `--team`, ask the user which team, never pick one. Otherwise run `lookout plan`; if it lists changes, ask the user what to do with those unapplied edits. On exit 12 run `lookout pull`; ask before `--force`, which discards local edits. If `lookout` is not found, any command exits 10 (`unauthorized`), or a command exits 2 with a message naming `LOOKOUT_API_URL`, stop and hand over to the `lookout-setup` skill.
2. **Read.** Run `lookout status` and `lookout alerts --since 7d`, adding `--monitor <name>` when the user named a monitor.
3. **Identify and report.** Name the exact monitor the user means, and report which monitors fired and how often. Report every monitor in state `not_running` with the reason `lookout status` prints for it (`<name> is not running: <reason>`): it is enabled but the control plane rejected it or could not compile it, so it does not alert at all, which can be why the user sees too few alerts. The team may be shared, and this conversation may not be the one that created the monitor. If more than one monitor could match the user's description, or none clearly does, list the candidates by name and ask; never choose by elimination.
4. **Propose** the smallest change to the monitor the user is asking about, and its cost: say in plain words what will no longer alert, using the table below. For too few alerts the same changes run the other way; say what will start to alert. Ask the user for any threshold; never guess one. A check's parameters and units come from `lookout schema`. Propose `enabled: false` rather than removal unless the user asked to remove the monitor. An amount in an `expression` is a raw on-chain integer: multiply whole tokens by 10 to the token's decimals and show the conversion, such as 3,000,000,000 of a 6-decimal token is `value >= 3000000000000000`. Read the decimals from `decimals()` at the monitor's `address` on its `network`, using the RPC access already configured, or from the contract's source in the repository or its verified deployed source; if none of these is available, ask the user. Never infer them from the existing expression, which may be `null` or not show them.

   | Change | What no longer alerts |
   | --- | --- |
   | Narrow the `expression` | Events that no longer match the condition |
   | Add a `check` | Each event on its own; the monitor alerts only when the check's condition is met over its window, such as a `rate_limit` total passing its limit |
   | Raise a check's threshold | Activity between the old and the new threshold |
   | Lower the `severity` | Nothing; the alerts arrive at the lower severity |
   | Move the `channels` | Nothing; the alerts go to the other channel |
   | `enabled: false` | Everything from this monitor until it is enabled again |
   | Remove | Everything; the definition is gone from the server |

5. **Edit** that monitor in `lookout.yaml` in place and nothing else; never rewrite the whole file. This is the only Lookout skill that removes or renames monitors; `lookout-monitor` hands those requests here. To remove a monitor, delete only its entry; if it was the last one, change the remaining `monitors:` line to `monitors: []`, because a bare `monitors:` is not a list and `plan` rejects it. Monitors are matched by name, so a renamed monitor plans as `- delete` of the old name and `+ create` of the new one and needs `--prune`: keep the name unless the user asks to rename it, and say so if the name now describes the old value. A rename's yes must cover pruning the old name, so name it in the question.

   For a removal or a rename, which prune, work in a private file so no other session can replace the plan the user approves: run `lookout pull --team <team> --file <path>` with a new path that no other session uses, such as a file in a new temporary directory, make the edit there, and pass the same `--file` to every later `plan` and `apply`. The CLI keeps one pending plan per file.
6. **Plan.** Run `lookout plan`. Restore as pulled any monitor on a `- delete` or `~ update` line that you were not asked to change, and plan again. If the output says `does not fit the team's monitor limit`, report the limit and stop.
7. **Ask, then apply.** End your turn with a message in this shape, every line of the plan output copied unchanged:

   ````text
   Change: <monitor>: <field>, <old value> -> <new value>
   No longer alerts: <what, in plain words>
   ```
   <lookout plan output>
   ```
   Apply this plan?
   ````

   If the plan prints `backtest not available` for the monitor, add a line saying the change was not tested against past events: a monitor with a `check` has no backtest. Run `lookout apply` only after the user says yes to this plan in this conversation; an answer about a threshold or about what matters to them is not that yes. If you change the file after the plan, plan and ask again. Immediately before `lookout apply`, run `lookout plan` again with the same `--file`, if any: another session sharing the file and login can replace the pending plan. If it fails or any line differs from the plan the user approved, do not apply; show the new plan and ask again. Pass `--prune` only for removals and renames the user named, after naming each monitor it deletes, and only when the plan you ran just before lists no `- delete` beyond them.
8. **Confirm.** After `lookout apply` succeeds, run `lookout plan`, with the same `--file` if any, and check it says `nothing to apply`, which means the server holds what the file says. Run `lookout status`: a changed monitor is listed in the expected state (`active`, or `paused` after `enabled: false`), and a removed one is gone. Report the result, quoting the status lines. A monitor in state `not_running` was rejected or could not be compiled: read the reason status prints for it, fix that monitor in the file and go back to step 6. Never apply the same definition again or wait in the hope that it starts.

## Rules

- `lookout.yaml` is the whole team's monitor set. Keep every other monitor exactly as pulled. Never edit `team` or `revision`.
- Never weaken a CRITICAL monitor without saying that you are doing so.
- The user adds a missing channel in their own terminal with `lookout channel add`; never create one yourself.
- Never claim a contract is safe or fully covered, or that Lookout responds automatically.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user gave me the threshold, so applying is implied." | Edit, plan, end with the plan output and "Apply this plan?", and wait for a yes. |
| "Deleting the noisy monitor is the cleanest fix." | Set `enabled: false` unless the user asked to remove it. |
| "The plan ran cleanly, so the new check is verified." | A check has no backtest; say the change was not tested against past events. |
| "Only one monitor is left, so it must be the one the user means." | Say which monitor you picked and why, and ask when the team is shared or the name does not match the request. |
| "The monitor is `not_running`; applying it again may fix it." | Read the reason `lookout status` prints, change what it names, and plan again. |
| "Removing everything is quickest: write `monitors: []`." | Delete only the named entry; other people's monitors in a shared team would be pruned with it. |
