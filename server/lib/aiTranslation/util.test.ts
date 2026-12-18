import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { upstreamToolId } from "@server/lib/aiTranslation/util";
import { encodeToolId } from "@server/lib/aiTranslation/protocols/gemini";

describe("upstreamToolId", () => {
    test("keeps short ids", () => {
        assert.equal(upstreamToolId("call_abc123"), "call_abc123");
    });

    test("drops a Gemini thought signature", () => {
        const id = encodeToolId("call_x1", "s".repeat(400));
        assert.ok(id.length > 64);
        assert.equal(upstreamToolId(id), "call_x1");
    });

    test("hashes ids that are still too long, the same way each time", () => {
        const long = `toolu_${"a".repeat(80)}`;
        const out = upstreamToolId(long);
        assert.ok(out.length <= 64);
        assert.match(out, /^[A-Za-z0-9_-]+$/);
        assert.equal(upstreamToolId(long), out);
        assert.notEqual(upstreamToolId(`toolu_${"b".repeat(80)}`), out);
    });

    test("replaces characters providers reject", () => {
        assert.equal(upstreamToolId("call.1:2"), "call_1_2");
    });
});
