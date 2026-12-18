// Runs listResourceAiBudgets against real inference gateways in one
// throwaway org: a user with a personal key, a manual key and a role;
// attached, disabled and unattached providers; allowed and blocked models;
// and budgets on each.
import { after, before, test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import {
    aiBudgets,
    aiModels,
    aiProviders,
    aiUsageRecords,
    db,
    logsDb,
    resourceAiProviders,
    resources,
    roles,
    userOrgRoles,
    users,
    virtualApiKeys,
    type AiBudget
} from "@server/db";
import {
    recordUsage,
    shutdownUsageRecorder
} from "@server/lib/aiBudgetEnforcement";
import { listResourceAiBudgets } from "@server/lib/resourceAiBudgets";
import { createTestOrg, deleteTestOrg, testId } from "@test/db";

const nowSec = Math.floor(Date.now() / 1000);

let orgId: string;
let userId: string;
const keys: Record<string, string> = {};
const resourceIds: Record<string, number> = {};
const providers: Record<string, number> = {};
const models: Record<string, number> = {};
const budgets: Record<string, AiBudget> = {};

async function createResource(name: string): Promise<number> {
    const [resource] = await db
        .insert(resources)
        .values({
            resourceGuid: randomUUID(),
            orgId,
            niceId: testId("resource"),
            name,
            mode: "inference"
        })
        .returning({ resourceId: resources.resourceId });
    return resource.resourceId;
}

async function createProvider(name: string): Promise<number> {
    const [provider] = await db
        .insert(aiProviders)
        .values({
            orgId,
            name,
            niceId: testId("provider"),
            type: "custom",
            authType: "none",
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning({ providerId: aiProviders.providerId });
    return provider.providerId;
}

async function createModel(
    providerId: number,
    modelKey: string,
    listType: "allow" | "block"
): Promise<number> {
    const [model] = await db
        .insert(aiModels)
        .values({
            providerId,
            modelKey,
            name: modelKey,
            listType,
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning({ modelId: aiModels.modelId });
    return model.modelId;
}

async function createKey(kind: "user" | "manual"): Promise<string> {
    const virtualApiKeyId = testId("vk");
    await db.insert(virtualApiKeys).values({
        virtualApiKeyId,
        orgId,
        kind,
        userId,
        token: "unused",
        lastChars: "abcd",
        createdAt: Date.now()
    });
    return virtualApiKeyId;
}

async function createBudget(
    scope:
        | { resourceId: number }
        | { providerId: number }
        | { modelId: number }
        | { roleId: number }
        | { virtualApiKeyId: string },
    amount: number,
    options: {
        period?: AiBudget["period"];
        enforcement?: AiBudget["enforcement"];
    } = {}
): Promise<AiBudget> {
    const [budget] = await db
        .insert(aiBudgets)
        .values({
            orgId,
            ...scope,
            amount,
            unit: "usd",
            period: options.period ?? "monthly",
            enforcement: options.enforcement ?? "hard",
            createdAt: nowSec,
            updatedAt: nowSec
        })
        .returning();
    return budget;
}

before(async () => {
    orgId = await createTestOrg();

    userId = testId("user");
    await db.insert(users).values({
        userId,
        username: userId,
        type: "internal",
        dateCreated: new Date().toISOString()
    });
    keys.personal = await createKey("user");
    keys.manual = await createKey("manual");
    const [role] = await db
        .insert(roles)
        .values({ orgId, name: "Engineering" })
        .returning({ roleId: roles.roleId });
    await db
        .insert(userOrgRoles)
        .values({ userId, orgId, roleId: role.roleId });

    resourceIds.gateway = await createResource("gateway");
    resourceIds.other = await createResource("other");
    resourceIds.multi = await createResource("multi");

    providers.attached = await createProvider("OpenAI");
    providers.disabled = await createProvider("Disabled");
    providers.unattached = await createProvider("Unattached");
    providers.second = await createProvider("Anthropic");

    await db.insert(resourceAiProviders).values([
        // One enabled provider: its budgets limit every request.
        {
            resourceId: resourceIds.gateway,
            providerId: providers.attached,
            accessMode: "inherit"
        },
        {
            resourceId: resourceIds.gateway,
            providerId: providers.disabled,
            accessMode: "inherit",
            enabled: false
        },
        // Two enabled providers: each one's budgets limit only its share.
        {
            resourceId: resourceIds.multi,
            providerId: providers.attached,
            accessMode: "inherit"
        },
        {
            resourceId: resourceIds.multi,
            providerId: providers.second,
            accessMode: "inherit"
        }
    ]);

    models.allowed = await createModel(providers.attached, "gpt-*", "allow");
    models.blocked = await createModel(providers.attached, "o1", "block");
    models.onDisabled = await createModel(
        providers.disabled,
        "claude-*",
        "allow"
    );

    budgets.personalKey = await createBudget(
        { virtualApiKeyId: keys.personal },
        1000
    );
    budgets.manualKey = await createBudget(
        { virtualApiKeyId: keys.manual },
        1000
    );
    budgets.role = await createBudget({ roleId: role.roleId }, 300);
    budgets.resource = await createBudget(
        { resourceId: resourceIds.gateway },
        100
    );
    // Already exceeded, but soft, so it never blocks.
    budgets.resourceSoft = await createBudget(
        { resourceId: resourceIds.gateway },
        10,
        { period: "daily", enforcement: "soft" }
    );
    budgets.otherResource = await createBudget(
        { resourceId: resourceIds.other },
        100
    );
    budgets.provider = await createBudget(
        { providerId: providers.attached },
        500
    );
    budgets.disabledProvider = await createBudget(
        { providerId: providers.disabled },
        500
    );
    budgets.unattachedProvider = await createBudget(
        { providerId: providers.unattached },
        500
    );
    budgets.allowedModel = await createBudget({ modelId: models.allowed }, 50);
    budgets.blockedModel = await createBudget({ modelId: models.blocked }, 50);
    budgets.modelOnDisabled = await createBudget(
        { modelId: models.onDisabled },
        50
    );

    const usage = {
        promptTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        completionTokens: 0,
        reasoningTokens: 0,
        estimated: false
    };
    // The user through this gateway with their personal key, and someone
    // else through another gateway to the same provider.
    await recordUsage({
        orgId,
        providerId: providers.attached,
        resourceId: resourceIds.gateway,
        siteResourceId: null,
        userId,
        virtualApiKeyId: keys.personal,
        requestedModel: "gpt-4o",
        usage,
        costUsd: 12
    });
    await recordUsage({
        orgId,
        providerId: providers.attached,
        resourceId: resourceIds.other,
        siteResourceId: null,
        userId: null,
        virtualApiKeyId: null,
        requestedModel: "gpt-4o-mini",
        usage,
        costUsd: 8
    });
    await shutdownUsageRecorder();
});

after(async () => {
    if (!orgId) return;
    await logsDb.delete(aiUsageRecords).where(eq(aiUsageRecords.orgId, orgId));
    await deleteTestOrg(orgId);
    if (userId) {
        await db.delete(users).where(eq(users.userId, userId));
    }
});

test("lists the personal key, role, gateway and enabled provider budgets", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.gateway
    });
    assert.deepEqual(
        result.budgets.map((b) => b.budgetId),
        [
            budgets.personalKey.budgetId,
            budgets.role.budgetId,
            budgets.resource.budgetId,
            budgets.resourceSoft.budgetId,
            budgets.provider.budgetId
        ]
    );
});

test("lists budgets on allowed models separately", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.gateway
    });
    assert.deepEqual(
        result.modelBudgets.map((b) => b.budgetId),
        [budgets.allowedModel.budgetId]
    );
    const [model] = result.modelBudgets;
    assert.deepEqual(
        model.scope === "model" && [model.modelKey, model.providerName],
        ["gpt-*", "OpenAI"]
    );
});

test("only the personal key's budgets count as the user's own", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.gateway
    });
    assert.deepEqual(
        result.budgets.filter((b) => !b.shared).map((b) => b.budgetId),
        [budgets.personalKey.budgetId]
    );
});

test("gateway budgets count this gateway only; provider and model budgets pool the org", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.gateway
    });
    const used = new Map(
        [...result.budgets, ...result.modelBudgets].map((b) => [
            b.budgetId,
            b.used
        ])
    );
    assert.equal(used.get(budgets.resource.budgetId), 12);
    assert.equal(used.get(budgets.provider.budgetId), 20);
    assert.equal(used.get(budgets.allowedModel.budgetId), 20);
});

test("headroom is the tightest hard limit on every request, skipping soft ones", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.gateway
    });
    // Gateway $88 left beats role $288, provider $480 and key $988. The
    // soft daily budget is already over but doesn't block, so it's skipped.
    assert.deepEqual(result.headroom, [
        {
            unit: "usd",
            remaining: 88,
            limitingBudgetId: budgets.resource.budgetId
        }
    ]);
    // The model budget only limits requests for that model.
    assert.equal(result.hasNarrowerLimits, true);
});

test("with several providers attached, provider budgets don't count toward headroom", async () => {
    const result = await listResourceAiBudgets(orgId, userId, {
        resourceId: resourceIds.multi
    });
    assert.ok(
        result.budgets.some((b) => b.budgetId === budgets.provider.budgetId)
    );
    assert.deepEqual(result.headroom, [
        {
            unit: "usd",
            remaining: 288,
            limitingBudgetId: budgets.role.budgetId
        }
    ]);
    assert.equal(result.hasNarrowerLimits, true);
});
