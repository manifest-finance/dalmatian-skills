import { parseArgs } from "node:util";
import { DalmatianError } from "../errors.js";
import { api } from "../api.js";
import type { Io } from "../main.js";
import { emit, printable as p } from "../output.js";
import { TEAM_OPTS } from "../team.js";

// The plan catalogue: GET /v1/plans, the same for every caller. `dalmatian plans` prints it, and
// `dalmatian upgrade` shows it when no --plan is given and checks a --plan value against it before starting a checkout.

export interface Price { amount: number; currency: string; interval: string; interval_count: number }
export interface CataloguePlan { plan: string; limit: number | null; purchasable: boolean; price: Price | null }

/**
 * The catalogue, or null when the API has no GET /v1/plans yet (an API from before that route answers 404).
 * Every other failure is thrown: the caller has not started anything yet, so it is safe to stop and report it.
 */
export async function readPlans(io: Io): Promise<CataloguePlan[] | null> {
  try {
    return (await api<{ plans: CataloguePlan[] }>(io, "GET", "/v1/plans")).plans;
  } catch (e) {
    if (e instanceof DalmatianError && e.code === "not_found") return null;
    throw e;
  }
}

/** A price as a person reads it, such as "99.00 USD per month"; the amount is in the currency's smallest unit. */
export function priceText(price: Price | null, purchasable: boolean): string {
  if (!purchasable) return "not for sale";
  if (!price) return "price not available";
  const unit = p(price.interval);
  const every = price.interval_count === 1 ? `per ${unit}` : `every ${price.interval_count} ${unit}s`;
  return `${amountText(price)} ${every}`;
}

/** A price in short form, such as "99.00 USD/month", for a line that already says what it is. */
export function rateText(price: Price): string {
  const unit = p(price.interval);
  return price.interval_count === 1 ? `${amountText(price)}/${unit}` : `${amountText(price)} every ${price.interval_count} ${unit}s`;
}

/** The amount and currency, such as "99.00 USD"; the amount is in the currency's smallest unit. */
function amountText(price: Price): string {
  const currency = p(price.currency).toUpperCase();
  let digits = 2;
  try {
    digits = new Intl.NumberFormat("en", { style: "currency", currency }).resolvedOptions().maximumFractionDigits ?? 2;
  } catch { /* an unknown code keeps two decimals */ }
  return `${(price.amount / 10 ** digits).toFixed(digits)} ${currency}`;
}

/** The free plans by id. The site calls `personal` Free, so the table says both; the id is what --json and whoami print. */
const FREE: Record<string, string> = { unclaimed: "unclaimed", personal: "free (personal)" };

/** The catalogue as a table, with the command that buys a plan. */
export function plansTable(plans: CataloguePlan[], t = ""): string {
  if (!plans.length) return "no plans";
  const rows = [["PLAN", "MONITORS", "PRICE"], ...plans.map((x) => [
    Object.hasOwn(FREE, x.plan) ? FREE[x.plan] : p(x.plan), x.limit === null ? "unlimited" : String(x.limit),
    !x.purchasable && Object.hasOwn(FREE, x.plan) ? "free" : priceText(x.price, x.purchasable),
  ])];
  const w = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  const table = rows.map((r) => r.map((c, i) => i === r.length - 1 ? c : c.padEnd(w[i])).join("  ")).join("\n");
  const buyable = plans.filter((x) => x.purchasable);
  const how = buyable.length
    ? `to buy a plan, run: dalmatian upgrade --plan <plan>${t} (one of: ${buyable.map((x) => p(x.plan)).join(", ")})`
    : "no plan can be bought on this deployment";
  return `${table}\n\n${how}`;
}

/**
 * `dalmatian plans`: the plans, their monitor limits and prices. The listing names no team; --team and --file are
 * accepted and ignored, so an agent that carries its target on every command of the upgrade flow is not refused.
 */
export async function plans(io: Io, args: string[], json: boolean): Promise<void> {
  parseArgs({ args, options: TEAM_OPTS, allowPositionals: false });
  const list = await readPlans(io);
  if (list === null) {
    throw new DalmatianError("not_found", "this deployment's API does not list plans yet (GET /v1/plans answered 404); "
      + "until it does, the paid plan is pro: run dalmatian upgrade --plan pro");
  }
  emit(io, json, { plans: list }, () => plansTable(list));
}
