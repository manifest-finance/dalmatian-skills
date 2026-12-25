import test from "node:test";
import assert from "node:assert/strict";
import { EXIT, DalmatianError } from "../src/errors.js";

test("every error code has a distinct exit status matching the table", () => {
  assert.deepEqual(EXIT, { internal: 1, usage: 2, unauthorized: 10, not_found: 11,
    stale_revision: 12, plan_required: 13, prune_required: 14, local_changes: 15,
    validation_failed: 16, unsupported_network: 17, quota_exceeded: 18, unavailable: 19,
    already_subscribed: 20, upgrade_in_progress: 21, forbidden: 22, team_not_empty: 23, rate_limited: 24,
    confirmation_required: 25, last_owner: 26, subscription_active: 27 });
  assert.equal(new Set(Object.values(EXIT)).size, Object.keys(EXIT).length);
});
test("DalmatianError serialises to the wire shape", () => {
  const e = new DalmatianError("prune_required", "would delete 1 monitor", { names: ["A"] });
  assert.deepEqual(e.toJSON(), { error: { code: "prune_required", message: "would delete 1 monitor", details: { names: ["A"] } } });
});
