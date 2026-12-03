# lookout-skills

Manifest Lookout is managed on-chain monitoring. You choose which contract events to watch and where the alerts go, and Lookout runs the monitors and sends the alerts to your channels.

This repository holds the tooling for it: a TypeScript command line tool named `lookout`, a mock API server for local development, and agent skills that drive the tool.

The Lookout API is not live yet. This version runs against the bundled mock server only, and `LOOKOUT_API_URL` has no default: you must set it.

## Install

This version is distributed from GitHub only and is not on npm.

```sh
npm install -g github:manifest-finance/lookout-skills
```

Node 20 or later is required. While the repository is private, the install needs read access to it, through an SSH key or a GitHub token that git can use. The compiled command is committed under `dist/cli/src`, so the install runs no build step and needs no TypeScript toolchain.

When you change the sources under `cli/src`, run `npm run compile` and commit the regenerated `dist/cli/src` with them: that directory is what `npm install -g` installs. `npm run check:dist` rebuilds from scratch and fails if the committed copy differs from the sources. Do not add a `prepare`, `prepack`, `build`, `preinstall`, `install` or `postinstall` script: any of them makes npm run a nested install in its temporary clone, and under `npm install -g` that install breaks the global install.

## Configuration

| Variable | Meaning |
| --- | --- |
| `LOOKOUT_API_URL` | The API to use. Required; there is no default. It must be `https`, or plain `http` only on a loopback address such as `127.0.0.1` (the local mock). Any other URL is refused with exit status 2 before a request is sent, so the token and channel secrets are not sent over plain http to another host. |
| `LOOKOUT_CLIENT_ID` | The OAuth client id `lookout login` sends to the identity provider. Required for `login`; there is no default, because the provider issues it and the discovery document at `$LOOKOUT_API_URL/.well-known/oauth-authorization-server` names the provider but not the id. The local mock accepts `lookout-cli`. A session keeps the id it was issued to for refreshes. |
| `LOOKOUT_TOKEN` | A bearer token for CI jobs and agent members. When it is set, the CLI sends it as is: it does not read the stored credentials file and does not refresh the token. |
| `XDG_CONFIG_HOME` | The CLI keeps credentials, a pending login, saved plans and records of the last `pull` or `apply` in `$XDG_CONFIG_HOME/lookout`, or `~/.config/lookout` when it is not set. |

## Run against the mock

```sh
npm install
npm run mock          # listens on http://127.0.0.1:48611 and approves every login automatically
```

In another shell:

```sh
export LOOKOUT_API_URL=http://127.0.0.1:48611
export LOOKOUT_CLIENT_ID=lookout-cli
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
| `token list` | List the team's unrevoked tokens: id, name, expiry and who issued each. The token itself is never listed. |
| `token issue <name>` | Issue a team token for a CI job or an agent, valid for 90 days or `--expires-in-days <n>` (1 to 365). The token is printed once, alone on standard output, so it can be piped into a secret store; set it as `LOOKOUT_TOKEN` where it runs. A team holds at most 50 unrevoked tokens. |
| `token revoke <id>` | Revoke a token by the 32-character id that `token list` shows, never the token itself. The next request made with it is refused. |

`pull`, `status`, `alerts`, `channel` and `token` use the team in `lookout.yaml` when the file exists. If `--team` is also given and names a different team, the command fails with a usage error. With no file, it uses `--team`, otherwise your only team. `plan` and `apply` always use the file's team. `--file` selects a different file.

`lookout.yaml` holds the whole team's monitors, so it goes stale whenever someone else applies a change. `pull` refreshes the file when it is unchanged since `pull` or `apply` last wrote it on this machine, and lists what changed. If the file has local edits, or there is no record of that last write (for example in a fresh clone), `pull` lists the differences, leaves the file as it is and exits 15; `pull --force` overwrites it.

## Exit status

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | | Success |
| 1 | `internal` | Unexpected error |
| 2 | `usage` | Wrong arguments, or missing or refused configuration such as `LOOKOUT_API_URL` |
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

The skills were run in Claude Code and Codex. opencode is expected to work the same way from `.agents/skills`, but it was not run.

This version is distributed from GitHub only, runs against the mock only, and is not on npm. `npx` distribution follows once the package name and licence are decided.

## Scenarios

`scenarios/` holds the prompts, checks and recorded runs used to test the skills. `fixtures/sample-protocol` is an invented protocol used by them.
