# Development

Run these from the root of a clone. You need Node 20 or later; CI runs the tests on Node 20 and 22.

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
