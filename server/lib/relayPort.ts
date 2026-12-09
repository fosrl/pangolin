// Remote exit nodes are created with relayPort 0, which means "use the default".
export const DEFAULT_RELAY_PORT = 21820;

export function resolveRelayPort(relayPort: number | null | undefined): number {
    return relayPort || DEFAULT_RELAY_PORT;
}
