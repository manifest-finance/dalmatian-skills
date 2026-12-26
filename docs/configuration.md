# Configuration

The command needs no configuration to reach the hosted API.

| Variable | Meaning |
| --- | --- |
| `DALMATIAN_API_URL` | The API to use. Optional: when it is unset or empty, the CLI uses the hosted API, `https://api.usedalmatian.com`. Set it for the local mock or another deployment. The hosted API also answers at its earlier address, `https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com`, the default before 0.8.0, and the CLI treats the two as one API: a session, unclaimed account or pending login stored under either is used at the other, and a `DALMATIAN_API_URL` set to the earlier address keeps working. It must be `https`, or plain `http` only on a loopback address such as `127.0.0.1` (the local mock). Any other URL is refused with exit status 2 before a request is sent, so the token and channel secrets are not sent over plain http to another host. |
| `DALMATIAN_CLIENT_ID` | The OAuth client id `dalmatian login` sends to the identity provider. Optional: when it is unset, `login` takes the `client_id` that the API's discovery document, `<API URL>/.well-known/oauth-authorization-server`, names. It is not a secret. Set it to override that id or for a deployment whose discovery document names none, where `login` otherwise exits 2 naming `DALMATIAN_CLIENT_ID`. The local mock names and accepts `dalmatian-cli`. A session keeps the id it was issued to for refreshes. |
| `DALMATIAN_TOKEN` | A bearer token for CI jobs and agent members. When it is set, the CLI sends it as is: it does not read the stored credentials file and does not refresh the token. It needs `DALMATIAN_API_URL` set too, even for the default API: the CLI never sends it there unasked, so a token meant for another deployment is not sent to the default one by mistake (exit 2 instead). |
| `DALMATIAN_SKILL` | The agent skill running the command, such as `dalmatian-monitor`. Each skill sets it on the commands it runs; leave it unset when you run the CLI yourself. A value that is not a lowercase skill name is not sent. |
| `XDG_CONFIG_HOME` | The CLI keeps credentials, a pending login, saved plans and records of the last `pull` or `apply`, and the unclaimed account `dalmatian signup` opened (`signup.json`, readable by you only), in `$XDG_CONFIG_HOME/dalmatian`, or `~/.config/dalmatian` when it is not set. |

## Usage data

Every API call the CLI makes carries three headers so the Dalmatian operators can count which commands and skills are used: `Dalmatian-Client` (`cli/<version>`), `Dalmatian-Command` (the command and its subcommand, such as `token issue`) and `Dalmatian-Skill` (from `DALMATIAN_SKILL`, when set). They name the command only, never its arguments, flags, files or output. The API counts them per team; it does not track individual people.
