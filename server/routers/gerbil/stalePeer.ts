type PeerPlacement = {
    exitNodeId: number | null | undefined;
    pubKey: string | null | undefined;
};

/**
 * Returns the peer to remove from an exit node when a site or client
 * registers again, or null if there is nothing to remove.
 *
 * The old peer has to go when the public key changed (the old key is dead) and
 * when the exit node changed (a newt keeps its key across reconnects, so the
 * old node would otherwise hold the peer forever and keep sending handshakes
 * to an endpoint nobody listens on). It stays when the key and node are both
 * the same, since the peer is about to be added again there.
 */
export function getStalePeer(
    previous: PeerPlacement,
    next: PeerPlacement
): { exitNodeId: number; publicKey: string } | null {
    if (!previous.exitNodeId || !previous.pubKey) {
        return null;
    }

    const keyChanged = previous.pubKey !== next.pubKey;
    const nodeChanged = previous.exitNodeId !== next.exitNodeId;

    if (!keyChanged && !nodeChanged) {
        return null;
    }

    return { exitNodeId: previous.exitNodeId, publicKey: previous.pubKey };
}
