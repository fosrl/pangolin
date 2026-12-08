import { getOutboundPolicy } from "@server/lib/outboundUrlGuard";
import {
    guardedFetchWith,
    type GuardedFetchInit
} from "@server/lib/outboundFetch";

/**
 * fetch-like request to a tenant-supplied URL that refuses blocked addresses
 * at connect time. Redirects are never followed.
 */
export function guardedFetch(
    url: string,
    init: GuardedFetchInit
): Promise<Response> {
    return guardedFetchWith(url, init, getOutboundPolicy());
}
