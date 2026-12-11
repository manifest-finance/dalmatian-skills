---
name: lookout-monitor
description: 'Use when the user wants on-chain monitoring or alerts for a smart contract with Manifest Lookout: "monitor this contract", "alert me on upgrades or role changes", or after adding or changing a contract that is already monitored.'
---

# Lookout monitors

Monitors go live when `lookout apply` runs; nobody at Manifest reviews them first. The user is the only review, so they read the `lookout plan` output itself and say yes before you apply.

**Usage attribution.** Put `LOOKOUT_SKILL=lookout-monitor` in front of every `lookout` command you run for this skill, for example `LOOKOUT_SKILL=lookout-monitor lookout whoami --json`. It tells the Lookout operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `lookout` 0.6.0 or later. Before any other `lookout` command, run `lookout version --min 0.6.0`. If it exits 0, go on. If `lookout` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `lookout` command and stop. Tell the user: "Your lookout CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/lookout-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

## Flow

1. **Reconcile.** If no monitor file is present, run `lookout pull`; if it exits 2 asking for `--team`, ask the user which team, never pick one; if it exits 2 saying `you are in no team yet`, hand over to the `lookout-get-started` skill, which offers to join or create a team. Once a team is named, pass that `--team <slug>` to every `lookout` command in this flow (`pull`, `plan`, `apply`, `status`, `channel`); it acts on `lookout.<slug>.yaml`. With a single team and no `--team`, the file is `lookout.yaml`. Otherwise run `lookout plan`; if it lists changes, ask the user what to do with those unapplied edits. On exit 12 run `lookout pull`; ask before `--force`, which discards local edits. If `lookout` is not found, any command exits 10 (`unauthorized`), or a command exits 2 with a message naming `LOOKOUT_API_URL`, stop and hand over to the `lookout-setup` skill.
2. **Schema.** Run `lookout schema`. It is the authority on fields, networks and checks; use nothing it does not list.
3. **Contracts.** For a native coin monitor (step 4), skip the ABI: take each watched address from the repository or the user, show where it came from, and go to step 4. Otherwise find each contract's deployed address and ABI in the repository: deployment files, broadcast logs, `out/` or `artifacts/`. Never invent an address; ask for any you cannot find. For a bare address with no source in the repository, fetch its verified ABI from Sourcify; if it is a proxy, read its EIP-1967 implementation slot (`0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`) with the RPC access already configured and fetch the implementation's ABI, keeping the proxy's address. If that fails, ask for an ABI file or, for a proxy, the implementation address. Never ask for an RPC URL or any API key. When the user names a well-known contract, such as a token, and nothing in the repository gives its address, take the address for that network from the issuer's own deployment list for that chain, such as the token issuer's published contract addresses, or ask the user for the exact address. Do not rely on an address you remember, or on verified source with a matching name or symbol: lookalike and bridged tokens have both. Use verified source only for the ABI, and show the address and where it came from in the proposal so the user can check it.
4. **Patterns.** If the user asked for one specific monitor, such as an alert on transfers above an amount, write exactly that monitor and skip the walk; list the catalog patterns that apply under what is not covered in step 5, as an offer. Otherwise walk every row of `patterns.md` beside this file against the source and ABI for each contract.

   For transfers of the network's native coin (ETH, POL, BNB and the like, not an ERC-20 token), lead your answer with the cause before any caveat. A token transfer emits the standard ERC-20 `Transfer` event, which a monitor on the token contract sees for every holder. A native coin transfer has no such event; the portable trace is the `value` field of the transaction that carries it. So Lookout watches native transfers as a `transaction` monitor on specific addresses (`address`, or up to 20 `addresses`), with `transaction.expression` over `value` in the network's smallest native unit (1,000 ETH, at 18 decimals, is `value >= 1000000000000000000000`). Take the decimals of transaction `value` for that network from the network's own documentation, never from `decimals()` at the watched address, and show the conversion. Do not build a native transfer monitor on a chain-specific system log. The engine admits a transaction when a watched address is its `from`, its `to`, or emits a log during it, so `value` alone would also fire when someone sends 1,000 ETH to a router that merely calls a watched contract. Pin the endpoints in the expression: `value >= 1000000000000000000000 AND (from == 0x… OR to == 0x…)` with each watched address, keeping only the side the user asked about. Because a `transaction` monitor needs those addresses, there is no chain-wide mode; because it reads only the top-level `value`, native coin a contract sends during a call is not seen. Ask which addresses to watch, and say the monitor also alerts when the transaction reverted.
5. **Propose.** On a team whose plan is `unclaimed` (`lookout whoami --json` shows it), propose only event and transaction monitors: the API refuses `functions` until the account is claimed. If watching function calls is what the user needs, say it needs the account claimed and offer the claim as step 8 does; run `lookout claim --start` only after the user says yes to the claim. Show the proposed monitors as a table: name, contract, events or functions, condition, severity, why. Use each pattern's default severity, or the severity the user named (informational is `INFO`). Then state what is not covered: unmonitored ABI events, contracts without an address, checks left out for want of a threshold, that event monitors see only emitted events (a native `transaction` monitor sees only top-level `value`, as step 4 says) and, where you propose `functions`, transactions sent straight to the contract, that a `functions` monitor misses the same call made through a Safe, timelock, router or multicall, and that it also alerts when the call reverted. Ask for every threshold a check needs; without an answer, leave the check out.
6. **Channels.** A channel is optional. Run `lookout channel list`. If the user named one channel for all alerts and it is listed, use it; otherwise ask which channel each severity goes to only when the team has at least one; with none, go straight to the no-channel text below. The user adds a missing channel in a terminal on this same machine with `lookout channel add`; never create one yourself. When a monitor is proposed with no channel, say: "This monitor will run, but nobody is notified. Its alerts are only visible when you ask me, which runs `lookout alerts`. To be notified in Slack or Discord, run `lookout channel add <name> --type <type> --team <slug>` in a terminal on this same machine." Write it as `channels: []`, and state in the proposal, for each such monitor, that it has no channel: `lookout plan` prints only `+ create <name>`, not the channels.
7. **Write** the new monitors into the team's monitor file (shape below).
8. **Plan.** Run `lookout plan`. Restore as pulled any monitor on a `- delete` or `~ update` line that you were not asked to change, and plan again. This skill only adds monitors and updates the ones the user asked about: the plan you show must contain no `- delete`. If the user asks to remove or rename a monitor, hand over to the `lookout-tune` skill, which does both from a private file. If the output says `does not fit the team's monitor limit`, the team is at its limit. If its plan is `unclaimed` (`lookout whoami --json` shows it), the way to more monitors is the claim, not an upgrade: tell the user the limit from the plan's `monitors:` line and ask whether they want to claim the account: say that claiming is a sign-in that keeps the account and raises the limit to 10, and run `lookout claim --start` only after the user says yes to the claim. A request to upgrade is a yes to upgrading, not to claiming: say the claim comes first and ask. The steps are `lookout claim --start`, the user approving in the browser, then `lookout claim --wait`: end your turn with the link and code, and run `claim --wait` when the user replies. Show the link and code `lookout claim --start` printed, exactly as printed; you handle no other code or secret. After the claim the limit is 10 (plan `personal`); run the same `lookout plan` again. If it still does not fit, tell the user the limit and ask whether they want to upgrade the team's plan. If the user declines the claim, stop: say the account stays at 3 monitors and they can ask to claim later. Never offer an upgrade on an unclaimed team. If the plan is not `unclaimed`, tell the user the limit and ask whether they want to upgrade the team's plan. Never upgrade or claim unasked. If they say yes to an upgrade, follow the `lookout-upgrade` skill with the same `--team` or `--file` as that plan and, once it reports the new plan, run the same `lookout plan` again; if they say no, or the upgrade cannot be started, stop.
9. **Ask, then apply.** End your turn with a message that ends like this, every line of the plan output copied unchanged:

   ````text
   ```
   <lookout plan output>
   ```
   Apply this plan?
   ````

   Run `lookout apply` only after the user says yes to this plan in this conversation; the original request is not that yes. If you change the file after the plan, plan and ask again. Immediately before `lookout apply`, run `lookout plan` again with the same `--file`, if any: another session sharing this file and login can replace the pending plan. If it fails or any line differs from the plan the user approved, do not apply; show the new plan and ask again. Never pass `--prune`; if `apply` exits 14 (`prune_required`), the plan deletes a monitor, so stop and plan again. If `apply` exits 18 (`quota_exceeded`), the team reached its limit since the plan: offer the claim or ask about an upgrade as in step 8.
10. **Confirm** with `lookout status` that each new monitor is `active`, and report what was applied, each monitor's exact name, and what is not covered. Later requests find a monitor by that name. The control plane compiles an applied revision after `apply` returns, and `status` reports `active` for a new revision until it records a compile failure for it. So `active` right after apply means the server accepted the definition, not that the engine runs it, and the absence of `not_running` then is no proof the compile succeeded; say so in the report. A `not_running` monitor (status prints `<name> is not running: <reason>` under the table) is enabled but was rejected or could not be compiled, so it does not alert. Report its reason to the user. Fix it only when the reason names something concrete in that new monitor's own entry, such as an expression naming an undeclared parameter: change that entry alone, then plan, show the plan and wait for a fresh yes as in step 9. If the reason is missing, generic or names another team's declaration, report it as a blocker and stop; never rename parameters, edit other monitors or apply again to get around it. Do not promise that the failure is permanent or that it will clear: the control plane can record a new outcome for the same revision, for example after another team releases a conflicting declaration.

## Rules

- The team's monitor file (`lookout.yaml`, or `lookout.<team>.yaml` when you passed `--team`) is the whole team's monitor set, and other people may share the team. Keep every monitor already in it exactly as pulled unless the user asked to change that one. A monitor for a contract outside this repository is not stale.
- Add a monitor as one more entry under `monitors:`, editing the file in place; never rewrite the whole file. If the file says `monitors: []`, replace that line with `monitors:` and put the entry under it.
- Names are unique within the team and identify the monitor in later changes. Make the name say what the monitor is for; if the user gave an owner or prefix for names, start with it.
- Never edit `team` or `revision`.
- Take event fragments from the repository's ABI, written as `event Name(type indexed name, ...)` with the ABI's parameter names, because conditions refer to them. Use `patterns.md` only to know what to look for.
- Monitor an event whenever the function emits one. Use `functions` only for a function that emits no event of its own, or for reverted calls where `lookout schema` offers `failure` for a `functions` monitor; take the fragment from the ABI as `function name(type name, ...)`. Set `transaction.status` only to a value `lookout schema` offers for that kind of monitor. Where it does not offer `failure`, do not propose a monitor for reverted calls; list it under what is not covered.
- Never claim the contract is safe or fully covered, or that Lookout responds automatically.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.
- When `lookout whoami --json` or `lookout status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date: the account is unclaimed and its monitors stop that day unless it is claimed with `lookout claim`. If `claim_by` has passed, say the monitors have stopped and that claiming starts them again. If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed.
- When something fails that this skill cannot fix, offer to report it with the `lookout-feedback` skill; send nothing unasked. When the user wants something Lookout cannot do, record it as a feature gap as the `lookout-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.

## Monitor shape

`expression` is a condition over the parameter names of the listed events and functions, or `null` to match every one. A monitor needs at least one of `events`, `functions` and `transaction`; `lookout schema` describes each. An `expression` compares raw on-chain integers, so an amount the user gives in whole tokens is multiplied by 10 to the token's decimals: 2,000,000,000 of a 6-decimal token such as USDC is `value >= 2000000000000000`. Read the decimals from `decimals()` at the monitor's address on its network, using the RPC access already configured, or from the contract's source in the repository or its verified deployed source; if none of these is available, ask the user. Never assume a token's decimals. Show the conversion in the proposal.

```yaml
  - name: Token mint
    network: ethereum_mainnet
    address: "<address found in the repository>"
    events:
      - event Transfer(address indexed from, address indexed to, uint256 value)
    expression: from == 0x0000000000000000000000000000000000000000
    severity: HIGH
    channels: [<channel from step 6>]
    enabled: true
  - name: Vault sweep called directly
    network: ethereum_mainnet
    address: "<address found in the repository>"
    functions:
      - function sweep(address token, address to, uint256 amount)
    expression: null
    severity: HIGH
    channels: [<channel from step 6>]
    enabled: true
```

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user wants alerts, so I will ask for the webhook." | Ask them to run `lookout channel add` in a terminal on this same machine. A monitor may run with `channels: []`; say what that means (step 6). |
| "The team is at its limit, so I will start an upgrade." | On an `unclaimed` team, offer the claim first. Never upgrade or claim unasked. |
| "The user asked for monitoring, so applying is implied." | End with the plan output and the question, and wait for a yes. |
| "I am unsure of the condition syntax, so I will skip the mint monitor." | Write the zero-address monitor as above. Only a threshold check needs the user. |
| "The user also wants the old monitor gone, so I will prune it in the same apply." | Apply the additions without `--prune`, then remove it with the `lookout-tune` skill. |
| "The user wants every ETH (or other native coin) transfer over an amount; I will list the limits." | Say why first: a native coin transfer has no ERC-20 `Transfer` event, so Lookout matches the top-level `value` of named addresses' transactions, with `from`/`to` pinned in the expression. That misses native coin moved inside contract calls, and needing the addresses is why there is no chain-wide mode. Then ask for the addresses. |
| "This privileged function has no event, so it cannot be monitored." | Write a `functions` monitor and say that it sees direct calls only. |
| "An upgrade is dangerous, so it is CRITICAL." | Use the catalog default. CRITICAL means something is wrong now; a planned upgrade is not. |
