import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { buildAiClientGuide, type AiClientModel } from "./aiClientConfig";

const ENDPOINT = "https://ai.example.com";
const AUTH = { mode: "keyed", key: "sk-test" } as const;

function opencodeFiles(models?: readonly AiClientModel[]) {
    const guide = buildAiClientGuide("opencode", ENDPOINT, AUTH, "ai", models);
    const blocks = guide.presets[0].blocks;
    const config = blocks.find((b) => b.id === "opencode-config")!;
    const authFile = blocks.find((b) => b.id === "opencode-auth")!;
    return {
        blocks,
        config: JSON.parse(config.displayText),
        auth: JSON.parse(authFile.displayText)
    };
}

describe("OpenCode client config", () => {
    it("overrides the built-in providers when the models are unknown", () => {
        const { config, auth } = opencodeFiles();
        assert.deepEqual(Object.keys(config.provider), ["anthropic", "openai"]);
        assert.deepEqual(Object.keys(auth), ["anthropic", "openai"]);
    });

    it("lists only the resource's models on a gateway provider", () => {
        const { config, auth } = opencodeFiles([
            {
                id: "litellm/qwen3",
                name: "Qwen 3",
                capabilities: ["openai_chat"]
            }
        ]);

        assert.deepEqual(config.provider, {
            pangolin: {
                npm: "@ai-sdk/openai-compatible",
                name: "Pangolin AI Gateway",
                options: { baseURL: `${ENDPOINT}/v1` },
                models: { "litellm/qwen3": { name: "Qwen 3" } }
            }
        });
        assert.deepEqual(auth, { pangolin: { type: "api", key: "sk-test" } });
    });

    it("adds an Anthropic provider only for models that need it", () => {
        const { config, auth } = opencodeFiles([
            {
                id: "claude-sonnet-4-6",
                name: "",
                capabilities: ["anthropic_messages", "v1_models"]
            },
            {
                id: "gpt-5",
                name: "GPT-5",
                capabilities: ["openai_chat", "openai_responses"]
            },
            {
                id: "foundry-model",
                name: "Foundry",
                capabilities: ["openai_chat", "anthropic_messages"]
            }
        ]);

        assert.deepEqual(Object.keys(config.provider), [
            "pangolin",
            "pangolin-anthropic"
        ]);
        assert.deepEqual(Object.keys(config.provider.pangolin.models), [
            "gpt-5",
            "foundry-model"
        ]);
        assert.equal(
            config.provider["pangolin-anthropic"].npm,
            "@ai-sdk/anthropic"
        );
        assert.deepEqual(config.provider["pangolin-anthropic"].models, {
            "claude-sonnet-4-6": { name: "claude-sonnet-4-6" }
        });
        assert.deepEqual(Object.keys(auth), ["pangolin", "pangolin-anthropic"]);
    });

    it("lists a model once when two providers serve the same key", () => {
        const { config } = opencodeFiles([
            { id: "gpt-5", name: "GPT-5", capabilities: ["openai_chat"] },
            {
                id: "gpt-5",
                name: "GPT-5 (backup)",
                capabilities: ["openai_chat"]
            }
        ]);
        assert.deepEqual(config.provider.pangolin.models, {
            "gpt-5": { name: "GPT-5" }
        });
    });

    it("lists a model once when providers serve it over different APIs", () => {
        const { config } = opencodeFiles([
            { id: "m", name: "M", capabilities: ["anthropic_messages"] },
            { id: "m", name: "M", capabilities: ["openai_chat"] }
        ]);
        assert.deepEqual(Object.keys(config.provider), ["pangolin"]);
        assert.deepEqual(config.provider.pangolin.models, { m: { name: "M" } });
    });

    it("falls back to the built-in providers when no model is reachable", () => {
        const { config } = opencodeFiles([
            {
                id: "gemini-2.5-pro",
                name: "Gemini",
                capabilities: ["gemini_generate_content"]
            }
        ]);
        assert.deepEqual(Object.keys(config.provider), ["anthropic", "openai"]);
    });

    it("uses the inert key for keyless resources", () => {
        const guide = buildAiClientGuide(
            "opencode",
            ENDPOINT,
            { mode: "keyless" },
            "ai",
            [{ id: "gpt-5", name: "GPT-5", capabilities: ["openai_chat"] }]
        );
        const authFile = guide.presets[0].blocks.find(
            (b) => b.id === "opencode-auth"
        )!;
        assert.deepEqual(JSON.parse(authFile.displayText), {
            pangolin: { type: "api", key: "none" }
        });
    });
});
