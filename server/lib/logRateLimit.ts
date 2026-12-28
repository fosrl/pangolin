import type { RateLimitedLogType } from "@server/lib/billing/logRateLimits";

/**
 * Take quota for `count` logs of `type` for an org and return how many of them
 * may be written. Log rate limits only apply on the cloud build, so here every
 * log is allowed.
 */
export async function consumeLogQuota(
    orgId: string,
    type: RateLimitedLogType,
    count: number = 1
): Promise<number> {
    return count;
}
