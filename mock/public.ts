// What anyone may read without a token: the index (GET /), the contract (GET /openapi.json) and the plans (GET /plans).
// The texts are the hosted API's own answers. The mock serves no MCP endpoint, so its index has none of those links.
import type { IncomingHttpHeaders } from "node:http";
import { CATALOGUE, PERSONAL_LIMIT } from "./billing.js";
import { contract, documentedOperations } from "./contract.js";

/** Only Stripe calls it, so neither GET / nor GET /openapi.json names it. */
const STRIPE_ONLY = "/webhooks/stripe";

export interface PublicInfo { url: string; networks: string[]; signup: boolean; billing: boolean }

export const UNCLAIMED_LIMIT = 3;

export const PUBLIC_CACHE = { "cache-control": "public, max-age=300" };
/** The paths that answer HEAD, OPTIONS and a browser on any site. The sign-in metadata is one, but is not cached. */
export const PUBLIC_READS = new Set(["/", "/openapi.json", "/plans", "/.well-known/oauth-authorization-server"]);
export const CORS = { "access-control-allow-origin": "*" };
export const PREFLIGHT = {
  ...CORS, "access-control-allow-methods": "GET, HEAD", "access-control-allow-headers": "*",
  "access-control-max-age": "3600", allow: "GET, HEAD, OPTIONS",
};

/**
 * The headers of a "no route" answer. A page on another site may read it for a GET of one segment, such as /pricing,
 * without credentials, so an agent that guessed an address sees a 404 and not a network failure.
 */
export function noRouteHeaders(method: string, path: string, headers: IncomingHttpHeaders): Record<string, string> {
  const credentials = headers.authorization !== undefined || headers.cookie !== undefined;
  return method === "GET" && /^\/[^/]+$/.test(path) && !credentials ? CORS : {};
}

export function indexDocument({ url, signup, billing }: PublicInfo) {
  const link = (path: string, description: string) => ({ url: url + path, description });
  return {
    name: "Dalmatian API",
    description: "Smart contract monitoring that a coding agent sets up. It only alerts: it never signs a transaction or changes a contract.",
    links: {
      openapi: link("/openapi.json", "The OpenAPI 3.1 description of this API."),
      plans: link("/plans", "Plans, prices and limits, and how an agent starts an upgrade. No token needed."),
      ...(billing ? { upgrade: link("/v1/teams/{team}/upgrade", "POST with a token starts an upgrade and returns a checkout URL for a person to open and pay.") } : {}),
      authorization: link("/.well-known/oauth-authorization-server", "Where a person signs in (OAuth device flow). Send the token as Authorization: Bearer <token>."),
      ...(signup ? { signup: link("/v1/signup", "POST opens an account without a sign-in and returns its token once.") } : {}),
      source: { url: "https://github.com/manifest-finance/dalmatian", description: "The source code and its documentation." },
    },
    routes: documentedOperations().filter((o) => o.path !== STRIPE_ONLY).map(({ method, path, summary }) => ({ method, path, summary })),
  };
}

/** The contract with this server's address, without the webhook, which only Stripe calls. */
export function openapiDocument({ url }: PublicInfo) {
  const { [STRIPE_ONLY]: _stripeOnly, ...paths } = contract.paths;
  return { ...contract, servers: [{ url }], paths };
}

const monthly = (amount: number, display: string) => ({ amount, currency: "usd", interval: "month", interval_count: 1, display });

/** The prices are fixed here, as in the API: only GET /v1/plans asks Stripe. */
export function plansDocument({ url, networks, signup, billing }: PublicInfo) {
  return {
    networks,
    plans: [
      ...(signup ? [{
        plan: "unclaimed", name: "Unclaimed",
        description: "What an agent opens without a sign-in. A person claims it within 14 days to keep it, which moves it to Free. Until then it cannot watch function calls, use a webhook channel or be upgraded.",
        limits: { monitors: UNCLAIMED_LIMIT }, price: monthly(0, "free"),
      }] : []),
      {
        plan: "personal", name: "Free", description: "What every person who signs in starts on.",
        limits: { monitors: PERSONAL_LIMIT }, price: monthly(0, "free"),
      },
      {
        plan: "pro", name: "Pro", description: "The paid plan. It differs from Free only in the number of monitors.",
        limits: { monitors: CATALOGUE.pro.limit }, price: billing ? monthly(9900, "99.00 USD per month") : null,
      },
    ],
    upgrade: billing ? {
      available: true, plans: Object.keys(CATALOGUE), method: "POST", url: `${url}/v1/teams/{team}/upgrade`,
      steps: [
        "Get a token of a member of the team: a person's sign-in or a team token. An unclaimed account must be claimed first.",
        "Show the person the plan and its price, and go on only if they agree.",
        'POST the plan, such as {"plan":"pro"}, to the url above with the team\'s slug and the token as a bearer.',
        "Give the url in the answer to the person. They pay on Stripe's page; an agent cannot pay and never sees the card.",
        "GET the same address about every 10 seconds while upgrade.state is reserving, pending or processing. The link works for an hour. Stop at any other state and tell the person what it means:",
        "processing for more than 5 minutes: the checkout was completed but the upgrade is not confirmed. Stop, tell the person, and do not start another upgrade. Check once more when they ask. If it still says processing, offer to report it with POST /v1/teams/{team}/feedback.",
        "complete: the team has the new limit.",
        "expired or abandoned: the checkout ended and nothing was charged. The plan did not change. POST again for a new link only if the person still wants the plan.",
        "failed: the subscription ended before it became active. The plan did not change. POST again for a new link only if the person still wants the plan.",
        "duplicate: the team already had a paid subscription. The second one is canceled and its payment refunded automatically, which may still be under way. Do not start another upgrade.",
      ],
    } : { available: false, reason: "This server takes no upgrades." },
  };
}
