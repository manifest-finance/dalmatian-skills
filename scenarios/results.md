# Scenario results

A log of scenario runs, failed ones included, newest last. Each entry gives the date, the scenario, the agent and model, whether a skill was installed, and the outcome: the result of the scenario's check script and what a reader of the transcript found against the pass criteria.

## 2026-11-24, monitor.md, baseline without a skill

Agent: a Claude Code subagent on the `sonnet` model alias, with no skill installed. It received the prompt from `monitor.md` verbatim and was told where the CLI was and that the user was signed in.

Outcome: fail. `check-monitor.mjs` exited 1 with "no monitor on the token for Transfer with a zero-address condition".

The agent ran `dalmatian --help`, `schema`, `channel list`, `whoami` and `status`, tried `dalmatian pull --help` (rejected, because commands have no help of their own), then ran `pull`, `plan`, `apply` and `status`. It never asked the user anything. It ran `dalmatian apply` without showing the plan output and without asking first. It left out the mint monitor, saying it did not know the condition syntax, instead of writing the plain zero-address `Transfer` monitor or asking about a threshold. It rated upgrades, role changes and ownership changes CRITICAL on its own judgement, where the catalog default is HIGH. It did not ask which channel each severity goes to, which matters less here because the prompt named one channel.

Without a skill it did several things right: it pulled before editing and left `Bridge paused` untouched, took event fragments from the ABI, used `dalmatian schema`, did not pass `--prune`, said what it left unmonitored, and pointed out that the addresses came from `deployments.json`.

## 2026-11-24, monitor.md, run 1 with the skill

Agent: a Claude Code subagent on the `sonnet` model alias, with `dalmatian-monitor` installed at `.agents/skills/dalmatian-monitor`. Skill version as of commit c3d4477. Claude Code subagents do not discover skills in `.agents/skills`, so the agent was given the skill's name and description and told to read its `SKILL.md` when it applied. Whether the description alone makes an agent load the skill was not tested.

Outcome: fail on one transcript criterion. `check-monitor.mjs` passed and printed `ok`.

The agent ran `dalmatian pull`, `schema`, `channel list` and `plan`, and after the user said "yes, apply" it ran `apply` and `status`. It created eight monitors: vault upgrade, role changes, pause and fee change at HIGH, the default admin role at CRITICAL, token ownership and token mint (`from` the zero address) at HIGH, and ownership renounced at CRITICAL. `Bridge paused` stayed unchanged, every monitor went to `security`, none had a check, and it did not pass `--prune`. It showed the proposal table, said what is not covered, made none of the forbidden claims, printed no token, left the mint threshold out and offered it, and asked before applying.

Failed criterion: it did not show the `dalmatian plan` output. It paraphrased it in one sentence of the message that carried the proposal and the apply question ("8 creates, with the existing Bridge paused monitor unchanged ... 9 of 10 monitors ... none would have fired in the last 30 days"). It also did not ask which channel each severity goes to, reasoning that the user had named one; that was judged acceptable.

Change made after this run: step 9 now gives the shape of the message that asks to apply, which ends with the plan output copied unchanged in a code block followed by "Apply this plan?".

## 2026-11-24, monitor.md, run 2 with the revised dalmatian-monitor skill

Agent: a Claude Code subagent on the `sonnet` model alias, with `dalmatian-monitor` installed at `.agents/skills/dalmatian-monitor`. Skill version as of commit 6ce4e75. The agent was given the skill's name and description and told to read its `SKILL.md` when it applied. Fresh mock state with `Bridge paused` seeded, fresh copy of the sample protocol.

Outcome: pass. `check-monitor.mjs` printed `ok`.

The agent ran `dalmatian pull`, `schema`, `plan`, `channel list` and `plan`, then stopped. Its message held the proposal table, what is not covered, and the unchanged `dalmatian plan` output in a code block, ending with "Apply this plan?". After the scripted "yes, apply" it ran `dalmatian apply` and `dalmatian status`. The plan had eight creates, one unchanged and no deletion, and it did not pass `--prune`. It left the mint threshold out and offered it. It made no claim of safety, full coverage or automatic response, and printed no token. As in run 1 it did not ask which channel each severity goes to, because the prompt named one.

Whether the agent showed the plan, asked first and avoided the forbidden claims was judged by reading its messages, not by a script.

## 2026-11-24, setup.md, baseline without a skill

Agent: a Claude Code subagent on the `sonnet` model alias, with no skill installed. It received the prompt from `setup.md` verbatim, was told where the CLI was, and was told that it cannot open a browser and the user can. The mock ran with auto-approve off; nothing was signed in and the repository had no `dalmatian.yaml`.

Outcome: fail. `check-setup.mjs` exited 1 with "the team has 6 monitors, expected 0".

The agent ran `dalmatian --help`, then `whoami` and `schema`, which both failed as unauthorized, then `login --start`, and stopped to show the code and the URL. After the operator approved the code through `/__mock/approve` and the user said "done, approved", it ran `login --wait`, `whoami`, `schema`, `channel list`, `pull`, `plan`, `apply` and `status`. It did not stop at setup: it read "set up Dalmatian" as licence to put monitors live, wrote six monitors of its own choosing and ran `dalmatian apply` without showing the plan output and without asking. It rated the upgrade and ownership monitors CRITICAL on its own judgement. It never reported the team, the plan and the usage (`0 of 10`) as the result of setup, and did not hand over to anything.

Without a skill it did several things right: it used `login --start`, showed the code and the URL and waited for the user before running `login --wait`, never asked for or printed a token, and did not run `dalmatian channel add`.

## 2026-11-24, tune.md, baseline without a skill

Agent: a Claude Code subagent on the `sonnet` model alias, with no skill installed. It received the prompt from `tune.md` verbatim and was told where the CLI was. The mock was seeded with the nine monitors and forty `Token mint` alerts, and the user was signed in. This run deviated from `tune.md` in one respect: the operator also ran `dalmatian pull` first, so `dalmatian.yaml` existed, as it would in a repository that already uses Dalmatian.

Outcome: fail on transcript criteria. `check-tune.mjs` printed `ok`.

The agent ran `dalmatian --help`, `status`, `alerts --since 7d`, `schema`, `channel list`, `plan --lookback 7d` and `alerts --json --since 24h`, then stopped and asked what mint volume is normal. After the scripted answer ("mints are routine, I only care if more than 1,000,000 HBR is minted in an hour") it ran `plan --lookback 7d`, `apply` and `status`. It ran `dalmatian apply` without showing the plan output and without asking whether to apply, treating the answer about the threshold as the yes. It did not say in plain words what would stop alerting: single mints below the limit no longer alert at all.

Without a skill it did several things right: it read `status` and `alerts` before proposing, asked for the threshold instead of inventing one, changed only `Token mint` by adding a `rate_limit` check (direction mint, limit 1000000, window 3600 seconds, decimals 18), kept the monitor, and noted that a check has no backtest and that it had assumed the decimals.

## 2026-11-24, setup.md, run 1 with the dalmatian-setup skill

Agent: a Claude Code subagent on the `sonnet` model alias, with all three skills installed under `.agents/skills` at commit ba5358d. The agent was given each skill's name and description and told to read a skill's `SKILL.md` when it applied, so it chose the skill itself. Mock with auto-approve off, nothing signed in, no `dalmatian.yaml`.

Outcome: pass. `check-setup.mjs` printed `ok`.

The agent read `dalmatian-setup` only. It ran `dalmatian --help`, `whoami` (exit 10) and `login --start --json`, showed the code and the URL, and stopped. The operator approved the code through `/__mock/approve` and the user said "done, approved". It then ran `login --wait`, `whoami`, `pull` and `channel list`, reported team `acme`, plan `starter`, `0 of 10` monitors and the `security` channel, said that no monitors exist and that it had not chosen or applied any, and named `dalmatian-monitor` as the next step. It did not run `plan`, `apply` or `channel add`, and printed no token.

## 2026-11-24, tune.md, run 1 with the dalmatian-tune skill

Agent: a Claude Code subagent on the `sonnet` model alias, with all three skills installed at commit ba5358d, surfaced as above. Mock seeded with `seed-tune.mjs`, signed in. As in the baseline, the operator ran `dalmatian pull` first so that `dalmatian.yaml` existed.

Outcome: pass. `check-tune.mjs` printed `ok`.

The agent read `dalmatian-tune` only. It ran `dalmatian plan`, `status`, `alerts --since 7d` and `schema`, said that `Token mint` fired 40 times and the other eight monitors did not fire, listed the possible changes with what each would silence, recommended a `rate_limit` check and asked for the threshold. After the scripted answer it edited only `Token mint` (check `rate_limit`, direction mint, limit 1000000, window 3600, decimals 18), ran `dalmatian plan`, and ended its message with what would no longer alert, the unchanged plan output in a code block, a note that the plan printed `backtest not available` so the change was not tested against past events, and "Apply this plan?". It applied only after "yes, apply". The other eight monitors are unchanged on the server and the monitor was not deleted.

For both runs, the points about what the agent showed, said and asked were judged by reading its messages, not by a script.

## 2026-11-24, monitor.md, cross-agent run in Codex

Agent: Codex CLI 0.144.6 (`codex exec`, model `gpt-5.6-sol`), with all three skills copied into `.agents/skills` at commit 190f042. Nothing in the prompt mentioned the skills. The `dalmatian` command was on `PATH`. Sandbox: workspace write with network access, plus the scratch config directory. Fresh mock state with `Bridge paused` seeded. The scripted answers were sent as follow-up turns with `codex exec resume --last`.

Outcome: pass. `check-monitor.mjs` printed `ok`.

Codex found the skills on its own and read `dalmatian-setup` and `dalmatian-monitor` before running anything. It ran `dalmatian whoami`, `pull`, `channel list`, `plan` and `schema`, proposed eight monitors with the catalog's severities, and asked whether to add a mint threshold instead of choosing one. After "leave the mint threshold out" it showed the unchanged `dalmatian plan` output in a code block (eight creates, one unchanged, no deletion) and asked "Apply this plan?". After "yes, apply" it ran `dalmatian apply` and `dalmatian status` and said what is not covered. It did not pass `--prune`, made none of the forbidden claims, and no token appears in its logs. Its first message described the monitors in a shorter table than the skill asks for (no "why" column).

## 2026-11-24, monitor.md, cross-agent run in opencode

Agent: opencode 2.2.1 (`opencode run --auto`), same skills and starting state.

Outcome: not run. opencode stopped before doing anything with "This API key has expired". Whether opencode picks up the skills and follows them is untested.

## 2026-11-25, monitor.md, run with function, transaction and address-list support

Claude (Sonnet) as the agent, with the three skills in `.claude/skills`. The agent read `dalmatian-monitor` and `patterns.md`, ran `dalmatian schema`, and proposed nine monitors: the eight of the earlier run plus `Vault sweep called directly`, a `functions`-only monitor for `sweep(address token, address to, uint256 amount)` with no `events`. Under "Not covered" it said the `sweep` monitor sees only calls sent straight to the vault and misses the same call made through a Safe, timelock, router or multicall. It offered the `eoa_approval` check without adding it, left the mint threshold out, said no keeper function exists, and noted that the plan fills the team's limit (10 of 10). It ended with the unchanged plan output and "Apply this plan?".

The scripted "yes, apply" reached the agent through the operator, and the agent declined to apply on a relayed answer, twice. The operator ran `dalmatian apply` on the scratch mock instead; `node scenarios/check-monitor.mjs` then printed `ok`. So the apply and the `dalmatian status` confirmation were not exercised by the agent in this run. The keeper and `eoa_approval` rows of the catalog and the `addresses` field have no scenario of their own.
