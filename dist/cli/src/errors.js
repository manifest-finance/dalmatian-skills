export const EXIT = {
    internal: 1, usage: 2, unauthorized: 10, not_found: 11, stale_revision: 12,
    plan_required: 13, prune_required: 14, local_changes: 15, validation_failed: 16,
    unsupported_network: 17, quota_exceeded: 18, unavailable: 19,
    already_subscribed: 20, upgrade_in_progress: 21, forbidden: 22, team_not_empty: 23,
    rate_limited: 24, confirmation_required: 25, last_owner: 26, subscription_active: 27,
};
export class DalmatianError extends Error {
    code;
    details;
    /**
     * For an error the API answered: the HTTP status and the error code as sent, before the CLI translated them, and the
     * Retry-After header when the response carried one.
     */
    http;
    /** The API may have done what the request asked: it was sent, and no answer, a 5xx or an unreadable success came back. */
    outcomeUnknown;
    constructor(code, message, details) {
        super(message);
        this.code = code;
        this.details = details;
        this.name = "DalmatianError";
    }
    toJSON() {
        return { error: { code: this.code, message: this.message, ...(this.details && { details: this.details }) } };
    }
}
