import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
    chatNeedsResponsesBridge,
    gptVersion
} from "@server/lib/aiTranslation/openAiResponsesBridge";

const tools = [
    {
        type: "function",
        function: { name: "get_weather", parameters: { type: "object" } }
    }
];

describe("gptVersion", () => {
    test("reads major and minor", () => {
        assert.deepEqual(gptVersion("gpt-5.4-mini"), [5, 4]);
        assert.deepEqual(gptVersion("gpt-6-luna"), [6, 0]);
        assert.deepEqual(gptVersion("openai/gpt-5.6"), [5, 6]);
        assert.equal(gptVersion("o4-mini"), null);
    });
});

describe("chatNeedsResponsesBridge", () => {
    test("GPT-5.4+ with tools and an explicit effort", () => {
        const body = { tools, reasoning_effort: "low" };
        assert.equal(chatNeedsResponsesBridge("gpt-5.4", body), true);
        assert.equal(chatNeedsResponsesBridge("gpt-5.2", body), false);
        assert.equal(chatNeedsResponsesBridge("gpt-5", body), false);
    });

    test("GPT-5.6+ reasons by default, so no effort still bridges", () => {
        assert.equal(chatNeedsResponsesBridge("gpt-6-luna", { tools }), true);
        assert.equal(chatNeedsResponsesBridge("gpt-5.4", { tools }), false);
    });

    test("not with reasoning off, without tools, or on chat models", () => {
        assert.equal(
            chatNeedsResponsesBridge("gpt-6-luna", {
                tools,
                reasoning_effort: "none"
            }),
            false
        );
        assert.equal(
            chatNeedsResponsesBridge("gpt-6-luna", { reasoning_effort: "low" }),
            false
        );
        assert.equal(
            chatNeedsResponsesBridge("gpt-5.6-chat-latest", { tools }),
            false
        );
        assert.equal(
            chatNeedsResponsesBridge("gpt-6-luna", {
                tools: [{ type: "custom", name: "x" }]
            }),
            false
        );
    });
});
