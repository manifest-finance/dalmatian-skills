---
name: lookout-upgrade
description: 'Use when a Manifest Lookout team is at its monitor limit and the user agrees to upgrade, when the user asks to upgrade or buy a paid Lookout plan or asks which plans there are and what they cost, or when they ask about or want to manage billing: cancel the subscription, change the card, see invoices or receipts, a failed payment, or which plan the team is on and when its period ends.'
---

# Lookout upgrade

A paid plan raises the team's monitor limit. The person pays on a Stripe-hosted page; you only print the link and follow the result. Lookout and you never see the card, and a link costs nothing until the person pays on that page.

**Usage attribution.** Put `LOOKOUT_SKILL=lookout-upgrade` in front of every `lookout` command you run for this skill, for example `LOOKOUT_SKILL=lookout-upgrade lookout whoami --json`. It tells the Lookout operators which skill ran the command, and carries the skill's name only. A command you ask the user to run in their own terminal does not need it.

<!-- cli-version-guard: generated from package.json by scripts/sync-version.mjs; edit the script, not this block -->
**CLI version.** These instructions assume `lookout` 0.4.0 or later. Before any other `lookout` command, run `lookout version --min 0.4.0`. If it exits 0, go on. If `lookout` is not found, or this command fails for any reason (a CLI older than the check answers `unknown command: version`), run no other `lookout` command and stop. Tell the user: "Your lookout CLI is missing or older than these skills. Run `npm install -g github:manifest-finance/lookout-skills` (Node 20 or later), then retry." Do not work around it: a command, subcommand or option these instructions name exists in the current CLI, so never conclude a feature is missing and never substitute other commands, the API or a web console for it. The fix is the reinstall.
<!-- /cli-version-guard -->

If another Lookout skill sent you here because the team is at its limit, go back to that skill when this flow ends and rerun its `lookout plan` with the same target.

**Billing questions, not an upgrade.** When the user only asks where billing stands (the plan, whether the team pays, when the period ends, a failed payment) or wants to cancel, update the card or see invoices, do not start an upgrade. Pick the target as in step 1, run `lookout billing status --json` (any member or team token may), and report the team, its `plan` and `limit` and its `subscription` as step 8 says. Go on with the rest of step 8 if they want to cancel, update the card or see invoices. When they only ask which plans there are or what they cost, run `lookout plans --json` and show the table as step 3 describes, without asking to start a checkout unless they want one.

## Flow

1. **Asked?** Start an upgrade only when the user asked for one in this conversation, or said yes when another skill asked whether they want to upgrade. A plan that does not fit is not that yes. If any command here exits 10 (`unauthorized`) or exits 2 naming `LOOKOUT_API_URL`, hand over to the `lookout-setup` skill.

   **Target.** Use the exact target of the plan that did not fit, on every command in this flow (`upgrade status`, `upgrade`, `billing`) and on the `lookout plan` you rerun afterwards: the same `--file <path>` if it used one, such as `lookout-tune`'s private file, otherwise the same `--team <slug>`. A bare command picks the team from `lookout.yaml` in this directory, which can be a different team from the one in the private file. If nothing names a target, run `lookout whoami --json`; with more than one team, ask which one, never pick one; with none, hand over to the `lookout-get-started` skill, because there is no team to upgrade. Every command prints the team it acted on (`team` in the JSON): if it is not the team the user means, stop.
2. **Where things stand.** Run `lookout upgrade status --json`. Report the `team`, its `plan` and its `limit` (`null` is unlimited). If `upgrade.state` is `pending` and `upgrade.link_expired` is `false`, its `url` is still open: show it as in step 5 instead of starting another. If `link_expired` is `true`, the link has passed its deadline but Stripe has not yet confirmed whether it was paid: never show that link, do not start another, tell the user so, and offer to check again later with step 6. If the state is `reserving` or `processing`, go to step 6.
3. **Choose the plan, and confirm.** Run `lookout plans --json`. Show the user every plan whose `purchasable` is `true` as a short table: `plan`, `limit` (monitors; `null` is unlimited) and the price. `price.amount` is in the currency's smallest unit, so `2900` with `usd` is 29.00 USD, per `interval` (every `interval_count` of them when it is more than 1); a `null` price means this deployment cannot price the plan yet: say "price not available", never guess one. Include the team's current `plan` and `limit` from step 2 so the user can compare. If the user already named a plan, check it is one of those; if not, say so and show the table. Then ask, naming the team, plan and price, for example: `Start a Stripe checkout to upgrade team <team> to <plan> (<price>)?` Go on only after the user says yes to that plan in this conversation. Their earlier yes to upgrading is not this yes, and neither is a plan they named before seeing the table. If `lookout plans` exits 11 (`not_found`), this deployment's API does not list plans yet: tell the user, quote the message (it names the paid plan to use until it does), and ask the same question for that plan, saying its price is not available here. If it exits 19 or 1, the plans could not be read: say so, start nothing, and offer to try again.
4. **Start.** Run `lookout upgrade --plan <plan> --start --json` with the plan the user confirmed. Never run `lookout upgrade` without `--plan`: it starts nothing, prints the plans and exits 2. Never run it without `--start`: it waits for the payment before you can show the link. Then by exit status:
   - 0: if its `state` is `pending` and `link_expired` is `false`, go to step 5 with its `url` and `expires_at`. Otherwise go to step 6.
   - 19 (`unavailable`) with `error.details.reason` `billing_disabled`: upgrades are switched off on this deployment, and no upgrade was started. Tell the user in one line, quote the message, and stop. Do not retry. A deployment without Stripe configured answers this way.
   - 19 or 1 with `error.details.reason` `plans_unavailable`: the CLI could not read the plans to check the one you passed, so no upgrade was started. Say so and offer to try again; do not retry by yourself in a loop.
   - 19 or 1 with `error.details.reason` `outcome_unknown`: the request got no clear answer, so an upgrade may have started. Never say nothing was charged. Run `lookout upgrade status --json` and continue from step 2 with what it reports; start again only if it shows no upgrade under way and the user says yes.
   - 20 (`already_subscribed`): the team already pays. Say so. Changing plans is not offered yet; to cancel, update the card or see invoices, go to step 8.
   - 21 (`upgrade_in_progress`): an upgrade is already under way; go to step 6. Do not say it was paid: its state says only that it is not finished.
   - 16 (`validation_failed`): the plan is not one that can be bought, such as a typo; nothing was started. Report the message and go back to step 3 with the table; start only after a new yes.
   - 2 (`usage`) without naming `LOOKOUT_API_URL`: the command had no `--plan`, so nothing was started, even when `error.details.reason` is `plans_unavailable`. Go back to step 3.
5. **Show the link and wait.** The user must see the link in the last message of your turn; never wait in the foreground. You may try to open it in the user's browser (`open` on macOS, `xdg-open` on Linux) and ignore a failure. Then:
   - If you can start a command in the background and are told when it ends, start `lookout upgrade status --wait --json` that way and end your turn with the message below, adding that you will carry on by yourself once they have paid. When you are told it ended, go to step 7 with its result.
   - Otherwise end your turn with the message below and ask the user to reply once they have paid; then run `lookout upgrade status --wait --json` and go to step 7.

   ```text
   Open this link on any device to approve the upgrade of team <team> to <plan>:
   <url>
   Payment is handled by Stripe. Lookout and this agent never see your card.
   The link expires at <expires_at>.
   ```

6. **Follow.** Run `lookout upgrade status --wait --json`, in the background as in step 5 when you can, and go to step 7. It returns as soon as the upgrade ends, or after 15 minutes, and exits 0 whenever it read the status, whatever the state. It retries failed reads by itself. If the JSON has `read_error`, the last reads failed and the state shown is the one last read: say so, and that the outcome may still change. If it exits non-zero, it could not read the status at all: tell the user the outcome is not known yet, never that the upgrade failed, and offer to check again.
7. **Result.** Read `upgrade.state`, `plan` and `limit` from the JSON:
   - `complete`: the team is on the new plan; report the plan and its limit. If another skill sent you here, go back to it and run its `lookout plan` again: the change that did not fit should now fit.
   - `pending`, `reserving` or `processing`: not finished after 15 minutes. Say which, and offer to check again with step 6; do not start another upgrade. `processing` means Stripe has not yet confirmed the upgrade, not that it was paid. A `pending` link with `link_expired` `true` must not be shown, as in step 2.
   - `expired` or `abandoned`: nothing was charged. Say so and offer a new link; start one (step 3) only after a yes.
   - `failed`: the subscription ended before it became active, so the plan did not change. Say so and offer a new link as above.
   - `duplicate`: the team already had a subscription, so this second payment is being canceled and refunded, and the team keeps its plan. Say so; do not start another.
8. **Manage the subscription.** `lookout upgrade status --json` and `lookout billing status --json` print the same thing; its `subscription` is the one that owns, or last owned, the paid plan. Tell apart the two ways it can be empty: `"subscription": null` means no subscription ever owned the team; no `subscription` key at all means this deployment's API predates the field, so its billing state cannot be read here: say so, never that the team has no subscription, and offer the portal below for the details. Otherwise report its `plan`, `status` and `current_period_end`. `active` or `trialing` holds the plan; `past_due` means a renewal payment failed and Stripe is retrying it, and the team keeps the plan meanwhile: suggest updating the card through the portal. Any other status no longer holds it, and the top-level `plan` is the one the team is back on; the team's past invoices stay in the portal. `current_period_end` is when the paid period ends, not a promise of renewal: a subscription canceled in the portal stays `active` until then, so never say it renews. To cancel, update the card or see invoices, run `lookout billing`, with the same target as step 1. Never cancel or change anything yourself: the person does it on Stripe's page. A cancellation there takes effect at the end of the period, with no refund, and the team keeps its plan until then. The portal does not change plans. It prints a Stripe link for the person signed in; show it only to the user, in the last message of your turn. It exits 16 for a team token (`LOOKOUT_TOKEN` is set): the CLI uses `LOOKOUT_TOKEN` even after `lookout login`, so signing in alone does not help. Ask a team owner to run `lookout billing` in their own terminal, in a shell where `LOOKOUT_TOKEN` is not set, signed in with `lookout login`. It exits 22 (`forbidden`) when the person signed in is a member but not an owner of the team: say that only a team owner can manage billing, and ask an owner to run it. It also exits 16 when the team has never started an upgrade, because there is no billing account to manage yet; say so. If it exits 1 (`internal`), the portal could not be opened: the API gives the same answer when the deployment's portal is not set up and when a call to Stripe failed, so do not say which. Say that nothing was changed, offer to try again later, and if it keeps failing, offer to report it with the `lookout-feedback` skill.

## Rules

- Never ask for, read or type card details, and never fill in the payment page.
- Never say the team is upgraded until `lookout upgrade status` reports `complete`.
- Never start a new link while one is `pending`, `reserving` or `processing`, and never start more than one without the user's yes.
- Never start a checkout for a plan the user has not seen in the `lookout plans` table and said yes to, by name, in this conversation. The one exception is a deployment whose `lookout plans` exits 11 (`not_found`) because its API does not list plans yet: there, the plan is the one that message names, you tell the user its price is not available here, and you still need a fresh yes to that plan by name before starting.
- The checkout and billing links belong to the user: show them only in your reply to the user, never in a file, commit or another service.
- When something fails that this skill cannot fix, offer to report it with the `lookout-feedback` skill; send nothing unasked. When the user wants something Lookout cannot do, record it as a feature gap as the `lookout-feedback` skill's "Feature gaps" section says, without asking, and tell the user in one line.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The plan does not fit, so the user obviously wants to upgrade." | Ask. Upgrade only after a yes. |
| "The user said yes to upgrading, and there is only one paid plan, so I start it." | Show the `lookout plans` table and ask for a yes to that plan and its price first. |
| "`lookout upgrade` returned unavailable; I will retry until it works." | Report it once and stop. Billing may be switched off on this deployment. |
| "The link is printed; I will wait for the payment with `lookout upgrade --plan <plan>` without `--start`." | Show the link and end your turn. Follow with `lookout upgrade status --wait` in the background, or after the user replies. |
| "The state is still `pending`, so the payment failed." | It has not finished. Offer to check again; a link is only lost when it reports `expired`. |
| "The link is `pending`, so I will show it again." | Only when `link_expired` is `false`. Past its deadline, Stripe has not said whether it was paid. |
| "The request timed out, so nothing happened." | Check with `lookout upgrade status` first: the upgrade may have started. |
| "The user asked for invoices or to cancel, so I start with `lookout upgrade`." | Never start an upgrade for a billing question. Read `lookout billing status`, then give the `lookout billing` link. |
| "The subscription is `active` with a `current_period_end`, so it renews then." | Say when the period ends. It may have been canceled in the portal and end then. |
