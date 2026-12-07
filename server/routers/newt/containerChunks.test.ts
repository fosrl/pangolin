import { test } from "node:test";
import assert from "node:assert/strict";
import {
    MAX_CONTAINER_CHUNKS,
    completedContainers,
    isValidContainerChunk,
    mergeContainerChunk
} from "./containerChunks";

function chunk(
    batchId: string,
    chunkIndex: number,
    totalChunks: number,
    containers: any
) {
    return { batchId, chunkIndex, totalChunks, containers };
}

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
    let batch = mergeContainerChunk(undefined, chunk("b1", 0, 3, [1, 2]));
    assert.equal(
        completedContainers(batch),
        null,
        "one of three is not enough"
    );

    batch = mergeContainerChunk(batch, chunk("b1", 2, 3, [5]));
    assert.equal(
        completedContainers(batch),
        null,
        "a gap in the middle still waits"
    );

    batch = mergeContainerChunk(batch, chunk("b1", 1, 3, [3, 4]));
    assert.deepEqual(
        completedContainers(batch),
        [1, 2, 3, 4, 5],
        "the gap fills and the list comes back in chunk order, not arrival order"
    );
});

test("a chunk that arrives twice is not counted twice", () => {
    let batch = mergeContainerChunk(undefined, chunk("b1", 0, 2, ["a"]));
    batch = mergeContainerChunk(batch, chunk("b1", 0, 2, ["a"]));

    assert.equal(
        completedContainers(batch),
        null,
        "a repeat of chunk 0 does not complete a two chunk batch"
    );

    batch = mergeContainerChunk(batch, chunk("b1", 1, 2, ["b"]));
    assert.deepEqual(
        completedContainers(batch),
        ["a", "b"],
        "the real second chunk completes it with no duplicate entries"
    );
});

test("a new batch replaces one still in progress", () => {
    const stale = mergeContainerChunk(undefined, chunk("old", 0, 2, ["stale"]));
    const fresh = mergeContainerChunk(stale, chunk("new", 0, 2, ["fresh"]));

    assert.equal(fresh.batchId, "new", "the newer batch id wins");
    assert.equal(completedContainers(fresh), null, "the new batch starts over");

    const done = mergeContainerChunk(fresh, chunk("new", 1, 2, ["second"]));
    assert.deepEqual(
        completedContainers(done),
        ["fresh", "second"],
        "nothing from the superseded batch leaks through"
    );
});

test("a batch whose chunk count changed is started over", () => {
    const two = mergeContainerChunk(undefined, chunk("b1", 0, 2, ["a"]));
    const three = mergeContainerChunk(two, chunk("b1", 0, 3, ["a"]));

    assert.equal(three.totalChunks, 3, "the batch follows the new chunk count");
    assert.equal(three.chunks.length, 3, "and is resized to match");
});

test("a chunk carrying no array still counts as arrived", () => {
    let batch = mergeContainerChunk(undefined, chunk("b1", 0, 2, undefined));
    batch = mergeContainerChunk(batch, chunk("b1", 1, 2, ["only"]));

    assert.deepEqual(
        completedContainers(batch),
        ["only"],
        "an empty chunk contributes nothing but does not stall the batch"
    );
});
