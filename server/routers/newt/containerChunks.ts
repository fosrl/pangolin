// Newt splits a long container list across several messages, because one frame
// holding every container can exceed the buffer an intermediary proxy allows
// and be dropped before it ever arrives. These helpers put the pieces back
// together and hold no state of their own, so the caller decides where the
// chunks of a batch live and how long they are kept.

export const MAX_CONTAINER_CHUNKS = 100;

/**
 * Whether a message carries usable chunk metadata. A list short enough to send
 * whole has no metadata at all and never reaches here.
 */
export function isValidContainerChunk(chunk: {
    batchId: any;
    chunkIndex: any;
    totalChunks: any;
}): boolean {
    return (
        typeof chunk.batchId === "string" &&
        chunk.batchId.length > 0 &&
        Number.isInteger(chunk.chunkIndex) &&
        Number.isInteger(chunk.totalChunks) &&
        chunk.chunkIndex >= 0 &&
        chunk.chunkIndex < chunk.totalChunks &&
        chunk.totalChunks <= MAX_CONTAINER_CHUNKS
    );
}

/**
 * The chunks of a batch, read back in chunk order, flattened into one list, or
 * null while any chunk is still missing. A chunk is stored as an array even
 * when its message carried none, so a missing chunk is always undefined.
 */
export function completedContainers(
    chunks: (any[] | null | undefined)[]
): any[] | null {
    if (chunks.some((chunk) => chunk === undefined || chunk === null)) {
        return null;
    }

    const containers: any[] = [];
    for (const chunk of chunks) {
        containers.push(...(chunk as any[]));
    }
    return containers;
}
