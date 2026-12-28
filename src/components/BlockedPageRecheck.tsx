"use client";

import { useEffect } from "react";

/**
 * Sends a reload of the block page back to the blocked site. People reload to
 * check whether it is unblocked yet (an approval came through, a list
 * changed); if it still is, the Pangolin client redirects them here again as
 * a normal navigation, so this can't loop.
 *
 * @param domain Validated host name from the block page URL.
 */
export default function BlockedPageRecheck({ domain }: { domain: string }) {
    useEffect(() => {
        const [entry] = performance.getEntriesByType(
            "navigation"
        ) as PerformanceNavigationTiming[];
        if (entry?.type === "reload") {
            window.location.replace(`https://${domain}/`);
        }
    }, [domain]);

    return null;
}
