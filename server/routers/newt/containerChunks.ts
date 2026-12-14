// Newt splits a long container list across several messages, because one frame
// holding every container can exceed the buffer an intermediary proxy allows
// and be dropped before it ever arrives. These helpers put the pieces back
// together and hold no state of their own, so the caller decides where a
// partial batch lives and how long it is kept.

export const MAX_CONTAINER_CHUNKS = 100;

export type ContainerChunkBatch = {
    batchId: string;
    totalChunks: number;
    // Indexed by chunkIndex, so a chunk that arrives twice overwrites its slot
    // instead of appending a second copy. A slot still null has not arrived.
    chunks: (any[] | null)[];
};

export type ContainerChunk = {
    batchId: string;
    chunkIndex: number;
    totalChunks: number;
    containers: any;
};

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
 * Place a chunk in its batch, starting a new batch when the chunk belongs to a
 * different one. A manual fetch and a Docker event can overlap, and the newer
 * batch replaces the older rather than merging into it.
 */
export function mergeContainerChunk(
    existing: ContainerChunkBatch | undefined,
    chunk: ContainerChunk
): ContainerChunkBatch {
    const continuesBatch =
        existing !== undefined &&
        existing.batchId === chunk.batchId &&
        existing.totalChunks === chunk.totalChunks &&
        Array.isArray(existing.chunks) &&
        existing.chunks.length === chunk.totalChunks;

    const batch: ContainerChunkBatch = continuesBatch
        ? (existing as ContainerChunkBatch)
        : {
              batchId: chunk.batchId,
              totalChunks: chunk.totalChunks,
              chunks: new Array(chunk.totalChunks).fill(null)
          };

    batch.chunks[chunk.chunkIndex] = Array.isArray(chunk.containers)
        ? chunk.containers
        : [];

    return batch;
}

/**
 * The batch flattened back into one list in chunk order, or null while any
 * chunk is still missing.
 */
export function completedContainers(batch: ContainerChunkBatch): any[] | null {
    if (batch.chunks.some((chunk) => chunk === null)) {
        return null;
    }

    const containers: any[] = [];
    for (const chunk of batch.chunks) {
        containers.push(...(chunk as any[]));
    }
    return containers;
}
