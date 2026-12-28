// Shared with the dashboard, so keep this file free of server-only imports.

export type RateLimitedLogType = "request" | "connection" | "dns";

/** Length of one rate limit window. Counts reset at the start of each. */
export const LOG_RATE_LIMIT_WINDOW_SECONDS = 60;

/**
 * Most logs of each type an org can write per window on the cloud build.
 * Logs over the limit are dropped. Free orgs get a low limit; paid orgs get
 * one high enough for real traffic but that stops runaway volume.
 */
export const LOG_RATE_LIMITS: Record<
    "free" | "paid",
    Record<RateLimitedLogType, number>
> = {
    free: {
        request: 200,
        connection: 200,
        dns: 200
    },
    paid: {
        request: 20_000,
        connection: 20_000,
        dns: 20_000
    }
};

/**
 * While an org's logs are being dropped, the org row's `*RateLimitedAt`
 * timestamp is refreshed at most this often, so a limited org does not cause
 * a write on every dropped log.
 */
export const LOG_RATE_LIMITED_RECORD_INTERVAL_SECONDS = 60 * 60;

/**
 * The log pages warn about dropped logs while the last drop is newer than
 * this. Longer than the record interval, so an org that is still being
 * limited keeps the warning between refreshes.
 */
export const LOG_RATE_LIMITED_WARNING_SECONDS = 24 * 60 * 60;

export function wasRecentlyRateLimited(
    rateLimitedAt: number | null | undefined,
    nowSeconds: number = Math.floor(Date.now() / 1000)
): boolean {
    return (
        rateLimitedAt != null &&
        nowSeconds - rateLimitedAt < LOG_RATE_LIMITED_WARNING_SECONDS
    );
}

export function getLogRateLimit(
    paid: boolean,
    type: RateLimitedLogType
): number {
    return LOG_RATE_LIMITS[paid ? "paid" : "free"][type];
}
