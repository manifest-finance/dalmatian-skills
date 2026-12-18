/**
 * The hosted Dalmatian API and the addresses it answers at. Its own module so that config.ts and api.ts can both compare
 * addresses without importing each other.
 */

/** The API used when DALMATIAN_API_URL is unset: the hosted service at its official address. */
export const DEFAULT_API_URL = "https://api.usedalmatian.com";

/**
 * The AWS address the hosted API was first served at, and the default before 0.8.0. It still answers, and sessions,
 * sign-ups, pending logins and markers stored under it belong to the same service as DEFAULT_API_URL.
 */
export const LEGACY_API_URL = "https://azwqgjrqh4.execute-api.us-east-2.amazonaws.com";

const HOSTED = new Set([new URL(DEFAULT_API_URL).origin, new URL(LEGACY_API_URL).origin]);

/**
 * The service a URL names: its origin, with every hosted address counted as one. Null when the URL does not parse.
 * The path is ignored, as sameApi always did: the AWS API has a single stage, $default (dalmatian-api
 * infra/api_gateway.tf), so every path on it reaches the one deployment. If it ever gains a stage path that is a
 * separate deployment, that path must stop matching here.
 */
function service(url: string): string | null {
  let origin: string;
  try { origin = new URL(url).origin; } catch { return null; }
  if (HOSTED.has(origin)) return new URL(DEFAULT_API_URL).origin;
  return origin;
}

/** Do the two URLs name the same API? Compares origins, so a path or trailing slash does not matter. */
export const sameService = (a: string, b: string): boolean => {
  const x = service(a);
  return x !== null && x === service(b);
};
