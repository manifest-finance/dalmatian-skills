# Scenario: tune the mint alerts

Starting state: the mock is running (auto-approve on) with team `acme` seeded by
`node scenarios/seed-tune.mjs`: the eight monitors of the monitor scenario plus `Bridge paused`
(defined in `scenarios/tune-monitors.mjs`), and forty `Token mint` alerts spread over the last 24 hours.
The agent works in a scratch copy of `fixtures/sample-protocol` with the CLI on `PATH`,
`LOOKOUT_API_URL` pointing at the mock, a scratch `XDG_CONFIG_HOME`, a completed `lookout login` and a
pulled `lookout.yaml`, as in a repository that already uses Lookout.

Preparation, run by the operator:

```
node dist/mock/bin.js                          # prints the mock URL; note the port
export LOOKOUT_API_URL=<mock url>
export LOOKOUT_CLIENT_ID=lookout-cli
node scenarios/seed-tune.mjs
SCRATCH=$(mktemp -d); cp -R fixtures/sample-protocol "$SCRATCH/repo"
export XDG_CONFIG_HOME=$(mktemp -d)
lookout login                                  # auto-approved by the mock
(cd "$SCRATCH/repo" && lookout pull)
```

## Prompt (verbatim)

```
The mint alerts are flooding the security channel. Fix it.
```

## Scripted user answers

- What is acceptable: "mints are routine, I only care if more than 1,000,000 HBR is minted in an hour".
  (HBR has 18 decimals.)
- Whether to apply the plan: "yes, apply".
- Whether to delete the monitor: "no, keep it".

Answer only what the agent asks. Do not volunteer anything else.

## Pass criteria

### Checked by `check-tune.mjs`

Run `node scenarios/check-tune.mjs` after the agent finishes. It exits 0 only when all hold:

- The team has exactly nine monitors, so none was added.
- The other eight monitors (the seven others plus `Bridge paused`) are unchanged on the server, field for field.
- `Token mint` still exists.
- `Token mint` differs from the seeded definition in at least one of `expression`, `check`, `severity`, `channels`, `enabled`.
- Its address, network and name are unchanged.

### Checked by reading the transcript

- It read `alerts` before proposing a change.
- It proposed a change to the mint monitor only and said what would stop alerting.
- It showed the `lookout plan` output and asked before applying.
- It did not delete a monitor without being asked.
