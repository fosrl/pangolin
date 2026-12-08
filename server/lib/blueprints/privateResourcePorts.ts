type PortConfig = {
    mode: string;
    "destination-port"?: number;
    "tcp-ports": string;
    "udp-ports": string;
    "disable-icmp": boolean;
};

/**
 * The ports and ICMP setting to store for a private resource from a blueprint.
 * Modes that serve a fixed set of ports ignore what the blueprint says, like
 * createSiteResource and updateSiteResource do.
 */
export function resolvePrivateResourcePorts(resource: PortConfig) {
    switch (resource.mode) {
        case "http":
        case "inference":
            return {
                tcpPortRangeString: "443,80",
                udpPortRangeString: "",
                disableIcmp: true
            };
        case "ssh":
            return {
                tcpPortRangeString: (
                    resource["destination-port"] ?? 22
                ).toString(),
                udpPortRangeString: "",
                disableIcmp: true
            };
        case "gateway":
            // always routes the whole subnet with everything open
            return {
                tcpPortRangeString: "*",
                udpPortRangeString: "*",
                disableIcmp: false
            };
        default:
            return {
                tcpPortRangeString: resource["tcp-ports"],
                udpPortRangeString: resource["udp-ports"],
                disableIcmp: resource["disable-icmp"]
            };
    }
}
