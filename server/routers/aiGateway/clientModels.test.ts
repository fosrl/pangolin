import { after, before, mock, test } from "node:test";
import assert from "node:assert/strict";
import {
    aiModels,
    aiProviders,
    db,
    resourceAiProviders,
    resources
} from "@server/db";
import {
    aiModelCatalog,
    type AiModelCatalogEntry
} from "@server/lib/aiModelCatalog";
import { listClientModels } from "./clientModels";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

const host = `${testId("ai")}.example.com`;
const now = Math.floor(Date.now() / 1000);
let orgId: string;
let resourceId: number;

async function attachProvider(
    type: "openai" | "custom",
    capabilities: string[],
    models: { modelKey: string; listType: "allow" | "block" }[]
) {
    const [{ providerId }] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name: type,
            niceId: testId(type),
            type,
            authType: "none",
            capabilities: JSON.stringify(capabilities),
            createdAt: now,
            updatedAt: now
        })
        .returning({ providerId: aiProviders.providerId });
    await db.insert(aiModels).values(
        models.map((model) => ({
            ...model,
            providerId,
            name: `Name of ${model.modelKey}`,
            createdAt: now,
            updatedAt: now
        }))
    );
    await db.insert(resourceAiProviders).values({ resourceId, providerId });
}

before(async () => {
    const entries = ["gpt-a", "gpt-b", "blocked-a"].map(
        (model) =>
            ({
                model,
                limits: { input: null, output: null },
                capabilities: {}
            }) as AiModelCatalogEntry
    );
    mock.method(aiModelCatalog, "list", () => entries);

    orgId = await createTestOrg();
    [{ resourceId }] = await db
        .insert(resources)
        .values({
            orgId,
            niceId: testId("resource"),
            name: "ai",
            mode: "inference",
            fullDomain: host
        } as typeof resources.$inferInsert)
        .returning({ resourceId: resources.resourceId });
    await attachProvider(
        "openai",
        ["openai_chat"],
        [
            { modelKey: "*", listType: "allow" },
            { modelKey: "blocked-*", listType: "block" }
        ]
    );
    await attachProvider(
        "custom",
        ["anthropic_messages"],
        [
            { modelKey: "*", listType: "allow" },
            { modelKey: "local", listType: "allow" },
            { modelKey: "blocked-b", listType: "allow" },
            { modelKey: "blocked-?", listType: "block" }
        ]
    );
});

after(async () => {
    mock.restoreAll();
    if (orgId) await deleteTestOrg(orgId);
});

test("expands wildcards from the catalog and applies block lists", async () => {
    const models = await listClientModels(host, "resource");
    models.sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(models, [
        { id: "gpt-a", name: "gpt-a", capabilities: ["openai_chat"] },
        { id: "gpt-b", name: "gpt-b", capabilities: ["openai_chat"] },
        {
            id: "local",
            name: "Name of local",
            capabilities: ["anthropic_messages"]
        }
    ]);
});

test("lists nothing when no inference resource has the host", async () => {
    assert.deepEqual(await listClientModels(null, "resource"), []);
    assert.deepEqual(await listClientModels(host, "site-resource"), []);
});
