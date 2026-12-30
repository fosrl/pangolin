import {
    expandProviderModels,
    type ModelDiscoveryProvider
} from "./aiModelDiscovery";
import { assertEquals, assertEqualsObj } from "@test/assert";

// A provider the catalog knows nothing about, like a self-hosted
// OpenAI-compatible endpoint. `catalog` is empty for those, so a wildcard allow
// only enumerates if something else supplies concrete ids.

function provider(
    overrides: Partial<ModelDiscoveryProvider>
): ModelDiscoveryProvider {
    return {
        providerId: 1,
        allows: [],
        blocks: [],
        catalog: new Map(),
        configured: new Map(),
        ...overrides
    };
}

function ids(models: { id: string }[]): string[] {
    return models.map((model) => model.id);
}

function testWildcardExpandsDiscoveredIds() {
    console.log("Running wildcard + discovered ids test...");
    const models = expandProviderModels(
        provider({
            allows: ["*"],
            discovered: ["qwen3.8-27b-nvfp4", "qwen3-coder-30b"]
        })
    );
    assertEqualsObj(
        ids(models).sort(),
        ["qwen3-coder-30b", "qwen3.8-27b-nvfp4"],
        "a wildcard allow must enumerate the ids the upstream reported"
    );
}

function testWildcardWithoutDiscoveryListsNothing() {
    console.log("Running wildcard + no catalog test...");
    const models = expandProviderModels(provider({ allows: ["*"] }));
    assertEqualsObj(
        ids(models),
        [],
        "without a catalog or discovery there is nothing to expand"
    );
}

function testBlocksHideDiscoveredIds() {
    console.log("Running block list over discovered ids test...");
    const models = expandProviderModels(
        provider({
            allows: ["*"],
            blocks: ["qwen3-coder-*"],
            discovered: ["qwen3.8-27b-nvfp4", "qwen3-coder-30b"]
        })
    );
    assertEqualsObj(
        ids(models),
        ["qwen3.8-27b-nvfp4"],
        "a block pattern hides a discovered model exactly as it rejects it at request time"
    );
}

function testDiscoveredIdsCanCarryNoMetadata() {
    console.log("Running discovered id metadata test...");
    const [model] = expandProviderModels(
        provider({ allows: ["*"], discovered: ["local-model"] })
    );
    assertEqualsObj(
        model,
        {
            type: "model",
            id: "local-model",
            display_name: "local-model",
            created_at: new Date(0).toISOString(),
            max_input_tokens: null,
            max_tokens: null,
            capabilities: null
        },
        "a discovered model has no catalog data, so its metadata is null"
    );
}

function testConfiguredNameWins() {
    console.log("Running configured display name test...");
    const [model] = expandProviderModels(
        provider({
            allows: ["local-model"],
            discovered: ["local-model"],
            configured: new Map([
                [
                    "local-model",
                    { name: "Qwen 3.8 27B", createdAt: 1_700_000_000_000 }
                ]
            ])
        })
    );
    assertEquals(model.display_name, "Qwen 3.8 27B", "the model row names it");
}

function testExactAllowsDoNotDependOnDiscovery() {
    console.log("Running exact allow entry test...");
    const models = expandProviderModels(
        provider({ allows: ["qwen3.8-27b-nvfp4"] })
    );
    assertEqualsObj(
        ids(models),
        ["qwen3.8-27b-nvfp4"],
        "an exact allow entry lists even when the upstream never answered"
    );
}

try {
    testWildcardExpandsDiscoveredIds();
    testWildcardWithoutDiscoveryListsNothing();
    testBlocksHideDiscoveredIds();
    testDiscoveredIdsCanCarryNoMetadata();
    testConfiguredNameWins();
    testExactAllowsDoNotDependOnDiscovery();
    console.log("All aiModelDiscovery tests passed!");
} catch (error) {
    console.error("Test failed:", error);
    process.exit(1);
}
