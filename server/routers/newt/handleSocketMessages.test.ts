import { test } from "node:test";
import assert from "node:assert/strict";
import cache from "#dynamic/lib/cache";
// Loaded the way the websocket server loads it: importing the handler module on
// its own runs into an import cycle.
import { messageHandlers } from "@server/routers/ws/messageHandlers";

const handleDockerContainersMessage = messageHandlers["newt/socket/containers"];

// A cache whose every call takes a round trip before it answers, the way Redis
// does. Handlers that run concurrently can then interleave between a get and
// the set that follows it, as they do in production.
function useAsyncCache(t: any) {
    const store = new Map<string, any>();
    const roundTrip = () => new Promise((resolve) => setImmediate(resolve));
    const writes: { key: string; value: any }[] = [];

    t.mock.method(cache, "get", async (key: string) => {
        await roundTrip();
        return structuredClone(store.get(key));
    });
    t.mock.method(cache, "mget", async (keys: string[]) => {
        await roundTrip();
        return keys.map((key) => structuredClone(store.get(key)));
    });
    t.mock.method(cache, "set", async (key: string, value: any) => {
        await roundTrip();
        store.set(key, structuredClone(value));
        writes.push({ key, value });
        return true;
    });
    t.mock.method(cache, "del", async (key: string | string[]) => {
        await roundTrip();
        const keys = Array.isArray(key) ? key : [key];
        let deleted = 0;
        for (const k of keys) if (store.delete(k)) deleted++;
        return deleted;
    });

    return { writes };
}

// Newt splits a list longer than 15 containers into chunks, so 196 containers
// arrive as 14 messages, sent back to back.
function chunkedMessages(batchId: string, total: number, perChunk: number) {
    const containers = Array.from({ length: total }, (_, i) => ({
        id: `c${i}`
    }));
    const totalChunks = Math.ceil(total / perChunk);
    return Array.from({ length: totalChunks }, (_, chunkIndex) => ({
        type: "newt/socket/containers",
        data: {
            batchId,
            chunkIndex,
            totalChunks,
            containers: containers.slice(
                chunkIndex * perChunk,
                (chunkIndex + 1) * perChunk
            )
        }
    }));
}

// No siteId: processContainerList stores the reassembled list and returns
// before it applies a blueprint, so the test needs no database.
const newt = { newtId: "newt-4306", siteId: null } as any;

test("a chunked container list is reassembled when its chunks arrive one at a time", async (t) => {
    const { writes } = useAsyncCache(t);

    for (const message of chunkedMessages("batch-0", 196, 15)) {
        await handleDockerContainersMessage({
            message,
            client: newt,
            sendToClient: async () => {}
        } as any);
    }

    const applied = writes.filter(
        (w) => w.key === `${newt.newtId}:dockerContainers`
    );
    assert.equal(applied.length, 1, "applied exactly once");
    assert.equal(applied[0].value.length, 196, "with every container");
});

test("a chunked container list is reassembled when its chunks are handled concurrently", async (t) => {
    const { writes } = useAsyncCache(t);
    const messages = chunkedMessages("batch-1", 196, 15);
    assert.equal(messages.length, 14);

    // The websocket server starts a handler for every frame without waiting
    // for the previous one (server/routers/ws/ws.ts), so all chunks of a batch
    // are in flight at once.
    await Promise.all(
        messages.map((message) =>
            handleDockerContainersMessage({
                message,
                client: newt,
                sendToClient: async () => {}
            } as any)
        )
    );

    const applied = writes.filter(
        (w) => w.key === `${newt.newtId}:dockerContainers`
    );
    assert.equal(
        applied.length,
        1,
        "the batch is reassembled and applied exactly once"
    );
    assert.equal(
        applied[0].value.length,
        196,
        "with every container from every chunk"
    );
});
