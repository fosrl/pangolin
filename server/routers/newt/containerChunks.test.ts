import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_CONTAINER_CHUNKS,
    completedContainers,
    isValidContainerChunk
} from "./containerChunks";

test("chunk metadata is validated before it is trusted", () => {
    assert.equal(
        isValidContainerChunk({ batchId: "a", chunkIndex: 0, totalChunks: 2 }),
        true,
        "a well formed chunk is accepted"
    );

    const rejected = [
        [{ batchId: "", chunkIndex: 0, totalChunks: 2 }, "empty batch id"],
        [
            { batchId: 7, chunkIndex: 0, totalChunks: 2 },
            "batch id is not a string"
        ],
        [{ batchId: "a", chunkIndex: -1, totalChunks: 2 }, "negative index"],
        [{ batchId: "a", chunkIndex: 2, totalChunks: 2 }, "index past the end"],
        [{ batchId: "a", chunkIndex: 1.5, totalChunks: 2 }, "fractional index"],
        [
            {
                batchId: "a",
                chunkIndex: 0,
                totalChunks: MAX_CONTAINER_CHUNKS + 1
            },
            "more chunks than allowed"
        ]
    ] as const;

    for (const [candidate, reason] of rejected) {
        assert.equal(
            isValidContainerChunk(candidate as any),
            false,
            `rejected: ${reason}`
        );
    }
});

test("a batch stays incomplete until every chunk has arrived", () => {
    assert.equal(
        completedContainers([[1, 2], undefined, undefined]),
        null,
        "one of three is not enough"
    );
    assert.equal(
        completedContainers([[1, 2], undefined, [5]]),
        null,
        "a gap in the middle still waits"
    );
    assert.deepEqual(
        completedContainers([[1, 2], [3, 4], [5]]),
        [1, 2, 3, 4, 5],
        "the list comes back in chunk order, not arrival order"
    );
});

test("a chunk carrying no containers still counts as arrived", () => {
    assert.deepEqual(
        completedContainers([[], ["only"]]),
        ["only"],
        "an empty chunk contributes nothing but does not stall the batch"
    );
});
