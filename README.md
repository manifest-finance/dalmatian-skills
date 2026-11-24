# lookout-skills

A TypeScript command line tool named `lookout`, a mock API server for local development, and agent skills that drive the tool.

The Lookout API is not live yet. This version runs against the bundled mock server only, and `LOOKOUT_API_URL` has no default: you must set it.

## Install

This version is distributed from GitHub only and is not on npm.

```sh
npm install -g github:manifest-finance/lookout-skills
```

Node 20 or later is required.

## Run against the mock

```sh
npm install
npm run mock          # listens on http://127.0.0.1:48611 and approves every login automatically
```

In another shell:

```sh
export LOOKOUT_API_URL=http://127.0.0.1:48611
lookout login         # no browser step is needed against the mock
lookout whoami        # shows the signed-in user and the team acme
```

The mock keeps its data in memory, so it starts empty each time.

## Commands

Every command accepts `--json`, which prints a machine-readable result and writes errors as JSON to standard output.

| Command | What it does |
| --- | --- |
| `login` / `logout` / `whoami` | Sign in with the device flow (`--start` and `--wait` split it into two steps), forget the stored credentials, show the user and team usage. |
| `pull` | Write the server's monitors to `lookout.yaml` (`--team`, `--force`, `--file`). |
| `plan` | Preview the changes in `lookout.yaml` and a backtest (`--lookback`, `--file`). |
| `apply` | Apply the planned changes (`--prune` allows deletions, `--file`). |
| `status` | Show each monitor's state, alerts in the last 24 hours and last alert. |
| `alerts` | List alerts, newest first (`--monitor <name>`, `--since <duration>`, default `24h`; durations look like `12h` or `7d`). |
| `schema` | Show the `lookout.yaml` fields, networks, channel types and checks, as the server reports them. |
| `channel list` | List the team's alert channels. |
| `channel add <name> --type <type>` | Add a channel. The secret, such as a webhook URL, is read from a hidden prompt in a terminal. There is no `--secret` flag, and the secret is never printed. |
| `channel remove <name>` | Remove a channel that no monitor uses. |

`pull`, `status`, `alerts` and `channel` use the team in `lookout.yaml` when the file exists. If `--team` is also given and names a different team, the command fails with a usage error. With no file, it uses `--team`, otherwise your only team. `plan` and `apply` always use the file's team. `--file` selects a different file.

`lookout.yaml` holds the whole team's monitors, so it goes stale whenever someone else applies a change. `pull` refreshes the file when it is unchanged since `pull` or `apply` last wrote it on this machine, and lists what changed. If the file has local edits, or there is no record of that last write (for example in a fresh clone), `pull` lists the differences, leaves the file as it is and exits 15; `pull --force` overwrites it.

## Exit status

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | | Success |
| 1 | `internal` | Unexpected error |
| 2 | `usage` | Wrong arguments or missing configuration |
| 10 | `unauthorized` | Not signed in, or the session ended |
| 11 | `not_found` | Team, channel or other resource not found |
| 12 | `stale_revision` | The server changed since the last `pull` |
| 13 | `plan_required` | Run `plan` before `apply` |
| 14 | `prune_required` | The plan deletes monitors; use `apply --prune` |
| 15 | `local_changes` | `pull` would overwrite local edits; use `--force` |
| 16 | `validation_failed` | The server rejected the input |
| 17 | `unsupported_network` | The network is not supported |
| 18 | `quota_exceeded` | The team's monitor limit is reached |
| 19 | `unavailable` | The API or identity provider could not be reached |

## Agent skills

Three skills under `skills/` let a coding agent drive the `lookout` command:

- `lookout-setup`: first use in a repository: check the `lookout` command is installed and sign in.
- `lookout-monitor`: set up monitors and alert channels for a smart contract.
- `lookout-tune`: change existing monitors: thresholds, severity, channels, silencing or removal.

Claude Code:

```sh
/plugin marketplace add manifest-finance/lookout-skills
/plugin install lookout@manifest-lookout
```

Codex and opencode: copy the three directories into `.agents/skills/` in the repository where the agent runs. From a clone of this repository:

```sh
mkdir -p /path/to/your/repo/.agents/skills
cp -R skills/lookout-setup skills/lookout-monitor skills/lookout-tune /path/to/your/repo/.agents/skills/
```

Every agent needs the `lookout` command installed (see Install) and `LOOKOUT_API_URL` set.

This version is distributed from GitHub only, runs against the mock only, and is not on npm. `npx` distribution follows once the package name and licence are decided.

## Scenarios

`scenarios/` holds the prompts, checks and recorded runs used to test the skills. `fixtures/sample-protocol` is an invented protocol used by them.
