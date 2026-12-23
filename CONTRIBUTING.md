# Contributing

For people and for coding agents. This repository is the `dalmatian` command, the agent skills, the API contract and a mock API. The API is in [dalmatian](https://github.com/manifest-finance/dalmatian), and the engine is in [dalmatian-engine](https://github.com/manifest-finance/dalmatian-engine).

**A security problem never goes in an issue or a pull request.** Write to [security@usedalmatian.com](mailto:security@usedalmatian.com), or use the other way in [SECURITY.md](SECURITY.md).

## Propose a change

Open an issue. Say which version you use (`dalmatian version`), what you expected and what happened, or what you want to change and why.

Only the team can open pull requests at the moment. The rest of this page applies to every pull request.

- **One change per pull request.** Keep refactoring, formatting and dependency updates apart from changes in behavior.
- **`main` is what users install, so a merge ships.** Each pull request must leave `main` working by itself, against the hosted API as it is now.
- When a skill starts to need a new command, option or output, raise the version in the same pull request ([docs/development.md](docs/development.md) says how).
- Add or change a test when behavior changes.

## Checks

You need Node 20 or later.

```sh
npm ci --ignore-scripts
npm test
npm run check:dist
```

`npm test` also rebuilds `dist/cli/src`, which is what users install. Commit it with your change; `check:dist` fails until you do.

`api/openapi.yaml` and `skills/dalmatian-monitor/patterns.md` also exist in the API repository. Name the matching pull request there, or say why none is needed.

## Title and description

Title: `type(scope): what changes`, at most 72 characters. The scope is optional. Types: `feat`, `fix`, `docs`, `refactor`, `perf`, `test`, `build`, `ci`, `chore`, `revert`.

Description: what changes for users, why, and how you checked it, in a few short sentences. Say what you did not check. For example:

> **fix(cli): show when the sign-in code expires**
>
> `dalmatian login --start` and `dalmatian claim --start` now print when the code expires, and `--json` adds `expires_at`. After that, the error says the code expired and names the command that gets a new one. Exit codes do not change.
>
> Codes last five minutes, and people ran out of time without knowing it.
>
> Checked: `npm test` and `npm run check:dist` pass.

## Everything here is public

That includes titles, descriptions, comments, branch names, commit messages, test data and screenshots, and the old versions of anything you edit or force-push. Leave out:

- tokens, keys, webhook URLs and RPC URLs that contain a key, even expired ones;
- other people's names and email addresses, and anything about who uses Dalmatian or what they monitor;
- cloud account IDs, internal hosts, and paths or session links from your machine;
- links that readers cannot open, and plans that are not announced;
- anything about a security problem that is not fixed yet.

Use made-up data, such as `dev@example.com` and account `111111111111`. Commit with your [GitHub noreply address](https://docs.github.com/en/account-and-profile/how-tos/email-preferences/setting-your-commit-email-address).

### Check it before you post it

Commit, write the description to a file outside the repository, then run this. It needs git 2.36 or later and [gitleaks](https://github.com/gitleaks/gitleaks).

```sh
python3 .github/pr-check/check.py --title "fix: ..." --body-file <file> --require-gitleaks
```

It looks for much of the list above in the title, the description, your commit messages and the lines you add, and says where it found something, not what. The "PR check" workflow runs it again, but by then the text is public. It does not read branch names, comments or binary files, and it cannot tell a customer or an unannounced plan from any other word: read for those yourself.

- **A false alarm:** put `pr-check:allow` and the reason on that line, or `gitleaks:allow` if the secret scan found it.
- **"use your GitHub noreply address":** set `git config user.email` to that address, then run `git commit --amend --reset-author --no-edit`. For more than one commit, use `git rebase origin/main --exec 'git commit --amend --reset-author --no-edit'`.

## Licence

The code is source available under [PolyForm Shield 1.0.0](LICENSE). Submit only work you have the right to submit. Do not copy code from dalmatian-engine or any other AGPL or GPL project into this repository.
