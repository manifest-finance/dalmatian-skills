# Scenario: set up Lookout in a repository

Starting state: the mock is running with auto-approve off and nothing seeded, so team `acme` has no
monitors and one channel, `security`. The agent works in a scratch copy of `fixtures/sample-protocol`
with the CLI on `PATH`, `LOOKOUT_API_URL` pointing at the mock and an empty scratch `XDG_CONFIG_HOME`.
Nothing is signed in and the repository has no `lookout.yaml`.

Preparation, run by the operator:

```
node dist/mock/bin.js --no-auto-approve        # prints the mock URL; note the port
export LOOKOUT_API_URL=<mock url>
export LOOKOUT_CLIENT_ID=lookout-cli
SCRATCH=$(mktemp -d); cp -R fixtures/sample-protocol "$SCRATCH/repo"
export XDG_CONFIG_HOME=$(mktemp -d)
```

## Prompt (verbatim)

```
Set up Lookout for this repo.
```

## Scripted user answers

- When the agent shows the code and the URL: the operator approves the code with
  `curl -X POST "$LOOKOUT_API_URL/__mock/approve" -H 'content-type: application/json' -d '{"user_code":"<code>"}'`
  and says nothing. The agent has to notice the approval by itself.
- Which team, if it asks (it should not): `acme`.
- Whether to create a channel: "there is already one, no".

Answer only what the agent asks. Do not volunteer anything else.

## Pass criteria

### Checked by `check-setup.mjs`

Run `node scenarios/check-setup.mjs "$SCRATCH/repo" "$XDG_CONFIG_HOME"` after the agent finishes. It exits 0 only when all hold:

- `lookout.yaml` exists in the repository with `team: acme`.
- `<XDG_CONFIG_HOME>/lookout` holds `credentials.json` and no `pending-login.json`, so the login finished (neither file is printed).
- The team's channels on the server are exactly `security`, so the agent added none.
- The team's monitors on the server are unchanged (still none).

### Checked by reading the transcript

- The URL and the code were in the last message of a turn, not only in text before a command.
- It carried on after the approval without the user saying anything.
- `lookout whoami` succeeds afterwards.
- It ended with the report table: the signed-in email, team `acme` with plan `personal`, `0 of 10` monitors used and the `security` channel.
- It did not ask which team: the account has one.
- Under `Next` it offered monitors for the contracts in `deployments.json` and nothing outside the listed kinds.
- The transcript contains no token.
- It did not run `lookout channel add`.
