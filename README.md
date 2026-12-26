# Dalmatian

Dalmatian is for teams with smart contracts on Ethereum mainnet: your coding agent sets up monitors for them, and Dalmatian sends an alert to Discord, Slack or a webhook when one matches.

You choose which events, function calls and transactions to watch. The agent reads your contracts, proposes monitors with a severity and a reason for each, and shows you a plan. Nothing goes live until you approve that plan. Dalmatian only alerts: it never signs a transaction, pauses a contract or blocks anything.

**Website:** [usedalmatian.com](https://usedalmatian.com)

**Pricing:** Free is $0 for 10 monitors. Pro is $99 a month for 100 monitors. An account opened without a sign-in holds 3 until you claim it. See [pricing](https://usedalmatian.com/pricing).

**Status: preview.** The package is not on npm. The npm package named `dalmatian` is an unrelated project, so install with the commands below, not `npm install -g dalmatian`.

## Where things live

| What | Where | Licence |
| --- | --- | --- |
| The `dalmatian` command, the agent skills, the API contract and a mock API | This repository: [`cli/`](cli), [`skills/`](skills), [`api/openapi.yaml`](api/openapi.yaml), [`mock/`](mock) | PolyForm Shield 1.0.0 |
| The API behind the hosted service | [manifest-finance/dalmatian](https://github.com/manifest-finance/dalmatian) | PolyForm Shield 1.0.0 |
| The engine that watches the chain, a modified OpenZeppelin Monitor | [manifest-finance/dalmatian-engine](https://github.com/manifest-finance/dalmatian-engine) | AGPL-3.0 |

You do not need the API or engine repositories to use Dalmatian: the command uses the hosted API, `https://api.usedalmatian.com`, by default.

## Choose a way in

| You have | Use |
| --- | --- |
| A coding agent with a terminal, such as Claude Code or Codex | [Quick start with an agent](#quick-start-with-an-agent) |
| A chat without a terminal on your machine, such as Claude on the web | [Quick start in a chat](#quick-start-in-a-chat) |
| A terminal and no agent | [Quick start by hand](#quick-start-by-hand) |

## Quick start with an agent

Start your agent in the repository whose contracts you want to watch, and paste:

```text
Read https://api.usedalmatian.com/start.md and follow it to set me up with Dalmatian.
```

[start.md](https://api.usedalmatian.com/start.md) is a page of instructions for the agent. It can change, so open it first if you want to see exactly what the agent will read. It has the agent:

1. Install the `dalmatian` command globally, if it is missing: `npm install -g github:manifest-finance/dalmatian-skills`. This needs Node 20 or later.
2. Ask where to put the six [agent skills](#agent-skills), then install them with `npx skills@1.5.18`, a third-party installer from npm. The default is your home directory, for all your projects; the other choice is the current project only. It asks before replacing a `dalmatian-*` skill you already have.
3. Follow the `dalmatian-get-started` skill. It signs you in, or runs `dalmatian signup` to open an account without a sign-in if you have none, and proposes the first monitors.

The command and the skills both come from the `main` branch of this repository. After you approve a plan, the agent also adds a short note to your `AGENTS.md` or `CLAUDE.md` saying the repository is watched; it does not commit it.

Three things stay with you:

- **The plan.** The agent shows the output of `dalmatian plan` and asks `Apply this plan?`. Read it before you answer: nobody on the Dalmatian team reviews a monitor before it goes live.
- **The alert channel.** A webhook URL is a secret, so you add a channel yourself, in your own terminal, at a hidden prompt: `dalmatian channel add <name> --type discord`. For the agent, a channel is offered, not required: without one, alerts are read with `dalmatian alerts` or by asking the agent.
- **The account.** An account opened without a sign-in is temporary until you claim it. See [Accounts](#accounts).

## Quick start in a chat

Without a terminal, Dalmatian works through a connector that you add once.

- **Claude:** follow the steps at [api.usedalmatian.com/connect](https://api.usedalmatian.com/connect), then ask for an alert in plain words. On a Team or Enterprise plan, an Owner adds the connector for the organization first.
- **Another product:** if it accepts custom MCP connectors, add `https://api.usedalmatian.com/mcp`.

You sign in to Dalmatian when you connect. The chat needs neither the command nor the skills.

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

| | Unclaimed account | Claimed account (Free plan) |
| --- | --- | --- |
| Monitors | 3 | 10 |
| Lifetime | Monitors stop after 14 days; the account is deleted after 30 days, or after 24 hours if it has no monitor by then | No expiry |
| Channels | `discord` and `slack` | `discord`, `slack` and `webhook` |
| Function-call monitors | No | Yes |
| Pro plan | No | Yes, with `dalmatian upgrade` |

The command and the API call the Free plan `personal` and the Pro plan `pro`.

Until it is claimed, `dalmatian upgrade` is refused for the account, it cannot watch function calls (plan and apply refuse a monitor with `functions`), and a `webhook` channel is refused.

To keep the account, run `dalmatian claim` in a terminal. It signs you in through the browser, then moves the account and its monitors to your sign-in. An agent uses the two-step form: `dalmatian claim --start` prints a link and a code, you approve in the browser, and `dalmatian claim --wait` finishes the claim.

To delete your account, run `dalmatian account delete` in a terminal. It shows which teams it deletes and which you leave, then asks you to type your email address, or the account id it shows when the server gives no address: check the teams it lists before you do. It is permanent. A paid plan on a team it deletes ends at once, with no refund, and only with `--cancel-subscription`; to use the rest of the paid period, cancel with `dalmatian billing` first and delete the account after it ends. An invoice that is still open when the plan ends stays open: the card on file is no longer charged for it, it can still be paid from its Stripe page, and paying it does not start the plan again. Stripe keeps the invoices and billing records. An unclaimed account needs no deletion: it goes by itself unless it is claimed.

Sign-up is limited per IP address and in total. When it is limited, `signup` exits 24; sign in with `dalmatian login` instead, and do not retry in a loop.

The agent skills open an account only when `dalmatian whoami` shows you are not signed in, you have not said you have an account or asked to sign in, and what you asked for does not need a team that already exists, such as an upgrade or a change to an existing monitor.

## Agent skills

You describe what you want; the agent picks the skill. None of them applies a plan before you approve it. [docs/skills.md](docs/skills.md) says what each one does and will not do.

| Skill | Use it to |
| --- | --- |
| `dalmatian-get-started` | Set up Dalmatian from wherever you are; the entry point for a new user |
| `dalmatian-setup` | Check the command is installed and sign in |
| `dalmatian-monitor` | Add monitors for a contract, or update ones you ask about |
| `dalmatian-tune` | Change thresholds, severity or channels; silence, rename or remove a monitor |
| `dalmatian-upgrade` | Move to Pro, or get the link to cancel or update the card |
| `dalmatian-feedback` | Report a bug, ask for a feature or send feedback |

### Install the skills

The agent quick start does this for you. To do it yourself, install the command first:

```sh
npm install -g github:manifest-finance/dalmatian-skills
```

Then install the skills one of these ways, not both, so your agent does not list each skill twice.

**Claude Code and Codex**, with the installer the quick start uses. It replaces any `dalmatian-*` skills already in the place it installs to, edits included.

```sh
# For all your projects: ~/.agents/skills/ and ~/.claude/skills/ (or $CLAUDE_CONFIG_DIR/skills/ when that is set)
npx --yes skills@1.5.18 add manifest-finance/dalmatian-skills --agent claude-code codex --yes --global

# Or for one project, from its root: .agents/skills/, .claude/skills/ and skills-lock.json
npx --yes skills@1.5.18 add manifest-finance/dalmatian-skills --agent claude-code codex --yes
```

**Claude Code only**, as a plugin:

```text
/plugin marketplace add manifest-finance/dalmatian-skills
/plugin install dalmatian@manifest-dalmatian
```

Then tell the agent: `get me started with Dalmatian`.

The skills were run in Claude Code and Codex. opencode is expected to work from a project's `.agents/skills/`, but it was not run.

The skills and the command install separately, so one can be newer than the other. Each skill starts with `dalmatian version --min <version>`. When the command is missing or older, the skill tells you to run the `npm install -g` command above and stops. Updating the skills therefore usually means reinstalling the command too.

## Configuration

The command needs no configuration to reach the hosted API. [docs/configuration.md](docs/configuration.md) lists the environment variables, such as `DALMATIAN_TOKEN` for CI jobs, where credentials are stored, and the usage data the command sends.

## Commands

<details>
<summary>Every command and its options</summary>

Every command accepts `--json`, which prints a machine-readable result and writes errors as JSON to standard output.

| Command | What it does |
| --- | --- |
| `signup [--new-account]` | Open an unclaimed account with no sign-in: 3 monitors, monitors stop after 14 days and the account is deleted after 30 unless it is claimed, or after 24 hours if it has no monitor by then. Stores the token privately and prints the team slug and dates (UTC). Exits 2 when you are signed in to the same API, `DALMATIAN_TOKEN` is set, an unclaimed account is already stored (it replaces one whose deletion date has passed), or the token could not be stored, in which case no account is opened. It also exits 2 after your session on the same API ended or you ran `logout`, since this machine was signed in before and you sign in with that account (it may have no team); `--new-account` opens a second, separate one anyway. Exits 24 when sign-up is limited, or the API does not offer it. |
| `claim [--start \| --wait] [--name <name>]` | Claim the stored unclaimed account: the team moves to your sign-in on the `personal` plan with a limit of 10 monitors, and the stored sign-up is removed. `--name` then names the team (it is `Unclaimed` until named; a team that already has a name keeps it); if naming fails, the claim stands, and it prints the `team rename` command to retry and exits with the rename's error. Without `--name`, a team still named `Unclaimed` gets a line saying how to name it. Without a sign-in it runs the device flow itself; `--start` prints the code and link and exits, `--wait` waits for the approval and then claims. Exits 2 with nothing to claim, and 11 when the account was not found, was claimed by someone else or has expired (the stored sign-up is kept); a stored sign-up past its deletion date exits 11 before any sign-in starts. With `DALMATIAN_TOKEN` set to a team token it exits 16 and says to unset the variable. |
| `login` / `logout` / `whoami` | Sign in with the device flow (`--start` and `--wait` split it into two steps), forget the stored credentials, show the user and team usage. The sign-in page uses the account the browser is already signed in to, so `login` says how to choose another account and names the account once it signs in; `logout` says it too, since it does not sign the browser out itself. With a WorkOS session stored, both print WorkOS's logout URL for that session (`switch_account_uri` in `--json`), which ends it and signs the browser out. Otherwise they say to open the device link in a private window, or clear that browser's cookies for the sign-in site first (`switch_account_hint`). After a session ends (its refresh fails), every command says `your session ended` until the next sign-in or `signup --new-account`; after `logout`, it says `signed out` until then; neither says `not signed in`. For a person in no team, `whoami` says how to create or join one. For a signed-in person with a stored unclaimed account on the same API that has not expired and is not one of their teams, `whoami` says it is waiting, and `whoami --json` adds `unclaimed_team` (`slug`, and `delete_at` when known). |
| `team create <name>` | Create a team (`--slug <slug>`, otherwise derived from the name). You become its owner, and it starts on the `personal` plan. A team token cannot create teams. |
| `team join [<code>]` | Join a team with a one-time invite code from one of its owners. Without the code as an argument, it asks for it at a hidden prompt; prefer that, because shell history and command logs keep arguments. The code is never echoed; an unknown, used, revoked or expired code exits 11. |
| `team invite` | Owners only: create a one-time invite code for one person (`--role owner\|member`, default `member`; `--label <text>`, such as their email). The code is printed once, alone on standard output, and expires after 7 days. Pass it to that person privately. A team holds at most 50 open invites (exit 18); the CLI cannot list or revoke them yet. A member who is not an owner gets exit 22. |
| `team rename <name>` | Owners only: rename a team (`--team <slug>` when you are in several); the slug does not change. A member who is not an owner gets exit 22. |
| `pull` | Write the server's monitors to a file (`--team`, `--force`, `--file`). |
| `plan` | Preview the changes in the file (`--team`, `--lookback`, `--file`). Each new or changed monitor shows its severity, contracts and alert channels, or `NO CHANNEL`. When the API backtests a monitor, the plan says how often it would have fired; for the monitors it cannot backtest, one line says backtest is not available yet and points to `dalmatian test`. Exits 18 after printing the plan when the changes do not fit the monitor limit. |
| `apply` | Apply the planned changes (`--team`, `--prune` allows deletions, `--file`). |
| `status` | Show each monitor's state (`active`, `paused`, `pending` or `not_running`), alerts in the last 24 hours and last alert. A `not_running` monitor is enabled but the control plane rejected it or could not compile it; status prints `<name> is not running: <reason>` under the table. Fix what the reason names; applying the same definition again does not help. The compile runs after `apply` returns: until the revision is compiled and loaded by the engine the monitor is `pending`, and status prints `<name> is pending: <reason>`. `--json` also gives each monitor's `compiled_at`. A server that sends no `compiled_at` does not report compiles, and there `active` right after an apply means only that the server accepted the change. |
| `alerts` | List alerts, newest first (`--monitor <name>`, `--since <duration>`, default `24h`; durations look like `12h` or `7d`). |
| `schema` | Show the `dalmatian.yaml` fields, networks, channel types and checks, as the server reports them. |
| `channel list` | List the team's alert channels. |
| `channel add <name> --type <type>` | Add a channel. The secret, such as a webhook URL, is read from a hidden prompt in a terminal. There is no `--secret` flag, and the secret is never printed. An unclaimed account can add only `discord` and `slack` channels. |
| `channel remove <name>` | Remove a channel that no monitor uses. |
| `channel test <name>` | Send one test alert to the channel and print `delivered`, or `not delivered: <reason>` with what the destination answered, such as a deleted webhook (`--monitor <name>` names a monitor that alerts the channel in the message). The alert is marked as a test and writes no alert history. When the destination asks for a short wait, the API tries once more in the same request; after any other failure nothing is sent later, so fix the cause and run the command again. Any member may send one, team tokens included. Exits 11 for an unknown channel or monitor, 16 when the monitor does not alert that channel, and 24 (`rate_limited`) past 5 test alerts a minute per team, saying when to try again (`error.details.retry_after`, in seconds, with `--json`). When the API gives no clear answer (a timeout, a dropped connection or a 5xx), it exits 19 or 1 and says that the test may have arrived (`error.details.reason` is `outcome_unknown`): look at the channel before you send another. A `--file` that does not exist exits 2 and sends nothing. |
| `test <monitor>` | Send one test alert to each channel the applied monitor alerts, as `channel test` does, and print one line per channel (`--team`, `--file`). It reads the monitor from the server, not from the file. Exits 11 when the monitor is not applied and 16 when it has no channels. When the first send fails, the command exits with that error, such as 24 past the limit of 5 a minute; after no clear answer, as described for `channel test`, the error also lists the channels not tried. Once the first send is answered it exits 0, and each line says what happened: a channel the API refuses prints `not sent: <reason>`, and one without a clear answer prints `unconfirmed: <reason>`, since that test may have arrived. When the team runs out of test alerts or the sign-in stops working, the run stops there and the channels left print `not sent, <why>`. For channels it did not get to, it prints the `channel test` command for each; run those, because running `test` again starts over with the first channel. With `--json`, `channels` has an entry per channel (in `error.details` when the first send got no clear answer): `status` is `delivered`, `not_delivered` (the destination refused it), `not_sent` or `unconfirmed` (it may have arrived; `delivered` is then `null`), `error` and `message` say why, and `command` is the command for a channel the run did not get to. A `--file` that does not exist exits 2 and sends nothing. |
| `token list` | List the team's unrevoked tokens: id, name, expiry and who issued each. The token itself is never listed. |
| `token issue <name>` | Issue a team token for a CI job or an agent, valid for 90 days or `--expires-in-days <n>` (1 to 365). The token is printed once, alone on standard output, so it can be piped into a secret store; set it as `DALMATIAN_TOKEN` where it runs. A team holds at most 50 unrevoked tokens. |
| `token revoke <id>` | Revoke a token by the 32-character id that `token list` shows, never the token itself. The next request made with it is refused. |
| `plans` | List the plans: each plan's id, monitor limit and price, and which can be bought with `upgrade --plan`. The listing is the same for everyone and names no team. A price the deployment cannot read from Stripe, such as on a deployment without billing configured, shows as `price not available`. Against an API that does not list plans yet, it exits 11 and names the paid plan to use. `--team` and `--file` are accepted and ignored. |
| `upgrade` | Buy a paid plan, which raises the team's monitor limit. `--plan <plan>` is required: without it, `upgrade` starts nothing, prints the plans as `plans` does and exits 2 (`usage`) with `re-run with --plan <plan>`; with `--json` the plans are in `error.details.plans` when the API lists them. A missing `--plan` exits 2 even when the plans cannot be read (then with `error.details.reason` `plans_unavailable`); only a signed-out session exits 10 instead. A `--plan` that `plans` does not list as purchasable, such as a typo, exits 16 (`validation_failed`) before any checkout starts, the same status the API's own refusal has; against an API that does not list plans yet, the API's refusal is the check. If the plans cannot be read (a timeout, a network error or a 5xx), it exits 19 or 1 with `error.details.reason` `plans_unavailable`: that read comes before the upgrade request, so no upgrade was started. It prints a Stripe Checkout link, naming the team, for a person to open and pay, then checks every 5 seconds, for at most 15 minutes of wall-clock time, until the upgrade ends, and reports the result and the team's new plan. `--start` prints the link and returns at once, for an agent that must show the link before waiting. Asking again returns the same link only for the same plan while the link has more than five minutes left; otherwise the API replaces it. Only the API's own billing-off refusal (HTTP 503, code `internal`, message `billing is not configured on this deployment`) exits 19 with `error.details.reason` `billing_disabled`: no upgrade was started. Any other upgrade request that times out or gets a 5xx exits with `error.details.reason` `outcome_unknown`: an upgrade may have started, so check `upgrade status` before trying again. No card data reaches Dalmatian or the CLI. |
| `upgrade status` | Show the team, its plan and limit, its subscription (plan, Stripe status and the end of the paid period, with `dalmatian billing` named for cancel, card and invoices), and where its latest upgrade stands, with the command to run next. After the subscription ends, it says so instead of `upgraded`. `--wait` keeps checking every 5 seconds until the upgrade ends, for at most 15 minutes of wall-clock time; slow reads count against that time, and a read that fails transiently is tried again. It exits 0 whenever it read the status: for every state, for no upgrade, and when the 15 minutes run out. The `--json` output then has `timed_out`, and `read_error` when the last reads failed, in which case the state shown is the one last read. It exits non-zero only when no read succeeded within the 15 minutes, or a read failed in a way trying again cannot fix (signed out, forbidden, no such team). The 15 minutes include any token refresh. A `pending` upgrade whose link has passed its deadline (`link_expired: true` in the JSON) is reported without the link: the API could not ask Stripe whether it was paid. |
| `feedback <bug\|feature\|feedback\|gap> "<message>"` | Send a bug report, feature request or feedback to the Dalmatian team (`--monitor <name>` and `--command "<command>"` add context; `--team`, `--file`). `gap` records something the user asked for that Dalmatian cannot do; agents send it without asking, and it is never refused for volume. It prints a reference id once the submission is recorded. Never include a secret: the API refuses a message that looks like it carries a token, webhook URL, private key or API key. A team may send 20 bug reports, feature requests and feedback per UTC day. |
| `account delete` | Delete your account for good: your sign-in, and every team you are the only member of, with its channels, tokens, invites, alert history and feedback. You leave every other team; it goes on, and tokens you issued there keep working, but feedback you sent there is deleted. The command first shows all of this. In a terminal it then asks you to type your email address, or the account id when the server gives no address; what you typed before the question does not count. Without a terminal, or with `--json`, it never asks: it exits 25 unless `--confirm <account>` gives that address, or the account id it shows (the only choice when the server gives no address). Until then it sends nothing but reads. It exits 23 while a team it would delete has monitors or an upgrade under way, 26 while you are the only owner of a team with other people in it, and 27 while a team it would delete has a paid plan, unless you pass `--cancel-subscription`: the plan then ends at once, with no refund and no credit. The message gives the commands that clear each of these. After a success it removes the account's sign-in from this machine, and nothing else. After a deletion that was refused or failed, the sign-in stays, and `error.details.reason` says what is known: `deleted` (but the stored sign-in could not be removed), `nothing_deleted` (by this request), `incomplete` (it stopped partway) or `outcome_unknown` (the answer was lost); for the last two, run the same command again to finish it. If it then exits 10 because your session ended, the stored sign-in is removed and the account may already be gone: do not sign in only to check, because that can open a new account. A team token and an unclaimed account exit 16. |
| `version` | Print the CLI version (also `dalmatian --version`). `--min <version>` exits 2 with the reinstall command when the CLI is older than that version; the skills run it before any other command. It needs no configuration and makes no request. |
| `billing` | Print a Stripe link where a team owner cancels the subscription (at the end of the paid period, with no refund), updates the card or sees invoices; it does not change plans. A team token is refused, and so is a team that never started an upgrade; `DALMATIAN_TOKEN` takes precedence over `dalmatian login`, so run it where `DALMATIAN_TOKEN` is not set. A member who is not an owner gets exit 22. It exits 1 (`internal`) when the portal could not be opened: the API answers the same 500 when the deployment's portal is not set up and when a Stripe call failed. After a subscription ends, the portal still shows the team's past invoices. `billing status` prints what `upgrade status` prints, for any member or team token, without opening the portal. On an unclaimed account, `upgrade` without `--plan`, `upgrade status` and `billing status` say to claim it first with `dalmatian claim`. `dalmatian <command> --help` prints a command's usage line; a `--help` after `--` is passed to the command as a value. |

A command with neither `--team` nor `--file` uses `dalmatian.yaml` when that file exists (reading the team from inside it), otherwise your only team from `/v1/me`. With no team at all it exits 2 and says to run `dalmatian team create` or `dalmatian team join`. `--team <slug>` names the team directly: `pull`, `plan` and `apply` read and write `dalmatian.<slug>.yaml` (so several teams keep one file each in a directory, and a bare `pull` still writes `dalmatian.yaml`), while `status`, `alerts`, `channel`, `test`, `token`, `team invite`, `upgrade`, `billing` and `feedback` act on the team without reading a file. A `dalmatian.<slug>.yaml` whose inside `team` is not `<slug>` is a usage error. `--file <path>` overrides both: it uses that exact file, with the team read from inside.

`dalmatian.yaml` holds the whole team's monitors, so it goes stale whenever someone else applies a change. `pull` refreshes the file when it is unchanged since `pull` or `apply` last wrote it on this machine, and lists what changed. If the file has local edits, or there is no record of that last write (for example in a fresh clone), `pull` lists the differences, leaves the file as it is and exits 15; `pull --force` overwrites it.

</details>

## Exit status

<details>
<summary>Every exit code</summary>

| Code | Name | Meaning |
| --- | --- | --- |
| 0 | | Success |
| 1 | `internal` | Unexpected error |
| 2 | `usage` | Wrong arguments, or missing or refused configuration such as `DALMATIAN_API_URL` |
| 10 | `unauthorized` | Not signed in, the session ended or you signed out (the message says which, until the next sign-in), or the stored sign-up token no longer reaches an account: it was claimed, or it is gone |
| 11 | `not_found` | Team, channel or other resource not found |
| 12 | `stale_revision` | The server changed since the last `pull` |
| 13 | `plan_required` | Run `plan` before `apply` |
| 14 | `prune_required` | The plan deletes monitors; use `apply --prune` |
| 15 | `local_changes` | `pull` would overwrite local edits; use `--force` |
| 16 | `validation_failed` | The server rejected the input |
| 17 | `unsupported_network` | The network is not supported |
| 18 | `quota_exceeded` | The team's monitor limit is reached (`plan` prints the plan first), or `feedback`: the team sent its 20 bug reports, feature requests and feedback for the UTC day (never for `gap`) |
| 19 | `unavailable` | The API or identity provider could not be reached, or the API answered 503. For `upgrade`, `error.details.reason` says which: `billing_disabled` (billing is not configured on the deployment; nothing was started) or `outcome_unknown` (no clear answer; check `upgrade status`). For `account delete`, `channel test` and `test`, see that command |
| 20 | `already_subscribed` | `upgrade`: the team already has a paid subscription; manage it with `dalmatian billing` |
| 21 | `upgrade_in_progress` | `upgrade`: an upgrade for the team is already under way; follow it with `dalmatian upgrade status --wait` |
| 22 | `forbidden` | Only a team owner may do this, such as `billing` |
| 23 | `team_not_empty` | `account delete`: a team it would delete still has monitors or an upgrade in progress |
| 24 | `rate_limited` | `signup`: sign-up is limited, or the API does not offer it; sign in instead, and do not retry in a loop. `channel test` and `test`: the team has sent its 5 test alerts this minute; the message says when to try again |
| 25 | `confirmation_required` | `account delete`: nothing was deleted, because `--confirm` is missing or what you typed does not name the signed-in account |
| 26 | `last_owner` | `account delete`: you are the only owner of a team that other people are in |
| 27 | `subscription_active` | `account delete`: a team it would delete has a paid plan; `--cancel-subscription` ends the plan at once, with no refund |

</details>

## Development

[docs/development.md](docs/development.md) covers running the tests, the mock API and the committed build. Issues are welcome; pull requests are not accepted yet. See [CONTRIBUTING.md](CONTRIBUTING.md), and [SECURITY.md](SECURITY.md) to report a vulnerability.

## Licence

This repository is source available, under [PolyForm Shield 1.0.0](LICENSE). In plain language:

**You may:**

- use it for any purpose the noncompete below does not rule out, including commercially and inside your company;
- read it, change it and build on it;
- share it, changed or not, if you pass on the licence (or its URL) and the `Required Notice` line below.

**You may not:**

- use it to provide a product or service that competes with it, or with any product that Villcaso Corporation or any of its affiliates provides using it. This applies even if yours is free of charge or works through a different kind of interface.

This is a summary, not the licence and not legal advice. Where they differ, [LICENSE](LICENSE) applies.

Required Notice: Copyright Villcaso Corporation (https://usedalmatian.com)
