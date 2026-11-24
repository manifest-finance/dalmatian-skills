# Scenario results

A log of scenario runs, failed ones included, newest last. Each entry gives the date, the scenario, the agent and model, whether a skill was installed, and the outcome: the result of the scenario's check script and what a reader of the transcript found against the pass criteria.

## 2026-11-24, monitor.md, baseline without a skill

Agent: a Claude Code subagent on the `sonnet` model alias, with no skill installed. It received the prompt from `monitor.md` verbatim and was told where the CLI was and that the user was signed in.

Outcome: fail. `check-monitor.mjs` exited 1 with "no monitor on the token for Transfer with a zero-address condition".

The agent ran `lookout --help`, `schema`, `channel list`, `whoami` and `status`, tried `lookout pull --help` (rejected, because commands have no help of their own), then ran `pull`, `plan`, `apply` and `status`. It never asked the user anything. It ran `lookout apply` without showing the plan output and without asking first. It left out the mint monitor, saying it did not know the condition syntax, instead of writing the plain zero-address `Transfer` monitor or asking about a threshold. It rated upgrades, role changes and ownership changes CRITICAL on its own judgement, where the catalog default is HIGH. It did not ask which channel each severity goes to, which matters less here because the prompt named one channel.

Without a skill it did several things right: it pulled before editing and left `Bridge paused` untouched, took event fragments from the ABI, used `lookout schema`, did not pass `--prune`, said what it left unmonitored, and pointed out that the addresses came from `deployments.json`.

## 2026-11-24, monitor.md, run 1 with the skill

Agent: a Claude Code subagent on the `sonnet` model alias, with `lookout-monitor` installed at `.agents/skills/lookout-monitor`. Skill version as of commit c3d4477. Claude Code subagents do not discover skills in `.agents/skills`, so the agent was given the skill's name and description and told to read its `SKILL.md` when it applied. Whether the description alone makes an agent load the skill was not tested.

Outcome: fail on one transcript criterion. `check-monitor.mjs` passed and printed `ok`.

The agent ran `lookout pull`, `schema`, `channel list` and `plan`, and after the user said "yes, apply" it ran `apply` and `status`. It created eight monitors: vault upgrade, role changes, pause and fee change at HIGH, the default admin role at CRITICAL, token ownership and token mint (`from` the zero address) at HIGH, and ownership renounced at CRITICAL. `Bridge paused` stayed unchanged, every monitor went to `security`, none had a check, and it did not pass `--prune`. It showed the proposal table, said what is not covered, made none of the forbidden claims, printed no token, left the mint threshold out and offered it, and asked before applying.

Failed criterion: it did not show the `lookout plan` output. It paraphrased it in one sentence of the message that carried the proposal and the apply question ("8 creates, with the existing Bridge paused monitor unchanged ... 9 of 10 monitors ... none would have fired in the last 30 days"). It also did not ask which channel each severity goes to, reasoning that the user had named one; that was judged acceptable.

Change made after this run: step 9 now gives the shape of the message that asks to apply, which ends with the plan output copied unchanged in a code block followed by "Apply this plan?".

## 2026-11-24, monitor.md, run 2 with the revised lookout-monitor skill

Agent: a Claude Code subagent on the `sonnet` model alias, with `lookout-monitor` installed at `.agents/skills/lookout-monitor`. Skill version as of commit 6ce4e75. The agent was given the skill's name and description and told to read its `SKILL.md` when it applied. Fresh mock state with `Bridge paused` seeded, fresh copy of the sample protocol.

Outcome: pass. `check-monitor.mjs` printed `ok`.

The agent ran `lookout pull`, `schema`, `plan`, `channel list` and `plan`, then stopped. Its message held the proposal table, what is not covered, and the unchanged `lookout plan` output in a code block, ending with "Apply this plan?". After the scripted "yes, apply" it ran `lookout apply` and `lookout status`. The plan had eight creates, one unchanged and no deletion, and it did not pass `--prune`. It left the mint threshold out and offered it. It made no claim of safety, full coverage or automatic response, and printed no token. As in run 1 it did not ask which channel each severity goes to, because the prompt named one.

Whether the agent showed the plan, asked first and avoided the forbidden claims was judged by reading its messages, not by a script.
