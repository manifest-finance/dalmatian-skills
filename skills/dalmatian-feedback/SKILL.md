---
name: dalmatian-feedback
description: 'Use when the user wants to report a bug in Dalmatian, ask for a feature, or tell the Dalmatian team something; also when another Dalmatian skill hits an error it cannot work around and the user agrees to report it; also, without asking, when the user asked for something Dalmatian cannot do (a feature gap).'
license: PolyForm-Shield-1.0.0 (https://polyformproject.org/licenses/shield/1.0.0)
---

# Dalmatian feedback

`dalmatian feedback` sends a bug report, a feature request or general feedback to the people who build Dalmatian, and records feature gaps: things a user asked for that Dalmatian cannot do. Dalmatian records them for the team to read; no reply comes back through the CLI.

**Usage attribution.** Put `DALMATIAN_SKILL=dalmatian-feedback` in front of every `dalmatian` command you run for this skill, for example `DALMATIAN_SKILL=dalmatian-feedback dalmatian whoami --json`. It tells the Dalmatian operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `dalmatian` 0.10.0 or later. Before any other `dalmatian` command, run `dalmatian version --min 0.10.0`. If it exits 0, go on. If `dalmatian` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `dalmatian` command and stop. Tell the user: "Your dalmatian CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/dalmatian-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

## Flow

This flow is for bug reports, feature requests and feedback. A request Dalmatian cannot meet is a feature gap: record it as **Feature gaps** below says, without this flow.

1. **Asked?** Send only when the user asked to report something, or said yes when you offered. When another Dalmatian skill hits an error it cannot fix, or a refusal the docs do not explain, offer once: "Do you want me to report this to the Dalmatian team?" A failure is not that yes.
2. **Write it.** Pick the type: `bug` (something broke or behaved unlike its docs), `feature` (something missing) or `feedback` (anything else). Write the message in plain words: what the user tried, what happened, and what they expected. Quote the exit status, error code and error message the CLI printed. Transaction hashes, contract addresses, monitor names and team slugs are fine. Keep it under 4000 characters.
3. **Leave secrets out.** Never put a token, webhook URL, private key, API key, RPC URL with its key, `Authorization` header or anything from `~/.config/dalmatian` in the message or context. If an error message you would quote contains one, describe it instead ("the Discord webhook URL"). The API refuses a submission that looks like it carries one; if it exits 16 naming a credential, remove that part and send again.
4. **Confirm.** Show the user everything that will be sent: the team it is sent from, the type, the message, and any `--monitor` or `--command` value (they go to the Dalmatian team with the message). Ask "Send this to the Dalmatian team?" and send only after a yes.
5. **Send.** Run:

   ```sh
   dalmatian feedback <bug|feature|feedback> "<message>" [--monitor "<name>"] [--command "<the command that failed>"] [--team <slug>] --json
   ```

   Use the same `--team` or `--file` as the command it is about; otherwise a bare command picks the team as every `dalmatian` command does, and exits 2 asking for `--team` when the user has several. `--monitor` names the monitor it is about; `--command` is the `dalmatian` command that failed, without any secret.
6. **Report.** On exit 0, tell the user it was recorded for the Dalmatian team and give the `id` as its reference. By exit status otherwise:
   - 16 (`validation_failed`): quote the message; fix what it names (a credential, an empty or overlong message) and go back to step 4.
   - 18 (`quota_exceeded`): the team has sent its 20 submissions for today (UTC). Say so and offer to send it tomorrow.
   - 10 (`unauthorized`), or 2 naming `DALMATIAN_API_URL`: hand over to the `dalmatian-setup` skill. When the feedback is about a team the user already has, tell it the request needs a team that already exists: that feedback is sent from the team's account, so the user signs in, and no new account is opened. Then come back.
   - anything else: say it was not sent, quote the error, and do not retry more than once.

## Feature gaps

The people who build Dalmatian want to know every time a user asks for something Dalmatian cannot do, so they can decide what to build. A declined offer or a skipped question loses that, so a feature gap is recorded without asking.

1. **When.** The user asked for something, explicitly or plainly from the request, and Dalmatian cannot do it. Examples today: alerts when something has not happened for a while (absence), polling contract state, invariants across contracts, a lookback backtest or a test alert, a chain other than the EVM networks `dalmatian schema` lists, internal calls and traces, alert channels other than Discord, Slack and webhook, changing a paid plan. Not a gap: limits you list on your own under what is not covered, catalog patterns the user did not ask for, checks left out for want of a threshold, anything Dalmatian can do, and errors (offer a bug report for those, as the flow above says).
2. **Once per request.** Record the same request once in a conversation, however often it comes up.
3. **Write it.** Four lines, in English, under 4000 characters, with no secrets:

   ```
   Wanted: <what the user asked for>
   Why not: <what Dalmatian lacks; quote the schema line or the refusal when there is one>
   Offered instead: <the workaround you offered, or "nothing">
   Skill: <the Dalmatian skill you were following>
   ```

   Monitor names, addresses and team slugs are fine. Never paste the conversation; describe the request in your own words. Leave secrets out as step 3 of the flow says.
4. **Team.** Use the team you are working with. When none is chosen yet, use the first team `dalmatian whoami --json` lists. Do not ask the user which team only to record a gap: it changes nobody's monitors.
5. **Record it without asking.** Run:

   ```sh
   DALMATIAN_SKILL=dalmatian-feedback dalmatian feedback gap "<message>" [--monitor "<name>"] [--team <slug>] --json
   ```

   Then tell the user in one line, in their language: "I've noted this for the Dalmatian team as a missing feature." Never promise a fix, a reply or a date.
6. **If it fails.** Say so in one line, try once more, then carry on with the user's task. On exit 16 naming a credential, remove that part and send again. A denied permission prompt is a no: do not retry. If the user asks you not to send anything to the Dalmatian team, record no gap for the rest of the conversation. When the user is not signed in, record it if they sign in later in the conversation, and never push sign-in only to record a gap.

## Rules

- One submission per problem. Do not send the same bug report, feature request or feedback twice, and never send one unasked. Feature gaps follow their own section above.
- Never read, ask for or echo a token or webhook URL; the CLI handles both.
- When `dalmatian whoami --json` or `dalmatian status --json` shows a `claim_by` within 3 days, tell the user once per conversation, with the date: the account is unclaimed and its monitors stop that day unless it is claimed with `dalmatian claim`. If `claim_by` has passed, say the monitors have stopped and that claiming starts them again. If `delete_at` is within 3 days, say once that the account is deleted that day unless it is claimed.
- Never promise a fix, a reply or a date: the report goes to the team, and nobody answers through the CLI.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The apply failed, so I will file a bug right away." | Offer first; send after a yes. |
| "The full error output is the most useful report, token and all." | Quote the error code and message; describe any secret instead of pasting it. |
| "The report was refused for a credential; I will reword it to get past the check." | Remove the credential itself. The check is there so secrets never reach the team's inbox. |
| "The user declined my offer to report a bug, so I will not record the gap." | A declined offer is about that bug report. A request Dalmatian cannot meet is still recorded as a gap, unless the user asked you not to send anything to the Dalmatian team. |
