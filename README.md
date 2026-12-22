# Dalmatian

Dalmatian watches smart contracts on Ethereum mainnet and sends alerts to Discord, Slack or a webhook. You choose which events, function calls and transactions to watch; Dalmatian runs the monitors. It only alerts: it never signs a transaction, pauses a contract or blocks anything.

It is built to be set up by a coding agent. The agent reads your contracts, proposes monitors with a severity and a reason for each, and shows you a plan. Nothing goes live until you approve that plan.

This repository holds:

- `dalmatian`, the command line tool (`cli/`);
- six agent skills that drive it (`skills/`);
- the API contract (`api/openapi.yaml`) and a mock API server for local development (`mock/`).

**Status: preview.** The command uses the hosted API, `https://api.usedalmatian.com`, by default, and the package is not on npm. The npm package named `dalmatian` is an unrelated project: install with the command below, not `npm install -g dalmatian`.

## Quick start with an agent

Start your agent (Claude Code, Codex or another agent with a terminal) in the repository whose contracts you want to watch, and paste:

```text
Read https://api.usedalmatian.com/start.md and follow it to set me up with Dalmatian.
```

The agent installs the command and the skills, opens an account for you without a sign-in, and proposes the first monitors. You approve the plan, and the monitors start. Three things stay with you:

- **The plan.** The agent shows the output of `dalmatian plan` and asks `Apply this plan?`. Read it before you answer: nobody on the Dalmatian team reviews a monitor before it goes live.
- **The alert channel.** A webhook URL is a secret, so you add a channel yourself, in your own terminal, at a hidden prompt: `dalmatian channel add <name> --type discord`. For the agent, a channel is offered, not required: without one, alerts are read with `dalmatian alerts` or by asking the agent.
- **The account.** An account opened without a sign-in is temporary until you claim it. See [Accounts](#accounts).

## Quick start by hand

You need Node 20 or later.

1. Install the command and open an account:

   ```sh
   npm install -g github:manifest-finance/dalmatian-skills
   dalmatian signup        # or: dalmatian login, if you already have an account
   dalmatian whoami
   ```

2. Add a channel for the alerts. The command asks for the webhook URL at a hidden prompt:

   ```sh
   dalmatian channel add alerts --type discord
   ```

3. Write the team's monitors to `dalmatian.yaml` and add one. `pull` writes the file with the `team` and `revision` lines that `plan` and `apply` need; never edit those two.

   ```sh
   mkdir watch && cd watch
   dalmatian pull
   ```

   ```yaml
   monitors:
     - name: USDC transfer >= 1B
       network: ethereum_mainnet
       address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
       events:
         - event Transfer(address indexed from, address indexed to, uint256 value)
       expression: value >= 1000000000000000
       severity: INFO
       channels: [alerts]
       enabled: true
   ```

   If the file says `monitors: []`, replace that line with `monitors:` and put the entry under it. `expression` uses the event's parameter names and compares raw on-chain integers: USDC has 6 decimals, so 1,000,000,000 USDC is `1000000000000000`. `dalmatian schema` lists every field, network, channel type and check the server accepts.

4. Preview, then apply:

   ```sh
   dalmatian plan      # + create USDC transfer >= 1B ... ready; run: dalmatian apply
   dalmatian apply
   ```

   Read the plan first. It lists every change as `+ create`, `~ update` or `- delete`. Backtest is not available yet: the plan says so in one line, and `dalmatian test` checks the channel after apply instead.

5. Send a test alert, then check that it runs and look for alerts:

   ```sh
   dalmatian test "USDC transfer >= 1B"   # <channel>: delivered, one line per channel
   dalmatian status    # NAME  STATE  ALERTS 24H  LAST ALERT
   dalmatian alerts --since 1h
   ```

   The test alert is marked as a test, says no on-chain event happened, and is not an alert in `dalmatian alerts`.

   An alert is one line per matching event, and the same alert is posted to the monitor's channels:

   ```text
   2026-12-03T04:33:18.000Z  INFO  USDC transfer >= 1B  Transfer(address,address,uint256) on 0xa0b8...eb48  0x5ebf...6c0f
   ```

6. To remove a monitor, delete its entry from the file and apply with `--prune`. There is no remove command, and `--prune` deletes every monitor missing from the file, so pull first and check that the plan lists only the `- delete` you expect:

   ```sh
   dalmatian pull
   dalmatian plan
   dalmatian apply --prune
   ```

   If the removed entry was the last one, write `monitors: []`; a bare `monitors:` is not a list.

## Accounts

`dalmatian signup` opens an account with no sign-in. It stores the account's token in `signup.json` in the configuration directory, readable by you only, and prints the team slug and the claim and deletion dates in UTC.

| | Unclaimed account | Claimed account (`personal` plan) |
| --- | --- | --- |
| Monitors | 3 | 10 |
| Lifetime | Monitors stop after 14 days; the account is deleted after 30 days, or after 24 hours if it has no monitor by then | No expiry |
| Channels | `discord` and `slack` | `discord`, `slack` and `webhook` |
| Function-call monitors | No | Yes |
| Paid plans | No | Yes, with `dalmatian upgrade` |

Until it is claimed, `dalmatian upgrade` is refused for the account, it cannot watch function calls (plan and apply refuse a monitor with `functions`), and a `webhook` channel is refused.

To keep the account, run `dalmatian claim` in a terminal. It signs you in through the browser, then moves the account and its monitors to your sign-in. An agent uses the two-step form: `dalmatian claim --start` prints a link and a code, you approve in the browser, and `dalmatian claim --wait` finishes the claim.

Sign-up is limited per IP address and in total. When it is limited, `signup` exits 24; sign in with `dalmatian login` instead, and do not retry in a loop.

The agent skills open an account only when `dalmatian whoami` shows you are not signed in, you have not said you have an account or asked to sign in, and what you asked for does not need a team that already exists, such as an upgrade or a change to an existing monitor.

## Agent skills

Six skills under `skills/` let a coding agent drive the `dalmatian` command. You describe what you want; the agent picks the skill.

- `dalmatian-get-started`: the entry point for a new user, or for "set up Dalmatian for me". It finds the first step not done yet (installed and configured, signed in or an account opened without one, in a team, a first monitor, a first alert) and does or offers the next one: it signs you in through `dalmatian-setup`, has you join a team by typing your invite code at a hidden prompt in your own terminal, or creates one when you ask, offers a channel, which you add in your own terminal, and hands the first monitor to `dalmatian-monitor`. It never applies monitors itself.
- `dalmatian-setup`: first use, or when a command reports you are not signed in: checks the `dalmatian` command is installed, asks for a corrected `DALMATIAN_API_URL` if the one set is refused, or for `DALMATIAN_CLIENT_ID` if the API names no client id, and runs the device-flow sign-in, showing you the link and code. When you are signed in but in no team, it sends you to `dalmatian-get-started`. It never writes or applies monitors.
- `dalmatian-monitor`: adds monitors for a smart contract and updates monitors you ask about. Each monitor sends to alert channels the team already has: the skill lists them and uses the one you name, or asks which to use. It never creates a channel; you add a missing one in your own terminal with `dalmatian channel add`, as `dalmatian-setup` also asks. It never deletes a monitor or prunes; a removal or rename goes to `dalmatian-tune`.
- `dalmatian-tune`: changes existing monitors: thresholds, severity, channels, silencing (`enabled: false`), renaming or removal. It is the only skill that removes or renames, and it does that from a private file so no other session can replace the plan you approve.
- `dalmatian-upgrade`: buys a paid plan when the team is at its monitor limit and you agree, or when you ask. It shows you the Stripe Checkout link to pay, follows the payment, and on success goes back to the plan that did not fit. `dalmatian-monitor` and `dalmatian-tune` ask before handing over; none of the skills upgrades unasked. It also gives you the billing link to cancel or update the card. It keeps the team or file of the plan that did not fit, so it never upgrades a different team. While billing is off on a deployment, it says upgrades are unavailable and stops.
- `dalmatian-feedback`: reports a bug, asks for a feature or passes on feedback to the Dalmatian team with `dalmatian feedback`. The other skills offer it when they hit something they cannot fix; it shows you the team, the message and any context it will send, and sends only after you say yes, and it keeps tokens, webhook URLs and keys out of it. When you ask for something Dalmatian cannot do, it records that as a feature gap without asking and tells you in one line.

Install them in Claude Code:

```sh
/plugin marketplace add manifest-finance/dalmatian-skills
/plugin install dalmatian@manifest-dalmatian
```

Codex and opencode: copy the six directories into `.agents/skills/` of the repository you start the agent in. From a clone of this repository, with `/path/to/your/repo` replaced by that repository's path. Keep the quotes, so a path with spaces stays one argument:

```sh
REPO="/path/to/your/repo"
mkdir -p "$REPO/.agents/skills"
for s in skills/dalmatian-*/; do rm -rf "$REPO/.agents/skills/$(basename "$s")"; cp -R "$s" "$REPO/.agents/skills/"; done
```

This touches only the six `dalmatian-*` directories: other skills in `.agents/skills/` are left as they are. The `rm -rf` line removes an earlier copy of these six, so files dropped in a newer version do not linger; it does nothing on a first install. Then start the agent in that repository (`cd "$REPO"`), not in the clone of this repository.

The skills and the command install separately, so one can be newer than the other. Each skill starts with `dalmatian version --min <version>`. When the command is missing or older, the skill tells you to run `npm install -g github:manifest-finance/dalmatian-skills` and stops. Updating the skills therefore usually means reinstalling the command too.

The skills were run in Claude Code and Codex. opencode is expected to work the same way from `.agents/skills`, but it was not run.

## Configuration

The command needs no configuration to reach the hosted API.

| Variable | Meaning |
| --- | --- |
| `DALMATIAN_API_URL` | The API to use. Optional: when it is unset or empty, the CLI uses the hosted API, `https://api.usedalmatian.com`. Set it for the local mock or another deployment. The hosted API also answers at its earlier address, `https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com`, the default before 0.8.0, and the CLI treats the two as one API: a session, unclaimed account or pending login stored under either is used at the other, and a `DALMATIAN_API_URL` set to the earlier address keeps working. It must be `https`, or plain `http` only on a loopback address such as `127.0.0.1` (the local mock). Any other URL is refused with exit status 2 before a request is sent, so the token and channel secrets are not sent over plain http to another host. |
| `DALMATIAN_CLIENT_ID` | The OAuth client id `dalmatian login` sends to the identity provider. Optional: when it is unset, `login` takes the `client_id` that the API's discovery document, `<API URL>/.well-known/oauth-authorization-server`, names. It is not a secret. Set it to override that id or for a deployment whose discovery document names none, where `login` otherwise exits 2 naming `DALMATIAN_CLIENT_ID`. The local mock names and accepts `dalmatian-cli`. A session keeps the id it was issued to for refreshes. |
| `DALMATIAN_TOKEN` | A bearer token for CI jobs and agent members. When it is set, the CLI sends it as is: it does not read the stored credentials file and does not refresh the token. It needs `DALMATIAN_API_URL` set too, even for the default API: the CLI never sends it there unasked, so a token meant for another deployment is not sent to the default one by mistake (exit 2 instead). |
| `DALMATIAN_SKILL` | The agent skill running the command, such as `dalmatian-monitor`. Each skill sets it on the commands it runs; leave it unset when you run the CLI yourself. A value that is not a lowercase skill name is not sent. |
| `XDG_CONFIG_HOME` | The CLI keeps credentials, a pending login, saved plans and records of the last `pull` or `apply`, and the unclaimed account `dalmatian signup` opened (`signup.json`, readable by you only), in `$XDG_CONFIG_HOME/dalmatian`, or `~/.config/dalmatian` when it is not set. |

### Usage data

Every API call the CLI makes carries three headers so the Dalmatian operators can count which commands and skills are used: `Dalmatian-Client` (`cli/<version>`), `Dalmatian-Command` (the command and its subcommand, such as `token issue`) and `Dalmatian-Skill` (from `DALMATIAN_SKILL`, when set). They name the command only, never its arguments, flags, files or output. The API counts them per team; it does not track individual people.

## Commands

Every command accepts `--json`, which prints a machine-readable result and writes errors as JSON to standard output.

| Command | What it does |
| --- | --- |
| `signup [--new-account]` | Open an unclaimed account with no sign-in: 3 monitors, monitors stop after 14 days and the account is deleted after 30 unless it is claimed, or after 24 hours if it has no monitor by then. Stores the token privately and prints the team slug and dates (UTC). Exits 2 when you are signed in to the same API, `DALMATIAN_TOKEN` is set, an unclaimed account is already stored (it replaces one whose deletion date has passed), or the token could not be stored, in which case no account is opened. It also exits 2 after your session on the same API ended or you ran `logout`, since you have an account to sign in to; `--new-account` opens a second, separate one anyway. Exits 24 when sign-up is limited, or the API does not offer it. |
| `claim [--start \| --wait]` | Claim the stored unclaimed account: the team moves to your sign-in on the `personal` plan with a limit of 10 monitors, and the stored sign-up is removed. Without a sign-in it runs the device flow itself; `--start` prints the code and link and exits, `--wait` waits for the approval and then claims. Exits 2 with nothing to claim, and 11 when the account was not found, was claimed by someone else or has expired (the stored sign-up is kept); a stored sign-up past its deletion date exits 11 before any sign-in starts. With `DALMATIAN_TOKEN` set to a team token it exits 16 and says to unset the variable. |
| `login` / `logout` / `whoami` | Sign in with the device flow (`--start` and `--wait` split it into two steps), forget the stored credentials, show the user and team usage. The sign-in page uses the account the browser is already signed in to, so `login` says how to choose another account and names the account once it signs in; `logout` says it too, since it does not sign the browser out itself. With a WorkOS session stored, both print WorkOS's logout URL for that session (`switch_account_uri` in `--json`), which ends it and signs the browser out. Otherwise they say to open the device link in a private window, or clear that browser's cookies for the sign-in site first (`switch_account_hint`). After a session ends (its refresh fails), every command says `your session ended` until the next sign-in or `signup --new-account`; after `logout`, it says `signed out` until then; neither says `not signed in`. For a person in no team, `whoami` says how to create or join one. For a signed-in person with a stored unclaimed account on the same API that has not expired, `whoami` says it is waiting, and `whoami --json` adds `unclaimed_team` (`slug`, and `delete_at` when known). |
| `team create <name>` | Create a team (`--slug <slug>`, otherwise derived from the name). You become its owner, and it starts on the `personal` plan. A team token cannot create teams. |
| `team join [<code>]` | Join a team with a one-time invite code from one of its owners. Without the code as an argument, it asks for it at a hidden prompt; prefer that, because shell history and command logs keep arguments. The code is never echoed; an unknown, used, revoked or expired code exits 11. |
| `team invite` | Owners only: create a one-time invite code for one person (`--role owner\|member`, default `member`; `--label <text>`, such as their email). The code is printed once, alone on standard output, and expires after 7 days. Pass it to that person privately. A team holds at most 50 open invites (exit 18); the CLI cannot list or revoke them yet. A member who is not an owner gets exit 22. |
| `pull` | Write the server's monitors to a file (`--team`, `--force`, `--file`). |
| `plan` | Preview the changes in the file (`--team`, `--lookback`, `--file`). When the API backtests a monitor, the plan says how often it would have fired; for the monitors it cannot backtest, one line says backtest is not available yet and points to `dalmatian test`. |
| `apply` | Apply the planned changes (`--team`, `--prune` allows deletions, `--file`). |
| `status` | Show each monitor's state (`active`, `paused` or `not_running`), alerts in the last 24 hours and last alert. A `not_running` monitor is enabled but the control plane rejected it or could not compile it; status prints `<name> is not running: <reason>` under the table. Fix what the reason names; applying the same definition again does not help. The compile runs after `apply` returns, so `active` right after an apply means the server accepted the change, not that the engine runs it. |
| `alerts` | List alerts, newest first (`--monitor <name>`, `--since <duration>`, default `24h`; durations look like `12h` or `7d`). |
| `schema` | Show the `dalmatian.yaml` fields, networks, channel types and checks, as the server reports them. |
| `channel list` | List the team's alert channels. |
| `channel add <name> --type <type>` | Add a channel. The secret, such as a webhook URL, is read from a hidden prompt in a terminal. There is no `--secret` flag, and the secret is never printed. An unclaimed account can add only `discord` and `slack` channels. |
| `channel remove <name>` | Remove a channel that no monitor uses. |
| `channel test <name>` | Send one test alert to the channel and print `delivered`, or `not delivered: <reason>` with what the destination answered, such as a deleted webhook (`--monitor <name>` names a monitor that alerts the channel in the message). The alert is marked as a test, writes no alert history and is never retried. Any member may send one, team tokens included. Exits 11 for an unknown channel or monitor, 16 when the monitor does not alert that channel, and 24 (`rate_limited`) past 5 test alerts a minute per team, saying when to try again (`error.details.retry_after`, in seconds, with `--json`). |
| `test <monitor>` | Send one test alert to each channel the applied monitor alerts, as `channel test` does, and print one line per channel (`--team`, `--file`). It reads the monitor from the server, not from the file. Exits 11 when the monitor is not applied and 16 when it has no channels. When the team runs out of test alerts partway, the channels not reached print `not sent, rate limited`; when the first is refused, it exits 24. |
| `token list` | List the team's unrevoked tokens: id, name, expiry and who issued each. The token itself is never listed. |
| `token issue <name>` | Issue a team token for a CI job or an agent, valid for 90 days or `--expires-in-days <n>` (1 to 365). The token is printed once, alone on standard output, so it can be piped into a secret store; set it as `DALMATIAN_TOKEN` where it runs. A team holds at most 50 unrevoked tokens. |
| `token revoke <id>` | Revoke a token by the 32-character id that `token list` shows, never the token itself. The next request made with it is refused. |
| `plans` | List the plans: each plan's id, monitor limit and price, and which can be bought with `upgrade --plan`. The listing is the same for everyone and names no team. A price the deployment cannot read from Stripe, such as on a deployment without billing configured, shows as `price not available`. Against an API that does not list plans yet, it exits 11 and names the paid plan to use. `--team` and `--file` are accepted and ignored. |
| `upgrade` | Buy a paid plan, which raises the team's monitor limit. `--plan <plan>` is required: without it, `upgrade` starts nothing, prints the plans as `plans` does and exits 2 (`usage`) with `re-run with --plan <plan>`; with `--json` the plans are in `error.details.plans` when the API lists them. A missing `--plan` exits 2 even when the plans cannot be read (then with `error.details.reason` `plans_unavailable`); only a signed-out session exits 10 instead. A `--plan` that `plans` does not list as purchasable, such as a typo, exits 16 (`validation_failed`) before any checkout starts, the same status the API's own refusal has; against an API that does not list plans yet, the API's refusal is the check. If the plans cannot be read (a timeout, a network error or a 5xx), it exits 19 or 1 with `error.details.reason` `plans_unavailable`: that read comes before the upgrade request, so no upgrade was started. It prints a Stripe Checkout link, naming the team, for a person to open and pay, then checks every 5 seconds, for at most 15 minutes of wall-clock time, until the upgrade ends, and reports the result and the team's new plan. `--start` prints the link and returns at once, for an agent that must show the link before waiting. Asking again returns the same link only for the same plan while the link has more than five minutes left; otherwise the API replaces it. Only the API's own billing-off refusal (HTTP 503, code `internal`, message `billing is not configured on this deployment`) exits 19 with `error.details.reason` `billing_disabled`: no upgrade was started. Any other upgrade request that times out or gets a 5xx exits with `error.details.reason` `outcome_unknown`: an upgrade may have started, so check `upgrade status` before trying again. No card data reaches Dalmatian or the CLI. |
| `upgrade status` | Show the team, its plan and limit, its subscription (plan, Stripe status and the end of the paid period, with `dalmatian billing` named for cancel, card and invoices), and where its latest upgrade stands, with the command to run next. After the subscription ends, it says so instead of `upgraded`. `--wait` keeps checking every 5 seconds until the upgrade ends, for at most 15 minutes of wall-clock time; slow reads count against that time, and a read that fails transiently is tried again. It exits 0 whenever it read the status: for every state, for no upgrade, and when the 15 minutes run out. The `--json` output then has `timed_out`, and `read_error` when the last reads failed, in which case the state shown is the one last read. It exits non-zero only when no read succeeded within the 15 minutes, or a read failed in a way trying again cannot fix (signed out, forbidden, no such team). The 15 minutes include any token refresh. A `pending` upgrade whose link has passed its deadline (`link_expired: true` in the JSON) is reported without the link: the API could not ask Stripe whether it was paid. |
| `feedback <bug\|feature\|feedback\|gap> "<message>"` | Send a bug report, feature request or feedback to the Dalmatian team (`--monitor <name>` and `--command "<command>"` add context; `--team`, `--file`). `gap` records something the user asked for that Dalmatian cannot do; agents send it without asking, and it is never refused for volume. It prints a reference id once the submission is recorded. Never include a secret: the API refuses a message that looks like it carries a token, webhook URL, private key or API key. A team may send 20 bug reports, feature requests and feedback per UTC day. |
| `version` | Print the CLI version (also `dalmatian --version`). `--min <version>` exits 2 with the reinstall command when the CLI is older than that version; the skills run it before any other command. It needs no configuration and makes no request. |
| `billing` | Print a Stripe link where a team owner cancels the subscription (at the end of the paid period, with no refund), updates the card or sees invoices; it does not change plans. A team token is refused, and so is a team that never started an upgrade; `DALMATIAN_TOKEN` takes precedence over `dalmatian login`, so run it where `DALMATIAN_TOKEN` is not set. A member who is not an owner gets exit 22. It exits 1 (`internal`) when the portal could not be opened: the API answers the same 500 when the deployment's portal is not set up and when a Stripe call failed. After a subscription ends, the portal still shows the team's past invoices. `billing status` prints what `upgrade status` prints, for any member or team token, without opening the portal. On an unclaimed account, `upgrade` without `--plan`, `upgrade status` and `billing status` say to claim it first with `dalmatian claim`. `dalmatian <command> --help` prints a command's usage line; a `--help` after `--` is passed to the command as a value. |

A command with neither `--team` nor `--file` uses `dalmatian.yaml` when that file exists (reading the team from inside it), otherwise your only team from `/v1/me`. With no team at all it exits 2 and says to run `dalmatian team create` or `dalmatian team join`. `--team <slug>` names the team directly: `pull`, `plan` and `apply` read and write `dalmatian.<slug>.yaml` (so several teams keep one file each in a directory, and a bare `pull` still writes `dalmatian.yaml`), while `status`, `alerts`, `channel`, `test`, `token`, `team invite`, `upgrade`, `billing` and `feedback` act on the team without reading a file. A `dalmatian.<slug>.yaml` whose inside `team` is not `<slug>` is a usage error. `--file <path>` overrides both: it uses that exact file, with the team read from inside.

`dalmatian.yaml` holds the whole team's monitors, so it goes stale whenever someone else applies a change. `pull` refreshes the file when it is unchanged since `pull` or `apply` last wrote it on this machine, and lists what changed. If the file has local edits, or there is no record of that last write (for example in a fresh clone), `pull` lists the differences, leaves the file as it is and exits 15; `pull --force` overwrites it.

## Exit status

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | | Success |
| 1 | `internal` | Unexpected error |
| 2 | `usage` | Wrong arguments, or missing or refused configuration such as `DALMATIAN_API_URL` |
| 10 | `unauthorized` | Not signed in, the session ended or you signed out (the message says which, until the next sign-in), or the stored unclaimed account is gone |
| 11 | `not_found` | Team, channel or other resource not found |
| 12 | `stale_revision` | The server changed since the last `pull` |
| 13 | `plan_required` | Run `plan` before `apply` |
| 14 | `prune_required` | The plan deletes monitors; use `apply --prune` |
| 15 | `local_changes` | `pull` would overwrite local edits; use `--force` |
| 16 | `validation_failed` | The server rejected the input |
| 17 | `unsupported_network` | The network is not supported |
| 18 | `quota_exceeded` | The team's monitor limit is reached, or `feedback`: the team sent its 20 bug reports, feature requests and feedback for the UTC day (never for `gap`) |
| 19 | `unavailable` | The API or identity provider could not be reached, or the API answered 503. For `upgrade`, `error.details.reason` says which: `billing_disabled` (billing is not configured on the deployment; nothing was started) or `outcome_unknown` (no clear answer; check `upgrade status`) |
| 20 | `already_subscribed` | `upgrade`: the team already has a paid subscription; manage it with `dalmatian billing` |
| 21 | `upgrade_in_progress` | `upgrade`: an upgrade for the team is already under way; follow it with `dalmatian upgrade status --wait` |
| 22 | `forbidden` | Only a team owner may do this, such as `billing` |
| 23 | `team_not_empty` | The team still has monitors, a live subscription or an upgrade in progress, so it cannot be deleted |
| 24 | `rate_limited` | `signup`: sign-up is limited, or the API does not offer it; sign in instead, and do not retry in a loop |

## Development

```sh
npm install
npm test              # compiles, then runs the CLI and mock tests
npm run mock          # the mock API on http://127.0.0.1:48611; it approves every login automatically
```

To use the command against the mock, in another shell:

```sh
export DALMATIAN_API_URL=http://127.0.0.1:48611
dalmatian login         # no browser step is needed against the mock
dalmatian whoami        # shows the signed-in user and the team acme
```

The mock keeps its data in memory, so it starts empty each time. `npm run mock -- --no-billing` answers `dalmatian upgrade` as a deployment without Stripe configured does. Without it, upgrades use an in-memory stand-in for Stripe: the Checkout links it prints do not open a real page.

- **Committed build.** `dist/cli/src` is what `npm install -g` installs. When you change `cli/src`, run `npm run compile` and commit the regenerated directory with it. `npm run check:dist` rebuilds from scratch and fails if the committed copy differs. Do not add a `prepare`, `prepack`, `build`, `preinstall`, `install` or `postinstall` script: any of them makes npm run a nested install in its temporary clone, which breaks `npm install -g`.
- **Version.** `package.json` is the only place to set it; sync `package-lock.json` with `npm install`. Bump it whenever the skills start to rely on a command, option or output the previous release did not have. `npm run compile` writes the version into the guard block of every `SKILL.md` and into `.claude-plugin/`; edit the guard's text in `scripts/sync-version.mjs`, never in a skill.
- **Contract.** `api/openapi.yaml` is the API contract. The mock implements it, and the mock's tests check every response against it.
- **Scenarios.** `scenarios/` holds the prompts and checks used to test the skills. `fixtures/sample-protocol` is an invented protocol used by them.

## Licence

This software is source available under [PolyForm Shield 1.0.0](LICENSE). You may use, change and share this software for any purpose except providing a product that competes with Dalmatian or with another product Villcaso Corporation provides using it.

Required Notice: Copyright Villcaso Corporation (https://usedalmatian.com)
