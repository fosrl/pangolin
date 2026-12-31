import { test } from "node:test";
import assert from "node:assert/strict";
import {
    DUPLICATE_WINDOW_MS,
    pickPinnedExitNode,
    recordKeySwap
} from "./duplicateNewt";
import type { ExitNodePingResult } from "#dynamic/lib/exitNodes";

function ping(
    exitNodeId: number,
    extra: Partial<ExitNodePingResult> = {}
): ExitNodePingResult {
    return {
        exitNodeId,
        latencyMs: 20,
        weight: 1,
        exitNodeName: `node-${exitNodeId}`,
        endpoint: `node-${exitNodeId}.example.com`,
        wasPreviouslyConnected: false,
        ...extra
    };
}

test("a newt restarting with a fresh key is not a duplicate", () => {
    const { displaced, isPingPong } = recordKeySwap({}, "k1", "k2", 1000);
    assert.equal(isPingPong, false);
    assert.deepEqual(displaced, { k1: 1000 });
});

test("a replaced key coming back within the window is a duplicate", () => {
    const first = recordKeySwap({}, "a", "b", 1000);
    const second = recordKeySwap(first.displaced, "b", "a", 61_000);
    assert.equal(second.isPingPong, true);
    // the key that just took the site is no longer tracked as replaced
    assert.deepEqual(second.displaced, { b: 61_000 });

    const third = recordKeySwap(second.displaced, "a", "b", 121_000);
    assert.equal(third.isPingPong, true);
});

test("a replaced key coming back after the window is not a duplicate", () => {
    const first = recordKeySwap({}, "a", "b", 0);
    const second = recordKeySwap(
        first.displaced,
        "b",
        "a",
        DUPLICATE_WINDOW_MS + 1
    );
    assert.equal(second.isPingPong, false);
    assert.deepEqual(second.displaced, { b: DUPLICATE_WINDOW_MS + 1 });
});

test("tracked keys are capped, keeping the most recent", () => {
    let displaced = {};
    for (let i = 0; i < 40; i++) {
        displaced = recordKeySwap(displaced, `k${i}`, `k${i + 1}`, i).displaced;
    }
    const keys = Object.keys(displaced);
    assert.equal(keys.length, 16);
    assert.ok(keys.includes("k39"));
    assert.ok(!keys.includes("k0"));
});

test("pins to the current exit node when the newt can reach it", () => {
    assert.equal(
        pickPinnedExitNode(264, 2874, [ping(264), ping(2874)], false),
        264
    );
});

test("pins to an available current node the newt left out of its results", () => {
    assert.equal(pickPinnedExitNode(264, 2874, [ping(2874)], true), 264);
});

test("does not pin to an unavailable node missing from the results", () => {
    assert.equal(pickPinnedExitNode(264, 2874, [ping(2874)], false), undefined);
});

test("does not pin when the newt already chose the current node", () => {
    assert.equal(pickPinnedExitNode(264, 264, [ping(264)], true), undefined);
});

test("does not pin when the newt reports the current node unreachable or full", () => {
    for (const extra of [{ error: "timeout" }, { weight: 0 }]) {
        assert.equal(
            pickPinnedExitNode(264, 2874, [ping(264, extra), ping(2874)], true),
            undefined
        );
    }
});

test("does not pin without a current node or a selection", () => {
    assert.equal(pickPinnedExitNode(null, 2874, [ping(2874)], true), undefined);
    assert.equal(
        pickPinnedExitNode(264, undefined, [ping(264)], true),
        undefined
    );
});
