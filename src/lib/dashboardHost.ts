import { hostWithoutPort } from "@app/lib/hostWithoutPort";

/** Whether the browser is on the dashboard and not on an org's login domain. */
export function isDashboardHost(dashboardUrl: string): boolean {
    return (
        hostWithoutPort(window.location.host) ===
        hostWithoutPort(new URL(dashboardUrl).host)
    );
}

/** The dashboard's copy of the current auth page: both hosts serve them. */
export function dashboardCopyOfPage(dashboardUrl: string): URL {
    return new URL(
        `${window.location.pathname}${window.location.search}`,
        new URL(dashboardUrl).origin
    );
}
