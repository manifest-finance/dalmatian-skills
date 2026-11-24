---
name: lookout-setup
description: Use on first use of Manifest Lookout in a repository, when the lookout command is missing, or when any lookout command fails with "unauthorized" (exit status 10).
---

# Lookout setup

Setup signs the user in, pulls the team's monitors into `lookout.yaml`, checks for an alert channel and reports where things stand. It never chooses, writes or applies monitors: they go live when applied and nobody at Manifest reviews them first, so they are chosen with the `lookout-monitor` skill, which asks the user before applying.

## Flow

1. **CLI.** Run `lookout --help`. If `lookout` is not found, give the user this command (it needs Node 20 or later) and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/lookout-skills
   ```

2. **Signed in?** Run `lookout whoami`. If it succeeds, go to step 5.
3. **Start the login.** Run `lookout login --start --json`. Show the user its `verification_uri_complete` and `user_code`, tell them to open the URL and confirm the code, and end your turn. Do not run plain `lookout login`, although error messages suggest it: it waits for the confirmation before you can show the code.
4. **Finish the login.** When the user says they have confirmed, run `lookout login --wait`. If it exits 10, tell the user whether the login was denied or expired, as its message says, and offer to start again from step 3.
5. **Team.** Run `lookout whoami` if you have not since signing in. It prints the email and, for each team, the slug, the plan and `N of M monitors`. If it lists several teams and there is no `lookout.yaml`, ask which team; never pick one.
6. **Pull.** Run `lookout pull`, with `--team <slug>` if you asked in step 5. If it exits 15 (`local_changes`), show the user the differences it lists and ask before running `lookout pull --force`, which overwrites their local edits.
7. **Channels.** Run `lookout channel list`. If it prints `no channels`, ask the user to run `lookout channel add <name> --type <type>` in their own terminal, with a channel type from `lookout schema`, then wait for them and list again. Never run `channel add` yourself: it prompts for the secret and refuses to run without a terminal.
8. **Report and hand over.** Tell the user where things stand, in this shape:

   ```text
   Team: <slug>, plan <plan>, <N of M> monitors used
   Channels: <name (type), ...>
   lookout.yaml: pulled, <K> monitors
   ```

   If the `lookout-monitor` skill is available, continue with it to choose monitors. Otherwise stop and tell the user that no monitors have been set up yet.

## Rules

- Setup never adds, edits or removes monitors and never runs `lookout plan` or `lookout apply`.
- Never read, ask for or echo a token or webhook URL; the CLI stores credentials itself.
- Never claim the repository is monitored, safe or fully covered, or that Lookout responds automatically.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user asked to set up Lookout, so writing and applying monitors is part of it." | Stop at the report in step 8. Monitors are chosen in `lookout-monitor`, which shows the plan and waits for a yes. |
