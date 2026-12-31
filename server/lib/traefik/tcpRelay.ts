import config from "@server/lib/config";
import { GERBIL_RELAY_SNI } from "@server/lib/exitNodes/gerbilRouter";

const TCP_RELAY_NAME = "gerbil-tcp-relay";
// Default of gerbil's --sni-port
const GERBIL_SNI_PORT = 8443;

/**
 * Passes the TCP relay's connections on to gerbil when Traefik is the one
 * listening on port 443. TLS stays intact, since gerbil terminates it. Where
 * gerbil listens on 443 itself they never reach Traefik.
 *
 * Returns config_output, unchanged when gerbil's address isn't known.
 */
export function applyTcpRelay(
    config_output: any,
    exitNode: { reachableAt: string | null } | null | undefined,
    httpsEntryPoint: string = config.getRawConfig().traefik.https_entrypoint
): any {
    const address = exitNode?.reachableAt?.trim();
    // reachableAt can also be redis://<name>, which isn't an address
    if (!address || !/^https?:\/\//.test(address) || !URL.canParse(address)) {
        return config_output;
    }

    config_output.tcp ??= {};
    config_output.tcp.routers ??= {};
    config_output.tcp.services ??= {};
    config_output.tcp.routers[TCP_RELAY_NAME] = {
        entryPoints: [httpsEntryPoint],
        rule: `HostSNI(\`${GERBIL_RELAY_SNI}\`)`,
        service: TCP_RELAY_NAME,
        tls: { passthrough: true }
    };
    config_output.tcp.services[TCP_RELAY_NAME] = {
        loadBalancer: {
            servers: [
                { address: `${new URL(address).hostname}:${GERBIL_SNI_PORT}` }
            ]
        }
    };
    return config_output;
}
