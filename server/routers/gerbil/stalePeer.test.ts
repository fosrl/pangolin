import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { getStalePeer } from "./stalePeer";

describe("getStalePeer", () => {
    it("removes the old peer when only the exit node changed", () => {
        assert.deepEqual(
            getStalePeer(
                { exitNodeId: 4452, pubKey: "key-a" },
                { exitNodeId: 5, pubKey: "key-a" }
            ),
            { exitNodeId: 4452, publicKey: "key-a" }
        );
    });

    it("removes the old key from the old node when only the key changed", () => {
        assert.deepEqual(
            getStalePeer(
                { exitNodeId: 5, pubKey: "key-a" },
                { exitNodeId: 5, pubKey: "key-b" }
            ),
            { exitNodeId: 5, publicKey: "key-a" }
        );
    });

    it("removes the old key from the old node when both changed", () => {
        assert.deepEqual(
            getStalePeer(
                { exitNodeId: 4452, pubKey: "key-a" },
                { exitNodeId: 5, pubKey: "key-b" }
            ),
            { exitNodeId: 4452, publicKey: "key-a" }
        );
    });

    it("keeps the peer when key and node are the same", () => {
        assert.equal(
            getStalePeer(
                { exitNodeId: 5, pubKey: "key-a" },
                { exitNodeId: 5, pubKey: "key-a" }
            ),
            null
        );
    });

    it("has nothing to remove without a previous node or key", () => {
        assert.equal(
            getStalePeer(
                { exitNodeId: null, pubKey: "key-a" },
                { exitNodeId: 5, pubKey: "key-a" }
            ),
            null
        );
        assert.equal(
            getStalePeer(
                { exitNodeId: 5, pubKey: null },
                { exitNodeId: 6, pubKey: "key-a" }
            ),
            null
        );
    });
});
