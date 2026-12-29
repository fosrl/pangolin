import { formatEndpoint } from "@server/lib/ip";
import { TargetWithSite } from "./types";

/**
 * Whether a site can take traffic. Local sites have no tunnel, so nothing
 * keeps their online flag up to date and it is ignored.
 */
export function isSiteAvailable(site: TargetWithSite["site"]): boolean {
    return site.type === "local" || site.online;
}

/**
 * Build the loadBalancer.servers list for an HTTP-mode resource. Targets that
 * are disabled, unhealthy or on an offline site are left out, so a resource
 * with no available site gets an empty list and Traefik answers 503.
 */
export function buildHttpLoadBalancerServers(targets: TargetWithSite[]) {
    return targets
        .filter((target) => {
            if (!target.enabled) {
                return false;
            }

            if (target.health == "unhealthy") {
                return false;
            }

            if (!isSiteAvailable(target.site)) {
                return false;
            }

            if (
                target.site.type === "local" ||
                target.site.type === "wireguard"
            ) {
                if (!target.ip || !target.port || !target.method) {
                    return false;
                }
            } else if (target.site.type === "newt") {
                if (
                    !target.internalPort ||
                    !target.method ||
                    !target.site.subnet
                ) {
                    return false;
                }
            }
            return true;
        })
        .map((target) => {
            if (
                target.site.type === "local" ||
                target.site.type === "wireguard"
            ) {
                return {
                    url: `${target.method}://${formatEndpoint(target.ip!, target.port!)}`
                };
            } else if (target.site.type === "newt") {
                const ip = target.site.subnet!.split("/")[0];
                return {
                    url: `${target.method}://${formatEndpoint(ip, target.internalPort!)}`
                };
            }
        })
        .filter(
            (v, i, a) => a.findIndex((t) => t && v && t.url === v.url) === i
        );
}

/**
 * Build the loadBalancer.strategy for an HTTP-mode resource. Traefik defaults
 * to wrr when strategy is omitted, so only emit it for the non-default
 * strategies to keep the generated config unchanged for existing resources.
 */
export function buildLoadBalancingStrategy(strategy: string | null) {
    if (!strategy || strategy === "wrr") {
        return {};
    }
    return { strategy };
}

export function buildStickySessionCookie(ssl: boolean | null) {
    return {
        sticky: {
            cookie: {
                name: "p_sticky", // TODO: make this configurable via config.yml like other cookies
                secure: ssl,
                httpOnly: true
            }
        }
    };
}

/**
 * Build the loadBalancer.servers list for a TCP/UDP-mode resource. Same
 * filtering as the HTTP list: disabled, unhealthy and offline-site targets
 * are left out.
 */
export function buildTcpUdpLoadBalancerServers(targets: TargetWithSite[]) {
    return targets
        .filter((target) => {
            if (!target.enabled) {
                return false;
            }

            if (target.health == "unhealthy") {
                return false;
            }

            if (!isSiteAvailable(target.site)) {
                return false;
            }

            if (
                target.site.type === "local" ||
                target.site.type === "wireguard"
            ) {
                if (!target.ip || !target.port) {
                    return false;
                }
            } else if (target.site.type === "newt") {
                if (!target.internalPort || !target.site.subnet) {
                    return false;
                }
            }
            return true;
        })
        .map((target) => {
            if (
                target.site.type === "local" ||
                target.site.type === "wireguard"
            ) {
                return {
                    address: formatEndpoint(target.ip!, target.port!)
                };
            } else if (target.site.type === "newt") {
                const ip = target.site.subnet!.split("/")[0];
                return {
                    address: formatEndpoint(ip, target.internalPort!)
                };
            }
        });
}

export function buildStickySessionIp() {
    return {
        sticky: {
            ipStrategy: {
                depth: 0,
                sourcePort: true
            }
        }
    };
}
