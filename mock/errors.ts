export const STATUS: Record<string, number> = {
  internal: 500, unauthorized: 401, not_found: 404, stale_revision: 412, plan_required: 409,
  prune_required: 409, validation_failed: 422, unsupported_network: 422, quota_exceeded: 403,
  already_subscribed: 409, upgrade_in_progress: 409, forbidden: 403, team_not_empty: 409, rate_limited: 429,
  confirmation_required: 400, last_owner: 409, subscription_active: 409,
};

export class ApiError extends Error {
  constructor(public code: string, message: string, public details?: object, public headers?: Record<string, string>) { super(message); }
}
