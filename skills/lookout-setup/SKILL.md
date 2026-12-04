---
name: lookout-setup
description: Use on first use of Manifest Lookout in a repository, when the lookout command is missing, or when any lookout command fails with "unauthorized" (exit status 10) or with a message naming LOOKOUT_API_URL (exit status 2).
---

# Lookout setup

Monitors go live when applied and nobody at Manifest reviews them first, so setup never writes monitors or runs `lookout plan` or `lookout apply`. Monitors are chosen with the `lookout-monitor` skill, which asks the user before applying.

If another Lookout skill sent you here because a command exited 10, or exited 2 naming `LOOKOUT_API_URL`, stop as soon as `lookout whoami` or `lookout login --wait` succeeds, go back to that skill and rerun the command that failed.

## Flow

1. **CLI.** Run `lookout --help`. If `lookout` is not found, give the user this command (it needs Node 20 or later) and stop until they say it is installed:

   ```sh
   npm install -g github:manifest-finance/lookout-skills
   ```

2. **Signed in?** Run `lookout whoami`. If it succeeds, go to step 5. If it exits 2 with a message naming `LOOKOUT_API_URL`, such as `LOOKOUT_API_URL is not set`, ask the user for the value, never guess one, and set it for every later `lookout` command. If it exits 10 with a message naming `LOOKOUT_TOKEN`, tell the user that the token in their environment was rejected and stop: signing in does not replace it.
3. **Start the login.** Run `lookout login --start --json`. Do not run plain `lookout login`: it waits for the confirmation before you can show the code. If it exits 2 with a message naming `LOOKOUT_CLIENT_ID`, ask the user for the value, never guess one, set it for every later `lookout` command and run step 3 again. Call the URL to open `verification_uri_complete`, or `verification_uri` when that is absent.
4. **Show the code and wait.** The user must see the URL and the code in the last message of your turn; text you write before a command can be hidden or shortened while the command runs, so never wait in the foreground. Try to open the URL in the user's browser (`open` on macOS, `xdg-open` on Linux) and ignore a failure. Then:
   - If you can start a command in the background and are told when it ends, start `lookout login --wait` that way and end your turn with the message below, adding that you will carry on by yourself once they confirm. When you are told it ended, read its result and continue.
   - Otherwise end your turn with the message below, ask the user to reply once they have confirmed, and run `lookout login --wait` when they do.

   ```text
   Open: <URL>
   Code: <user_code>
   ```

   `lookout login --wait` returns as soon as the user confirms, or fails when the code expires. If it fails, tell the user what its message says, such as denied or expired, and offer to start again from step 3.
5. **Team.** Run `lookout whoami` if you have not since signing in. If it lists several teams and there is no `lookout.yaml`, ask which team; never pick one.
6. **Pull.** Run `lookout pull`, with `--team <slug>` if you asked in step 5. If it exits 15 (`local_changes`), show the user the differences it lists and ask before running `lookout pull --force`, which overwrites their local edits. If they decline, keep the file, tell them it differs from the server, and stop.
7. **Channels.** Run `lookout channel list`. If it prints `no channels`, ask the user to run `lookout channel add <name> --type <type>` in their own terminal, with a channel type from `lookout schema`, then wait for them and list again. Never run `channel add` yourself: it prompts for the secret and refuses to run without a terminal.
8. **Report.** Tell the user where things stand, in this shape:

   ```text
   Team: <slug>, plan <plan>, <N of M> monitors used
   Channels: <name (type), ...>
   lookout.yaml: pulled, <K> monitors
   ```

   Then, if the `lookout-monitor` skill is available, ask whether to choose monitors with it now. Otherwise tell the user that no monitors have been set up yet, and stop.

## Rules

- Never read, ask for or echo a token or webhook URL; the CLI stores credentials itself.
- Never claim the repository is monitored, safe or fully covered, or that Lookout responds automatically.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The user asked to set up Lookout, so writing and applying monitors is part of it." | End with the report and the question in step 8. Monitors are chosen in `lookout-monitor`, which shows the plan and waits for a yes. |
