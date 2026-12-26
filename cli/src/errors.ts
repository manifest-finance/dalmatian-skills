export type ErrorCode = "internal" | "usage" | "unauthorized" | "not_found" | "stale_revision"
  | "plan_required" | "prune_required" | "local_changes" | "validation_failed"
  | "unsupported_network" | "quota_exceeded" | "unavailable"
  | "already_subscribed" | "upgrade_in_progress" | "forbidden" | "team_not_empty"
  | "rate_limited" | "confirmation_required" | "last_owner" | "subscription_active";

export const EXIT: Record<ErrorCode, number> = {
  internal: 1, usage: 2, unauthorized: 10, not_found: 11, stale_revision: 12,
  plan_required: 13, prune_required: 14, local_changes: 15, validation_failed: 16,
  unsupported_network: 17, quota_exceeded: 18, unavailable: 19,
  already_subscribed: 20, upgrade_in_progress: 21, forbidden: 22, team_not_empty: 23,
  rate_limited: 24, confirmation_required: 25, last_owner: 26, subscription_active: 27,
};

export class DalmatianError extends Error {
  /**
   * For an error the API answered: the HTTP status and the error code as sent, before the CLI translated them, and the
   * Retry-After header when the response carried one.
   */
  http?: { status: number; code: string; retryAfter?: string };
  /** The API may have done what the request asked: it was sent, and no answer, a 5xx or an unreadable success came back. */
  outcomeUnknown?: boolean;
  constructor(public code: ErrorCode, message: string, public details?: Record<string, unknown>) {
    super(message);
    this.name = "DalmatianError";
  }
  toJSON(): { error: { code: ErrorCode; message: string; details?: Record<string, unknown> } } {
    return { error: { code: this.code, message: this.message, ...(this.details && { details: this.details }) } };
  }
}
