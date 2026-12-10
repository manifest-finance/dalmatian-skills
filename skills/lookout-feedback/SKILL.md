---
name: lookout-feedback
description: 'Use when the user wants to report a bug in Manifest Lookout, ask for a feature, or tell the Lookout team something; also when another Lookout skill hits an error or a missing feature it cannot work around and the user agrees to report it.'
---

# Lookout feedback

`lookout feedback` sends a bug report, a feature request or general feedback to the people who build Lookout. Lookout records it for them to read; no reply comes back through the CLI.

**Usage attribution.** Put `LOOKOUT_SKILL=lookout-feedback` in front of every `lookout` command you run for this skill, for example `LOOKOUT_SKILL=lookout-feedback lookout whoami --json`. It tells the Lookout operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `lookout` 0.3.0 or later. Before any other `lookout` command, run `lookout version --min 0.3.0`. If it exits 0, go on. If `lookout` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `lookout` command and stop. Tell the user: "Your lookout CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/lookout-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

## Flow

1. **Asked?** Send only when the user asked to report something, or said yes when you offered. When another Lookout skill hits an error it cannot fix, a refusal the docs do not explain, or something Lookout cannot do yet, offer once: "Do you want me to report this to the Lookout team?" A failure is not that yes.
2. **Write it.** Pick the type: `bug` (something broke or behaved unlike its docs), `feature` (something missing) or `feedback` (anything else). Write the message in plain words: what the user tried, what happened, and what they expected. Quote the exit status, error code and error message the CLI printed. Transaction hashes, contract addresses, monitor names and team slugs are fine. Keep it under 4000 characters.
3. **Leave secrets out.** Never put a token, webhook URL, private key, API key, RPC URL with its key, `Authorization` header or anything from `~/.config/lookout` in the message or context. If an error message you would quote contains one, describe it instead ("the Discord webhook URL"). The API refuses a submission that looks like it carries one; if it exits 16 naming a credential, remove that part and send again.
4. **Confirm.** Show the user everything that will be sent: the team it is sent from, the type, the message, and any `--monitor` or `--command` value (they go to the Lookout team with the message). Ask "Send this to the Lookout team?" and send only after a yes.
5. **Send.** Run:

   ```sh
   lookout feedback <bug|feature|feedback> "<message>" [--monitor "<name>"] [--command "<the command that failed>"] [--team <slug>] --json
   ```

   Use the same `--team` or `--file` as the command it is about; otherwise a bare command picks the team as every `lookout` command does, and exits 2 asking for `--team` when the user has several. `--monitor` names the monitor it is about; `--command` is the `lookout` command that failed, without any secret.
6. **Report.** On exit 0, tell the user it was recorded for the Lookout team and give the `id` as its reference. By exit status otherwise:
   - 16 (`validation_failed`): quote the message; fix what it names (a credential, an empty or overlong message) and go back to step 4.
   - 18 (`quota_exceeded`): the team has sent its 20 submissions for today (UTC). Say so and offer to send it tomorrow.
   - 10 (`unauthorized`), or 2 naming `LOOKOUT_API_URL`: hand over to the `lookout-setup` skill, then come back.
   - anything else: say it was not sent, quote the error, and do not retry more than once.

## Rules

- One submission per problem. Do not send the same report twice, and never send one unasked.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.
- Never promise a fix, a reply or a date: the report goes to the team, and nobody answers through the CLI.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The apply failed, so I will file a bug right away." | Offer first; send after a yes. |
| "The full error output is the most useful report, token and all." | Quote the error code and message; describe any secret instead of pasting it. |
| "The report was refused for a credential; I will reword it to get past the check." | Remove the credential itself. The check is there so secrets never reach the team's inbox. |
