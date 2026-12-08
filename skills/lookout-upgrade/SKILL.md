---
name: lookout-upgrade
description: 'Use when a Manifest Lookout team is at its monitor limit and the user agrees to upgrade, when the user asks to upgrade or buy a paid Lookout plan, or when they want to cancel the subscription, change the card or see invoices.'
---

# Lookout upgrade

A paid plan raises the team's monitor limit. The person pays on a Stripe-hosted page; you only print the link and follow the result. Lookout and you never see the card, and a link costs nothing until the person pays on that page.

If another Lookout skill sent you here because the team is at its limit, go back to that skill when this flow ends and rerun its `lookout plan`.

## Flow

1. **Asked?** Start an upgrade only when the user asked for one in this conversation, or said yes when another skill asked whether they want to upgrade. A plan that does not fit is not that yes. If any command here exits 10 (`unauthorized`) or exits 2 naming `LOOKOUT_API_URL`, hand over to the `lookout-setup` skill. Pass the team's `--team <slug>` to every command, when the other skill or the user named one.
2. **Where things stand.** Run `lookout upgrade status --json`. Report the team's `plan` and `limit` (`null` is unlimited). If `upgrade.state` is `pending`, its `url` is still open: show it as in step 4 instead of starting another. If it is `reserving` or `processing`, go to step 5.
3. **Start.** Run `lookout upgrade --start --json`, which buys `pro`, the only paid plan; add `--plan <plan>` only for a plan the user named. Never run plain `lookout upgrade`: it waits for the payment before you can show the link. Then by exit status:
   - 0: go to step 4 with its `url` and `expires_at`. If its `state` is not `pending`, go to step 5.
   - 19 (`unavailable`): upgrades cannot be started on this deployment right now. Tell the user in one line, quote the message, say nothing was charged and the plan is unchanged, and stop. Do not retry in a loop. Billing is off on staging, so there this is the expected answer.
   - 20 (`already_subscribed`): the team already pays. Say so; for a different plan or to cancel, go to step 7.
   - 21 (`upgrade_in_progress`): an upgrade is already under way; go to step 5.
   - 16 (`validation_failed`): report the message, such as an unknown plan name, and stop.
4. **Show the link and wait.** The user must see the link in the last message of your turn; never wait in the foreground. You may try to open it in the user's browser (`open` on macOS, `xdg-open` on Linux) and ignore a failure. Then:
   - If you can start a command in the background and are told when it ends, start `lookout upgrade status --wait --json` that way and end your turn with the message below, adding that you will carry on by yourself once they have paid. When you are told it ended, go to step 6 with its result.
   - Otherwise end your turn with the message below and ask the user to reply once they have paid; then run `lookout upgrade status --wait --json` and go to step 6.

   ```text
   Open this link on any device to approve the upgrade to <plan>:
   <url>
   Payment is handled by Stripe. Lookout and this agent never see your card.
   The link expires at <expires_at>.
   ```

5. **Follow.** Run `lookout upgrade status --wait --json`, in the background as in step 4 when you can, and go to step 6. It returns as soon as the upgrade ends, or after 15 minutes.
6. **Result.** Read `upgrade.state`, `plan` and `limit` from the JSON:
   - `complete`: the team is on the new plan; report the plan and its limit. If another skill sent you here, go back to it and run its `lookout plan` again: the change that did not fit should now fit.
   - `pending`, `reserving` or `processing`: not finished after 15 minutes. Say which, and offer to check again with step 5. `processing` means Stripe is still confirming a payment; do not start another upgrade.
   - `expired` or `abandoned`: nothing was charged. Say so and offer a new link; start one (step 3) only after a yes.
   - `failed`: the subscription ended before it became active, so the plan did not change. Say so and offer a new link as above.
   - `duplicate`: the team already had a subscription, so this second payment is being canceled and refunded, and the team keeps its plan. Say so; do not start another.
7. **Manage the subscription.** To cancel, change the card or see invoices, run `lookout billing`. It prints a Stripe link for the person signed in; show it only to the user, in the last message of your turn. It exits 16 for a team token (`LOOKOUT_TOKEN` is set): ask the user to run `lookout billing` in their own terminal while signed in with `lookout login`. It also exits 16 when the team has never started an upgrade, because there is no billing account to manage yet; say so.

## Rules

- Never ask for, read or type card details, and never fill in the payment page.
- Never say the team is upgraded until `lookout upgrade status` reports `complete`.
- Never start a new link while one is `pending`, `reserving` or `processing`, and never start more than one without the user's yes.
- The checkout and billing links belong to the user: show them only in your reply to the user, never in a file, commit or another service.

## When you are tempted

| Thought | Instead |
| --- | --- |
| "The plan does not fit, so the user obviously wants to upgrade." | Ask. Upgrade only after a yes. |
| "`lookout upgrade` returned unavailable; I will retry until it works." | Report it once and stop. Billing may be switched off on this deployment. |
| "The link is printed; I will wait for the payment with plain `lookout upgrade`." | Show the link and end your turn. Follow with `lookout upgrade status --wait` in the background, or after the user replies. |
| "The state is still `pending`, so the payment failed." | It has not finished. Offer to check again; a link is only lost when it reports `expired`. |
