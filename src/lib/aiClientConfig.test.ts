import { test } from "node:test";
import assert from "node:assert/strict";
import { AI_CLIENT_IDS, buildAiClientGuide } from "./aiClientConfig";

const keyed = { mode: "keyed" as const, key: "pk_test" };

test("CLI snippet uses an ordinary niceId as is", () => {
    for (const clientId of AI_CLIENT_IDS) {
        const guide = buildAiClientGuide(
            clientId,
            "https://x",
            keyed,
            "my-llm"
        );
        for (const block of guide.cli ?? []) {
            assert.match(block.displayText, / --resource my-llm$/);
            assert.ok(!block.hasPlaceholders);
        }
    }
});

// GHSA-8w2r: the niceId is chosen by whoever created the resource, and the
// snippet is meant to be pasted into a shell
test("CLI snippet never pastes a niceId that carries shell syntax", () => {
    const niceId = "x;touch${IFS}/tmp/pwned";
    for (const clientId of AI_CLIENT_IDS) {
        const guide = buildAiClientGuide(clientId, "https://x", keyed, niceId);
        for (const block of guide.cli ?? []) {
            assert.ok(!block.displayText.includes(niceId));
            assert.match(block.displayText, / --resource RESOURCE_ID$/);
            assert.equal(block.hasPlaceholders, true);
        }
    }
});
