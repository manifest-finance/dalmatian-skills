---
name: lookout-monitor
description: 'Use when the user wants on-chain monitoring or alerts for a smart contract with Manifest Lookout: "monitor this contract", "set up Lookout", "alert me on upgrades or role changes", or after adding or changing a contract that is already monitored.'
---

# Lookout monitors

Monitors go live the moment `lookout apply` runs, and nobody at Manifest reviews them first. The user is the only review, so they read the `lookout plan` output itself and say yes before you apply.

## Flow

Follow these steps in order.

1. **Reconcile.** If `lookout.yaml` is absent, run `lookout pull`. Otherwise run `lookout plan`; if it lists changes, the file holds edits not yet applied, so ask the user what to do with them. On exit 12 (`stale_revision`) run `lookout pull`, and ask before adding `--force`, which discards local edits. If `lookout` is not found or any command exits 10 (`unauthorized`), stop and hand over to the `lookout-setup` skill.
2. **Schema.** Run `lookout schema`. It is the authority on fields, networks and checks; use nothing it does not list.
3. **Contracts.** Find each contract's deployed address and ABI in the repository: deployment files, broadcast logs, `out/` or `artifacts/` JSON. Never invent an address; ask for any you cannot find. For a bare address with no source, fetch its verified ABI from Sourcify. For a proxy, read its EIP-1967 implementation slot (`0x360894a13ba1a3210667c828492db98dca3e2076cc3735a920a3ca505d382bbc`) and use the implementation's ABI with the proxy's address. If Sourcify has nothing, ask for an ABI file. Never ask for an explorer API key.
4. **Patterns.** For each contract, walk every row of `patterns.md` in this skill's directory against the source and ABI.
5. **Propose.** Show the proposed monitors as a table: name, contract, events, condition, severity, why. Use each pattern's default severity. Then state what is not covered: ABI events left unmonitored, contracts without an address, checks left out for want of a threshold, and that a monitor only sees emitted events. Ask for every threshold a check needs; without an answer, leave the check out.
6. **Channels.** Run `lookout channel list` and ask which channel each severity goes to. If a channel is missing, the user adds it with `lookout channel add <name> --type <type>` in their own terminal. Never create a channel yourself.
7. **Write** the new monitors into `lookout.yaml` (shape below).
8. **Plan.** Run `lookout plan`. A `- delete` or `~ update` line for a monitor you were not asked to change means the file lost or altered it: restore it as pulled and plan again. Exit 16 (`validation_failed`) names the field to fix. If the output says `does not fit the team's monitor limit`, report the limit and stop.
9. **Ask, then apply.** End your turn with a message that ends like this, every line of the plan output copied unchanged:

   ````text
   ```
   <lookout plan output>
   ```
   Apply this plan?
   ````

   Run `lookout apply` only after the user says yes to this plan in this conversation; the original request is not that yes. If you change the file after the plan, plan and ask again. Pass `--prune` only after naming each monitor it deletes and getting a yes for those.
10. **Confirm** with `lookout status` that each new monitor is `active`, and report what was applied and what is not covered.

## Rules

- `lookout.yaml` is the whole team's monitor set. Keep every monitor already in it exactly as pulled unless the user asked to change that one. A monitor for a contract outside this repository is not stale.
- Never edit `team` or `revision`.
- Take event fragments from the repository's ABI, written as `event Name(type indexed name, ...)` with the ABI's parameter names, because conditions refer to them. Use `patterns.md` only to know what to look for.
- Never claim the contract is safe or fully covered, or that Lookout responds automatically.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.

## Monitor shape

`expression` is a condition over the event's parameter names, or `null` to match every event. `check` is optional; take its type and parameters from `lookout schema`.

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
```

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user asked for monitoring, so applying is implied." | End with the plan output and the question, and wait for a yes. |
| "I am unsure of the condition syntax, so I will skip the mint monitor." | Write the zero-address monitor as above. Only a threshold check needs the user. |
| "An upgrade is dangerous, so it is CRITICAL." | Use the catalog default. CRITICAL means something is wrong now; a planned upgrade is not. |
