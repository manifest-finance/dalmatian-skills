// POST /v1/teams/{team}/feedback (lookout-api ADR-0014): body checks, the credential scan and the daily limit,
// as lookout-api applies them (src/domain/feedback.ts there holds the same list of credential shapes). A gap
// (something a person asked for that Dalmatian cannot do, recorded by their agent) is never refused for volume and
// does not count toward the daily limit, except an unclaimed team's (lookout-api ADR-0017).
import { randomBytes } from "node:crypto";
import { ApiError } from "./errors.js";

export const FEEDBACK_TYPES = ["feedback", "bug", "feature", "gap"] as const;
export type FeedbackType = (typeof FEEDBACK_TYPES)[number];
export const MAX_FEEDBACK_PER_DAY = 20;
export const MAX_MESSAGE_LENGTH = 4000;
const CONTEXT_LIMITS = { monitor: 64, command: 500, client: 64 } as const;

export interface MockFeedback {
  id: string; type: FeedbackType; message: string;
  context: Partial<Record<keyof typeof CONTEXT_LIMITS, string>>;
  submitted_by: string; created_at: string;
}

/**
 * Credential shapes a submission must not carry. A match refuses the whole submission, naming the field and the
 * kind, never the value. Transaction hashes and addresses are not on the list: bug reports need them.
 */
export const CREDENTIAL_SHAPES: { kind: string; re: RegExp }[] = [
  { kind: "a Dalmatian team token", re: /lkt_[0-9a-f]{32}_[A-Za-z0-9_-]{20,}/ },
  { kind: "a Discord webhook URL", re: /discord(?:app)?\.com\/api\/webhooks\/\d+\/[\w-]{20,}/i },
  { kind: "a Slack webhook URL", re: /hooks\.slack\.com\/(?:services|workflows|triggers)\/[\w/-]{20,}/i },
  { kind: "a private key", re: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----/ },
  { kind: "an AWS access key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { kind: "a GitHub token", re: /\b(?:gh[pousr]_[A-Za-z0-9]{36,}|github_pat_[A-Za-z0-9_]{40,})/ },
  { kind: "a GitLab token", re: /\bglpat-[A-Za-z0-9_-]{20,}/ },
  { kind: "a Stripe key", re: /\b(?:sk|rk)_(?:live|test)_[A-Za-z0-9]{16,}|\bwhsec_[A-Za-z0-9]{16,}/ },
  { kind: "an Anthropic or OpenAI API key", re: /\bsk-(?:ant-)?[A-Za-z0-9_-]{32,}/ },
  { kind: "a Slack token", re: /\bxox[abpors]-[A-Za-z0-9-]{10,}/ },
  { kind: "a JSON Web Token", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}/ },
  { kind: "a bearer token", re: /\bBearer\s+[A-Za-z0-9._~+/=-]{20,}/i },
  { kind: "an RPC URL with its key", re: /(?:alchemy\.com\/v2|infura\.io\/v3|quiknode\.pro)\/[A-Za-z0-9_-]{16,}/i },
];

/** The first credential shape found in a submission's text, as "<field>: <kind>", or null. */
export function credentialIn(fields: Record<string, string>): string | null {
  for (const [field, text] of Object.entries(fields)) {
    const hit = CREDENTIAL_SHAPES.find((s) => s.re.test(text));
    if (hit) return `body/${field} appears to contain ${hit.kind}; remove it and send again (never include secrets in feedback)`;
  }
  return null;
}

const ONE_LINE = /^[^\x00-\x1f\x7f]+$/;
const MESSAGE = /^(?=[\s\S]*\S)[^\x00-\x08\x0b\x0c\x0e-\x1f\x7f]+$/;
const bad = (m: string) => new ApiError("validation_failed", m);

/** Checks the body as the contract's FeedbackCreate, then scans it for credentials. */
export function parseFeedback(body: unknown): Pick<MockFeedback, "type" | "message" | "context"> {
  if (body === null || typeof body !== "object" || Array.isArray(body)) throw bad("a JSON object body is required");
  const { type, message, context, ...extra } = body as Record<string, unknown>;
  // Like the API, the message never repeats a supplied key: property names are caller input too.
  if (Object.keys(extra).length) throw bad("body must NOT have additional properties");
  if (!FEEDBACK_TYPES.includes(type as FeedbackType)) throw bad(`type must be one of ${FEEDBACK_TYPES.join(", ")}`);
  if (typeof message !== "string" || [...message].length > MAX_MESSAGE_LENGTH || !MESSAGE.test(message)) {
    throw bad(`message must be 1 to ${MAX_MESSAGE_LENGTH} characters, not only whitespace, with no control characters but line breaks and tabs`);
  }
  const ctx: MockFeedback["context"] = {};
  if (context !== undefined) {
    if (context === null || typeof context !== "object" || Array.isArray(context)) throw bad("context must be an object");
    for (const [k, v] of Object.entries(context)) {
      if (!Object.hasOwn(CONTEXT_LIMITS, k)) throw bad("body/context must NOT have additional properties");
      const max = CONTEXT_LIMITS[k as keyof typeof CONTEXT_LIMITS];
      if (typeof v !== "string" || [...v].length > max || !ONE_LINE.test(v)) throw bad(`context/${k} must be one line of 1 to ${max} characters`);
      ctx[k as keyof typeof CONTEXT_LIMITS] = v;
    }
  }
  const found = credentialIn({ message, ...Object.fromEntries(Object.entries(ctx).map(([k, v]) => [`context/${k}`, v])) });
  if (found) throw bad(found);
  return { type: type as FeedbackType, message, context: ctx };
}

/**
 * Stores a submission on the team, refusing the one past the team's daily limit (UTC days); gaps have no limit, except
 * on an unclaimed team, whose gaps count and are refused as its other submissions are.
 */
export function submitFeedback(list: MockFeedback[], body: unknown, submittedBy: string, now: number, unclaimed = false) {
  const f = parseFeedback(body);
  const day = new Date(now).toISOString().slice(0, 10);
  const counted = (type: FeedbackType) => unclaimed || type !== "gap";
  if (counted(f.type) && list.filter((x) => counted(x.type) && x.created_at.startsWith(day)).length >= MAX_FEEDBACK_PER_DAY) {
    throw new ApiError("quota_exceeded", `a team can send at most ${MAX_FEEDBACK_PER_DAY} feedback, bug and feature submissions per UTC day; try again tomorrow`, { limit: MAX_FEEDBACK_PER_DAY });
  }
  const rec: MockFeedback = { id: randomBytes(16).toString("hex"), ...f, submitted_by: submittedBy, created_at: new Date(now).toISOString() };
  list.push(rec);
  return { status: 201, body: { id: rec.id, type: rec.type, created_at: rec.created_at } };
}
