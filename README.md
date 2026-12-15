# dalmatian

Dalmatian is managed on-chain monitoring. You choose which contract events, function calls and transactions to watch and where the alerts go, and Dalmatian runs the monitors and sends the alerts to your channels.

This repository holds the tooling for it: a TypeScript command line tool named `dalmatian`, a mock API server for local development, and agent skills that drive the tool.

The Dalmatian API runs on a staging deployment for internal testers (see [Staging quick start](#staging-quick-start)) and on the bundled mock server for local development. There is no production API yet. Until the API has a stable domain, the CLI uses the staging API by default, so bare `dalmatian` commands need no configuration; `DALMATIAN_API_URL` points it at the mock or another deployment instead.

## Install

This version is distributed from GitHub only and is not on npm.

```sh
npm install -g github:manifest-finance/dalmatian
```

Node 20 or later is required. While the repository is private, the install needs read access to it, through an SSH key or a GitHub token that git can use. The compiled command is committed under `dist/cli/src`, so the install runs no build step and needs no TypeScript toolchain.

When you change the sources under `cli/src`, run `npm run compile` and commit the regenerated `dist/cli/src` with them: that directory is what `npm install -g` installs. `npm run check:dist` rebuilds from scratch and fails if the committed copy differs from the sources. Do not add a `prepare`, `prepack`, `build`, `preinstall`, `install` or `postinstall` script: any of them makes npm run a nested install in its temporary clone, and under `npm install -g` that install breaks the global install.

## Configuration

| Variable | Meaning |
| --- | --- |
| `DALMATIAN_API_URL` | The API to use. Optional: when it is unset or empty, the CLI uses the staging API, `https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com` (a temporary default until the API has a stable domain). Set it for the local mock or another deployment. It must be `https`, or plain `http` only on a loopback address such as `127.0.0.1` (the local mock). Any other URL is refused with exit status 2 before a request is sent, so the token and channel secrets are not sent over plain http to another host. |
| `DALMATIAN_CLIENT_ID` | The OAuth client id `dalmatian login` sends to the identity provider. Optional: when it is unset, `login` takes the `client_id` that the API's discovery document, `<API URL>/.well-known/oauth-authorization-server`, names. It is not a secret. Set it to override that id, or for a deployment whose discovery document names none (one from before lookout-api#110), where `login` otherwise exits 2 naming `DALMATIAN_CLIENT_ID`. The local mock names and accepts `dalmatian-cli`. A session keeps the id it was issued to for refreshes. |
| `DALMATIAN_TOKEN` | A bearer token for CI jobs and agent members. When it is set, the CLI sends it as is: it does not read the stored credentials file and does not refresh the token. It needs `DALMATIAN_API_URL` set too, even for staging: the CLI never sends it to the default API, so a token meant for another deployment is not sent to staging by mistake (exit 2 instead). |
| `DALMATIAN_SKILL` | The agent skill running the command, such as `dalmatian-monitor`. Each skill sets it on the commands it runs; leave it unset when you run the CLI yourself. A value that is not a lowercase skill name is not sent. |
| `XDG_CONFIG_HOME` | The CLI keeps credentials, a pending login, saved plans and records of the last `pull` or `apply`, and the unclaimed account `dalmatian signup` opened (`signup.json`, readable by you only), in `$XDG_CONFIG_HOME/dalmatian`, or `~/.config/dalmatian` when it is not set. |

### Usage data

Every API call the CLI makes carries three headers so the Dalmatian operators can count which commands and skills are used (lookout-api ADR-0013): `Dalmatian-Client` (`cli/<version>`), `Dalmatian-Command` (the command and its subcommand, such as `token issue`) and `Dalmatian-Skill` (from `DALMATIAN_SKILL`, when set). They name the command only, never its arguments, flags, files or output. The API counts them per team; it does not track individual people.

## Staging quick start

Internal testers share one staging team, `e2e`. It holds at most 10 monitors across everyone, and every alert goes to one shared Discord channel, `e2e-discord`.

There are two ways to work: ask a coding agent with the Dalmatian skills installed (recommended), or run the `dalmatian` commands yourself. Both start with the same setup, and both follow the same rules for the shared team.

### Sharing the `e2e` team

- The team holds 10 monitors in total. Keep one or two at a time, and remove them when you finish.
- Every alert lands in the shared Discord channel. Keep thresholds quiet, such as the 1,000,000,000 USDC example below; do not monitor every transfer of a busy token.
- Use severity `INFO` unless you are testing severity routing.
- Start each monitor's name with your own name, so others can tell it is yours.
- Never change or remove another tester's monitor. `dalmatian.yaml` holds the whole team's monitors, including other testers', so a plan that shows a change you did not make means the file is out of date, not that the change is yours to apply.

### Setup

**Before you start:** to sign in, ask Bryan to add you to the Dalmatian staging WorkOS organisation. Sign-in codes come by email, so use the address he adds. Starting without an account, below, needs no such step, but claiming the account later does need a sign-in. You also need Node 20 or later and read access to this repository.

The short way: start your agent in the directory you want to work in and paste this.

```text
Read https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com/start.md and follow it to set me up with Dalmatian.
```

An agent with a terminal, such as Claude Code or Codex, installs the command and the skills, signs you in and walks you to a first monitor. In a chat with no terminal, it tells you how to add the Dalmatian connector instead. The steps below do the same by hand.

The command reaches staging with no configuration, so the agent runs plain `dalmatian` commands and you can run them yourself or from another agent session as well. The agent installs the skills with the `skills` installer from npm, which asks for Node 22.20 or later.

1. Install the command:

   ```sh
   npm install -g github:manifest-finance/dalmatian
   dalmatian --help
   ```

2. For the agent track, install the skills. In Claude Code:

   ```sh
   /plugin marketplace add manifest-finance/dalmatian
   /plugin install dalmatian@manifest-dalmatian
   ```

   For Codex or opencode, copy the skill directories into `.agents/skills/` of the repository you will start the agent in, as described in [Agent skills](#agent-skills). Start the agent there in the next section.

3. Nothing to configure: the command uses the staging API by default and takes the client id from it. If `dalmatian login` in the next step exits 2 naming `DALMATIAN_CLIENT_ID`, the staging deployment does not serve the client id yet (lookout-api#110). Set it in the shell you start the agent from, so the agent's `dalmatian` commands see it too:

   ```sh
   export DALMATIAN_CLIENT_ID=client_01M8TQRS80TAVHGXAX0HHF3M8D
   ```

4. Sign in once. `dalmatian login` prints a link and a code: open the link, sign in with the emailed code, and confirm the code the command printed. Then check you are in team `e2e`:

   ```sh
   dalmatian login
   dalmatian whoami      # e2e  staging-e2e  <n> of 10 monitors
   ```

   If `whoami` prints `you are in no team yet` instead of a team, ask an owner of `e2e` for an invite code and join with it. The command asks for the code at a hidden prompt, so it stays out of your shell history. The code works once:

   ```sh
   dalmatian team join
   ```

   The CLI keeps the session, so the agent uses it without signing in again. If you skip this step, the `dalmatian-get-started` skill starts the same sign-in from inside the agent, shows you the link and code, and walks you through joining a team.

### Start without an account

An agent with a shell can open a Dalmatian account for you with no sign-in: `dalmatian signup`. It stores the account's token privately in `signup.json` in the configuration directory and prints the team slug, `3 monitors` and the claim and deletion dates, in UTC. The account holds 3 monitors. If nobody claims it within 14 days, its monitors stop; after 30 days it is deleted. An account with no monitor after 24 hours is deleted then. Sign-up is limited per IP address and in total; when it is limited, `signup` exits 24 and you can sign in instead.

To keep the account, run `dalmatian claim` in a terminal: it signs you in with the device flow, then moves the account to your sign-in as a team on the `personal` plan with a limit of 10 monitors. An agent uses the two-step form: `dalmatian claim --start` prints a link and a code, you approve in the browser, then `dalmatian claim --wait` claims. Until then, `dalmatian upgrade` is refused for the account, it cannot watch function calls (plan and apply refuse a monitor with `functions`), it can add only `discord` and `slack` channels (a `webhook` channel needs the account claimed), and a monitor with no alert channel keeps its alerts readable only with `dalmatian alerts`. The agent skills open an account only when `dalmatian whoami` shows you are not signed in, you have not said you have an account or asked to sign in, and what you asked for does not need a team that already exists, such as an upgrade or a change to an existing monitor.

### With an agent

Start the agent in a directory where it sees the skills and where no `dalmatian.yaml` from another team or from the mock is in the way. The skills write the team's monitors to `dalmatian.yaml` in that directory.

- Claude Code: a plugin installed at user scope, the default, is available wherever you start Claude Code, so any such directory works, including a new, empty one. If you installed it at project scope, start Claude Code in that project.
- Codex or opencode: the agent reads skills from `.agents/skills/` of the directory it starts in, so start it in the repository you copied them into in step 2. If that repository already has a `dalmatian.yaml`, use a separate project for this walkthrough instead, such as a new directory with its own `.agents/skills/` copy, so the existing file is neither overwritten nor mixed with the staging team.

If you are not sure where you stand, say `get me started with Dalmatian`. The `dalmatian-get-started` skill checks each step in turn (installed, signed in, in a team, a first monitor, a first alert; an alert channel is offered, not required) and tells you the next one.

Otherwise tell it what you want in plain words. For example:

```text
Monitor USDC transfers of 1,000,000,000 USDC or more on ethereum mainnet and
alert the e2e-discord channel. Use severity INFO and start the monitor's name
with "alice".
```

The `dalmatian-monitor` skill handles the rest:

- It runs `dalmatian pull` to fetch the team's monitors into `dalmatian.yaml`, and `dalmatian schema` for the fields, networks and checks the server accepts.
- It takes the USDC address from the issuer's published contract addresses for that network, or asks you for it, never from memory or from a token's name alone. The proposal shows the address and where it came from, so you can check it.
- It reads USDC's decimals from `decimals()` on the contract or from its verified source, or asks you, and shows the conversion: 1,000,000,000 USDC with 6 decimals is `value >= 1000000000000000`.
- It adds your monitor as one more entry in `dalmatian.yaml` and leaves every other monitor as pulled.
- It runs `dalmatian plan`, shows you the plan output unchanged and asks `Apply this plan?`. **Read the plan before you answer.** It should list exactly one change, `+ create <your monitor>`. The skill applies only after you say yes, plans again just before applying, and confirms with `dalmatian status` that the monitor is `active`. It reports the monitor's exact name; use that name in later requests.
- When the monitors watch contracts from your repository, it adds a short `## Dalmatian` section to `AGENTS.md` (or `CLAUDE.md`, if that is the file your repository uses) saying the repository is watched, so later agent sessions know. It does not commit the change.

`dalmatian-monitor` only adds monitors and updates the ones you ask about. It never deletes a monitor and never runs `dalmatian apply --prune`.

To change or remove a monitor, ask again, naming it:

```text
Raise the threshold on "alice USDC transfer >= 1B" to 3,000,000,000 USDC.
Remove my monitor "alice USDC transfer >= 1B" and confirm it is gone.
```

Both go through the `dalmatian-tune` skill, the only skill that removes or renames monitors. It identifies the monitor by name and asks when more than one could match. For a removal or rename it pulls the team into a private file that no other session uses, deletes or renames only that entry, and names each monitor the prune deletes when it asks you to approve the plan. It runs `dalmatian apply --prune` only when the plan deletes nothing beyond the monitors you named. Afterwards it checks that `dalmatian plan` says `nothing to apply` and that `dalmatian status` no longer lists the removed monitor.

To see whether your monitor has fired, run `dalmatian alerts --team e2e --since 1h --monitor "<name>"`; step 4 of the CLI track below shows what an alert looks like.

### With the CLI

Do the [Setup](#setup) steps above (skip the skills in step 2), then:

1. In a new, empty directory, write the team's current monitors to a file. Because you pass `--team e2e`, `pull` writes `dalmatian.e2e.yaml` (named after the team); the rest of this walkthrough passes `--team e2e` too so every command acts on that file. The file holds the whole team's monitors, including other testers', and `plan` and `apply` need the `revision` that `pull` writes:

   ```sh
   mkdir dalmatian-staging && cd dalmatian-staging
   dalmatian pull --team e2e
   dalmatian channel list --team e2e    # e2e-discord  discord
   ```

   When the team has no monitors, the file ends with an empty list:

   ```yaml
   team: e2e
   revision: 4          # as written by dalmatian pull; never edit team or revision
   monitors: []
   ```

2. Add your monitor as one more entry in the `monitors` list, and leave every other monitor in the file as it is. Start the name with your own name. This entry fires on a single USDC transfer of 1,000,000,000 USDC or more, which almost never happens:

   ```yaml
     - name: alice USDC transfer >= 1B
       network: ethereum_mainnet
       address: "0xA0b86991c6218b36c1d19D4a2e9Eb0cE3606eB48"
       events:
         - event Transfer(address indexed from, address indexed to, uint256 value)
       expression: value >= 1000000000000000
       severity: INFO
       channels: [e2e-discord]
       enabled: true
   ```

   If the file says `monitors: []`, replace that line with `monitors:` and put the entry under it, indented as above. Pasting the entry below `monitors: []` does not make a list. Keep a copy of your entry somewhere outside `dalmatian.e2e.yaml`; you may need to add it again (see step 3).

   `expression` refers to the event's parameter names and compares raw on-chain integers: USDC has 6 decimals, so 1,000,000,000 USDC is `1000000000000000`. `dalmatian schema` lists every field, network and check.

3. Preview:

   ```sh
   dalmatian plan --team e2e    # + create alice USDC transfer >= 1B ... monitors: 0 -> 1 of 10
   ```

   **Stop and read the plan.** Continue only if `plan` succeeded, lists exactly one change, `+ create <your monitor>` (no `- delete` or `~ update`), and ends with `ready; run: dalmatian apply --team e2e`. If it ends with `does not fit the team's monitor limit`, the team is full: do not apply, and do not upgrade the shared team. When the plan is ready:

   ```sh
   dalmatian apply --team e2e
   ```

   If the plan shows a change you did not make, or `plan` or `apply` fails with `stale_revision` (exit 12), someone else changed the team since your pull. Refresh the file and add your entry again:

   ```sh
   dalmatian pull --team e2e
   ```

   Because your file has an edit the server does not have, `pull` lists the differences, leaves the file alone and exits 15 (`local_changes`). Discard your copy of the file with `dalmatian pull --team e2e --force`, add only your saved entry again as in step 2, and run `dalmatian plan --team e2e` again.

4. Check it is running and look for alerts:

   ```sh
   dalmatian status --team e2e          # NAME  STATE  ALERTS 24H  LAST ALERT; yours should be active
   dalmatian alerts --team e2e --since 1h
   ```

   With a quiet threshold, `alerts` usually prints `no alerts`. A hit is one line per matching event, with the time, severity, monitor, event and transaction hash, and the same alert is posted to the shared Discord channel:

   ```text
   2026-12-03T04:33:18.000Z  INFO  e2e USDC transfer 10M  Transfer(address,address,uint256) on 0xa0b8...eb48  0x5ebf...6c0f
   ```

   `alerts` lists the team's alerts from every monitor, including other testers' and ones already removed; add `--monitor "<name>"` to see only yours.

5. Remove your monitor when you are done. There is no remove command: you delete the entry from the file and apply with `--prune`. `--prune` deletes every monitor missing from your file, including other testers', so work from a fresh pull and check the plan before you prune.

   ```sh
   dalmatian pull --team e2e
   ```

   Continue only if `pull` succeeded. If it exits 15 (`local_changes`), run `dalmatian pull --team e2e --force`. Then delete your monitor's entry from `dalmatian.e2e.yaml` and nothing else. If yours was the only entry, change the remaining `monitors:` line back to `monitors: []`; a bare `monitors:` is not a list, and `plan` rejects the file. Preview:

   ```sh
   dalmatian plan --team e2e    # - delete alice USDC transfer >= 1B ... ready; run: dalmatian apply --team e2e --prune
   ```

   **Stop and read the plan.** Never run `apply --prune` unless the `plan` you ran just before it succeeded, lists exactly one change, `- delete <your monitor>` (no other `- delete`, `+ create` or `~ update`), and ends with `ready; run: dalmatian apply --team e2e --prune`. If `plan` fails, including with `stale_revision` (exit 12), or lists anything else, do not prune: run `dalmatian pull --team e2e --force` and start this step again. When the plan is right:

   ```sh
   dalmatian apply --team e2e --prune
   dalmatian status --team e2e    # your monitor is gone
   ```

## Run against the mock

```sh
npm install
npm run mock          # listens on http://127.0.0.1:48611 and approves every login automatically
```

`npm run mock -- --no-billing` answers `dalmatian upgrade` as a deployment without Stripe configured does (a 503, billing not configured). Without it, the mock's upgrades use an in-memory stand-in for Stripe: the Checkout links it prints do not open a real page.

In another shell:

```sh
export DALMATIAN_API_URL=http://127.0.0.1:48611
dalmatian login         # no browser step is needed against the mock; the client id comes from its discovery document
dalmatian whoami        # shows the signed-in user and the team acme
```

The mock keeps its data in memory, so it starts empty each time.

## Commands

Every command accepts `--json`, which prints a machine-readable result and writes errors as JSON to standard output.

| Command | What it does |
| --- | --- |
| `signup [--new-account]` | Open an unclaimed account with no sign-in: 3 monitors, monitors stop after 14 days and the account is deleted after 30 unless it is claimed, or after 24 hours if it has no monitor by then. Stores the token privately and prints the team slug and dates (UTC). Exits 2 when you are signed in to the same API, `DALMATIAN_TOKEN` is set, an unclaimed account is already stored (it replaces one whose deletion date has passed), or the token could not be stored, in which case no account is opened. It also exits 2 after your session on the same API ended or you ran `logout`, since you have an account to sign in to; `--new-account` opens a second, separate one anyway. Exits 24 when sign-up is limited, or the API does not offer it. |
| `claim [--start \| --wait]` | Claim the stored unclaimed account: the team moves to your sign-in on the `personal` plan with a limit of 10 monitors, and the stored sign-up is removed. Without a sign-in it runs the device flow itself; `--start` prints the code and link and exits, `--wait` waits for the approval and then claims. Exits 2 with nothing to claim, and 11 when the account was not found, was claimed by someone else or has expired (the stored sign-up is kept); a stored sign-up past its deletion date exits 11 before any sign-in starts. With `DALMATIAN_TOKEN` set to a team token it exits 16 and says to unset the variable. |
| `login` / `logout` / `whoami` | Sign in with the device flow (`--start` and `--wait` split it into two steps), forget the stored credentials, show the user and team usage. After a session ends (its refresh fails), every command says `your session ended` until the next sign-in or `signup --new-account`; after `logout`, it says `signed out` until then; neither says `not signed in`. For a person in no team, `whoami` says how to create or join one. For a signed-in person with a stored unclaimed account on the same API that has not expired, `whoami` says it is waiting, and `whoami --json` adds `unclaimed_team` (`slug`, and `delete_at` when known). |
| `team create <name>` | Create a team (`--slug <slug>`, otherwise derived from the name). You become its owner, and it starts on the `personal` plan. A team token cannot create teams. |
| `team join [<code>]` | Join a team with a one-time invite code from one of its owners. Without the code as an argument, it asks for it at a hidden prompt; prefer that, because shell history and command logs keep arguments. The code is never echoed; an unknown, used, revoked or expired code exits 11. |
| `team invite` | Owners only: create a one-time invite code for one person (`--role owner\|member`, default `member`; `--label <text>`, such as their email). The code is printed once, alone on standard output, and expires after 7 days. Pass it to that person privately. A team holds at most 50 open invites (exit 18); the CLI cannot list or revoke them yet. A member who is not an owner gets exit 22. |
| `pull` | Write the server's monitors to a file (`--team`, `--force`, `--file`). |
| `plan` | Preview the changes in the file and a backtest (`--team`, `--lookback`, `--file`). |
| `apply` | Apply the planned changes (`--team`, `--prune` allows deletions, `--file`). |
| `status` | Show each monitor's state (`active`, `paused` or `not_running`), alerts in the last 24 hours and last alert. A `not_running` monitor is enabled but the control plane rejected it or could not compile it; status prints `<name> is not running: <reason>` under the table. Fix what the reason names; applying the same definition again does not help. The compile runs after `apply` returns, so `active` right after an apply means the server accepted the change, not that the engine runs it. |
| `alerts` | List alerts, newest first (`--monitor <name>`, `--since <duration>`, default `24h`; durations look like `12h` or `7d`). |
| `schema` | Show the `dalmatian.yaml` fields, networks, channel types and checks, as the server reports them. |
| `channel list` | List the team's alert channels. |
| `channel add <name> --type <type>` | Add a channel. The secret, such as a webhook URL, is read from a hidden prompt in a terminal. There is no `--secret` flag, and the secret is never printed. An unclaimed account can add only `discord` and `slack` channels. |
| `channel remove <name>` | Remove a channel that no monitor uses. |
| `token list` | List the team's unrevoked tokens: id, name, expiry and who issued each. The token itself is never listed. |
| `token issue <name>` | Issue a team token for a CI job or an agent, valid for 90 days or `--expires-in-days <n>` (1 to 365). The token is printed once, alone on standard output, so it can be piped into a secret store; set it as `DALMATIAN_TOKEN` where it runs. A team holds at most 50 unrevoked tokens. |
| `token revoke <id>` | Revoke a token by the 32-character id that `token list` shows, never the token itself. The next request made with it is refused. |
| `plans` | List the plans: each plan's id, monitor limit and price, and which can be bought with `upgrade --plan`. The listing is the same for everyone and names no team. A price the deployment cannot read from Stripe, such as on a deployment without billing configured, shows as `price not available`. Against an API that does not list plans yet (staging until lookout-api#102 lands), it exits 11 and names the paid plan to use. `--team` and `--file` are accepted and ignored. |
| `upgrade` | Buy a paid plan, which raises the team's monitor limit. `--plan <plan>` is required: without it, `upgrade` starts nothing, prints the plans as `plans` does and exits 2 (`usage`) with `re-run with --plan <plan>`; with `--json` the plans are in `error.details.plans` when the API lists them. A missing `--plan` exits 2 even when the plans cannot be read (then with `error.details.reason` `plans_unavailable`); only a signed-out session exits 10 instead. This changed in 0.3.0: before, a bare `upgrade` started a checkout for `pro`. A `--plan` that `plans` does not list as purchasable, such as a typo, exits 16 (`validation_failed`) before any checkout starts, the same status the API's own refusal has; against an API that does not list plans yet, the API's refusal is the check. If the plans cannot be read (a timeout, a network error or a 5xx), it exits 19 or 1 with `error.details.reason` `plans_unavailable`: that read comes before the upgrade request, so no upgrade was started. It prints a Stripe Checkout link, naming the team, for a person to open and pay, then checks every 5 seconds, for at most 15 minutes of wall-clock time, until the upgrade ends, and reports the result and the team's new plan. `--start` prints the link and returns at once, for an agent that must show the link before waiting. Asking again returns the same link only for the same plan while the link has more than five minutes left; otherwise the API replaces it. Only the API's own billing-off refusal (HTTP 503, code `internal`, message `billing is not configured on this deployment`) exits 19 with `error.details.reason` `billing_disabled`: no upgrade was started. Any other upgrade request that times out or gets a 5xx exits with `error.details.reason` `outcome_unknown`: an upgrade may have started, so check `upgrade status` before trying again. No card data reaches Dalmatian or the CLI. |
| `upgrade status` | Show the team, its plan and limit, its subscription (plan, Stripe status and the end of the paid period, with `dalmatian billing` named for cancel, card and invoices), and where its latest upgrade stands, with the command to run next. After the subscription ends, it says so instead of `upgraded`. `--wait` keeps checking every 5 seconds until the upgrade ends, for at most 15 minutes of wall-clock time; slow reads count against that time, and a read that fails transiently is tried again. It exits 0 whenever it read the status: for every state, for no upgrade, and when the 15 minutes run out. The `--json` output then has `timed_out`, and `read_error` when the last reads failed, in which case the state shown is the one last read. It exits non-zero only when no read succeeded within the 15 minutes, or a read failed in a way trying again cannot fix (signed out, forbidden, no such team). The 15 minutes include any token refresh. A `pending` upgrade whose link has passed its deadline (`link_expired: true` in the JSON) is reported without the link: the API could not ask Stripe whether it was paid. |
| `feedback <bug\|feature\|feedback\|gap> "<message>"` | Send a bug report, feature request or feedback to the Dalmatian team (`--monitor <name>` and `--command "<command>"` add context; `--team`, `--file`). `gap` records something the user asked for that Dalmatian cannot do; agents send it without asking, and it is never refused for volume. It prints a reference id once the submission is recorded. Never include a secret: the API refuses a message that looks like it carries a token, webhook URL, private key or API key. A team may send 20 bug reports, feature requests and feedback per UTC day. |
| `version` | Print the CLI version (also `dalmatian --version`). `--min <version>` exits 2 with the reinstall command when the CLI is older than that version; the skills run it before any other command. It needs no configuration and makes no request. |
| `billing` | Print a Stripe link where a team owner cancels the subscription (at the end of the paid period, with no refund), updates the card or sees invoices; it does not change plans. A team token is refused, and so is a team that never started an upgrade; `DALMATIAN_TOKEN` takes precedence over `dalmatian login`, so run it where `DALMATIAN_TOKEN` is not set. A member who is not an owner gets exit 22. It exits 1 (`internal`) when the portal could not be opened: the API answers the same 500 when the deployment's portal is not set up and when a Stripe call failed. After a subscription ends, the portal still shows the team's past invoices. `billing status` prints what `upgrade status` prints, for any member or team token, without opening the portal. On an unclaimed account, `upgrade` without `--plan`, `upgrade status` and `billing status` say to claim it first with `dalmatian claim`. `dalmatian <command> --help` prints a command's usage line; a `--help` after `--` is passed to the command as a value. |

A command with neither `--team` nor `--file` behaves as before: it uses `dalmatian.yaml` when that file exists (reading the team from inside it), otherwise your only team from `/v1/me`. With no team at all it exits 2 and says to run `dalmatian team create` or `dalmatian team join`. `--team <slug>` names the team directly: `pull`, `plan` and `apply` read and write `dalmatian.<slug>.yaml` (so several teams keep one file each in a directory, and a bare `pull` still writes `dalmatian.yaml`), while `status`, `alerts`, `channel`, `token`, `team invite`, `upgrade`, `billing` and `feedback` act on the team without reading a file. A `dalmatian.<slug>.yaml` whose inside `team` is not `<slug>` is a usage error. `--file <path>` overrides both: it uses that exact file, with the team read from inside.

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

## Agent skills

Six skills under `skills/` let a coding agent drive the `dalmatian` command. You describe what you want; the agent picks the skill.

The sentence in [Setup](#setup) installs them from the page at `/start.md`, into `.agents/skills/` and `.claude/skills/` of the directory the agent runs in: that covers Claude Code, Codex and other agents that read `.agents/skills/`. The commands further down are the manual way.

- `dalmatian-get-started`: the entry point for a new user, or for "set up Dalmatian for me". It finds the first step not done yet (installed and configured, signed in or an account opened without one, in a team, a first monitor, a first alert) and does or offers the next one: it signs you in through `dalmatian-setup`, has you join a team by typing your invite code at a hidden prompt in your own terminal, or creates one when you ask, offers a channel, which you add in your own terminal (a channel is offered, not required: without one, alerts are read by asking the agent), and hands the first monitor to `dalmatian-monitor`. It never applies monitors itself.
- `dalmatian-setup`: first use, or when a command reports you are not signed in: checks the `dalmatian` command is installed, asks for a corrected `DALMATIAN_API_URL` if the one set is refused, or for `DALMATIAN_CLIENT_ID` if the API names no client id, and runs the device-flow sign-in, showing you the link and code. When you are signed in but in no team, it sends you to `dalmatian-get-started`. It never writes or applies monitors.
- `dalmatian-monitor`: adds monitors for a smart contract and updates monitors you ask about. Each monitor sends to alert channels the team already has: the skill lists them and uses the one you name, or asks which to use. It never creates a channel; you add a missing one in your own terminal with `dalmatian channel add`, as `dalmatian-setup` also asks. It never deletes a monitor or prunes; a removal or rename goes to `dalmatian-tune`.
- `dalmatian-tune`: changes existing monitors: thresholds, severity, channels, silencing (`enabled: false`), renaming or removal. It is the only skill that removes or renames, and it does that from a private file so no other session can replace the plan you approve.
- `dalmatian-upgrade`: buys a paid plan when the team is at its monitor limit and you agree, or when you ask. It shows you the Stripe Checkout link to pay, follows the payment, and on success goes back to the plan that did not fit. `dalmatian-monitor` and `dalmatian-tune` ask before handing over; none of the skills upgrades unasked. It also gives you the billing link to cancel or update the card. It keeps the team or file of the plan that did not fit, so it never upgrades a different team. While billing is off on a deployment, it says upgrades are unavailable and stops.
- `dalmatian-feedback`: reports a bug, asks for a feature or passes on feedback to the Dalmatian team with `dalmatian feedback`. The other skills offer it when they hit something they cannot fix; it shows you the team, the message and any context it will send, and sends only after you say yes, and it keeps tokens, webhook URLs and keys out of it. When you ask for something Dalmatian cannot do, it records that as a feature gap without asking and tells you in one line.

Every change goes through `dalmatian plan`: the agent shows you the plan output and asks `Apply this plan?`, and applies only after you say yes. Nobody at Manifest reviews a monitor before it goes live, so that plan is the only review.

Claude Code:

```sh
/plugin marketplace add manifest-finance/dalmatian
/plugin install dalmatian@manifest-dalmatian
```

Codex and opencode: copy the six directories into `.agents/skills/` of the repository you start the agent in. From a clone of this repository, with `/path/to/your/repo` replaced by that repository's path. Keep the quotes, so a path with spaces stays one argument:

```sh
REPO="/path/to/your/repo"
mkdir -p "$REPO/.agents/skills"
rm -rf "$REPO/.agents/skills/dalmatian-get-started" "$REPO/.agents/skills/dalmatian-setup" "$REPO/.agents/skills/dalmatian-monitor" "$REPO/.agents/skills/dalmatian-tune" "$REPO/.agents/skills/dalmatian-upgrade" "$REPO/.agents/skills/dalmatian-feedback"
cp -R skills/dalmatian-get-started skills/dalmatian-setup skills/dalmatian-monitor skills/dalmatian-tune skills/dalmatian-upgrade skills/dalmatian-feedback "$REPO/.agents/skills/"
```

This touches only the six `dalmatian-*` directories: other skills in `.agents/skills/` are left as they are. The `rm -rf` line removes an earlier copy of these six, so files dropped in a newer version do not linger; it does nothing on a first install. Then start the agent in that repository (`cd "$REPO"`), not in the clone of this repository.

Every agent needs the `dalmatian` command installed (see [Install](#install)). It reaches staging with no configuration; for the local mock, set `DALMATIAN_API_URL` (see [Run against the mock](#run-against-the-mock)). For staging, follow the [Staging quick start](#staging-quick-start).

The skills and the command install separately (the plugin marketplace or a copy for the skills, `npm install -g` for the command), so one can be newer than the other. Each skill starts with `dalmatian version --min <version>`, where the version is the one in `package.json` when the skills were published. When the command is missing or older, the skill tells you to run `npm install -g github:manifest-finance/dalmatian` and stops, rather than failing later on a command the older build does not have. Updating the skills therefore usually means reinstalling the command too.

For maintainers: `package.json` is the only place to set the version. Bump it, and sync `package-lock.json` with `npm install`, whenever the skills start to rely on a command, option or output the previous release did not have. `npm run compile` runs `scripts/sync-version.mjs`, which writes that version into the guard block of every `SKILL.md` and into `.claude-plugin/plugin.json` and `marketplace.json`; edit the guard's text in that script, never in a skill. `npm run check:dist` runs the script with `--check`, which writes nothing: it fails, listing the files, when a skill or manifest differs from what the script would write, whether that drift is committed or only in your working tree, and it leaves your edits in place. It also fails while that output is not committed. The version must be a plain release (`0.2.0`, no pre-release suffix). The installed CLI is compared by SemVer precedence: a pre-release of the minimum, such as `0.2.0-rc.1`, counts as older than `0.2.0`, and a version the CLI cannot parse counts as too old.

The skills were run in Claude Code and Codex. opencode is expected to work the same way from `.agents/skills`, but it was not run. On staging, three blind Claude Code runs on 2026-12-03 created, tuned and removed a monitor through the skills alone. Those runs authenticated with a team `DALMATIAN_TOKEN`, so they did not exercise `dalmatian login` or the `dalmatian-setup` skill. The `dalmatian-upgrade` skill has been checked only against the mock: billing is off on staging, so no agent has yet paid a real Stripe sandbox link through it. The `dalmatian-get-started` skill and the `team` commands have been checked only against the mock; no agent has run them on staging yet.

This version is distributed from GitHub only, runs against the staging API or the mock, and is not on npm. `npx` distribution follows once the package name and licence are decided.

## Scenarios

`scenarios/` holds the prompts, checks and recorded runs used to test the skills. `fixtures/sample-protocol` is an invented protocol used by them.
