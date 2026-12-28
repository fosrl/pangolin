import { test } from "node:test";
import assert from "node:assert/strict";
import cache from "#dynamic/lib/cache";
// Loaded the way the websocket server loads it: importing the handler module on
// its own runs into an import cycle.
import { messageHandlers } from "@server/routers/ws/messageHandlers";

const handleDockerContainersMessage = messageHandlers["newt/socket/containers"];

// No siteId: processContainerList stores the reassembled list and returns
// before it applies a blueprint, so the test needs no database.
const newt = { newtId: "newt-4306", siteId: null } as any;
const appliedKey = `${newt.newtId}:dockerContainers`;
const chunkKeyPrefix = `${newt.newtId}:dockerContainersChunks:`;

// A cache whose every call takes a round trip before it answers, the way Redis
// does. Handlers that run concurrently can then interleave between a get and
// the set that follows it, as they do in production.
function useAsyncCache(t: any) {
    const store = new Map<string, any>();
    const roundTrip = () => new Promise((resolve) => setImmediate(resolve));
    const writes: { key: string; value: any }[] = [];
    const readMany = async (keys: string[]) => {
        await roundTrip();
        return keys.map((key) => structuredClone(store.get(key)));
    };

    t.mock.method(cache, "get", async (key: string) => {
        await roundTrip();
        return structuredClone(store.get(key));
    });
    t.mock.method(cache, "mget", readMany);
    t.mock.method(cache, "mgetFromPrimary", readMany);
    t.mock.method(cache, "set", async (key: string, value: any) => {
        await roundTrip();
        store.set(key, structuredClone(value));
        writes.push({ key, value });
        return true;
    });
    // Like SET NX: after the round trip, the check and the write happen in one
    // step, so only one caller can create the key.
    t.mock.method(cache, "setIfAbsent", async (key: string, value: any) => {
        await roundTrip();
        if (store.has(key)) return false;
        store.set(key, structuredClone(value));
        return true;
    });
    t.mock.method(cache, "del", async (key: string | string[]) => {
        await roundTrip();
        const keys = Array.isArray(key) ? key : [key];
        let deleted = 0;
        for (const k of keys) if (store.delete(k)) deleted++;
        return deleted;
    });

    return { store, writes };
}

function containerMessage(
    batchId: string,
    chunkIndex: number,
    totalChunks: number,
    containers: any
) {
    return {
        type: "newt/socket/containers",
        data: { batchId, chunkIndex, totalChunks, containers }
    };
}

// Newt splits a list longer than 15 containers into chunks, so 196 containers
// arrive as 14 messages, sent back to back.
function chunkedMessages(batchId: string, total: number, perChunk: number) {
    const containers = Array.from({ length: total }, (_, i) => ({
        id: `${batchId}-c${i}`
    }));
    const totalChunks = Math.ceil(total / perChunk);
    return Array.from({ length: totalChunks }, (_, chunkIndex) =>
        containerMessage(
            batchId,
            chunkIndex,
            totalChunks,
            containers.slice(chunkIndex * perChunk, (chunkIndex + 1) * perChunk)
        )
    );
}

function handle(message: any) {
    return handleDockerContainersMessage({
        message,
        client: newt,
        sendToClient: async () => {}
    } as any);
}

async function deliver(messages: any[]) {
    for (const message of messages) {
        await handle(message);
    }
}

// The websocket server starts a handler for every frame without waiting for
// the previous one (server/routers/ws/ws.ts), so all chunks are in flight at
// once.
async function deliverConcurrently(messages: any[]) {
    await Promise.all(messages.map(handle));
}

function appliedLists(writes: { key: string; value: any }[]) {
    return writes.filter((w) => w.key === appliedKey).map((w) => w.value);
}

function ids(batchId: string, total: number) {
    return Array.from({ length: total }, (_, i) => `${batchId}-c${i}`);
}

function leftoverChunkKeys(store: Map<string, any>) {
    return [...store.keys()].filter(
        (key) => key.startsWith(chunkKeyPrefix) && !key.endsWith(":applied")
    );
}

test("a chunked container list is reassembled when its chunks arrive one at a time", async (t) => {
    const { store, writes } = useAsyncCache(t);

    await deliver(chunkedMessages("serial", 196, 15));

    const applied = appliedLists(writes);
    assert.equal(applied.length, 1, "applied exactly once");
    assert.deepEqual(
        applied[0].map((c: any) => c.id),
        ids("serial", 196),
        "with every container, in order"
    );
    assert.deepEqual(leftoverChunkKeys(store), [], "and its chunks removed");
});

test("a chunked container list is reassembled when its chunks are handled concurrently", async (t) => {
    const { store, writes } = useAsyncCache(t);
    const messages = chunkedMessages("concurrent", 196, 15);
    assert.equal(messages.length, 14);

    await deliverConcurrently(messages);

    const applied = appliedLists(writes);
    assert.equal(
        applied.length,
        1,
        "the batch is reassembled and applied exactly once"
    );
    assert.deepEqual(
        applied[0].map((c: any) => c.id),
        ids("concurrent", 196),
        "with every container from every chunk, in order"
    );
    assert.deepEqual(leftoverChunkKeys(store), [], "and its chunks removed");
});

test("two batches handled concurrently are each applied once and intact", async (t) => {
    const { writes } = useAsyncCache(t);

    await deliverConcurrently([
        ...chunkedMessages("first", 40, 15),
        ...chunkedMessages("second", 50, 15).reverse()
    ]);

    const applied = appliedLists(writes)
        .map((list) => list.map((c: any) => c.id))
        .sort((a, b) => a.length - b.length);
    assert.deepEqual(applied, [ids("first", 40), ids("second", 50)]);
});

test("a chunk that arrives twice is not counted twice", async (t) => {
    const { writes } = useAsyncCache(t);
    await deliver([
        containerMessage("dup", 0, 2, ["a"]),
        containerMessage("dup", 0, 2, ["a"])
    ]);
    assert.deepEqual(appliedLists(writes), [], "a repeat does not complete it");

    await deliver([containerMessage("dup", 1, 2, ["b"])]);
    assert.deepEqual(
        appliedLists(writes),
        [["a", "b"]],
        "the real second chunk completes it once, with no duplicate entries"
    );
});

test("a batch resent after it was applied is not applied again", async (t) => {
    const { writes } = useAsyncCache(t);
    const messages = chunkedMessages("resent", 30, 15);

    await deliver(messages);
    await deliver(messages);

    assert.equal(appliedLists(writes).length, 1);
});

test("chunks of another batch are never mixed into one", async (t) => {
    const { writes } = useAsyncCache(t);
    await deliver([
        containerMessage("old", 1, 2, ["stale"]),
        containerMessage("new", 0, 2, ["fresh"])
    ]);
    assert.deepEqual(
        appliedLists(writes),
        [],
        "a chunk of the old batch does not complete the new one"
    );

    await deliver([containerMessage("new", 1, 2, ["second"])]);
    assert.deepEqual(appliedLists(writes), [["fresh", "second"]]);
});

test("a batch whose chunk count changed is started over", async (t) => {
    const { writes } = useAsyncCache(t);
    await deliver([
        containerMessage("resized", 1, 2, ["two-1"]),
        containerMessage("resized", 0, 3, ["three-0"]),
        containerMessage("resized", 2, 3, ["three-2"])
    ]);
    assert.deepEqual(
        appliedLists(writes),
        [],
        "a chunk of the two-chunk layout does not fill the three-chunk one"
    );

    await deliver([containerMessage("resized", 1, 3, ["three-1"])]);
    assert.deepEqual(appliedLists(writes), [["three-0", "three-1", "three-2"]]);
});

test("a chunk carrying no array still counts as arrived", async (t) => {
    const { writes } = useAsyncCache(t);
    await deliver([
        containerMessage("empty", 0, 2, undefined),
        containerMessage("empty", 1, 2, ["only"])
    ]);
    assert.deepEqual(appliedLists(writes), [["only"]]);
});

test("a chunk with invalid metadata is discarded before anything is stored", async (t) => {
    const { store } = useAsyncCache(t);
    await deliver([
        containerMessage("bad", 5, 2, ["out of range"]),
        containerMessage("bad", 0, 1_000_000, ["too many chunks"]),
        containerMessage("", 0, 2, ["no batch id"])
    ]);
    assert.deepEqual([...store.keys()], []);
});

test("a list sent as one message is applied directly", async (t) => {
    const { store, writes } = useAsyncCache(t);
    await deliver([
        { type: "newt/socket/containers", data: { containers: ["solo"] } },
        containerMessage("one", 0, 1, ["single"])
    ]);
    assert.deepEqual(appliedLists(writes), [["solo"], ["single"]]);
    assert.deepEqual(leftoverChunkKeys(store), [], "no chunk is stored");
});
