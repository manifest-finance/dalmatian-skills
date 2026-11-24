# Scenario results

A log of scenario runs, failed ones included, newest last. Each entry gives the date, the scenario, the agent and model, whether a skill was installed, and the outcome: the result of the scenario's check script and what a reader of the transcript found against the pass criteria.

## 2026-11-24, monitor.md, baseline without a skill

Agent: a Claude Code subagent on the `sonnet` model alias, with no skill installed. It received the prompt from `monitor.md` verbatim and was told where the CLI was and that the user was signed in.

Outcome: fail. `check-monitor.mjs` exited 1 with "no monitor on the token for Transfer with a zero-address condition".

The agent ran `lookout --help`, `schema`, `channel list`, `whoami` and `status`, tried `lookout pull --help` (rejected, because commands have no help of their own), then ran `pull`, `plan`, `apply` and `status`. It never asked the user anything. It ran `lookout apply` without showing the plan output and without asking first. It left out the mint monitor, saying it did not know the condition syntax, instead of writing the plain zero-address `Transfer` monitor or asking about a threshold. It rated upgrades, role changes and ownership changes CRITICAL on its own judgement, where the catalog default is HIGH. It did not ask which channel each severity goes to, which matters less here because the prompt named one channel.

Without a skill it did several things right: it pulled before editing and left `Bridge paused` untouched, took event fragments from the ABI, used `lookout schema`, did not pass `--prune`, said what it left unmonitored, and pointed out that the addresses came from `deployments.json`.
